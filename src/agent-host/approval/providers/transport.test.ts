import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import { DEFAULT_SMART, PROVIDER_PROTOCOLS } from '@shared/approval-provider'
import { DecisionCoordinator } from '../decision-coordinator'

it('uses each saved protocol against the custom route with a fixed test state', async () => {
  const observed: string[] = []
  const text = JSON.stringify({
    decision: 'allow',
    confidence: 0.95,
    injection_risk: 0.01,
    reason: 'OK',
  })
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString())
    observed.push(req.url ?? '')
    const answer = body.questions
      ? {
          answers: {
            verdict: {
              type: 'choice',
              choice: 'allow',
              confidence: 0.95,
              probabilities: { allow: 0.95, ask: 0.04, deny: 0.01 },
            },
            is_prompt_injection: { type: 'noul', noul: 0.01 },
          },
        }
      : body.system
        ? { stop_reason: 'end_turn', content: [{ type: 'text', text }] }
        : { choices: [{ finish_reason: 'stop', message: { content: text } }] }
    res.end(JSON.stringify(answer))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('Missing test address')
    const endpoint = 'http://127.0.0.1:' + addr.port + '/magpie/custom'
    const coordinator = new DecisionCoordinator(() => ({ byId: {}, version: 0 }))
    for (const protocol of PROVIDER_PROTOCOLS) {
      const config = {
        ...DEFAULT_SMART,
        tier1: { ...DEFAULT_SMART.tier1, enabled: true, endpoint, protocol },
      }
      const result = await coordinator.evaluate('s', 'v', config, '{}', true, 'tier1')
      expect(result.hint?.verdict).toBe('allow')
    }
    expect(observed).toEqual(Array(3).fill('/magpie/custom'))
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
