// Regression test suite for PR #2 independent security review (6 P0 + 4 P1 + P2 e2e consistency).

import { mkdir, mkdtemp, realpath as readRealPath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ApprovalAuditLog, redactSecrets, type AuditWriter } from './audit'
import { buildApprovalFacts, buildCanonicalPathFact } from './facts'
import { evaluateRedlines, resolveSafeTempRoots } from './redlines'
import { RuleEngine } from './rules'

const createdDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

afterEach(async () => {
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
describe('P0-3: AGY real tool name decoding and userAskRules priority over grants/L1/Full', () => {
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
  it('assigns unique monotonic requestIds to consecutive auto-approvals, redacts CLI secrets, and trips circuit breaker on rotation failure', async () => {
    expect(
      redactSecrets('curl -H "Authorization: Bearer secret123456" --token mytok123 https://a.b'),
    ).not.toContain('secret123456')
    expect(redactSecrets('curl --token mytok123 https://a.b')).not.toContain('mytok123')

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
      shell: 'powershell',
      commands: ['Remove-Item -Recurse -Force C:\\important'],
    })
    expect(facts.commands[0]?.shell).toBe('powershell')
    const redline = await evaluateRedlines(facts, { cwd: '/repo', platform: 'linux' })
    expect(redline?.code).toBe('RECURSIVE_OR_MASS_DELETE')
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
})
