// Unified ApprovalEngine orchestrating L1 rules, L3 redlines, Write-Ahead audit,
// Chinese explanation generation, and Step 3 L2 DecisionProvider hook.

import { createHash } from 'node:crypto'
import type { ShadowHint, TierId } from '@shared/approval-provider'
import { DecisionCoordinator } from './decision-coordinator'
import { classifierState } from './providers/sanitize'
import type { ApprovalAnswerActor, ApprovalSettings, RedlineCode } from '@shared/approval'
import { KETTU_ALLOW_PERSIST_OPTION_ID, KETTU_ALLOW_FINE_SESSION_OPTION_ID } from '@shared/approval'
import { KETTU_ALLOW_BOT_MCP_OPTION_ID, KETTU_ALLOW_SESSION_OPTION_ID } from '@shared/permission-modes'
import type { PermissionOption } from '@shared/thread'
import { SESSION_ALLOW_OPTION_ID, type AgyAskRule } from '../acp/agy-auto-policy'
import { redactSecrets, type ApprovalAuditLog } from './audit'
import { formatApprovalExplanation } from './explainer'
import type { ApprovalFacts } from './facts'
import type { SafeTempContext } from './redlines'
import { SessionGrants } from './session-grants'
import { RuleEngine, type AdapterCandidate, type EffectiveCeiling } from './rules'

export type EngineEvaluation =
  | { readonly kind: 'passthrough_interactive' }
  | {
      readonly kind: 'auto_allow'
      readonly optionId: string
      readonly by: 'policy' | 'routine' | 'task' | 'bot'
      readonly ruleId: string
      readonly summaryNote: string
      readonly policyVersion: number
      readonly auditId: string
    }
  | {
      readonly kind: 'auto_deny'
      readonly optionId: string | null
      readonly ruleId: string
      readonly explanation: string
      readonly policyVersion: number
      readonly auditId: string | null
    }
  | {
      readonly kind: 'ask_user'
      readonly shadow?: () => Promise<ShadowHint | null>
      readonly manualOnce: boolean
      readonly allowBatchAutoResolve: boolean
      readonly allowedActors: readonly ApprovalAnswerActor[]
      readonly risk: 'safe' | 'risky' | 'destructive'
      readonly ruleId: string
      readonly redlineCode?: RedlineCode
      readonly explanation: string
      readonly filteredOptions: PermissionOption[]
      readonly allowSessionOption: boolean
      readonly policyVersion: number
    }

export interface EngineEvaluateInput {
  readonly sessionGrant?: () => boolean
  readonly requestId: string
  readonly hostId: string
  readonly interactive: boolean
  readonly headless: boolean
  readonly facts: ApprovalFacts
  readonly options: readonly PermissionOption[]
  readonly ceiling: EffectiveCeiling
  readonly safeTemp: SafeTempContext
  readonly adapterCandidate?: AdapterCandidate
  readonly agyUserAskRules?: readonly AgyAskRule[]
  readonly agyUserAllowRules?: readonly AgyAskRule[]
  readonly autoAllowedTools?: ReadonlySet<string>
  readonly hardDenyPatterns?: readonly string[]
}

/** Filters out persistent/session allow options for manualOnce redline cards. */
export function filterManualOnceOptions(options: readonly PermissionOption[]): PermissionOption[] {
  return options.filter(
    (opt) =>
      opt.kind !== 'allow_always' &&
      opt.id !== KETTU_ALLOW_SESSION_OPTION_ID &&
      opt.id !== KETTU_ALLOW_PERSIST_OPTION_ID &&
      opt.id !== KETTU_ALLOW_BOT_MCP_OPTION_ID &&
      opt.id !== KETTU_ALLOW_FINE_SESSION_OPTION_ID &&
      opt.id !== SESSION_ALLOW_OPTION_ID,
  )
}

function pickAllowOnceOption(options: readonly PermissionOption[]): string | null {
  return filterManualOnceOptions(options).find((opt) => opt.kind === 'allow_once')?.id ?? null
}

function pickRejectOnceOption(options: readonly PermissionOption[]): string | null {
  return (
    options.find((opt) => opt.kind === 'reject_once')?.id ??
    null
  )
}

const USER_ONLY_ACTORS: readonly ApprovalAnswerActor[] = ['user']
const ALL_SETTLEMENT_ACTORS: readonly ApprovalAnswerActor[] = [
  'user',
  'relay',
  'bot',
  'batch_full_access',
  'batch_session_gate',
]

function summarizeCommandTarget(cmd: ApprovalFacts['commands'][number]): string {
  const steps = cmd.steps ?? (cmd.argv ? [cmd.argv] : null)
  if (steps && steps.length > 0) {
    const parts = steps.slice(0, 3).map((step) => {
      const exe = step[0] ?? 'cmd'
      const sub = step[1] && !step[1].startsWith('-') && !step[1].includes('=') ? step[1] : null
      const argCount = Math.max(0, step.length - 1)
      return sub ? `${exe} ${sub} (${argCount} args)` : `${exe} (${argCount} args)`
    })
    const suffix = steps.length > 3 ? ` +${steps.length - 3} steps` : ''
    return redactSecrets(`${parts.join(' | ')}${suffix}`)
  }
  const firstToken = cmd.raw.trim().split(/\s+/)[0] ?? 'command'
  return redactSecrets(`${firstToken} (${cmd.parseState})`)
}

export function summarizeApprovalTarget(facts: ApprovalFacts): string {
  return primaryTargetOf(facts)
}

function primaryTargetOf(facts: ApprovalFacts): string {
  if (facts.commands.length > 0) return summarizeCommandTarget(facts.commands[0]!)
  if (facts.paths.delete.length > 0) return redactSecrets(facts.paths.delete[0]!.raw)
  if (facts.paths.write.length > 0) return redactSecrets(facts.paths.write[0]!.raw)
  if (facts.paths.read.length > 0) return redactSecrets(facts.paths.read[0]!.raw)
  if (facts.urls.length > 0) {
    try {
      const parsed = new URL(facts.urls[0]!)
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
    } catch {
      return redactSecrets(facts.urls[0]!)
    }
  }
  if (facts.mcp) return `${facts.mcp.canonicalServer}/${facts.mcp.tool}`
  return facts.rawToolName
}

export class ApprovalEngine {
  readonly grants = new SessionGrants()
  readonly rules: RuleEngine
  readonly audit: ApprovalAuditLog
  readonly coordinator: DecisionCoordinator

  constructor(options: {
    settings?: Partial<ApprovalSettings>
    audit: ApprovalAuditLog
    coordinator?: DecisionCoordinator
  }) {
    this.rules = new RuleEngine(options.settings)
    this.audit = options.audit
    this.coordinator =
      options.coordinator ?? new DecisionCoordinator(() => ({ version: 0, byId: {} }))
  }

  getSettings(): ApprovalSettings {
    return this.rules.getSettings()
  }

  getPolicyVersion(): number {
    return this.rules.getPolicyVersion()
  }

  updateSettings(next: ApprovalSettings): number {
    const version = this.rules.updateConfig(next)
    this.grants.clear()
    this.coordinator.reset()
    return version
  }

  async testProvider(configId: TierId) {
    const smart = this.getSettings().smart
    const result = await this.coordinator.evaluate(
      'probe',
      String(this.getPolicyVersion()),
      smart,
      JSON.stringify({ effect: 'execute', commands: [['git', 'status']] }),
      true,
      configId,
    )
    const score = result.scores[0]
    return { ok: !!score, latencyMs: score?.latencyMs ?? null }
  }

  /** Evaluates whether a managed harness permission request should auto-allow, deny, or ask. */
  async evaluate(input: EngineEvaluateInput): Promise<EngineEvaluation> {
    if (input.interactive) {
      return { kind: 'passthrough_interactive' }
    }

    const allowOnceId = pickAllowOnceOption(input.options)
    const rejectOnceId = pickRejectOnceOption(input.options)
    const { smart, shadowStartedAt, explanationTemplate: template } = this.rules.getSettings()
    const target = primaryTargetOf(input.facts)

    const verdict = await this.rules.evaluate(input.facts, {
      ceiling: input.ceiling,
      safeTemp: input.safeTemp,
      adapterCandidate: input.adapterCandidate,
      agyUserAskRules: input.agyUserAskRules,
      agyUserAllowRules: input.agyUserAllowRules,
      autoAllowedTools: input.autoAllowedTools,
      allowOnceOptionId: allowOnceId,
      sessionGrant: input.sessionGrant,
      hardDenyPatterns: input.hardDenyPatterns,
    })

    // 1. Hard deny
    if (verdict.kind === 'hard_deny') {
      const explanation = formatApprovalExplanation({
        kind: 'redline',
        action: input.facts.rawToolName,
        target,
        cwd: input.facts.cwd,
        rule: verdict.ruleId,
        template,
      })
      const rec = await this.audit.record({
        requestId: input.requestId,
        stage: 'auto_denied',
        policyVersion: verdict.policyVersion,
        hostId: input.hostId,
        sessionId: input.facts.sessionId,
        rootSessionId: input.facts.rootSessionId,
        origin: input.facts.origin,
        harness: input.facts.harness,
        agentId: input.facts.agentId,
        mode: input.ceiling.mode,
        fullAccessRedlineCoverage: input.ceiling.fullAccessRedlineCoverage,
        toolName: input.facts.rawToolName,
        effectKind: input.facts.effectKind,
        mcpServer: input.facts.mcp?.canonicalServer ?? null,
        mcpTool: input.facts.mcp?.tool ?? null,
        redactedTarget: target,
        decisionSource: 'hard_deny',
        ruleId: verdict.ruleId,
        redlineCode: verdict.redlineCode ?? null,
        manualOnce: true,
        actor: 'engine',
        deviceId: null,
        explanation,
      })
      return {
        kind: 'auto_deny',
        optionId: rejectOnceId,
        ruleId: verdict.ruleId,
        explanation,
        policyVersion: verdict.policyVersion,
        auditId: rec.ok ? rec.event.auditId : null,
      }
    }

    // 2. L3 Hard Redline
    if (verdict.kind === 'l3_manual_once') {
      const explanation = formatApprovalExplanation({
        kind: 'redline',
        redlineCode: verdict.redline.code,
        action: input.facts.rawToolName,
        target: verdict.redline.target || target,
        cwd: input.facts.cwd,
        rule: verdict.ruleId,
        detail: verdict.redline.detail,
        template,
      })

      if (input.headless) {
        const rec = await this.audit.record({
          requestId: input.requestId,
          stage: 'auto_denied',
          policyVersion: verdict.policyVersion,
          hostId: input.hostId,
          sessionId: input.facts.sessionId,
          rootSessionId: input.facts.rootSessionId,
          origin: input.facts.origin,
          harness: input.facts.harness,
          agentId: input.facts.agentId,
          mode: input.ceiling.mode,
        fullAccessRedlineCoverage: input.ceiling.fullAccessRedlineCoverage,
          toolName: input.facts.rawToolName,
          effectKind: input.facts.effectKind,
          mcpServer: input.facts.mcp?.canonicalServer ?? null,
          mcpTool: input.facts.mcp?.tool ?? null,
          redactedTarget: verdict.redline.target || target,
          decisionSource: 'l3_headless_deny',
          ruleId: verdict.ruleId,
          redlineCode: verdict.redline.code,
          manualOnce: true,
          actor: 'engine',
          deviceId: null,
          explanation,
        })
        return {
          kind: 'auto_deny',
          optionId: rejectOnceId,
          ruleId: verdict.ruleId,
          explanation,
          policyVersion: verdict.policyVersion,
          auditId: rec.ok ? rec.event.auditId : null,
        }
      }

      return {
        kind: 'ask_user',
        manualOnce: true,
        allowBatchAutoResolve: false,
        allowedActors: USER_ONLY_ACTORS,
        risk: 'destructive',
        ruleId: verdict.ruleId,
        redlineCode: verdict.redline.code,
        explanation,
        filteredOptions: filterManualOnceOptions(input.options),
        allowSessionOption: false,
        policyVersion: verdict.policyVersion,
      }
    }

    // 3. Ceiling exceeded
    if (verdict.kind === 'ceiling_exceeded') {
      const explanation = formatApprovalExplanation({
        kind: 'ceiling_exceeded',
        action: input.facts.rawToolName,
        target,
        cwd: input.facts.cwd,
        rule: verdict.ruleId,
        template,
      })
      if (input.headless) {
        const rec = await this.audit.record({
          requestId: input.requestId,
          stage: 'auto_denied',
          policyVersion: verdict.policyVersion,
          hostId: input.hostId,
          sessionId: input.facts.sessionId,
          rootSessionId: input.facts.rootSessionId,
          origin: input.facts.origin,
          harness: input.facts.harness,
          agentId: input.facts.agentId,
          mode: input.ceiling.mode,
        fullAccessRedlineCoverage: input.ceiling.fullAccessRedlineCoverage,
          toolName: input.facts.rawToolName,
          effectKind: input.facts.effectKind,
          mcpServer: input.facts.mcp?.canonicalServer ?? null,
          mcpTool: input.facts.mcp?.tool ?? null,
          redactedTarget: target,
          decisionSource: 'ceiling_headless_deny',
          ruleId: verdict.ruleId,
          redlineCode: null,
          manualOnce: false,
          actor: 'engine',
          deviceId: null,
          explanation,
        })
        return {
          kind: 'auto_deny',
          optionId: rejectOnceId,
          ruleId: verdict.ruleId,
          explanation,
          policyVersion: verdict.policyVersion,
          auditId: rec.ok ? rec.event.auditId : null,
        }
      }
      return {
        kind: 'ask_user',
        manualOnce: false,
        allowBatchAutoResolve: false,
        allowedActors: USER_ONLY_ACTORS,
        risk: 'risky',
        ruleId: verdict.ruleId,
        explanation,
        filteredOptions: filterManualOnceOptions(input.options),
        allowSessionOption: false,
        policyVersion: verdict.policyVersion,
      }
    }

    // 4. Forced manual confirmation override
    if (verdict.kind === 'force_manual_override') {
      const explanation = formatApprovalExplanation({
        kind: 'force_manual_override',
        action: input.facts.rawToolName,
        target,
        cwd: input.facts.cwd,
        rule: verdict.ruleId,
        template,
      })
      if (input.headless) {
        const rec = await this.audit.record({
          requestId: input.requestId,
          stage: 'auto_denied',
          policyVersion: verdict.policyVersion,
          hostId: input.hostId,
          sessionId: input.facts.sessionId,
          rootSessionId: input.facts.rootSessionId,
          origin: input.facts.origin,
          harness: input.facts.harness,
          agentId: input.facts.agentId,
          mode: input.ceiling.mode,
        fullAccessRedlineCoverage: input.ceiling.fullAccessRedlineCoverage,
          toolName: input.facts.rawToolName,
          effectKind: input.facts.effectKind,
          mcpServer: input.facts.mcp?.canonicalServer ?? null,
          mcpTool: input.facts.mcp?.tool ?? null,
          redactedTarget: target,
          decisionSource: 'force_manual_headless_deny',
          ruleId: verdict.ruleId,
          redlineCode: null,
          manualOnce: false,
          actor: 'engine',
          deviceId: null,
          explanation,
        })
        return {
          kind: 'auto_deny',
          optionId: rejectOnceId,
          ruleId: verdict.ruleId,
          explanation,
          policyVersion: verdict.policyVersion,
          auditId: rec.ok ? rec.event.auditId : null,
        }
      }
      return {
        kind: 'ask_user',
        manualOnce: false,
        allowBatchAutoResolve: false,
        allowedActors: USER_ONLY_ACTORS,
        risk: 'risky',
        ruleId: verdict.ruleId,
        explanation,
        filteredOptions: filterManualOnceOptions(input.options),
        allowSessionOption: false,
        policyVersion: verdict.policyVersion,
      }
    }

    // 5. L1 Allow or Candidate Allow (Write-Ahead audited; degrades to manual card on audit failure)
    if (verdict.kind === 'l1_allow' || verdict.kind === 'candidate_allow') {
      const optionId = verdict.kind === 'candidate_allow' ? verdict.optionId : allowOnceId
      if (optionId) {
        return this.commitAutoAllow({
          input,
          optionId,
          by: verdict.kind === 'candidate_allow' ? verdict.by : 'policy',
          ruleId: verdict.ruleId,
          summaryNote: verdict.summaryNote,
          policyVersion: verdict.policyVersion,
          target,
          template,
        })
      }
    }

    let shadow: (() => Promise<ShadowHint | null>) | undefined
    let injectionSuspected = false
    if (smart.tier1.enabled && this.audit.isHealthy()) {
      const { facts } = input
      const { policyVersion } = verdict
      const score = async () => {
        const summary = classifierState(facts, input.ceiling)
        const subject = JSON.stringify([
          input.hostId,
          facts.sessionId,
          facts.rootSessionId,
          facts.origin,
        ])
        const fingerprint = createHash('sha256')
          .update(JSON.stringify([{ ...facts, toolCallId: null }, input.ceiling, policyVersion]))
          .digest('hex')
        return this.coordinator.evaluate(
          subject,
          fingerprint,
          smart,
          summary.state,
          summary.complete,
        )
      }
      const auditBase = {
        requestId: input.requestId,
        policyVersion,
        hostId: input.hostId,
        sessionId: facts.sessionId,
        rootSessionId: facts.rootSessionId,
        origin: facts.origin,
        harness: facts.harness,
        agentId: facts.agentId,
        mode: input.ceiling.mode,
        fullAccessRedlineCoverage: input.ceiling.fullAccessRedlineCoverage,
        toolName: facts.rawToolName,
        effectKind: facts.effectKind,
        mcpServer: facts.mcp?.canonicalServer ?? null,
        mcpTool: facts.mcp?.tool ?? null,
        redactedTarget: target,
        decisionSource: 'classifier',
        ruleId: 'smart:classifier',
        redlineCode: null,
        manualOnce: false,
        actor: 'engine' as const,
        deviceId: null,
        explanation: null,
      }
      const evaluate = async () => {
        const result = await score()
        let audited = true
        for (const tier of result.scores) {
          const record = await this.audit.record({
            ...auditBase,
            stage: tier.tier === 'tier1' ? 'tier1_scored' : 'tier2_scored',
            model: tier.model,
            protocol: tier.protocol,
            confidence: tier.confidence,
            injectionRisk: tier.injectionRisk,
            latencyMs: tier.latencyMs,
            shared: result.shared,
            scoreVerdict: tier.verdict,
          })
          audited = audited && record.ok
        }
        return { ...result, audited }
      }
      if (smart.shadowMode || !shadowStartedAt || Date.now() - shadowStartedAt < 86400000) {
        shadow = async () => {
          if (policyVersion !== this.getPolicyVersion()) return null
          const result = await evaluate()
          await this.audit.record({
            ...auditBase,
            stage: 'shadow_scored',
            scoreVerdict: result.decision,
          })
          return policyVersion === this.getPolicyVersion() ? result.hint : null
        }
      } else {
        const result = await evaluate()
        injectionSuspected = result.scores.some((s) => s.injectionSuspected)
        if (result.audited && this.audit.isHealthy() && policyVersion === this.getPolicyVersion()) {
          if (result.decision === 'allow' && allowOnceId)
            return this.commitAutoAllow({
              input,
              optionId: allowOnceId,
              by: 'policy',
              ruleId: 'smart:allow',
              summaryNote: 'Classifier approval',
              policyVersion,
              target,
              template,
            })
          if (result.decision === 'deny') {
            const rec = await this.audit.record({
              ...auditBase,
              stage: 'auto_denied',
              ruleId: 'smart:deny',
            })
            if (rec.ok)
              return {
                kind: 'auto_deny',
                optionId: rejectOnceId,
                ruleId: 'smart:deny',
                policyVersion,
                auditId: rec.event.auditId,
                explanation: 'Classifier denial',
              }
          }
        }
      }
    }

    // 7. Default ask user
    const explanation = formatApprovalExplanation({
      kind: 'default_ask',
      action: input.facts.rawToolName,
      target,
      cwd: input.facts.cwd,
      rule: 'default:ask',
      template,
    })
    return {
      kind: 'ask_user',
      manualOnce: injectionSuspected,
      shadow,
      allowBatchAutoResolve: !injectionSuspected,
      allowedActors: injectionSuspected ? USER_ONLY_ACTORS : ALL_SETTLEMENT_ACTORS,
      risk: input.facts.upstreamRisk === 'safe' ? 'safe' : 'risky',
      ruleId: 'default:ask',
      explanation,
      filteredOptions: injectionSuspected
        ? filterManualOnceOptions(input.options)
        : [...input.options],
      allowSessionOption: !injectionSuspected,
      policyVersion: verdict.policyVersion,
    }
  }

  private async commitAutoAllow(params: {
    input: EngineEvaluateInput
    optionId: string
    by: 'policy' | 'routine' | 'task' | 'bot'
    ruleId: string
    summaryNote: string
    policyVersion: number
    target: string
    template: string
  }): Promise<EngineEvaluation> {
    const { input, optionId, by, ruleId, summaryNote, policyVersion, target, template } = params

    // Circuit breaker: never silently auto-approve when audit log is unhealthy.
    if (!this.audit.isHealthy()) {
      return this.degradeAuditUnhealthy(input, policyVersion, target, template)
    }

    const rec = await this.audit.record({
      requestId: input.requestId,
      stage: 'auto_approved',
      policyVersion,
      hostId: input.hostId,
      sessionId: input.facts.sessionId,
      rootSessionId: input.facts.rootSessionId,
      origin: input.facts.origin,
      harness: input.facts.harness,
      agentId: input.facts.agentId,
      mode: input.ceiling.mode,
        fullAccessRedlineCoverage: input.ceiling.fullAccessRedlineCoverage,
      toolName: input.facts.rawToolName,
      effectKind: input.facts.effectKind,
      mcpServer: input.facts.mcp?.canonicalServer ?? null,
      mcpTool: input.facts.mcp?.tool ?? null,
      redactedTarget: target,
      decisionSource: ruleId,
      ruleId,
      redlineCode: null,
      manualOnce: false,
      actor: 'engine',
      deviceId: null,
      explanation: summaryNote,
    })

    if (!rec.ok) {
      return this.degradeAuditUnhealthy(input, policyVersion, target, template)
    }

    return {
      kind: 'auto_allow',
      optionId,
      by,
      ruleId,
      summaryNote,
      policyVersion,
      auditId: rec.event.auditId,
    }
  }

  private degradeAuditUnhealthy(
    input: EngineEvaluateInput,
    policyVersion: number,
    target: string,
    template: string,
  ): EngineEvaluation {
    const explanation = formatApprovalExplanation({
      kind: 'audit_unhealthy',
      action: input.facts.rawToolName,
      target,
      cwd: input.facts.cwd,
      rule: 'audit:unhealthy',
      template,
    })
    return {
      kind: 'ask_user',
      manualOnce: false,
      allowBatchAutoResolve: false,
      allowedActors: USER_ONLY_ACTORS,
      risk: 'risky',
      ruleId: 'audit:unhealthy',
      explanation,
      filteredOptions: filterManualOnceOptions(input.options),
      allowSessionOption: false,
      policyVersion,
    }
  }
}
