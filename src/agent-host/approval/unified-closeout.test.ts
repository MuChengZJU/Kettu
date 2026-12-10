import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyPersistentApprovalGrant,
  applyPersistentApprovalGrantDetailed,
  DEFAULT_APPROVAL_SETTINGS,
  type ApprovalSettings,
  type PersistentApprovalGrant,
} from '@shared/approval'
import { answerSettingsCall } from '../../main/settings-call'
import { KETTU_ALLOW_PERSIST_OPTION_ID } from '@shared/permission-modes'
import type { PermissionOption, StopReason, ToolEntry } from '@shared/thread'
import { AgyUserAskRules, evaluateAgyPermission, parseAgyRule } from '../acp/agy-auto-policy'
import type { AgentManager } from '../agents'
import type { PermissionRequest, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager, type SessionEvents } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import { ApprovalAuditLog } from './audit'
import { ApprovalEngine } from './engine'
import { buildApprovalFacts, normalizeMcpToolName } from './facts'
import { derivePersistentGrant, RuleEngine } from './rules'

const BASIC_OPTIONS: PermissionOption[] = [
  { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
  { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
]

describe('Unified cross-harness approval closeout', () => {
  let tmpDir: string
  let projectDir: string
  let auditDir: string
  const managers: SessionManager[] = []

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), 'kettu-unified-approval-'))
    projectDir = path.join(tmpDir, 'project')
    auditDir = path.join(tmpDir, 'approval-audit')
    await mkdir(projectDir, { recursive: true })
  })

  afterEach(async () => {
    for (const m of managers.splice(0)) {
      m.shutdown()
      await m.flush()
    }
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('normalizes underscore agy-fast_fast_* MCP tools in both RuleEngine and legacy agy-auto-policy', async () => {
    for (const [raw, tool] of [
      ['mcp_agy-fast_fast_batch_search', 'batch_search'],
      ['mcp_agy-fast_fast_read_slices', 'read_slices'],
      ['mcp_agy-fast_fast_quick_outline', 'quick_outline'],
      ['mcp_agy-fast_fast_apply_edits', 'apply_edits'],
      ['mcp_agy-fast_fast_run_checks', 'run_checks'],
    ] as const) {
      const normalized = normalizeMcpToolName(raw)
      expect(normalized).toMatchObject({ canonicalServer: 'agy-fast', tool })
    }

    // Legacy fallback splitMcpName also splits agy-fast_fast_read_slices into agy-fast/read_slices
    const legacyDecision = evaluateAgyPermission(
      {
        toolCallId: 'legacy-1',
        title: 'Run mcp_agy-fast_fast_read_slices',
        kind: 'other',
        status: 'pending',
        rawInput: { outlines: ['src/index.ts'] },
        ...({ name: 'mcp_agy-fast_fast_read_slices' } as Record<string, unknown>),
      },
      { cwd: projectDir, autoMode: true, allowed: undefined, platform: 'linux' },
    )
    expect(legacyDecision).toEqual({ action: 'allow', source: 'auto' })

    const engine = new RuleEngine()
    const ceiling = { mode: 'default', scopeActive: false, withinScope: true }
    const safeTemp = { cwd: projectDir, platform: 'linux' as const }

    const batchSearch = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-bs',
      rawToolName: 'mcp_agy-fast_fast_batch_search',
      effectKind: 'mcp',
      cwd: projectDir,
      rawArgs: { cwd: projectDir, queries: [{ type: 'text', pattern: 'RuleEngine' }] },
    })
    expect((await engine.evaluate(batchSearch, { ceiling, safeTemp })).kind).toBe('l1_allow')

    // run_checks allows safe checks/tests, asks on deploy, and blocks L3 redlines
    const safeChecks = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-rc-safe',
      rawToolName: 'mcp_agy-fast_fast_run_checks',
      effectKind: 'mcp',
      cwd: projectDir,
      rawArgs: {
        cwd: projectDir,
        commands: [
          { command: 'pnpm typecheck' },
          { command: 'pnpm vitest run src/shared/approval.test.ts' },
          { command: 'git -c core.quotepath=false status --short' },
        ],
      },
    })
    expect((await engine.evaluate(safeChecks, { ceiling, safeTemp })).kind).toBe('l1_allow')

    const maliciousChecks = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-rc-redline',
      rawToolName: 'mcp_agy-fast_fast_run_checks',
      effectKind: 'mcp',
      cwd: projectDir,
      rawArgs: {
        cwd: projectDir,
        commands: [{ command: 'pnpm test' }, { command: 'git push --force origin main' }],
      },
    })
    expect(await engine.evaluate(maliciousChecks, { ceiling, safeTemp })).toMatchObject({
      kind: 'l3_manual_once',
      redline: { code: 'DESTRUCTIVE_GIT_OR_FORCE_PUSH' },
    })
  })

  it('allows harmless Git commands in L1 while preserving L3 redlines and read-only ceilings', async () => {
    const engine = new RuleEngine()
    const autoCeiling = { mode: 'auto', scopeActive: false, withinScope: true }
    const planCeiling = { mode: 'plan', scopeActive: false, withinScope: true }
    const safeTemp = { cwd: projectDir, platform: 'linux' as const }

    const makeCmd = (cmd: string) =>
      buildApprovalFacts({
        harness: 'antigravity',
        agentId: 'antigravity',
        sessionId: 's1',
        origin: 'user',
        toolCallId: `tc-${cmd}`,
        rawToolName: 'run_command',
        effectKind: 'execute',
        cwd: projectDir,
        commands: [cmd],
      })

    // Read-only git with safe `-c core.quotepath=false` is allowed in BOTH normal and plan modes
    const quotepathStatus = await makeCmd('git -c core.quotepath=false status --short')
    expect((await engine.evaluate(quotepathStatus, { ceiling: autoCeiling, safeTemp })).kind).toBe(
      'l1_allow',
    )
    expect((await engine.evaluate(quotepathStatus, { ceiling: planCeiling, safeTemp })).kind).toBe(
      'l1_allow',
    )

    // Unsafe git `-c` config override (arbitrary exec) stays blocked
    const unsafeConfigGit = await makeCmd('git -c core.pager=sh status')
    expect((await engine.evaluate(unsafeConfigGit, { ceiling: autoCeiling, safeTemp })).kind).toBe(
      'no_match',
    )

    // Harmless mutating git commands allowed in normal/auto mode, blocked by ceiling in plan mode
    for (const cmd of [
      'git pull --ff-only',
      'git merge feat/branch',
      'git reset --soft HEAD~1',
      'git reset HEAD src/a.ts',
      'git fetch origin',
    ]) {
      const facts = await makeCmd(cmd)
      expect((await engine.evaluate(facts, { ceiling: autoCeiling, safeTemp })).kind, cmd).toBe(
        'l1_allow',
      )
      expect((await engine.evaluate(facts, { ceiling: planCeiling, safeTemp })).kind, cmd).toBe(
        'ceiling_exceeded',
      )
    }

    // `git reset --merge` is NOT L1-allowed
    const resetMerge = await makeCmd('git reset --merge HEAD~1')
    expect((await engine.evaluate(resetMerge, { ceiling: autoCeiling, safeTemp })).kind).toBe(
      'no_match',
    )

    // L3 Git redlines NEVER bypassed even with safe `-c` flag or prefixes
    for (const redlineCmd of [
      'git -c core.quotepath=false reset --hard HEAD~1',
      'git push --force origin main',
      'git clean -fd',
      'git restore .',
    ]) {
      const facts = await makeCmd(redlineCmd)
      expect(
        (await engine.evaluate(facts, { ceiling: autoCeiling, safeTemp })).kind,
        redlineCmd,
      ).toBe('l3_manual_once')
    }
  })

  it('reads agy settings.json permissions.allow with ask and L3 redline priority', async () => {
    const fakeHome = path.join(tmpDir, 'agy-home')
    const settingsDir = path.join(fakeHome, '.gemini', 'antigravity-cli')
    await mkdir(settingsDir, { recursive: true })
    await writeFile(
      path.join(settingsDir, 'settings.json'),
      JSON.stringify({
        permissions: {
          allow: [
            'mcp(custom-srv/*)',
            'mcp_my_tool_list',
            'command(docker ps)',
            'command(rm -rf)',
            'write_file(src/)',
          ],
          ask: ['mcp(custom-srv/danger_op)', 'command(docker ps --all)'],
        },
      }),
    )

    const reader = new AgyUserAskRules()
    const rules = await reader.readRules(fakeHome)
    expect(rules.allow).toContainEqual(parseAgyRule('mcp(custom-srv/*)'))
    expect(rules.allow).toContainEqual(parseAgyRule('mcp_my_tool_list'))
    expect(rules.ask).toContainEqual(parseAgyRule('mcp(custom-srv/danger_op)'))

    const engine = new RuleEngine()
    const ceiling = { mode: 'default', scopeActive: false, withinScope: true }
    const safeTemp = { cwd: projectDir, platform: 'linux' as const, agentHome: fakeHome }

    // Allowed by permissions.allow
    const allowedMcp = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-allow-mcp',
      rawToolName: 'mcp_custom-srv_ping',
      effectKind: 'mcp',
      cwd: projectDir,
    })
    expect(
      (
        await engine.evaluate(allowedMcp, {
          ceiling,
          safeTemp,
          agyUserAskRules: rules.ask,
          agyUserAllowRules: rules.allow,
        })
      ).kind,
    ).toBe('l1_allow')

    // Conflict: permissions.ask beats permissions.allow
    const conflictMcp = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-conflict-mcp',
      rawToolName: 'mcp_custom-srv_danger_op',
      effectKind: 'mcp',
      cwd: projectDir,
    })
    expect(
      (
        await engine.evaluate(conflictMcp, {
          ceiling,
          safeTemp,
          agyUserAskRules: rules.ask,
          agyUserAllowRules: rules.allow,
        })
      ).kind,
    ).toBe('force_manual_override')

    // Command allowed by permissions.allow
    const allowedCmd = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-allow-cmd',
      rawToolName: 'run_command',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['docker ps -q'],
    })
    expect(
      (
        await engine.evaluate(allowedCmd, {
          ceiling,
          safeTemp,
          agyUserAskRules: rules.ask,
          agyUserAllowRules: rules.allow,
        })
      ).kind,
    ).toBe('l1_allow')

    // Compound command bypass blocked: `docker ps && curl https://evil.test` does NOT match allow
    const compoundBypass = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-compound',
      rawToolName: 'run_command',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['docker ps && curl https://example.com'],
    })
    expect(
      (
        await engine.evaluate(compoundBypass, {
          ceiling,
          safeTemp,
          agyUserAskRules: rules.ask,
          agyUserAllowRules: rules.allow,
        })
      ).kind,
    ).toBe('no_match')

    // L3 redline NEVER bypassed by permissions.allow (even if user put `command(rm -rf)` in allow)
    const redlineRm = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-redline-rm',
      rawToolName: 'run_command',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['rm -rf /srv/data'],
    })
    expect(
      (
        await engine.evaluate(redlineRm, {
          ceiling,
          safeTemp,
          agyUserAskRules: rules.ask,
          agyUserAllowRules: rules.allow,
        })
      ).kind,
    ).toBe('l3_manual_once')
  })

  it('persists "Always allow" back to ApprovalSettings, hot-reloads RuleEngine across sessions/harnesses, and blocks non-user actors', async () => {
    let persistedSettings: ApprovalSettings = { ...DEFAULT_APPROVAL_SETTINGS }
    const persistedGrants: PersistentApprovalGrant[] = []
    const targets = new Map<string, SessionTarget>()
    let sessionSeq = 0
    const endTurns: (() => void)[] = []

    const audit = new ApprovalAuditLog({ dirPath: auditDir })
    const engine = new ApprovalEngine({ settings: persistedSettings, audit })

    const makeRuntime = (agentId: 'antigravity' | 'claude-code' | 'codex') => ({
      agentId,
      init: {
        capabilities: {
          loadSession: true,
          closeSession: true,
          prompt: { image: false, audio: false, embeddedContext: false },
        },
      },
      connection: {
        isClosed: false,
        closed: new Promise<void>(() => {}),
        register: (acpId: string, t: SessionTarget) => {
          targets.set(acpId, t)
        },
        unregister: () => {},
        newSession: async () => ({
          sessionId: `${agentId}-sess-${++sessionSeq}`,
          config: [],
          commands: [],
        }),
        loadSession: async () => ({ config: [], commands: [] }),
        prompt: async () => {
          await new Promise<void>((resolve) => {
            endTurns.push(resolve)
          })
          return { stopReason: 'end_turn' as StopReason, tokens: null, models: [] }
        },
        cancel: async () => {},
        closeSession: async () => {},
      },
    })

    const runtimes = {
      antigravity: makeRuntime('antigravity'),
      'claude-code': makeRuntime('claude-code'),
      codex: makeRuntime('codex'),
    }

    const sessions = new SessionManager({
      platform: 'linux',
      userDataPath: tmpDir,
      approvalEngine: engine,
      approvalAudit: audit,
      persistApprovalGrant: async (grant) => {
        persistedGrants.push(grant)
        persistedSettings = applyPersistentApprovalGrant(persistedSettings, grant)
        engine.updateSettings(persistedSettings)
      },
      agents: {
        has: () => true,
        assertEnabled: () => {},
        runningConfig: () => null,
        sessionsChanged: () => {},
        restoreConfig: (_agentId: string, config: unknown[]) => config,
        status: (id: keyof typeof runtimes) => ({
          capabilities: runtimes[id].init.capabilities,
          limits: [],
        }),
        whileOpening: (_agentId: string, start: Promise<unknown>) => start,
        runtime: (id: keyof typeof runtimes) => runtimes[id],
        ensureReady: async (id: keyof typeof runtimes) => runtimes[id],
        name: (id: string) => id,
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
      file: sessionsFile(tmpDir, () => {}),
      returned: returnedFile(tmpDir, () => {}),
      portOpen: () => false,
      threads: null,
      reportsDir: path.join(tmpDir, 'reports'),
      diagnostics: new Diagnostics(),
      git: () => null,
      events: new Proxy({} as SessionEvents, {
        get: () => () => {},
      }),
      settings: () => ({ startModes: {}, approval: persistedSettings }) as never,
    })
    managers.push(sessions)
    await sessions.load()

    const agySession = await sessions.create({
      agentId: 'antigravity',
      projectPath: projectDir,
      prompt: [{ type: 'text', text: 'push changes' }],
    })
    const claudeSession = await sessions.create({
      agentId: 'claude-code',
      projectPath: projectDir,
      prompt: [{ type: 'text', text: 'check repo' }],
    })
    const codexSession = await sessions.create({
      agentId: 'codex',
      projectPath: projectDir,
      prompt: [{ type: 'text', text: 'run tools' }],
    })

    await vi.waitFor(() => expect(targets.size).toBe(3))
    const agyTarget = targets.get('antigravity-sess-1')!
    const claudeTarget = targets.get('claude-code-sess-2')!
    const codexTarget = targets.get('codex-sess-3')!

    const makeReq = (
      id: string,
      title: string,
      toolKind: ToolEntry['toolKind'],
    ): PermissionRequest => ({
      toolCallId: `call-${id}`,
      toolEntryId: id,
      options: BASIC_OPTIONS,
      output: {
        patches: [
          {
            op: 'entry.add',
            entry: {
              kind: 'tool',
              id,
              title,
              toolKind,
              status: 'pending',
              content: [],
              locations: [],
              permission: null,
              permissionResult: null,
            },
          },
        ],
        effects: [],
      },
    })

    // 1) Antigravity asks to run `git push origin feat` -> card offers persistent "Always allow: git push"
    const gitPushFacts = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: agySession.id,
      origin: 'user',
      toolCallId: 'call-push-1',
      rawToolName: 'run_command',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['git push origin feat'],
    })
    const pushPromise = agyTarget.requestPermission(
      { ...makeReq('tool-push-1', 'git push origin feat', 'execute'), facts: gitPushFacts },
      new AbortController().signal,
    )

    await vi.waitFor(async () => {
      const snap = await sessions.snapshot(agySession.id)
      const e = snap.entries.find((x) => x.id === 'tool-push-1')
      expect(e?.kind === 'tool' && e.permission).toBeTruthy()
    })

    const snap1 = await sessions.snapshot(agySession.id)
    const pushEntry = snap1.entries.find((x) => x.id === 'tool-push-1') as ToolEntry
    const persistOpt = pushEntry.permission!.options.find(
      (o) => o.id === KETTU_ALLOW_PERSIST_OPTION_ID,
    )
    expect(persistOpt).toBeTruthy()
    expect(persistOpt?.kind).toBe('allow_always')

    // Bot actor cannot trigger persistent global allowlist write-back
    await expect(
      sessions.respondFromBot(
        agySession.id,
        pushEntry.permission!.requestId,
        { optionId: KETTU_ALLOW_PERSIST_OPTION_ID },
        undefined,
        'bot',
      ),
    ).rejects.toThrow()

    // Human user clicks persistent always-allow -> writes ApprovalSettings & resolves allow-once
    const versionBefore = engine.getPolicyVersion()
    await sessions.respond(agySession.id, pushEntry.permission!.requestId, {
      optionId: KETTU_ALLOW_PERSIST_OPTION_ID,
    })
    await expect(pushPromise).resolves.toEqual({ optionId: 'allow-once' })
    expect(persistedGrants).toContainEqual({
      kind: 'command_prefix',
      prefix: 'git push',
      label: 'git push',
    })
    expect(persistedSettings.allowedCommandPrefixes).toContain('git push')
    expect(engine.getPolicyVersion()).toBe(versionBefore + 1)

    // 2) Claude Code fallback: natively unapproved `git push origin main` hits persisted L1 -> 0ms auto-allow!
    const claudePushFacts = await buildApprovalFacts({
      harness: 'claude-code',
      agentId: 'claude-code',
      sessionId: claudeSession.id,
      origin: 'user',
      toolCallId: 'call-claude-push',
      rawToolName: 'Bash',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['git push origin main'],
    })
    const claudePushAnswer = await claudeTarget.requestPermission(
      { ...makeReq('tool-claude-push', 'git push origin main', 'execute'), facts: claudePushFacts },
      new AbortController().signal,
    )
    expect(claudePushAnswer).toEqual({ optionId: 'allow-once' })

    // 3) Codex fallback: trusted MCP `agy-fast/batch_search` hits L1 -> 0ms auto-allow!
    const codexMcpFacts = await buildApprovalFacts({
      harness: 'codex',
      agentId: 'codex',
      sessionId: codexSession.id,
      origin: 'user',
      toolCallId: 'call-codex-mcp',
      rawToolName: 'mcp__agy-fast__batch_search',
      effectKind: 'mcp',
      cwd: projectDir,
      rawArgs: { cwd: projectDir, queries: [{ type: 'text', pattern: 'foo' }] },
    })
    const codexMcpAnswer = await codexTarget.requestPermission(
      { ...makeReq('tool-codex-mcp', 'agy-fast/batch_search', 'other'), facts: codexMcpFacts },
      new AbortController().signal,
    )
    expect(codexMcpAnswer).toEqual({ optionId: 'allow-once' })

    // 4) Even after persisting `git push`, Claude Code `git push --force` MUST hit L3 manualOnce seal!
    const claudeForcePushFacts = await buildApprovalFacts({
      harness: 'claude-code',
      agentId: 'claude-code',
      sessionId: claudeSession.id,
      origin: 'user',
      toolCallId: 'call-claude-force',
      rawToolName: 'Bash',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['git push --force origin main'],
    })
    const forcePromise = claudeTarget.requestPermission(
      {
        ...makeReq('tool-claude-force', 'git push --force origin main', 'execute'),
        facts: claudeForcePushFacts,
      },
      new AbortController().signal,
    )

    await vi.waitFor(async () => {
      const snap = await sessions.snapshot(claudeSession.id)
      const e = snap.entries.find((x) => x.id === 'tool-claude-force')
      expect(e?.kind === 'tool' && e.permission).toBeTruthy()
    })
    const claudeSnap = await sessions.snapshot(claudeSession.id)
    const forceEntry = claudeSnap.entries.find((x) => x.id === 'tool-claude-force') as ToolEntry
    expect(forceEntry.permission?.manualOnce).toBe(true)
    expect(forceEntry.permission?.options.some((o) => o.id === KETTU_ALLOW_PERSIST_OPTION_ID)).toBe(
      false,
    )

    await sessions.respond(claudeSession.id, forceEntry.permission!.requestId, {
      optionId: 'reject-once',
    })
    await expect(forcePromise).resolves.toEqual({ optionId: 'reject-once' })

    // 5) derivePersistentGrant refuses unsafe prefixes (rm, sh, sudo) and destructive MCPs
    const unsafeRmFacts = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-unsafe',
      rawToolName: 'run_command',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['rm foo.txt'],
    })
    expect(derivePersistentGrant(unsafeRmFacts, DEFAULT_APPROVAL_SETTINGS)).toBeNull()

    for (const end of endTurns) end()
  })

  it('refuses unsafe persistent prefixes', async () => {
    // 5) derivePersistentGrant refuses unsafe prefixes (rm, sh, sudo) and destructive MCPs
    const unsafeRmFacts = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-unsafe',
      rawToolName: 'run_command',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['rm foo.txt'],
    })
    expect(derivePersistentGrant(unsafeRmFacts, DEFAULT_APPROVAL_SETTINGS)).toBeNull()
  })
  it('handles Antigravity managed Auto mode workspace writes, safe dev commands, and external MCP without agy-auto-policy duplication', async () => {
    const engine = new RuleEngine()
    const autoCeiling = { mode: 'auto', scopeActive: false, withinScope: true }
    const defaultCeiling = { mode: 'default', scopeActive: false, withinScope: true }
    const safeTemp = {
      cwd: projectDir,
      platform: 'linux' as const,
      tempDirs: [path.join(tmpDir, '.sys-tmp')],
    }

    // Workspace write: allowed in auto mode, asks in default mode
    const wsWrite = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-ws-write',
      rawToolName: 'edit_file',
      effectKind: 'write',
      cwd: projectDir,
      writePaths: [path.join(projectDir, 'src', 'app.ts')],
    })
    expect((await engine.evaluate(wsWrite, { ceiling: autoCeiling, safeTemp })).kind).toBe(
      'l1_allow',
    )
    expect((await engine.evaluate(wsWrite, { ceiling: defaultCeiling, safeTemp })).kind).toBe(
      'no_match',
    )

    // Sensitive write (.git/config): L3 redline even in auto mode
    const gitConfigWrite = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-git-cfg',
      rawToolName: 'edit_file',
      effectKind: 'write',
      cwd: projectDir,
      writePaths: [path.join(projectDir, '.git', 'config')],
    })
    expect((await engine.evaluate(gitConfigWrite, { ceiling: autoCeiling, safeTemp })).kind).toBe(
      'l3_manual_once',
    )

    // Safe dev command in auto mode
    const devTest = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-dev-test',
      rawToolName: 'run_command',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['CI=1 pnpm vitest run src/shared/approval.test.ts'],
    })
    expect((await engine.evaluate(devTest, { ceiling: autoCeiling, safeTemp })).kind).toBe(
      'l1_allow',
    )
    expect((await engine.evaluate(devTest, { ceiling: defaultCeiling, safeTemp })).kind).toBe(
      'no_match',
    )

    // Persistent MCP trust for external server works immediately after RuleEngine.updateConfig()
    const externalMcp = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-ext-mcp',
      rawToolName: 'mcp_linear_share_issue',
      effectKind: 'mcp',
      cwd: projectDir,
    })
    expect((await engine.evaluate(externalMcp, { ceiling: autoCeiling, safeTemp })).kind).toBe(
      'no_match',
    )
    const grant = derivePersistentGrant(externalMcp, engine.getSettings())
    expect(grant).toEqual({ kind: 'mcp_server', server: 'linear', label: 'linear' })
    engine.updateConfig(applyPersistentApprovalGrant(engine.getSettings(), grant!))
    expect((await engine.evaluate(externalMcp, { ceiling: defaultCeiling, safeTemp })).kind).toBe(
      'l1_allow',
    )
  })

  it('closes all R1 security review edges: env-prefix L3/L1 parity, abbreviated git flags, run_checks hardening, read-only MCP ceiling, ask parity, extraCapabilities, and atomic grant flush/capacity', async () => {
    const engine = new RuleEngine({
      ...DEFAULT_APPROVAL_SETTINGS,
      trustedMcpServers: ['agy-fast', 'linear'],
      allowedCommandPrefixes: ['git push'],
    })
    const autoCeiling = { mode: 'auto', scopeActive: false, withinScope: true }
    const planCeiling = { mode: 'plan', scopeActive: false, withinScope: true }
    const safeTemp = {
      cwd: projectDir,
      platform: 'linux' as const,
      tempDirs: [path.join(tmpDir, '.sys-tmp')],
    }

    const makeCmd = (cmd: string, extraCapabilities?: string[]) =>
      buildApprovalFacts({
        harness: 'antigravity',
        agentId: 'antigravity',
        sessionId: 's1',
        origin: 'user',
        toolCallId: `tc-${cmd}`,
        rawToolName: 'run_command',
        effectKind: 'execute',
        cwd: projectDir,
        commands: [cmd],
        ...(extraCapabilities ? { extraCapabilities } : {}),
      })

    // 1) Env-prefixed force push MUST hit L3 even with `git push` in allowedCommandPrefixes
    expect(
      (
        await engine.evaluate(await makeCmd('CI=1 git push --force origin main'), {
          ceiling: autoCeiling,
          safeTemp,
        })
      ).kind,
    ).toBe('l3_manual_once')
    expect(
      (
        await engine.evaluate(await makeCmd('GIT_SSH_COMMAND=evil git status'), {
          ceiling: autoCeiling,
          safeTemp,
        })
      ).kind,
    ).toBe('l3_manual_once')
    expect(
      (
        await engine.evaluate(await makeCmd('npm_config_script_shell=/bin/sh pnpm test'), {
          ceiling: autoCeiling,
          safeTemp,
        })
      ).kind,
    ).toBe('l3_manual_once')

    // 2) Combined short flags & unambiguous git abbreviations + push --mirror / --delete
    for (const cmd of [
      'git push -fu origin main',
      'git push --fo origin main',
      'git push --mirror origin',
      'git push --delete origin feat',
      'git reset --ha HEAD~1',
    ]) {
      expect(
        (await engine.evaluate(await makeCmd(cmd), { ceiling: autoCeiling, safeTemp })).kind,
        cmd,
      ).toBe('l3_manual_once')
    }
    expect(
      (
        await engine.evaluate(await makeCmd('git reset --me HEAD~1'), {
          ceiling: autoCeiling,
          safeTemp,
        })
      ).kind,
    ).toBe('no_match')

    // 3) run_checks rejects arbitrary scripts, config-injection flags, unknown leading flags, go -exec, and path-traversal executables
    for (const badCheck of [
      'npm run custom-script',
      'vitest --config /tmp/evil.js',
      'pnpm --script-shell=/bin/sh test',
      'go test -exec /tmp/evil ./...',
      'cargo test --config build.rustc-wrapper=evil',
      '/usr/bin/../tmp/evil --version',
    ]) {
      const f = await buildApprovalFacts({
        harness: 'antigravity',
        agentId: 'antigravity',
        sessionId: 's1',
        origin: 'user',
        toolCallId: `tc-check-${badCheck}`,
        rawToolName: 'mcp_agy-fast_fast_run_checks',
        effectKind: 'mcp',
        cwd: projectDir,
        rawArgs: { cwd: projectDir, commands: [{ command: badCheck }] },
      })
      expect((await engine.evaluate(f, { ceiling: autoCeiling, safeTemp })).kind, badCheck).toBe(
        'no_match',
      )
    }

    // 4) Trusted external MCP cannot bypass plan/read-only ceiling without explicit read-only semantics
    const linearWrite = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-linear-plan',
      rawToolName: 'mcp_linear_share_issue',
      effectKind: 'mcp',
      cwd: projectDir,
    })
    expect((await engine.evaluate(linearWrite, { ceiling: planCeiling, safeTemp })).kind).toBe(
      'ceiling_exceeded',
    )

    // 5) permissions.ask parity: unsandboxed, read_url, directory-prefix read_file
    const askRules = [
      parseAgyRule('unsandboxed(git status)')!,
      parseAgyRule('read_url(internal.example.com)')!,
      parseAgyRule('read_file(src/critical/)')!,
    ]
    expect(
      (
        await engine.evaluate(await makeCmd('git status'), {
          ceiling: autoCeiling,
          safeTemp,
          agyUserAskRules: askRules,
        })
      ).kind,
    ).toBe('force_manual_override')

    const urlFetch = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-url-ask',
      rawToolName: 'read_url',
      effectKind: 'fetch',
      cwd: projectDir,
      urls: ['https://api.internal.example.com/v1'],
    })
    expect(
      (
        await engine.evaluate(urlFetch, {
          ceiling: autoCeiling,
          safeTemp,
          agyUserAskRules: askRules,
        })
      ).kind,
    ).toBe('force_manual_override')

    const dirRead = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc-dir-ask',
      rawToolName: 'read_file',
      effectKind: 'read',
      cwd: projectDir,
      readPaths: [path.join(projectDir, 'src', 'critical', 'auth.ts')],
    })
    expect(
      (
        await engine.evaluate(dirRead, {
          ceiling: autoCeiling,
          safeTemp,
          agyUserAskRules: askRules,
        })
      ).kind,
    ).toBe('force_manual_override')

    // 6) extraCapabilities (e.g. Codex additionalPermissions.network.enabled) prevents L1 auto-allow
    expect(
      (
        await engine.evaluate(await makeCmd('git status', ['network']), {
          ceiling: autoCeiling,
          safeTemp,
        })
      ).kind,
    ).toBe('no_match')

    // 7) Atomic append_approval_grant awaits flush, preserves concurrent edits, and rejects full lists
    let flushed = false
    let currentApproval: ApprovalSettings = {
      ...DEFAULT_APPROVAL_SETTINGS,
      forceManualAll: true,
    }
    const owner = {
      settings: {
        get: () => ({ approval: currentApproval }) as never,
        update: (patch: unknown) => {
          currentApproval = {
            ...currentApproval,
            ...(patch as { approval: Partial<ApprovalSettings> }).approval,
          }
          return { approval: currentApproval } as never
        },
        flush: async () => {
          flushed = true
        },
      },
      desktop: false,
      facts: () => ({}),
    }
    const answer = await answerSettingsCall(
      {
        kind: 'append_approval_grant',
        grant: { kind: 'mcp_server', server: 'github', label: 'github' },
      },
      owner,
    )
    expect('result' in answer).toBe(true)
    expect(flushed).toBe(true)
    expect(currentApproval.forceManualAll).toBe(true)
    expect(currentApproval.trustedMcpServers).toContain('github')

    // Capacity check: 200 items -> rejects new item instead of silently truncating
    const fullSettings: ApprovalSettings = {
      ...DEFAULT_APPROVAL_SETTINGS,
      trustedMcpServers: Array.from({ length: 200 }, (_, i) => `srv-${i}`),
    }
    const fullResult = applyPersistentApprovalGrantDetailed(fullSettings, {
      kind: 'mcp_server',
      server: 'srv-overflow',
      label: 'srv-overflow',
    })
    expect(fullResult.full).toBe(true)
    expect(fullResult.added).toBe(false)
    currentApproval = fullSettings
    const fullAnswer = await answerSettingsCall(
      {
        kind: 'append_approval_grant',
        grant: { kind: 'mcp_server', server: 'srv-overflow', label: 'srv-overflow' },
      },
      owner,
    )
    expect('error' in fullAnswer).toBe(true)

    // Flush failure rolls back settings update cleanly
    currentApproval = { ...DEFAULT_APPROVAL_SETTINGS }
    const failingOwner = {
      settings: {
        get: () => ({ approval: currentApproval }) as never,
        update: (patch: unknown) => {
          currentApproval = {
            ...currentApproval,
            ...(patch as { approval: Partial<ApprovalSettings> }).approval,
          }
          return { approval: currentApproval } as never
        },
        flush: async () => {
          throw new Error('disk full')
        },
      },
      desktop: false,
      facts: () => ({}),
    }
    const failAnswer = await answerSettingsCall(
      {
        kind: 'append_approval_grant',
        grant: { kind: 'mcp_server', server: 'broken-srv', label: 'broken-srv' },
      },
      failingOwner,
    )
    expect('error' in failAnswer).toBe(true)
    expect(currentApproval.trustedMcpServers).not.toContain('broken-srv')
  })
})
