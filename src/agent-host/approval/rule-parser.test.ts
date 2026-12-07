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
