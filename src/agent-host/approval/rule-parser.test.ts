import { mkdtemp, symlink, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileRules, matchesRestriction } from './rule-parser'
import { describe, it, expect } from 'vitest'
import { DEFAULT_APPROVAL_SETTINGS } from '@shared/approval'
import { buildApprovalFacts } from './facts'
import { RuleEngine } from './rules'

const context = {
  ceiling: { mode: 'default', withinScope: true, scopeActive: false },
  safeTemp: { tempDirs: [] },
}
const input = {
  harness: 'pi',
  agentId: 'pi',
  sessionId: 'one',
  origin: 'user',
  toolCallId: 't',
  rawToolName: 'write',
  effectKind: 'write',
  cwd: '/work',
} as const
describe('declarative adjudication', () => {
  it('requires every write to be covered but a deny can match just one', async () => {
    const facts = await buildApprovalFacts({ ...input, writePaths: ['src/a', 'src/private/b'] })
    const engine = new RuleEngine({ rules: { allow: ['Write(src/*)'], ask: [], deny: [] } })
    expect((await engine.evaluate(facts, context)).kind).not.toBe('l1_allow')
    engine.updateConfig({
      ...DEFAULT_APPROVAL_SETTINGS,
      rules: { allow: ['Write(src/**)'], ask: [], deny: [] },
    })
    expect((await engine.evaluate(facts, context)).kind).toBe('l1_allow')
    engine.updateConfig({
      ...DEFAULT_APPROVAL_SETTINGS,
      rules: { allow: ['Write(src/**)'], ask: [], deny: ['Write(src/private/*)'] },
    })
    expect((await engine.evaluate(facts, context)).kind).toBe('hard_deny')
  })
  it('matches canonical workspace aliases and enforces directory boundaries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'approval-alias-'))
    try {
      await mkdir(join(dir, 'real'))
      const cwd = join(dir, 'linked')
      await symlink(join(dir, 'real'), cwd, 'dir')
      const rules = { allow: ['Write(src/**)'], ask: [], deny: ['Write(src/private)'] }
      const engine = new RuleEngine({ rules })
      for (const [name, kind] of [
        ['src/a', 'l1_allow'],
        ['src/private', 'hard_deny'],
        ['src/private/a', 'hard_deny'],
        ['src/private-other/a', 'l1_allow'],
      ]) {
        const facts = await buildApprovalFacts({ ...input, cwd, writePaths: [name!] })
        expect((await engine.evaluate(facts, context)).kind).toBe(kind)
      }
      expect(() => compileRules({ ...rules, allow: ['Write(src**)'] })).toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('matches PowerShell argv without confusing quoted arguments and separate tokens', async () => {
    const rules = compileRules(
      { deny: ['Command(GIT.exe show "src\\two files")'], allow: [], ask: [] },
      'win32',
    )
    for (const [args, matched] of [
      [['git', 'SHOW', 'src\\two files'], true],
      [['git', 'show', 'src\\two', 'files'], false],
    ] as const) {
      const facts = await buildApprovalFacts({ ...input, platform: 'win32', commands: [args] })
      expect(matchesRestriction(rules.deny[0]!, facts)).toBe(matched)
    }
  })
  it('holds the evaluated snapshot while rejecting a malformed replacement', async () => {
    const engine = new RuleEngine({ rules: { allow: [], ask: ['Write(src/*)'], deny: [] } })
    const facts = await buildApprovalFacts({ ...input, writePaths: ['src/a'] })
    const running = engine.evaluate(facts, context)
    expect(() =>
      engine.updateConfig({
        ...DEFAULT_APPROVAL_SETTINGS,
        rules: { allow: ['Bash(*)'], deny: [], ask: [] },
      }),
    ).toThrow()
    expect(engine.getPolicyVersion()).toBe(1)
    engine.updateConfig({
      ...DEFAULT_APPROVAL_SETTINGS,
      rules: { allow: [], ask: [], deny: ['Write(src/*)'] },
    })
    expect(await running).toMatchObject({ kind: 'force_manual_override', policyVersion: 1 })
    expect(await engine.evaluate(facts, context)).toMatchObject({
      kind: 'hard_deny',
      policyVersion: 2,
    })
  })
  it('matches a restricted command invoked by its absolute executable path', async () => {
    const facts = await buildApprovalFacts({
      ...input,
      effectKind: 'execute',
      commands: [['/usr/bin/git', 'status']],
    })
    const engine = new RuleEngine({ rules: { allow: [], ask: [], deny: ['Command(git status)'] } })
    expect((await engine.evaluate(facts, context)).kind).toBe('hard_deny')
  })
  it('protects host policy files referenced by file operations or command operands', async () => {
    const engine = new RuleEngine()
    const ctx = { ...context, safeTemp: { userDataPath: '/host-data' } }
    for (const change of [
      { effectKind: 'write' as const, writePaths: ['/host-data/settings.json'] },
      { effectKind: 'execute' as const, commands: ['echo test > /host-data/settings.json'] },
      { effectKind: 'delete' as const, deletePaths: ['/host-data'] },
      {
        effectKind: 'execute' as const,
        commands: [['mv', 'new.json', '/host-data/approval-secrets.json']],
      },
    ]) {
      const facts = await buildApprovalFacts({ ...input, ...change })
      expect((await engine.evaluate(facts, ctx)).kind).toBe('hard_deny')
    }
  })
  it('retains redline evidence for hard denies', async () => {
    const facts = await buildApprovalFacts({ ...input, upstreamRisk: 'destructive' })
    const engine = new RuleEngine({ rules: { allow: [], ask: [], deny: ['write'] } })
    expect(await engine.evaluate(facts, context)).toMatchObject({
      kind: 'hard_deny',
      redlineCode: 'UPSTREAM_DESTRUCTIVE',
    })
  })
})
