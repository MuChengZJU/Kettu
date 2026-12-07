import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KETTU_ALLOW_SESSION_OPTION_ID } from '@shared/permission-modes'
import type { PermissionOption } from '@shared/thread'
import { SESSION_ALLOW_OPTION_ID } from '../acp/agy-auto-policy'
import { ApprovalAuditLog, type AuditWriter } from './audit'
import { ApprovalEngine, type DecisionProvider } from './engine'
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

  it('seals L3 redlines with manualOnce and strips all persistent allow options', async () => {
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
      commands: ['rm -rf /srv/data'],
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
    expect(res.manualOnce).toBe(true)
    expect(res.risk).toBe('destructive')
    expect(res.allowSessionOption).toBe(false)
    expect(res.filteredOptions.map((o) => o.id)).toEqual(['allow-once', 'reject-once'])
    expect(res.explanation).toContain('【红线拦截 · 仅限单次确认】')
  })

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

  it('runs shadow DecisionProvider without auto-allowing and records shadow_evaluated', async () => {
    const dir = await makeTempDir()
    const audit = new ApprovalAuditLog({ dirPath: dir })
    const provider: DecisionProvider = {
      mode: 'shadow',
      async decide() {
        return { kind: 'allow', tier: 'jev_fast', confidence: 0.95, reason: 'looks fine' }
      },
    }
    const engine = new ApprovalEngine({ audit, decisionProvider: provider })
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
    const events = await audit.readRecent(10)
    expect(events.some((e) => e.stage === 'shadow_evaluated')).toBe(true)
  })
})
