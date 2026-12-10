// 数据来源等价于 diy 解码器输出，2b 完成接线后必须替换为真实文件解码断言。
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyPersistentApprovalGrant,
  applyPersistentApprovalGrantDetailed,
  DEFAULT_APPROVAL_SETTINGS,
  type ApprovalSettings,
} from '@shared/approval'
import { parseAgyRule } from '../acp/agy-auto-policy'
import { buildApprovalFacts, normalizeMcpToolName } from './facts'
import { derivePersistentGrant, RuleEngine } from './rules'

describe('Unified cross-harness approval closeout', () => {
  let tmpDir: string
  let projectDir: string
  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), 'kettu-unified-approval-'))
    projectDir = path.join(tmpDir, 'project')
    await mkdir(projectDir, { recursive: true })
  })

  afterEach(async () => {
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
    const rules = {
      allow: [
        { action: 'mcp', target: 'custom-srv/*' },
        { action: 'mcp', target: 'my_tool_list' },
        { action: 'command', target: 'docker ps' },
        { action: 'command', target: 'rm -rf' },
        { action: 'write_file', target: 'src/' },
      ],
      ask: [
        { action: 'mcp', target: 'custom-srv/danger_op' },
        { action: 'command', target: 'docker ps --all' },
      ],
    }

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
  })
})
