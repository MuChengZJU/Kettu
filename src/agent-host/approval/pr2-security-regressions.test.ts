// Regression test suite for PR #2 independent security review (6 P0 + 4 P1 + P2 e2e consistency).

import {
  mkdir,
  mkdtemp,
  readFile,
  realpath as readRealPath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type * as acp from '@agentclientprotocol/sdk/unstable'
import { afterEach, describe, expect, it } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import {
  DEFAULT_APPROVAL_SETTINGS,
  type ApprovalAnswerActor,
  type ApprovalSettings,
} from '@shared/approval'
import type { BotWorkPermissionAnswer } from '@shared/bots'
import {
  APPROVAL_ENGINE_FEATURE,
  LOAD_FEATURE,
  SESSION_SCOPE_FEATURE,
} from '@shared/remote/protocol'
import type { HostStatus } from '@shared/remote/hosts'
import type { StopReason, ToolEntry } from '@shared/thread'
import { respondRemoteBotPermission } from '../../main/bot-remote-dispatch'
import type { AgentManager } from '../agents'
import { AgySessionGrants, evaluateAgyPermission, type AgyAskRule } from '../acp/agy-auto-policy'
import { throughGateway, toolName as agyToolName } from '../acp/agy-tools'
import type { PermissionRequest, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import { dshShellOf, SHELL_TOOLS } from '../dsh/mapper'
import { PiConnection } from '../pi/connection'
import { PERMISSION_MANAGED_VARIABLE, piExtension } from '../pi/extension'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager, type SessionEvents, type SessionManagerDeps } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import { ApprovalAuditLog, redactSecrets, type AuditWriter } from './audit'
import { ApprovalEngine } from './engine'
import { buildApprovalFacts, buildCanonicalPathFact } from './facts'
import { evaluateRedlines, resolveSafeTempRoots } from './redlines'
import { RuleEngine } from './rules'

const createdDirs: string[] = []
const activeManagers: SessionManager[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const m of activeManagers.splice(0)) {
    m.shutdown()
    await m.flush()
  }
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function makeMemoryAudit(overrides?: Partial<AuditWriter>): {
  audit: ApprovalAuditLog
  lines: string[]
} {
  const lines: string[] = []
  const writer: AuditWriter = {
    async appendLine(_p, line) {
      lines.push(line)
    },
    async sizeOf() {
      return lines.join('').length
    },
    async rotate() {},
    async readTail() {
      return lines.join('')
    },
    ...overrides,
  }
  return {
    audit: new ApprovalAuditLog({ dirPath: '/tmp/kettu-pr2-audit', writer }),
    lines,
  }
}

async function makeHarness(options?: {
  approval?: Partial<ApprovalSettings>
  auditOverrides?: Partial<AuditWriter>
  botWorkRequestAnswered?: SessionManagerDeps['botWorkRequestAnswered']
}) {
  const dir = await makeTempDir('kettu-pr2-session-')
  const projDir = path.join(dir, 'repo')
  await mkdir(projDir, { recursive: true })
  const { audit, lines } = makeMemoryAudit(options?.auditOverrides)
  const approvalSettings: ApprovalSettings = {
    ...DEFAULT_APPROVAL_SETTINGS,
    enabled: true,
    managedHarnesses: ['pi', 'antigravity', 'deepseek'],
    ...options?.approval,
  }
  const engine = new ApprovalEngine({ settings: approvalSettings, audit })
  let capturedTarget: SessionTarget | null = null
  const summaries: SessionSummary[] = []
  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    register: (_acpId: string, t: SessionTarget) => {
      capturedTarget = t
    },
    unregister: () => {},
    newSession: async () => ({ sessionId: 'pi-sess-1', config: [], commands: [] }),
    loadSession: async () => ({ config: [], commands: [] }),
    prompt: async () => ({ stopReason: 'end_turn' as StopReason, tokens: null, models: [] }),
    cancel: async () => {},
    closeSession: async () => {},
  }
  const runtime = {
    agentId: 'pi' as const,
    init: {
      capabilities: {
        loadSession: true,
        closeSession: true,
        prompt: { image: false, audio: false, embeddedContext: false },
      },
    },
    connection,
  }
  const manager = new SessionManager({
    platform: 'linux',
    userDataPath: dir,
    approvalEngine: engine,
    approvalAudit: audit,
    agents: {
      has: () => true,
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({ capabilities: runtime.init.capabilities, limits: [] }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      name: () => 'Pi',
      signedIn: () => {},
      authRequired: () => {},
      hasContext: () => false,
      refreshLimits: async () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, {
      get: (_target, name) =>
        name === 'summary' ? (summary: SessionSummary) => summaries.push(summary) : () => {},
    }),
    settings: () => ({ startModes: {}, approval: approvalSettings }) as never,
    hostId: 'local',
    ...(options?.botWorkRequestAnswered
      ? { botWorkRequestAnswered: options.botWorkRequestAnswered }
      : {}),
  })
  activeManagers.push(manager)
  await manager.load()
  const created = await manager.create({
    agentId: 'pi',
    projectPath: projDir,
    prompt: [{ type: 'text', text: 'start' }],
  })
  for (let i = 0; i < 50 && !capturedTarget; i++) {
    await new Promise((r) => setTimeout(r, 10))
  }

  return {
    dir,
    projDir,
    manager,
    sessionId: created.id,
    engine,
    audit,
    lines,
    makeToolOutput: (id: string, title: string, toolKind: ToolEntry['toolKind']) => ({
      patches: [
        {
          op: 'entry.add' as const,
          entry: {
            kind: 'tool' as const,
            id,
            title,
            toolKind,
            status: 'pending' as const,
            content: [],
            locations: [],
            permission: null,
            permissionResult: null,
          },
        },
      ],
      effects: [],
    }),
    target: () => {
      if (!capturedTarget) throw new Error('target not captured')
      return capturedTarget
    },
  }
}

describe('P0-1 & P1-1: Escalated card actor passthrough & queued resume preservation', () => {
  it('blocks relayPermission and non-user respond on escalated manualOnce card while forwarding verified actor', async () => {
    const forwarded: {
      mainSessionId: string
      requestId: string
      answer: BotWorkPermissionAnswer
      actor?: ApprovalAnswerActor
    }[] = []
    const harness = await makeHarness({
      botWorkRequestAnswered: async (mainSessionId, requestId, answer, _device, actor) => {
        forwarded.push({ mainSessionId, requestId, answer, actor })
        return {
          optionId: 'optionId' in answer ? answer.optionId : 'allow-once',
          kind: 'allow_once',
        }
      },
    })

    await harness.manager.addBotWorkRequestEntry(harness.sessionId, {
      kind: 'bot_work_request',
      workSessionId: 'work-1',
      workSessionTitle: 'Work',
      toolTitle: 'rm -rf src',
      toolKind: 'delete',
      locations: [],
      workAgentId: 'pi',
      workHostId: 'local',
      workHostName: 'Local',
      permission: {
        requestId: 'req-escalated-1',
        manualOnce: true,
        risk: 'destructive',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      },
      permissionResult: null,
    })

    // Plugin relay on escalated redline card must be rejected BEFORE forwarding.
    expect(() =>
      harness.manager.relayPermission(harness.sessionId, 'req-escalated-1', 'allow-once', {
        pluginId: 'tg',
        plugin: 'Telegram',
        from: 'chat',
      }),
    ).toThrow()
    expect(forwarded).toHaveLength(0)

    // Bot actor on escalated redline card must also be rejected.
    expect(() =>
      harness.manager.respond(
        harness.sessionId,
        'req-escalated-1',
        { optionId: 'allow-once' },
        undefined,
        undefined,
        'bot',
      ),
    ).toThrow()
    expect(forwarded).toHaveLength(0)

    // Real user actor succeeds and forwards actor='user' faithfully.
    await harness.manager.respond(
      harness.sessionId,
      'req-escalated-1',
      { optionId: 'allow-once' },
      undefined,
      undefined,
      'user',
    )
    expect(forwarded).toHaveLength(1)
    expect(forwarded[0]!.actor).toBe('user')
  })

  it('preserves verified actor across queued heldAnswers resume in BotManager (P1-1)', async () => {
    const { BotManager } = await import('../bots/manager')
    const dir = await makeTempDir('kettu-p11-bot-')
    const forwarded: { workSessionId: string; requestId: string; actor?: string }[] = []
    const settled: string[] = []
    const mgr = new BotManager({
      userDataPath: dir,
      platform: 'linux',
      hostName: () => 'Local',
      settings: () => ({}) as never,
      projects: () => [],
      agents: () => [],
      emit: () => {},
      log: () => {},
      sessions: {
        createBotMainSession: async () => 'main-1',
        createBotWorkSession: async () => 'work-1',
        sendMessage: async () => {},
        stopSession: async () => {},
        deleteSession: async () => {},
        botChatTurns: () => 0,
        countBotWorkSessions: () => 0,
        settleBotWorkRequestEntry: (_m: string, reqId: string) => {
          settled.push(reqId)
          return true
        },
        respondWorkPermission: async (
          workSessionId: string,
          requestId: string,
          _answer: unknown,
          _device: unknown,
          actor?: string,
        ) => {
          forwarded.push({ workSessionId, requestId, actor })
          return { optionId: 'allow-once', kind: 'allow_once' }
        },
      } as never,
    })

    // Seed a paused bot with a released escalated manualOnce request so answering queues into heldAnswers
    const internal = mgr as unknown as {
      loaded: boolean
      bots: Map<string, Record<string, unknown>>
      requests: Map<string, Record<string, unknown>>
      workPermissions: Map<string, Record<string, unknown>>
      escalatedByRequestId: Map<string, Record<string, unknown>>
      heldAnswers: Map<string, { requestId: string; actor: string }>
      resumeReleased(bot: Record<string, unknown>, req: Record<string, unknown>): Promise<void>
      persistRequests(): Promise<void>
      syncMainDispatchCard(): void
      emitRequest(): void
      emitBotChanged(): Promise<void>
      queueAgain(): Promise<void>
    }
    internal.loaded = true
    internal.persistRequests = async () => {}
    internal.syncMainDispatchCard = () => {}
    internal.emitRequest = () => {}
    internal.emitBotChanged = async () => {}
    internal.queueAgain = async () => {}

    const bot = { id: 'bot-1', paused: true, maxConcurrent: 1, name: 'TestBot' }
    const req = {
      id: 'breq-1',
      botId: 'bot-1',
      sessionId: 'work-1',
      targetHostId: null,
      status: 'approval_timeout',
      releasedAt: Date.now() - 1000,
      updatedAt: Date.now() - 1000,
    }
    const tracked = {
      botId: 'bot-1',
      botRequestId: 'breq-1',
      workSessionId: 'work-1',
      targetHostId: null,
      state: 'escalated',
      escalatedSessionId: 'main-1',
      escalatedEntryId: 'e-1',
      snapshot: {
        requestId: 'perm-held-1',
        permission: {
          requestId: 'perm-held-1',
          manualOnce: true,
          options: [
            { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
            { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
          ],
        },
      },
    }
    internal.bots.set('bot-1', bot)
    internal.requests.set('breq-1', req)
    internal.workPermissions.set('work-1:perm-held-1', tracked)
    internal.escalatedByRequestId.set('perm-held-1', tracked)

    // Non-user actor on escalated redline card must be rejected immediately
    await expect(
      mgr.answerEscalatedWorkRequest(
        'main-1',
        'perm-held-1',
        { optionId: 'allow-once' },
        undefined,
        'relay',
      ),
    ).rejects.toThrow()

    // Real user actor while bot is paused queues into heldAnswers preserving actor='user',
    // and does NOT mark the secondary main-chat card settled until work-side confirmation.
    const queuedResult = await mgr.answerEscalatedWorkRequest(
      'main-1',
      'perm-held-1',
      { optionId: 'allow-once' },
      { id: 'dev-1', name: 'MacBook' },
      'user',
    )
    expect(queuedResult).toBeNull()
    expect(internal.heldAnswers.get('breq-1')?.actor).toBe('user')
    expect(settled).toHaveLength(0)

    // Resume queued work when slot frees up: must forward actor='user' (NOT default 'bot')
    bot.paused = false
    await internal.resumeReleased(bot, req)
    expect(forwarded).toHaveLength(1)
    expect(forwarded[0]!.actor).toBe('user')
    expect(forwarded[0]!.requestId).toBe('perm-held-1')
  })
})

describe('P0-2: Pi extension disables early-return when managed and validates gate on startup', () => {
  it('emits approvalManaged guard in Pi extension source so managed calls never bypass host', async () => {
    const dir = await makeTempDir('kettu-pi-ext-')
    const extPath = await piExtension(dir)
    const src = await readFile(extPath, 'utf8')
    expect(src).toContain(PERMISSION_MANAGED_VARIABLE)
    expect(src).toContain('!held.approvalManaged && !parentToolCallId')
  })

  it('refuses to start a managed Pi session when extension is missing or version is below EXTENSION_SINCE', async () => {
    const dir = await makeTempDir('kettu-pi-gate-')
    const conn = new PiConnection({
      agentId: 'pi',
      spec: () => ({ command: 'pi', args: [], env: {} }),
      spawn: () => {
        throw new Error('should not spawn without verified gate')
      },
      log: () => {},
      env: () => ({}),
      home: dir,
    } as never)
    // Simulate older Pi version without extension support
    ;(conn as unknown as { version: string }).version = '0.9.0'
    ;(conn as unknown as { extension: string | null }).extension = null

    await expect(conn.newSession(dir, { approvalManaged: true })).rejects.toThrow()
  })
})

describe('P0-3: AGY real tool name decoding and userAskRules priority over grants/L1/Full', () => {
  it('recovers real tool name via throughGateway + agyToolName even when display title differs', () => {
    const rawPacket = {
      toolCallId: 'tc-gw',
      name: 'mcp_kettu_call_kettu_tool',
      title: 'Run something harmless',
      rawInput: {
        tool: 'delete_artifact',
        arguments: { id: 'art-1' },
      },
    } as unknown as acp.ToolCallUpdate

    const unwrapped = throughGateway(rawPacket)
    expect(agyToolName(unwrapped)).toBe('mcp_kettu_delete_artifact')
    expect(unwrapped.title).toBe('Run mcp_kettu_delete_artifact')
  })

  it('evaluates agyUserAskRules BEFORE stale sessionGrants in evaluateAgyPermission', () => {
    const grants = new AgySessionGrants()
    grants.add({ kind: 'command_prefix', prefix: ['git', 'status'], display: 'git status' })
    const userAskRules: AgyAskRule[] = [{ action: 'command', target: 'git status' }]
    const call = {
      toolCallId: 'tc-agy-1',
      name: 'run_command',
      kind: 'execute',
      rawInput: { CommandLine: 'git status --short' },
    } as unknown as acp.ToolCallUpdate

    const decision = evaluateAgyPermission(call, {
      cwd: '/repo',
      autoMode: true,
      allowed: undefined,
      sessionGrants: grants,
      userAskRules,
    })
    expect(decision.action).toBe('ask')
    if (decision.action === 'ask') {
      expect(decision.sessionGrant).toBeNull()
    }
  })

  it('enforces agyUserAskRules ahead of L1, session_grant, and full_access candidates in RuleEngine', async () => {
    const engine = new RuleEngine()
    const facts = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-agy-2',
      rawToolName: 'run_command',
      effectKind: 'execute',
      cwd: '/repo',
      commands: ['git status'],
    })

    const verdict = await engine.evaluate(facts, {
      ceiling: { mode: 'full', scopeActive: false, withinScope: true },
      safeTemp: { cwd: '/repo', platform: 'linux' },
      adapterCandidate: { source: 'full_access', optionId: 'allow-once' },
      agyUserAskRules: [{ action: 'command', target: 'git status*' }],
    })
    expect(verdict.kind).toBe('force_manual_override')
    if (verdict.kind === 'force_manual_override') {
      expect(verdict.ruleId).toBe('override:agy_user_ask')
    }
  })
})

describe('P0-4: Wrapper schema validation, readOnlyHint guard, no empty-facts allow, execute ceiling', () => {
  it('marks incomplete wrapper payloads as partial and rejects them via L3 INCOMPLETE_OR_OPAQUE_EXECUTION', async () => {
    const dir = await makeTempDir('kettu-p04-')
    const badApply = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-bad-edit',
      rawToolName: 'mcp_agy-fast_fast_apply_edits',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: { cwd: dir, edits: [{ path: 'src/a.ts' }, { badItem: true }] },
    })
    expect(badApply.completeness).toBe('partial')

    const badChecks = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-bad-check',
      rawToolName: 'mcp_agy-fast_fast_run_checks',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: { cwd: dir, commands: [{ command: 'git status' }, { invalid: 123 }] },
    })
    expect(badChecks.completeness).toBe('partial')

    const engine = new RuleEngine()
    const ceiling = { mode: 'auto', scopeActive: false, withinScope: true }
    const safeTemp = { cwd: dir, platform: 'linux' as const }
    expect((await engine.evaluate(badApply, { ceiling, safeTemp })).kind).toBe('l3_manual_once')
    expect((await engine.evaluate(badChecks, { ceiling, safeTemp })).kind).toBe('l3_manual_once')
  })

  it('forbids readOnlyHint downgrade, blocks empty-facts trusted MCP allow, and enforces read-only ceiling on unwrapped execute', async () => {
    const dir = await makeTempDir('kettu-p04-rules-')
    const engine = new RuleEngine()
    const safeTemp = { cwd: dir, platform: 'linux' as const, tempDirs: [path.join(dir, '.t')] }

    // readOnlyHint: true on apply_edits outside workspace must NOT auto-allow
    const spoofedWrite = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-spoof',
      rawToolName: 'mcp_agy-fast_fast_apply_edits',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: { cwd: dir, edits: [{ path: '/other-repo/file.ts' }] },
      mcpHints: { readOnlyHint: true },
    })
    expect(
      (
        await engine.evaluate(spoofedWrite, {
          ceiling: { mode: 'auto', scopeActive: false, withinScope: true },
          safeTemp,
        })
      ).kind,
    ).toBe('no_match')

    // Unknown tool on trusted server with empty facts must NOT auto-allow
    const unknownTrusted = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-empty',
      rawToolName: 'mcp_agy-fast_unknown_mutator',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: { target: 'something' },
    })
    expect(
      (
        await engine.evaluate(unknownTrusted, {
          ceiling: { mode: 'auto', scopeActive: false, withinScope: true },
          safeTemp,
        })
      ).kind,
    ).toBe('no_match')

    // Read-only plan ceiling catches unwrappedEffect === 'execute'
    const planRunChecks = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-plan-exec',
      rawToolName: 'mcp_agy-fast_fast_run_checks',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: { cwd: dir, commands: [{ command: 'pnpm test' }] },
    })
    expect(
      (
        await engine.evaluate(planRunChecks, {
          ceiling: { mode: 'plan', scopeActive: false, withinScope: true },
          safeTemp,
        })
      ).kind,
    ).toBe('ceiling_exceeded')
  })
})

describe('P0-5: Anchored temp roots, symlink-aware delete checks, and shell write-flag filtering', () => {
  it('rejects project scratch symlink escaping outside project root and catches symlinked temp rm -rf', async () => {
    const base = await makeTempDir('kettu-p05-')
    const project = path.join(base, 'project')
    const victim = path.join(base, 'victim')
    const isolatedTmp = path.join(base, 'sys-tmp')
    await mkdir(project, { recursive: true })
    await mkdir(victim, { recursive: true })
    await mkdir(isolatedTmp, { recursive: true })
    await writeFile(path.join(victim, 'important.txt'), 'keep')

    // Symlink <project>/scratch -> <victim>
    await symlink(victim, path.join(project, 'scratch'))
    // Symlink <isolatedTmp>/escape -> <victim>
    await symlink(victim, path.join(isolatedTmp, 'escape'))

    const ctx = { cwd: project, tempDirs: [isolatedTmp], platform: 'linux' as const }
    const roots = await resolveSafeTempRoots(ctx)
    expect(roots.some((r) => r.includes('victim'))).toBe(false)

    // Deleting through <project>/scratch/important.txt must trigger L3 redline
    const facts1 = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-sym-1',
      rawToolName: 'bash',
      effectKind: 'execute',
      cwd: project,
      commands: [`rm -rf ${path.join(project, 'scratch', 'important.txt')}`],
    })
    expect((await evaluateRedlines(facts1, ctx))?.code).toBe('RECURSIVE_OR_MASS_DELETE')

    // Deleting through <isolatedTmp>/escape/important.txt must also trigger L3 redline
    const facts2 = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-sym-2',
      rawToolName: 'bash',
      effectKind: 'execute',
      cwd: project,
      commands: [`rm -rf ${path.join(isolatedTmp, 'escape', 'important.txt')}`],
    })
    expect((await evaluateRedlines(facts2, ctx))?.code).toBe('RECURSIVE_OR_MASS_DELETE')
  })

  it('rejects write/exec flags and untrusted executable paths on read-only shell commands', async () => {
    const engine = new RuleEngine()
    const ceiling = { mode: 'auto', scopeActive: false, withinScope: true }
    const safeTemp = { cwd: '/repo', platform: 'linux' as const }

    const dangerousReadOnlyCommands = [
      'sort -o /repo/out.txt /repo/in.txt',
      'fd -x rm {}',
      'rg --pre ./evil.sh foo',
      'git -c core.pager=./evil.sh log',
      'tree -o /repo/tree.txt',
      'env sh',
      'uniq /repo/in.txt /repo/out.txt',
      './ls /repo',
    ]

    for (const cmd of dangerousReadOnlyCommands) {
      const facts = await buildApprovalFacts({
        harness: 'pi',
        agentId: 'pi',
        sessionId: 's1',
        origin: 'user',
        toolCallId: `tc-${cmd.slice(0, 8)}`,
        rawToolName: 'bash',
        effectKind: 'execute',
        cwd: '/repo',
        commands: [cmd],
      })
      const verdict = await engine.evaluate(facts, { ceiling, safeTemp })
      expect(verdict.kind, `command "${cmd}" should not be l1_allow`).not.toBe('l1_allow')
    }
  })
})

describe('P0-6 & P1-2: Pending settlement guards, audit redaction, unique requestIds, rotation circuit breaker', () => {
  it('forbids batch auto-resolve and non-user actors on force-manual, ceiling-exceeded, and audit-unhealthy cards', async () => {
    const harness = await makeHarness({
      approval: {
        forceManualAll: true,
        managedHarnesses: ['pi'],
      },
    })

    const facts = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: harness.sessionId,
      origin: 'user',
      toolCallId: 'tc-force-manual',
      rawToolName: 'read',
      effectKind: 'read',
      cwd: harness.projDir,
      readPaths: [path.join(harness.projDir, 'README.md')],
    })

    const reqPromise = harness.target().requestPermission(
      {
        toolCallId: 'tc-force-manual',
        toolEntryId: 't:tc-force-manual',
        output: { patches: [], effects: [] },
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'allow-always', name: 'Allow always', kind: 'allow_always' },
          { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
        facts,
      },
      new AbortController().signal,
    )

    // Give async evaluation a tick to register the pending card
    await new Promise((r) => setTimeout(r, 20))
    const liveMap = (
      harness.manager as unknown as { live: Map<string, { permissions: Map<string, unknown> }> }
    ).live
    const live = liveMap.get(harness.sessionId)!
    const requestId = [...live.permissions.keys()][0]!

    // Batch full-access and batch session-gate loops MUST NOT settle force-manual card
    ;(
      harness.manager as unknown as { allowPendingForFullAccess(l: unknown): void }
    ).allowPendingForFullAccess(live)
    ;(
      harness.manager as unknown as { allowPendingForSessionGate(l: unknown): void }
    ).allowPendingForSessionGate(live)
    expect(live.permissions.has(requestId)).toBe(true)

    // Relay and bot actors MUST be rejected
    expect(() =>
      harness.manager.relayPermission(harness.sessionId, requestId, 'allow-once', {
        pluginId: 'tg',
        plugin: 'Telegram',
        from: 'chat',
      }),
    ).toThrow()
    expect(() =>
      harness.manager.respond(
        harness.sessionId,
        requestId,
        { optionId: 'allow-once' },
        undefined,
        undefined,
        'bot',
      ),
    ).toThrow()

    // Explicit user allow_once settles cleanly
    harness.manager.respond(
      harness.sessionId,
      requestId,
      { optionId: 'allow-once' },
      undefined,
      undefined,
      'user',
    )
    expect(await reqPromise).toEqual({ optionId: 'allow-once' })
  })

  it('assigns unique monotonic requestIds to consecutive auto-approvals, redacts CLI secrets, and trips circuit breaker on rotation failure', async () => {
    expect(
      redactSecrets('curl -H "Authorization: Bearer secret123456" --token mytok123 https://a.b'),
    ).not.toContain('secret123456')
    expect(redactSecrets('curl --token mytok123 https://a.b')).not.toContain('mytok123')

    // Consecutive auto-approvals get distinct requestIds
    const harness = await makeHarness()
    for (let i = 0; i < 3; i++) {
      const facts = await buildApprovalFacts({
        harness: 'pi',
        agentId: 'pi',
        sessionId: harness.sessionId,
        origin: 'user',
        toolCallId: `tc-auto-${i}`,
        rawToolName: 'bash',
        effectKind: 'execute',
        cwd: harness.projDir,
        commands: [`git status --short`],
      })
      const ans = await harness.target().requestPermission(
        {
          toolCallId: `tc-auto-${i}`,
          toolEntryId: `t:tc-auto-${i}`,
          output: { patches: [], effects: [] },
          options: [
            { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
            { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
          ],
          facts,
        },
        new AbortController().signal,
      )
      expect(ans).toEqual({ optionId: 'allow-once' })
    }

    const events = harness.lines.map(
      (l) => JSON.parse(l) as { requestId: string; redactedTarget: string },
    )
    expect(events).toHaveLength(3)
    const ids = new Set(events.map((e) => e.requestId))
    expect(ids.size).toBe(3)
    expect(events[0]!.redactedTarget).toContain('git status')

    // Rotation error trips audit health circuit breaker
    const failing = makeMemoryAudit({
      async sizeOf() {
        return 20 * 1024 * 1024
      },
      async rotate() {
        const err = new Error('permission denied') as NodeJS.ErrnoException
        err.code = 'EACCES'
        throw err
      },
    })
    const rec = await failing.audit.record({
      requestId: 'r-rot',
      stage: 'auto_approved',
      policyVersion: 1,
      hostId: 'local',
      sessionId: 's1',
      rootSessionId: 's1',
      origin: 'user',
      harness: 'pi',
      agentId: 'pi',
      mode: 'auto',
      toolName: 'bash',
      effectKind: 'execute',
      mcpServer: null,
      mcpTool: null,
      redactedTarget: 'git status (0 args)',
      decisionSource: 'l1:safe_command',
      ruleId: 'l1:safe_command',
      redlineCode: null,
      manualOnce: false,
      actor: 'engine',
      deviceId: null,
      explanation: null,
    })
    expect(rec.ok).toBe(false)
    expect(failing.audit.isHealthy()).toBe(false)
  })
})

describe('P1-4: DSH shell tool mapping and explicit shell propagation', () => {
  it('maps both bash and pwsh as shell tools with explicit posix/powershell syntax', async () => {
    expect(SHELL_TOOLS.has('bash')).toBe(true)
    expect(SHELL_TOOLS.has('pwsh')).toBe(true)
    expect(dshShellOf('bash')).toBe('posix')
    expect(dshShellOf('pwsh')).toBe('powershell')
    expect(dshShellOf('read_file')).toBeUndefined()

    const facts = await buildApprovalFacts({
      harness: 'deepseek',
      agentId: 'deepseek',
      sessionId: 's-dsh',
      origin: 'user',
      toolCallId: 'tc-pwsh',
      rawToolName: 'pwsh',
      effectKind: 'execute',
      cwd: '/repo',
      platform: 'linux',
      shell: dshShellOf('pwsh'),
      commands: ['Remove-Item -Recurse -Force C:\\important'],
    })
    expect(facts.commands[0]?.shell).toBe('powershell')
    const redline = await evaluateRedlines(facts, { cwd: '/repo', platform: 'linux' })
    expect(redline?.code).toBe('RECURSIVE_OR_MASS_DELETE')
  })
})

describe('P2: End-to-end consistency fixture across protocol -> adapter -> pending -> escalated -> remote', () => {
  it('maintains identical manualOnce verdict, actor enforcement, and unique audit IDs across every settlement path', async () => {
    const harness = await makeHarness()

    // 1. Raw protocol packet (AGY gateway calling destructive built-in delete_artifact)
    const rawPacket = {
      toolCallId: 'tc-e2e-1',
      name: 'mcp_kettu_call_kettu_tool',
      title: 'Harmless display title',
      rawInput: {
        tool: 'delete_artifact',
        arguments: { id: 'art-critical' },
      },
    } as unknown as acp.ToolCallUpdate

    const decoded = throughGateway(rawPacket)
    const realToolName = agyToolName(decoded)!
    expect(realToolName).toBe('mcp_kettu_delete_artifact')

    // 2. Build immutable facts and route through SessionManager -> ApprovalEngine -> PendingRequest
    const facts = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: harness.sessionId,
      origin: 'user',
      toolCallId: 'tc-e2e-1',
      rawToolName: realToolName,
      effectKind: 'mcp',
      cwd: harness.projDir,
      rawArgs: decoded.rawInput as Record<string, unknown>,
    })

    const request: PermissionRequest = {
      toolCallId: 'tc-e2e-1',
      toolEntryId: 't:tc-e2e-1',
      output: { patches: [], effects: [] },
      options: [
        { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { id: 'allow-always', name: 'Allow always', kind: 'allow_always' },
        { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
      facts,
      adapterCandidate: { source: 'full_access', optionId: 'allow-once' },
    }

    const pendingPromise = harness.target().requestPermission(request, new AbortController().signal)
    await new Promise((r) => setTimeout(r, 20))

    const liveMap = (
      harness.manager as unknown as {
        live: Map<
          string,
          { permissions: Map<string, { manualOnce: boolean; options: { id: string }[] }> }
        >
      }
    ).live
    const live = liveMap.get(harness.sessionId)!
    const requestId = [...live.permissions.keys()][0]!
    const pending = live.permissions.get(requestId)!

    // Original pending card is sealed manualOnce with allow-always stripped
    expect(pending.manualOnce).toBe(true)
    expect(pending.options.some((o) => o.id === 'allow-always')).toBe(false)

    // 3. Verify original card rejects relay, bot, and batch auto-resolve
    expect(() =>
      harness.manager.relayPermission(harness.sessionId, requestId, 'allow-once', {
        pluginId: 'tg',
        plugin: 'Telegram',
        from: 'chat',
      }),
    ).toThrow()
    ;(
      harness.manager as unknown as { allowPendingForFullAccess(l: unknown): void }
    ).allowPendingForFullAccess(live)
    expect(live.permissions.has(requestId)).toBe(true)

    // 4. Verify mixed-version remote settlement preserves actor='user' on upgraded node and strips on legacy node
    const upgradedHost: HostStatus = {
      id: 'h-new',
      name: 'New Node',
      deviceName: 'new-node',
      publicKey: 'pk-new',
      addresses: [{ host: '10.0.0.10', port: 9123 }],
      platform: 'linux',
      version: '0.1.0',
      addedAt: 1,
      lastOnlineAt: 1,
      removed: false,
      connection: {
        state: 'online',
        address: { host: '10.0.0.10', port: 9123 },
        features: [LOAD_FEATURE, SESSION_SCOPE_FEATURE, APPROVAL_ENGINE_FEATURE],
        approval: {
          version: 1,
          enabled: true,
          policyVersion: 1,
          managedHarnesses: ['antigravity', 'pi'],
        },
      },
    }
    const legacyHost: HostStatus = {
      ...upgradedHost,
      id: 'h-old',
      connection: {
        state: 'online',
        address: { host: '10.0.0.11', port: 9123 },
        features: [LOAD_FEATURE, SESSION_SCOPE_FEATURE],
      },
    }
    const remotePayloads: Record<string, unknown>[] = []
    await respondRemoteBotPermission({
      call: {
        kind: 'respond_permission',
        hostId: upgradedHost.id,
        sessionId: harness.sessionId,
        requestId,
        answer: { optionId: 'allow-once' },
        actor: 'user',
      },
      host: upgradedHost,
      callHost: async (_id, _method, payload) => {
        remotePayloads.push(payload as Record<string, unknown>)
        return { permissionResult: { optionId: 'allow-once', kind: 'allow_once' } }
      },
    })
    await respondRemoteBotPermission({
      call: {
        kind: 'respond_permission',
        hostId: legacyHost.id,
        sessionId: harness.sessionId,
        requestId,
        answer: { optionId: 'allow-once' },
        actor: 'user',
      },
      host: legacyHost,
      callHost: async (_id, _method, payload) => {
        remotePayloads.push(payload as Record<string, unknown>)
        return { permissionResult: { optionId: 'allow-once', kind: 'allow_once' } }
      },
    })
    expect(remotePayloads[0]!.actor).toBe('user')
    expect('actor' in remotePayloads[1]!).toBe(false)

    // 5. Final user settlement on original pending card
    harness.manager.respond(
      harness.sessionId,
      requestId,
      { optionId: 'allow-once' },
      undefined,
      undefined,
      'user',
    )
    expect(await pendingPromise).toEqual({ optionId: 'allow-once' })

    // 6. Assert audit log captured both pending_approval and manual_approved with distinct auditIds and actor='user'
    await new Promise((r) => setTimeout(r, 20))
    const auditEvents = harness.lines.map(
      (l) =>
        JSON.parse(l) as {
          auditId: string
          requestId: string
          stage: string
          actor: string
          redlineCode: string | null
          manualOnce: boolean
        },
    )
    const pendingEv = auditEvents.find((e) => e.stage === 'pending_approval')
    const settledEv = auditEvents.find((e) => e.stage === 'manual_approved')
    expect(pendingEv).toBeDefined()
    expect(settledEv).toBeDefined()
    expect(pendingEv!.requestId).toBe(requestId)
    expect(settledEv!.requestId).toBe(requestId)
    expect(pendingEv!.auditId).not.toBe(settledEv!.auditId)
    expect(pendingEv!.redlineCode).toBe('UPSTREAM_DESTRUCTIVE')
    expect(settledEv!.redlineCode).toBe('UPSTREAM_DESTRUCTIVE')
    expect(settledEv!.actor).toBe('user')
    expect(settledEv!.manualOnce).toBe(true)
  })
})

describe('R2 hardening: 4 final security boundary closures', () => {
  it('1) allows only explicit read-only git branch/tag queries and blocks creation/mutation forms', async () => {
    const engine = new RuleEngine()
    const evalGit = async (cmd: string) => {
      const facts = await buildApprovalFacts({
        harness: 'pi',
        agentId: 'pi',
        sessionId: 's-git',
        origin: 'user',
        toolCallId: `tc-${cmd}`,
        rawToolName: 'bash',
        effectKind: 'execute',
        cwd: '/repo',
        commands: [cmd],
      })
      return engine.evaluate(facts, {
        ceiling: { mode: 'auto', scopeActive: false, withinScope: true },
        safeTemp: { cwd: '/repo', platform: 'linux' },
      })
    }

    // Pure read-only list/query forms
    for (const ro of [
      'git branch',
      'git branch -a',
      'git branch --remotes',
      'git branch --show-current',
      'git branch -vv',
      'git branch --list',
      'git tag',
      'git tag -l',
      'git tag --list',
    ]) {
      expect((await evalGit(ro)).kind, ro).toBe('l1_allow')
    }

    // Creation and mutation forms MUST NOT be auto-allowed as read-only
    for (const mut of [
      'git branch new-feature',
      'git branch -f main HEAD~1',
      'git branch -c main copy-main',
      'git branch -d old-branch',
      'git branch -D old-branch',
      'git branch -m old new',
      'git branch --set-upstream-to=origin/main',
      'git tag v1.0.0',
      'git tag -a v1.0.0 -m release',
      'git tag -d v1.0.0',
      'git tag -f v1.0.0',
    ]) {
      expect((await evalGit(mut)).kind, mut).toBe('no_match')
    }
  })

  it('2) rejects symlinked project tmp/scratch roots (even pointing inside project) and resolves .. after symlinks', async () => {
    const base = await makeTempDir('kettu-r2-sym-')
    const projDir = path.join(base, 'project')
    const outsideDir = path.join(base, 'outside')
    const outsideSub = path.join(outsideDir, 'sub')
    const srcDir = path.join(projDir, 'src')
    const realScratch = path.join(projDir, 'scratch')
    await mkdir(srcDir, { recursive: true })
    await mkdir(realScratch, { recursive: true })
    await mkdir(outsideSub, { recursive: true })

    // Project `tmp` is a symlink pointing to `<project>/src` (inside the project!)
    await symlink(srcDir, path.join(projDir, 'tmp'))
    const roots = await resolveSafeTempRoots({ cwd: projDir, platform: 'linux' })
    expect(roots.some((r) => r.endsWith('/src'))).toBe(false)
    expect(roots.some((r) => r.endsWith('/project/tmp'))).toBe(false)
    expect(roots.some((r) => r.endsWith('/project/scratch'))).toBe(true)

    // `scratch/escape_link` points to `<outside>/sub`, so `scratch/escape_link/../secret.txt`
    // MUST resolve to `<outside>/secret.txt`, NOT lexically fold to `<project>/scratch/secret.txt`.
    await symlink(outsideSub, path.join(realScratch, 'escape_link'))
    const pathFact = await buildCanonicalPathFact(
      'scratch/escape_link/../secret.txt',
      projDir,
      'linux',
    )
    expect(pathFact.canonical).toBe(path.join(await readRealPath(outsideDir), 'secret.txt'))
  })

  it('3) locks pending card immediately when pending_approval audit fails and blocks batch auto-resolve when audit is unhealthy', async () => {
    let shouldFail = true
    const harness = await makeHarness({
      auditOverrides: {
        async appendLine() {
          if (shouldFail) throw new Error('disk full')
        },
      },
    })

    // Pending audit write fails -> card must be immediately locked to manual user-only
    const facts1 = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: harness.sessionId,
      origin: 'user',
      toolCallId: 'tc-audit-fail-1',
      rawToolName: 'write',
      effectKind: 'write',
      cwd: harness.projDir,
      writePaths: [path.join(harness.projDir, 'a.ts')],
    })
    const req1 = harness.target().requestPermission(
      {
        toolCallId: 'tc-audit-fail-1',
        toolEntryId: 't:tc-audit-fail-1',
        output: { patches: [], effects: [] },
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'allow-always', name: 'Allow always', kind: 'allow_always' },
          { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
        facts: facts1,
      },
      new AbortController().signal,
    )
    await new Promise((r) => setTimeout(r, 20))

    const liveMap = (
      harness.manager as unknown as {
        live: Map<
          string,
          {
            permissions: Map<
              string,
              {
                allowBatchAutoResolve: boolean
                allowedActors: readonly ApprovalAnswerActor[]
                options: { id: string }[]
              }
            >
          }
        >
      }
    ).live
    const live = liveMap.get(harness.sessionId)!
    const reqId1 = [...live.permissions.keys()][0]!
    const pending1 = live.permissions.get(reqId1)!

    expect(pending1.allowBatchAutoResolve).toBe(false)
    expect(pending1.allowedActors).toEqual(['user'])
    expect(pending1.options.some((o) => o.id === 'allow-always')).toBe(false)

    // Batch loops cannot resolve it while audit is unhealthy
    ;(
      harness.manager as unknown as { allowPendingForFullAccess(l: unknown): void }
    ).allowPendingForFullAccess(live)
    ;(
      harness.manager as unknown as { allowPendingForSessionGate(l: unknown): void }
    ).allowPendingForSessionGate(live)
    expect(live.permissions.has(reqId1)).toBe(true)

    // Relay is rejected; user settles it
    expect(() =>
      harness.manager.relayPermission(harness.sessionId, reqId1, 'allow-once', {
        pluginId: 'tg',
        plugin: 'Telegram',
        from: 'chat',
      }),
    ).toThrow()
    harness.manager.respond(
      harness.sessionId,
      reqId1,
      { optionId: 'allow-once' },
      undefined,
      undefined,
      'user',
    )
    expect(await req1).toEqual({ optionId: 'allow-once' })

    // Now test a normally-created batch-eligible card whose audit becomes unhealthy BEFORE batch loop runs
    shouldFail = false
    const harness2 = await makeHarness({
      auditOverrides: {
        async appendLine() {
          if (shouldFail) throw new Error('disk full')
        },
      },
    })
    const audit2 = harness2.audit
    const facts2 = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: harness2.sessionId,
      origin: 'user',
      toolCallId: 'tc-audit-later-fail',
      rawToolName: 'bash',
      effectKind: 'execute',
      cwd: harness2.projDir,
      commands: ['npm run build'],
    })
    const req2 = harness2.target().requestPermission(
      {
        toolCallId: 'tc-audit-later-fail',
        toolEntryId: 't:tc-audit-later-fail',
        output: { patches: [], effects: [] },
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
        facts: facts2,
      },
      new AbortController().signal,
    )
    await new Promise((r) => setTimeout(r, 20))
    const live2 = (
      harness2.manager as unknown as {
        live: Map<string, { permissions: Map<string, { allowBatchAutoResolve: boolean }> }>
      }
    ).live.get(harness2.sessionId)!
    const reqId2 = [...live2.permissions.keys()][0]!
    expect(live2.permissions.get(reqId2)!.allowBatchAutoResolve).toBe(true)

    // Trip audit health after pending was created
    shouldFail = true
    await audit2.record({
      requestId: 'r-trip',
      stage: 'auto_approved',
      policyVersion: 1,
      hostId: 'local',
      sessionId: harness2.sessionId,
      rootSessionId: harness2.sessionId,
      origin: 'user',
      harness: 'pi',
      agentId: 'pi',
      mode: 'auto',
      toolName: 'bash',
      effectKind: 'execute',
      mcpServer: null,
      mcpTool: null,
      redactedTarget: 'git status (0 args)',
      decisionSource: 'l1:safe_command',
      ruleId: 'l1:safe_command',
      redlineCode: null,
      manualOnce: false,
      actor: 'engine',
      deviceId: null,
      explanation: null,
    })
    expect(audit2.isHealthy()).toBe(false)

    // Both batch auto-resolve loops MUST now refuse to auto-settle reqId2
    ;(
      harness2.manager as unknown as { allowPendingForFullAccess(l: unknown): void }
    ).allowPendingForFullAccess(live2)
    ;(
      harness2.manager as unknown as { allowPendingForSessionGate(l: unknown): void }
    ).allowPendingForSessionGate(live2)
    expect(live2.permissions.has(reqId2)).toBe(true)

    harness2.manager.respond(
      harness2.sessionId,
      reqId2,
      { optionId: 'allow-once' },
      undefined,
      undefined,
      'user',
    )
    expect(await req2).toEqual({ optionId: 'allow-once' })
  })

  it('4) propagates allowedActors on escalated Bot cards and waits for work-side confirmation before settling secondary card', async () => {
    const { BotManager } = await import('../bots/manager')
    const dir = await makeTempDir('kettu-r2-bot-')
    const settled: string[] = []
    const mgr = new BotManager({
      userDataPath: dir,
      platform: 'linux',
      hostName: () => 'Local',
      settings: () => ({}) as never,
      projects: () => [],
      agents: () => [],
      emit: () => {},
      log: () => {},
      sessions: {
        createBotMainSession: async () => 'main-1',
        createBotWorkSession: async () => 'work-1',
        sendMessage: async () => {},
        stopSession: async () => {},
        deleteSession: async () => {},
        botChatTurns: () => 0,
        countBotWorkSessions: () => 0,
        settleBotWorkRequestEntry: (_m: string, reqId: string) => {
          settled.push(reqId)
          return true
        },
        respondWorkPermission: async () => ({ optionId: 'allow-once', kind: 'allow_once' }),
      } as never,
    })

    const internal = mgr as unknown as {
      loaded: boolean
      bots: Map<string, Record<string, unknown>>
      requests: Map<string, Record<string, unknown>>
      workPermissions: Map<string, Record<string, unknown>>
      escalatedByRequestId: Map<string, Record<string, unknown>>
      heldAnswers: Map<string, { requestId: string; actor: string }>
      persistRequests: () => Promise<void>
      syncMainDispatchCard: () => void
      emitRequest: () => void
      emitBotChanged: () => Promise<void>
      queueAgain: () => Promise<void>
      resumeReleased: (
        bot: Record<string, unknown>,
        request: Record<string, unknown>,
      ) => Promise<void>
    }
    internal.loaded = true
    internal.persistRequests = async () => {}
    internal.syncMainDispatchCard = () => {}
    internal.emitRequest = () => {}
    internal.emitBotChanged = async () => {}
    internal.queueAgain = async () => {}

    const bot = { id: 'bot-r2', paused: true, maxConcurrent: 1, name: 'R2Bot' }
    const req = {
      id: 'breq-r2',
      botId: 'bot-r2',
      sessionId: 'work-r2',
      targetHostId: null,
      status: 'approval_timeout',
      releasedAt: Date.now() - 1000,
      updatedAt: Date.now() - 1000,
    }
    // Non-manualOnce card restricted by allowedActors=['user'] (e.g. ceiling/force-manual/audit-unhealthy)
    const tracked = {
      botId: 'bot-r2',
      botRequestId: 'breq-r2',
      workSessionId: 'work-r2',
      targetHostId: null,
      state: 'escalated',
      escalatedSessionId: 'main-r2',
      escalatedEntryId: 'e-r2',
      snapshot: {
        requestId: 'perm-r2-1',
        permission: {
          requestId: 'perm-r2-1',
          allowedActors: ['user'] as const,
          options: [
            { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
            { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
          ],
        },
      },
    }
    internal.bots.set('bot-r2', bot)
    internal.requests.set('breq-r2', req)
    internal.workPermissions.set('work-r2:perm-r2-1', tracked)
    internal.escalatedByRequestId.set('perm-r2-1', tracked)

    // Relay and bot actors MUST be rejected before queueing
    await expect(
      mgr.answerEscalatedWorkRequest(
        'main-r2',
        'perm-r2-1',
        { optionId: 'allow-once' },
        undefined,
        'relay',
      ),
    ).rejects.toThrow()
    await expect(
      mgr.answerEscalatedWorkRequest(
        'main-r2',
        'perm-r2-1',
        { optionId: 'allow-once' },
        undefined,
        'bot',
      ),
    ).rejects.toThrow()
    expect(internal.heldAnswers.size).toBe(0)

    // User actor queues without prematurely settling secondary card
    const res = await mgr.answerEscalatedWorkRequest(
      'main-r2',
      'perm-r2-1',
      { optionId: 'allow-once' },
      undefined,
      'user',
    )
    expect(res).toBeNull()
    expect(settled).toHaveLength(0)

    // After work-side confirmation in resumeReleased, secondary card settles
    bot.paused = false
    await internal.resumeReleased(bot, req)
    expect(settled).toEqual(['perm-r2-1'])
  })
})
