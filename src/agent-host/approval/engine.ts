// Unified ApprovalEngine orchestrating L1 rules, L3 redlines, Write-Ahead audit,
// Chinese explanation generation, and Step 3 L2 DecisionProvider hook.

import { createHash } from 'node:crypto'
import type { ApprovalAnswerActor, ApprovalSettings, RedlineCode } from '@shared/approval'
import {
  KETTU_ALLOW_PERSIST_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
} from '@shared/permission-modes'
import type { PermissionOption } from '@shared/thread'
import { SESSION_ALLOW_OPTION_ID, type AgyAskRule } from '../acp/agy-auto-policy'
import { redactSecrets, type ApprovalAuditLog } from './audit'
import { formatApprovalExplanation } from './explainer'
import type { ApprovalFacts } from './facts'
import type { SafeTempContext } from './redlines'
import { RuleEngine, type AdapterCandidate, type EffectiveCeiling } from './rules'

/** Reserved Step 3 interface for JEV fast judge -> LLM judge -> human, plus shadow mode. */
export interface DecisionProviderContext {
  readonly facts: ApprovalFacts
  readonly ceiling: EffectiveCeiling
  readonly policyVersion: number
  /** Short-lived deduplication key: hash(subjectKey, canonicalFacts, ceiling, policyVersion). */
  readonly dedupeKey: string
}

export type L2Decision =
  | {
      readonly kind: 'allow'
      readonly tier: 'jev_fast' | 'llm_judge'
      readonly confidence: number
      readonly reason: string
    }
  | {
      readonly kind: 'ask'
      readonly tier: 'jev_fast' | 'llm_judge'
      readonly confidence: number
      readonly reason: string
    }
  | { readonly kind: 'abstain'; readonly reason?: string }

export interface DecisionProvider {
  readonly mode: 'off' | 'shadow' | 'active'
  /** Hard end-to-end deadline of 2000ms; timeout or error must be treated as abstain. */
  decide(ctx: DecisionProviderContext, signal: AbortSignal): Promise<L2Decision>
}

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

const L2_TIMEOUT_MS = 2000

/** Filters out persistent/session allow options for manualOnce redline cards. */
export function filterManualOnceOptions(options: readonly PermissionOption[]): PermissionOption[] {
  return options.filter(
    (opt) =>
      opt.kind !== 'allow_always' &&
      opt.id !== KETTU_ALLOW_SESSION_OPTION_ID &&
      opt.id !== KETTU_ALLOW_PERSIST_OPTION_ID &&
      opt.id !== SESSION_ALLOW_OPTION_ID,
  )
}

function pickAllowOnceOption(options: readonly PermissionOption[]): string | null {
  return options.find((opt) => opt.kind === 'allow_once')?.id ?? null
}

function pickRejectOnceOption(options: readonly PermissionOption[]): string | null {
  return (
    options.find((opt) => opt.kind === 'reject_once')?.id ??
    options.find((opt) => opt.kind === 'reject_always')?.id ??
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

function computeDedupeKey(
  facts: ApprovalFacts,
  ceiling: EffectiveCeiling,
  policyVersion: number,
): string {
  const payload = JSON.stringify({
    sessionId: facts.rootSessionId,
    tool: facts.rawToolName,
    effect: facts.effectKind,
    cmds: facts.commands.map((c) => c.raw),
    read: facts.paths.read.map((p) => p.canonical ?? p.raw),
    write: facts.paths.write.map((p) => p.canonical ?? p.raw),
    del: facts.paths.delete.map((p) => p.canonical ?? p.raw),
    mode: ceiling.mode,
    scope: ceiling.scopeActive ? ceiling.withinScope : null,
    policyVersion,
  })
  return createHash('sha256').update(payload).digest('hex').slice(0, 24)
}

export class ApprovalEngine {
  readonly rules: RuleEngine
  readonly audit: ApprovalAuditLog
  private decisionProvider: DecisionProvider | null

  constructor(options: {
    settings?: Partial<ApprovalSettings>
    audit: ApprovalAuditLog
    decisionProvider?: DecisionProvider | null
  }) {
    this.rules = new RuleEngine(options.settings)
    this.audit = options.audit
    this.decisionProvider = options.decisionProvider ?? null
  }

  getSettings(): ApprovalSettings {
    return this.rules.getSettings()
  }

  getPolicyVersion(): number {
    return this.rules.getPolicyVersion()
  }

  updateSettings(next: ApprovalSettings): number {
    return this.rules.updateConfig(next)
  }

  setDecisionProvider(provider: DecisionProvider | null): void {
    this.decisionProvider = provider
  }

  /** Evaluates whether a managed harness permission request should auto-allow, deny, or ask. */
  async evaluate(input: EngineEvaluateInput): Promise<EngineEvaluation> {
    if (input.interactive) {
      return { kind: 'passthrough_interactive' }
    }

    const allowOnceId = pickAllowOnceOption(input.options)
    const rejectOnceId = pickRejectOnceOption(input.options)
    const template = this.rules.getSettings().explanationTemplate
    const target = primaryTargetOf(input.facts)

    const verdict = await this.rules.evaluate(input.facts, {
      ceiling: input.ceiling,
      safeTemp: input.safeTemp,
      adapterCandidate: input.adapterCandidate,
      agyUserAskRules: input.agyUserAskRules,
      agyUserAllowRules: input.agyUserAllowRules,
      autoAllowedTools: input.autoAllowedTools,
      allowOnceOptionId: allowOnceId,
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
        toolName: input.facts.rawToolName,
        effectKind: input.facts.effectKind,
        mcpServer: input.facts.mcp?.canonicalServer ?? null,
        mcpTool: input.facts.mcp?.tool ?? null,
        redactedTarget: target,
        decisionSource: 'hard_deny',
        ruleId: verdict.ruleId,
        redlineCode: null,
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

    // 6. Optional Step 3 L2 DecisionProvider hook (off / shadow / active)
    if (this.decisionProvider && this.decisionProvider.mode !== 'off') {
      const l2 = await this.invokeDecisionProvider(
        this.decisionProvider,
        input.facts,
        input.ceiling,
        verdict.policyVersion,
      )
      if (this.decisionProvider.mode === 'shadow') {
        await this.audit.record({
          requestId: input.requestId,
          stage: 'shadow_evaluated',
          policyVersion: verdict.policyVersion,
          hostId: input.hostId,
          sessionId: input.facts.sessionId,
          rootSessionId: input.facts.rootSessionId,
          origin: input.facts.origin,
          harness: input.facts.harness,
          agentId: input.facts.agentId,
          mode: input.ceiling.mode,
          toolName: input.facts.rawToolName,
          effectKind: input.facts.effectKind,
          mcpServer: input.facts.mcp?.canonicalServer ?? null,
          mcpTool: input.facts.mcp?.tool ?? null,
          redactedTarget: target,
          decisionSource: l2.kind === 'abstain' ? 'l2_shadow_abstain' : `l2_shadow_${l2.tier}`,
          ruleId: l2.kind === 'abstain' ? 'l2:abstain' : `l2:${l2.tier}:${l2.kind}`,
          redlineCode: null,
          manualOnce: false,
          actor: 'engine',
          deviceId: null,
          explanation: l2.reason ?? null,
        })
      } else if (this.decisionProvider.mode === 'active' && l2.kind === 'allow' && allowOnceId) {
        return this.commitAutoAllow({
          input,
          optionId: allowOnceId,
          by: 'policy',
          ruleId: `l2:${l2.tier}`,
          summaryNote: l2.tier === 'jev_fast' ? '快速评估放行' : '模型评估放行',
          policyVersion: verdict.policyVersion,
          target,
          template,
        })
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
      manualOnce: false,
      allowBatchAutoResolve: true,
      allowedActors: ALL_SETTLEMENT_ACTORS,
      risk: input.facts.upstreamRisk === 'safe' ? 'safe' : 'risky',
      ruleId: 'default:ask',
      explanation,
      filteredOptions: [...input.options],
      allowSessionOption: true,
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

  private async invokeDecisionProvider(
    provider: DecisionProvider,
    facts: ApprovalFacts,
    ceiling: EffectiveCeiling,
    policyVersion: number,
  ): Promise<L2Decision> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), L2_TIMEOUT_MS)
    try {
      const ctx: DecisionProviderContext = {
        facts,
        ceiling,
        policyVersion,
        dedupeKey: computeDedupeKey(facts, ceiling, policyVersion),
      }
      return await provider.decide(ctx, controller.signal)
    } catch {
      return { kind: 'abstain', reason: 'provider_error_or_timeout' }
    } finally {
      clearTimeout(timer)
    }
  }
}
