import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_APPROVAL_SETTINGS } from '@shared/approval'
import { buildApprovalFacts } from './facts'
import { RuleEngine } from './rules'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-approval-rules-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('RuleEngine', () => {
  it('silently allows agy-fast read/write/run_checks, cross-dir reads, and safe temp operations', async () => {
    const dir = await makeTempDir()
    const botWorkspace = await makeTempDir()
    const engine = new RuleEngine(DEFAULT_APPROVAL_SETTINGS)
    const ceiling = { mode: 'default', scopeActive: false, withinScope: true }
    const safeTemp = { cwd: dir, botWorkspace }

    // agy-fast batch_search (ACP naming)
    const agySearch = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc1',
      rawToolName: 'mcp_agy-fast_fast_batch_search',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: { cwd: dir, queries: [{ type: 'text', pattern: 'foo' }] },
    })
    expect((await engine.evaluate(agySearch, { ceiling, safeTemp })).kind).toBe('l1_allow')

    expect(
      await engine.evaluate(
        { ...agySearch, upstreamRisk: 'destructive' },
        {
          ceiling,
          safeTemp,
          adapterCandidate: { source: 'full_access', optionId: 'once' },
        },
      ),
    ).toMatchObject({ kind: 'l3_manual_once', ruleId: 'redline:UPSTREAM_DESTRUCTIVE' })

    // agy-fast read_slices (Pi naming)
    const piReadSlices = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc2',
      rawToolName: 'mcp__agy_fast__read_slices',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: { cwd: dir, outlines: ['src/index.ts'] },
    })
    expect((await engine.evaluate(piReadSlices, { ceiling, safeTemp })).kind).toBe('l1_allow')

    // agy-fast apply_edits inside workspace with read-only verify
    const agyApplySafe = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc3',
      rawToolName: 'mcp_agy-fast_fast_apply_edits',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: { cwd: dir, edits: [{ path: 'src/app.ts' }], verify: 'git status' },
    })
    expect((await engine.evaluate(agyApplySafe, { ceiling, safeTemp })).kind).toBe('l1_allow')

    // agy-fast run_checks running read-only command
    const agyRunChecks = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc4',
      rawToolName: 'mcp_agy-fast_fast_run_checks',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: { cwd: dir, commands: [{ command: 'git status' }] },
    })
    expect((await engine.evaluate(agyRunChecks, { ceiling, safeTemp })).kind).toBe('l1_allow')

    // agy-fast run_checks running safe verification script (pnpm typecheck) is auto-allowed in L1
    const agyRunProjectScript = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc4b',
      rawToolName: 'mcp_agy-fast_fast_run_checks',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: { cwd: dir, commands: [{ command: 'pnpm typecheck' }] },
    })
    expect((await engine.evaluate(agyRunProjectScript, { ceiling, safeTemp })).kind).toBe(
      'l1_allow',
    )

    // agy-fast run_checks running non-verification deployment command still requires approval
    const agyRunDeploy = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc4c',
      rawToolName: 'mcp_agy-fast_fast_run_checks',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: { cwd: dir, commands: [{ command: 'wrangler deploy' }] },
    })
    expect((await engine.evaluate(agyRunDeploy, { ceiling, safeTemp })).kind).toBe('no_match')

    // Cross-directory safe read
    const crossDirRead = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc5',
      rawToolName: 'read',
      effectKind: 'read',
      cwd: dir,
      readPaths: ['/other/repo/src/utils.ts'],
    })
    expect((await engine.evaluate(crossDirRead, { ceiling, safeTemp })).kind).toBe('l1_allow')

    // Safe temp dir writes (/tmp, <cwd>/scratch, <botWorkspace>/tmp)
    for (const target of [
      '/tmp/kettu-test-foo.txt',
      path.join(dir, 'scratch', 'a.txt'),
      path.join(botWorkspace, 'tmp', 'b.json'),
    ]) {
      const tempWrite = await buildApprovalFacts({
        harness: 'pi',
        agentId: 'pi',
        sessionId: 's1',
        origin: 'user',
        toolCallId: 'tc-tmp',
        rawToolName: 'write',
        effectKind: 'write',
        cwd: dir,
        writePaths: [target],
      })
      expect((await engine.evaluate(tempWrite, { ceiling, safeTemp })).kind).toBe('l1_allow')
    }
  })

  it('catches unwrapped agy-fast redlines (writing ~/.ssh/config or running rm -rf)', async () => {
    const dir = await makeTempDir()
    const homeDir = path.join(dir, 'home')
    const isolatedTemp = path.join(dir, 'sys-tmp')
    const engine = new RuleEngine(DEFAULT_APPROVAL_SETTINGS)
    const ceiling = { mode: 'default', scopeActive: false, withinScope: true }
    const safeTemp = { cwd: dir, homeDir, tempDirs: [isolatedTemp] }

    const badEdit = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc1',
      rawToolName: 'mcp_agy-fast_fast_apply_edits',
      effectKind: 'mcp',
      cwd: dir,
      homeDir,
      rawArgs: { cwd: dir, edits: [{ path: path.join(homeDir, '.ssh', 'config') }] },
    })
    expect((await engine.evaluate(badEdit, { ceiling, safeTemp })).kind).toBe('l3_manual_once')

    const badCheck = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc2',
      rawToolName: 'mcp_agy-fast_fast_run_checks',
      effectKind: 'mcp',
      cwd: dir,
      homeDir,
      rawArgs: { cwd: dir, commands: [{ command: 'rm -rf ~/repo' }] },
    })
    expect((await engine.evaluate(badCheck, { ceiling, safeTemp })).kind).toBe('l3_manual_once')
  })

  it('blocks stale session grants on L3 redlines and forceManualAll override', async () => {
    const dir = await makeTempDir()
    const engine = new RuleEngine(DEFAULT_APPROVAL_SETTINGS)
    const ceiling = { mode: 'default', scopeActive: false, withinScope: true }
    const safeTemp = { cwd: dir }

    // Even with agy_session_grant candidate, writing .env or .git/hooks/pre-commit is blocked by L3
    const envWrite = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc1',
      rawToolName: 'write_file',
      effectKind: 'write',
      cwd: dir,
      writePaths: [path.join(dir, '.env')],
    })
    const res1 = await engine.evaluate(envWrite, {
      ceiling,
      safeTemp,
      adapterCandidate: { source: 'agy_session_grant', optionId: 'allow-once' },
    })
    expect(res1.kind).toBe('l3_manual_once')

    // Enable forceManualAll -> bumps policyVersion and blocks even agy_session_grant & L1
    const v2 = engine.updateConfig({ ...DEFAULT_APPROVAL_SETTINGS, forceManualAll: true })
    expect(v2).toBe(2)

    const safeRead = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc2',
      rawToolName: 'read_file',
      effectKind: 'read',
      cwd: dir,
      readPaths: [path.join(dir, 'README.md')],
    })
    const res2 = await engine.evaluate(safeRead, {
      ceiling,
      safeTemp,
      adapterCandidate: { source: 'agy_session_grant', optionId: 'allow-once' },
    })
    expect(res2.kind).toBe('force_manual_override')
    expect(res2.policyVersion).toBe(2)
  })

  it('terminates immediately on ceiling exceeded without falling through to L1 or candidate', async () => {
    const dir = await makeTempDir()
    const engine = new RuleEngine(DEFAULT_APPROVAL_SETTINGS)
    const tempWrite = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: 's1',
      origin: 'routine',
      toolCallId: 'tc1',
      rawToolName: 'write',
      effectKind: 'write',
      cwd: dir,
      writePaths: [path.join(dir, 'scratch', 'out.txt')],
    })
    const res = await engine.evaluate(tempWrite, {
      ceiling: { mode: 'read-only', scopeActive: true, withinScope: false, scopeBy: 'routine' },
      safeTemp: { cwd: dir },
      adapterCandidate: { source: 'pi_ordinary', optionId: 'allow-once' },
    })
    expect(res.kind).toBe('ceiling_exceeded')
  })

  it('ignores unsafe user allowedCommandPrefixes like sh -c or rm', async () => {
    const dir = await makeTempDir()
    const isolatedTemp = path.join(dir, 'sys-tmp')
    const engine = new RuleEngine({
      ...DEFAULT_APPROVAL_SETTINGS,
      allowedCommandPrefixes: ['sh -c', 'rm', 'pnpm test'],
    })
    const ceiling = { mode: 'default', scopeActive: false, withinScope: true }
    const safeTemp = { cwd: dir, tempDirs: [isolatedTemp] }

    const pnpmTest = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc1',
      rawToolName: 'bash',
      effectKind: 'execute',
      cwd: dir,
      commands: ['pnpm test --run'],
    })
    expect((await engine.evaluate(pnpmTest, { ceiling, safeTemp })).kind).toBe('l1_allow')

    const rmFile = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc2',
      rawToolName: 'bash',
      effectKind: 'execute',
      cwd: dir,
      commands: ['rm foo.txt'],
    })
    expect((await engine.evaluate(rmFile, { ceiling, safeTemp })).kind).toBe('no_match')
  })
})
