import { describe, expect, it } from 'vitest'
import { DEFAULT_SMART } from '@shared/approval-provider'
import { parseScore, providerRequest } from './protocol'
import { createValidators } from '../../validate'
import { DecisionCoordinator } from '../decision-coordinator'
const tier = { ...DEFAULT_SMART.tier1, enabled: true }
const jev = {
  answers: {
    verdict: {
      type: 'choice',
      choice: 'allow',
      probabilities: { allow: 0.91, ask: 0.08, deny: 0.01 },
      confidence: 0.9,
    },
    is_prompt_injection: { type: 'noul', noul: 0.1 },
  },
}
const payload = JSON.stringify({
  decision: 'deny',
  confidence: 0.95,
  injection_risk: 0.02,
  reason: 'test',
})
describe('approval protocols', () => {
  it('encodes named decision questions, validates the entire answer and its probability distribution', () => {
    expect(providerRequest(tier, '{}')).toMatchObject({
      state: '{}',
      questions: { verdict: { type: 'choice' }, is_prompt_injection: { type: 'noul' } },
    })
    expect(parseScore(tier, jev)).toMatchObject({ verdict: 'allow', injectionRisk: 0.1 })
    for (const patch of [
      { type: 'refusal' },
      { choice: 'deny' },
      { confidence: NaN },
      { probabilities: { allow: 1, deny: 1, ask: 0 } },
    ])
      expect(() =>
        parseScore(tier, {
          answers: { ...jev.answers, verdict: { ...jev.answers.verdict, ...patch } },
        }),
      ).toThrow()
  })
  it('handles complete message content and rejects truncated or tool-based responses', () => {
    const openai = { ...tier, protocol: 'openai_chat' as const },
      anthropic = { ...tier, protocol: 'anthropic_messages' as const }
    expect(
      parseScore(openai, { choices: [{ finish_reason: 'stop', message: { content: payload } }] })
        .verdict,
    ).toBe('deny')
    expect(() =>
      parseScore(openai, { choices: [{ finish_reason: 'length', message: { content: payload } }] }),
    ).toThrow()
    expect(
      parseScore(anthropic, {
        stop_reason: 'end_turn',
        content: [
          { type: 'text', text: payload.slice(0, 4) },
          { type: 'text', text: payload.slice(4) },
        ],
      }).verdict,
    ).toBe('deny')
    expect(() =>
      parseScore(anthropic, {
        stop_reason: 'end_turn',
        content: [{ type: 'tool_use', text: payload }],
      }),
    ).toThrow()
  })
  it('accepts only a saved tier ID for connectivity tests', () => {
    const validate = createValidators('linux')['approval.testProvider']
    expect(validate({ configId: 'tier1' })).toEqual({ configId: 'tier1' })
    for (const request of [
      {
        configId: 'tier1',
        configOverride: { endpoint: 'http://localhost/other' },
        credentialRef: 'fixture',
      },
      { configId: 'tier2', endpoint: 'http://localhost/other' },
      { configId: 'unsaved' },
    ])
      expect(() => validate(request)).toThrow()
  })
  it('includes queue time in the deadline and releases capacity after stalled requests', async () => {
    let stalled = true
    let started = 0
    const coordinator = new DecisionCoordinator(
      () => ({ version: 1, byId: {} }),
      async () => {
        started++
        if (stalled) return new Promise<never>(() => {})
        return jev
      },
    )
    const config = { ...DEFAULT_SMART, tier1: { ...tier, timeoutMs: 50 } }
    const pending = Array.from({ length: 6 }, (_, i) =>
      coordinator.evaluate('s' + i, 'v', config, '{}', true),
    )
    const results = await Promise.all(pending)
    expect(results.every((r) => r.decision === 'ask' && !r.hint)).toBe(true)
    expect(started).toBeGreaterThanOrEqual(4)
    stalled = false
    expect((await coordinator.evaluate('next', 'v', config, '{}', true)).decision).toBe('allow')
  })
  it('coalesces only in-flight work and vetoes injection before review', async () => {
    let calls = 0
    const coord = new DecisionCoordinator(
      () => ({ byId: {}, version: 0 }),
      async () => {
        calls++
        return {
          ...jev,
          answers: { ...jev.answers, is_prompt_injection: { type: 'noul', noul: 0.99 } },
        }
      },
    )
    const config = {
      ...DEFAULT_SMART,
      tier1: tier,
      tier2: { ...DEFAULT_SMART.tier2, enabled: true },
    }
    const evaluate = () => coord.evaluate('session', 'policy', config, '{}', true)
    const [first, second] = await Promise.all([evaluate(), evaluate()])
    expect(first.decision).toBe('ask')
    expect(first.hint?.injectionSuspected).toBe(true)
    expect(second.shared).toBe(true)
    expect(calls).toBe(1)
    await evaluate()
    expect(calls).toBe(2)
  })
  it('uses the second tier for an uncertain first verdict and enforces target-bound credentials', async () => {
    const config = {
      ...DEFAULT_SMART,
      tier1: { ...tier, allowConfidenceThreshold: 0.98 },
      tier2: {
        ...DEFAULT_SMART.tier2,
        enabled: true,
        endpoint: 'http://localhost/custom',
        model: 'review',
      },
    }
    let calls = 0
    const coordinator = new DecisionCoordinator(
      () => ({
        byId: {
          test: { key: 'synthetic', protocol: 'openai_chat', endpoint: 'http://localhost/saved' },
        },
        version: 1,
      }),
      async () =>
        ++calls === 1
          ? jev
          : { choices: [{ finish_reason: 'stop', message: { content: payload } }] },
    )
    expect((await coordinator.evaluate('s', 'v', config, '{}', true)).decision).toBe('deny')
    config.tier2.credentialRef = 'test'
    expect((await coordinator.evaluate('s', 'probe', config, '{}', true, 'tier2')).hint).toBeNull()
    expect(calls).toBe(2)
  })
})
