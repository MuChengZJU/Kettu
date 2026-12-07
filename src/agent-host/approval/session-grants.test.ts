import { describe, expect, it } from 'vitest'
import { buildApprovalFacts } from './facts'
import { deriveGrant, SessionGrants } from './session-grants'

describe('session grants', () => {
  it('binds exact argv, policy and executor, and revokes through an intermediate parent', async () => {
    const facts = await buildApprovalFacts({
      cwd: process.cwd(),
      sessionId: 'child',
      harness: 'pi',
      agentId: 'pi',
      origin: 'subagent',
      toolCallId: 'id',
      rawToolName: 'Bash',
      effectKind: 'execute',
      commands: [['pnpm', 'test']],
    })
    const subject = {
      hostId: 'local',
      ancestors: ['parent', 'root'],
      sessionId: 'child',
      origin: 'subagent',
      botId: null,
    } as const
    const candidate = (patch = {}, version = 1) =>
      deriveGrant(
        facts,
        { ...subject, ancestors: [...subject.ancestors], ...patch },
        process.cwd(),
        [],
        version,
      )
    const original = await candidate()
    expect(original).not.toBeNull()
    const grants = new SessionGrants()
    grants.grant(original!)
    expect(grants.match((await candidate())!)).toBe(true)
    for (const patch of [
      { hostId: 'other' },
      { sessionId: 'sibling' },
      { origin: 'bot_work', botId: 'b' },
      { origin: 'user' },
    ])
      expect(grants.match((await candidate(patch))!)).toBe(false)
    expect(grants.match((await candidate({}, 2))!)).toBe(false)
    expect(
      await deriveGrant(
        { ...facts, urls: ['https://example.org'] },
        original!.subject,
        process.cwd(),
        [],
        1,
      ),
    ).toBeNull()
    const current = grants.settlementGuard(['child', 'parent', 'root'])
    grants.revokeTree('sibling')
    expect(current()).toBe(true)
    grants.revokeTree('parent')
    expect(current()).toBe(false)
    expect(grants.match(original!)).toBe(false)
  })
})
