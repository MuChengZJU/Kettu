import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KETTU_ALLOW_SESSION_OPTION_ID } from '@shared/permission-modes'
import type { PermissionOption } from '@shared/thread'
import { SESSION_ALLOW_OPTION_ID } from '../acp/agy-auto-policy'
import { ApprovalAuditLog, type AuditWriter } from './audit'
import { DEFAULT_SMART } from '@shared/approval-provider'
import { DecisionCoordinator } from './decision-coordinator'
import { ApprovalEngine } from './engine'
import { buildApprovalFacts } from './facts'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-approval-engine-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

const STANDARD_OPTIONS: PermissionOption[] = [
  { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
  { id: 'allow-always', name: 'Allow always', kind: 'allow_always' },
  { id: KETTU_ALLOW_SESSION_OPTION_ID, name: 'Allow session', kind: 'allow_always' },
  { id: SESSION_ALLOW_OPTION_ID, name: 'Allow agy session', kind: 'allow_once' },
  { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
]

describe('ApprovalEngine', () => {
  it.each([
    ['routine', false, 'full-access', 'routine:full_access_redline'],
    ['routine', false, 'read-only', 'routine:full_access_redline'],
    ['user', true, 'plan', 'pi:native_plan'],
  ] as const)(
    'denies a redline for %s (Plan prohibition %s, effective ceiling %s)',
    async (origin, nativePlanForbidden, mode, ruleId) => {
      const cwd = await makeTempDir()
      const audit = new ApprovalAuditLog({ dirPath: cwd })
      const engine = new ApprovalEngine({ audit })
      const facts = await buildApprovalFacts({
        harness: 'pi',
        agentId: 'pi',
        sessionId: 's1',
        toolCallId: 'tc1',
        rawToolName: 'bash',
        effectKind: 'execute',
        origin,
        cwd,
        nativePlanForbidden,
        commands: ['git push --force origin main'],
      })
      const result = await engine.evaluate({
        requestId: 'r1',
        hostId: 'local',
        interactive: false,
        headless: false,
        facts,
        options: STANDARD_OPTIONS,
        ceiling: {
          mode,
          scopeActive: true,
          withinScope: false,
          ...(origin === 'routine' ? { routinePermissionMode: 'full-access' as const } : {}),
        },
        safeTemp: { cwd },
      })
      expect(result).toMatchObject({ kind: 'auto_deny', optionId: 'reject-once', ruleId })
      expect(await audit.readRecent(10)).toEqual([
        expect.objectContaining({
          stage: 'auto_denied',
          ruleId,
          redlineCode: 'DESTRUCTIVE_GIT_OR_FORCE_PUSH',
        }),
      ])
    },
  )

  it('passes interactive requests straight through', async () => {
    const dir = await makeTempDir()
    const audit = new ApprovalAuditLog({ dirPath: dir })
    const engine = new ApprovalEngine({ audit })
    const facts = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc1',
      rawToolName: 'ask_question',
      effectKind: 'other',
      cwd: dir,
    })

    const res = await engine.evaluate({
      requestId: 'r1',
      hostId: 'local',
      interactive: true,
      headless: false,
      facts,
      options: STANDARD_OPTIONS,
      ceiling: { mode: 'default', scopeActive: false, withinScope: true },
      safeTemp: { cwd: dir },
    })
    expect(res.kind).toBe('passthrough_interactive')
  })

  it.each(['rm -rf /srv/data', 'rm -rf /tmp/demo', 'rm --recursive -f /tmp/demo'])(
    'seals %s with manualOnce and strips all persistent allow options',
    async (command) => {
      const dir = await makeTempDir()
      const audit = new ApprovalAuditLog({ dirPath: dir })
      const engine = new ApprovalEngine({ audit })
      const facts = await buildApprovalFacts({
        harness: 'pi',
        agentId: 'pi',
        sessionId: 's1',
        origin: 'user',
        toolCallId: 'tc1',
        rawToolName: 'bash',
        effectKind: 'execute',
        cwd: dir,
        commands: [command],
      })

      const res = await engine.evaluate({
        requestId: 'r1',
        hostId: 'local',
        interactive: false,
        headless: false,
        facts,
        options: STANDARD_OPTIONS,
        ceiling: { mode: 'default', scopeActive: false, withinScope: true },
        safeTemp: { cwd: dir },
      })
      expect(res.kind).toBe('ask_user')
      if (res.kind !== 'ask_user') return
      expect(res.allowedActors).toEqual(['user'])
      expect(res.manualOnce).toBe(true)
      expect(res.risk).toBe('destructive')
      expect(res.allowSessionOption).toBe(false)
      expect(res.filteredOptions.map((o) => o.id)).toEqual(['allow-once', 'reject-once'])
      expect(res.explanation).toContain('【红线拦截 · 仅限单次确认】')
    },
  )

  it('immediately auto-denies L3 redlines in headless mode and records audit', async () => {
    const dir = await makeTempDir()
    const audit = new ApprovalAuditLog({ dirPath: dir })
    const engine = new ApprovalEngine({ audit })
    const facts = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc1',
      rawToolName: 'bash',
      effectKind: 'execute',
      cwd: dir,
      commands: ['git push --force origin main'],
    })

    const res = await engine.evaluate({
      requestId: 'r-headless',
      hostId: 'local',
      interactive: false,
      headless: true,
      facts,
      options: STANDARD_OPTIONS,
      ceiling: { mode: 'default', scopeActive: false, withinScope: true },
      safeTemp: { cwd: dir },
    })
    expect(res.kind).toBe('auto_deny')
    if (res.kind !== 'auto_deny') return
    expect(res.optionId).toBe('reject-once')
    const events = await audit.readRecent(10)
    expect(events[0]?.stage).toBe('auto_denied')
  })

  it('degrades L1 silent auto-approval to manual card when audit writer fails', async () => {
    const dir = await makeTempDir()
    const failingWriter: AuditWriter = {
      async appendLine() {
        throw new Error('EACCES: permission denied')
      },
      async sizeOf() {
        return 0
      },
      async rotate() {},
      async readTail() {
        return ''
      },
    }
    const audit = new ApprovalAuditLog({ dirPath: dir, writer: failingWriter })
    const engine = new ApprovalEngine({ audit })
    const facts = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc1',
      rawToolName: 'read',
      effectKind: 'read',
      cwd: dir,
      readPaths: [path.join(dir, 'README.md')],
    })

    const res = await engine.evaluate({
      requestId: 'r-audit-fail',
      hostId: 'local',
      interactive: false,
      headless: false,
      facts,
      options: STANDARD_OPTIONS,
      ceiling: { mode: 'default', scopeActive: false, withinScope: true },
      safeTemp: { cwd: dir },
    })
    expect(audit.isHealthy()).toBe(false)
    expect(res.kind).toBe('ask_user')
    if (res.kind !== 'ask_user') return
    expect(res.explanation).toContain('审计日志写入异常')
  })

  it.each([true, false])(
    'restricts active fallback only for injection risk (%s)',
    async (injected) => {
      const cwd = await makeTempDir()
      const coordinator = new DecisionCoordinator(
        () => ({ byId: {}, version: 1 }),
        async () => ({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  decision: 'ask',
                  confidence: 0.9,
                  injection_risk: injected ? 1 : 0,
                  reason: 'test',
                }),
              },
            },
          ],
        }),
      )
      const engine = new ApprovalEngine({
        coordinator,
        audit: new ApprovalAuditLog({ dirPath: cwd }),
        settings: {
          shadowStartedAt: Date.now() - 2 * 86400000,
          smart: {
            ...DEFAULT_SMART,
            shadowMode: false,
            tier1: { ...DEFAULT_SMART.tier1, enabled: true, protocol: 'openai_chat' },
          },
        },
      })
      const facts = await buildApprovalFacts({
        harness: 'pi',
        agentId: 'pi',
        sessionId: 's',
        origin: 'bot_work',
        toolCallId: 'call',
        rawToolName: 'bash',
        effectKind: 'execute',
        cwd,
        commands: ['npm publish'],
      })
      const result = await engine.evaluate({
        requestId: 'r',
        hostId: 'local',
        interactive: false,
        headless: false,
        facts,
        options: STANDARD_OPTIONS,
        ceiling: { mode: 'default', scopeActive: false, withinScope: true },
        safeTemp: { cwd },
      })
      expect(result).toMatchObject({
        kind: 'ask_user',
        manualOnce: injected,
        allowedActors: injected ? ['user'] : expect.arrayContaining(['relay', 'bot']),
        allowSessionOption: !injected,
        allowBatchAutoResolve: !injected,
      })
    },
  )
  it('defers shadow scoring until the manual card is published and correlates its audit', async () => {
    const dir = await makeTempDir()
    const audit = new ApprovalAuditLog({ dirPath: dir })
    let posts = 0
    const coordinator = new DecisionCoordinator(
      () => ({ byId: {}, version: 1 }),
      async () => {
        posts++
        return {
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  decision: 'allow',
                  confidence: 0.95,
                  injection_risk: 0.01,
                  reason: 'test',
                }),
              },
            },
          ],
        }
      },
    )
    const engine = new ApprovalEngine({
      audit,
      coordinator,
      settings: {
        smart: {
          ...DEFAULT_SMART,
          tier1: { ...DEFAULT_SMART.tier1, enabled: true, protocol: 'openai_chat' },
        },
      },
    })
    const facts = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc1',
      rawToolName: 'bash',
      effectKind: 'execute',
      cwd: dir,
      commands: ['npm publish'],
    })

    const res = await engine.evaluate({
      requestId: 'r-shadow',
      hostId: 'local',
      interactive: false,
      headless: false,
      facts,
      options: STANDARD_OPTIONS,
      ceiling: { mode: 'default', scopeActive: false, withinScope: true },
      safeTemp: { cwd: dir },
    })
    expect(res.kind).toBe('ask_user')
    expect(posts).toBe(0)
    if (res.kind !== 'ask_user') throw Error('Expected manual approval')
    expect(await res.shadow?.()).toMatchObject({ verdict: 'allow', tier: 'tier1' })
    const events = await audit.readRecent(10)
    expect(events.some((e) => e.stage === 'shadow_scored' && e.requestId === 'r-shadow')).toBe(true)
  })
})
