import { createHash } from 'node:crypto'
import type {
  ApprovalSecretsPush,
  ShadowHint,
  SmartConfig,
  TierConfig,
  TierId,
} from '@shared/approval-provider'
import { approvedEndpoint, postApprovalJson } from './safe-outbound'
import { providerRequest, parseScore, type Score } from './providers/protocol'

export interface TierScore extends Score {
  tier: TierId
  model: string
  protocol: TierConfig['protocol']
  latencyMs: number
  injectionSuspected: boolean
}
export interface Scoring {
  scores: TierScore[]
  hint: ShadowHint | null
  decision: ShadowHint['verdict']
  shared: boolean
}

export class DecisionCoordinator {
  private active = 0
  private readonly queue = new Set<() => void>()
  private readonly inflight = new Map<string, Promise<Scoring>>()
  private readonly controllers = new Set<AbortController>()
  private readonly recent = new Map<string, number[]>()
  constructor(
    private secrets: () => ApprovalSecretsPush,
    private post = postApprovalJson,
  ) {}
  reset(): void {
    for (const controller of this.controllers) controller.abort()
    this.inflight.clear()
    this.recent.clear()
  }
  private async slot(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (this.active < 4) {
      this.active++
      return
    }
    if (this.queue.size >= 16) throw Error('Approval queue full')
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        this.queue.delete(wake)
        reject(Error('Approval deadline exceeded'))
      }
      const wake = () => {
        this.queue.delete(wake)
        signal.removeEventListener('abort', cancel)
        resolve()
      }
      this.queue.add(wake)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }
  private async score(
    config: TierConfig,
    tier: TierId,
    state: string,
    signal: AbortSignal,
  ): Promise<TierScore> {
    const started = Date.now(),
      endpoint = approvedEndpoint(config.endpoint).href
    const headers: Record<string, string> = {}
    if (config.protocol === 'anthropic_messages') headers['anthropic-version'] = '2023-06-01'
    if (config.credentialRef !== null) {
      const credential = this.secrets().byId[config.credentialRef]
      if (
        !credential ||
        credential.endpoint !== endpoint ||
        credential.protocol !== config.protocol
      )
        throw Error('Missing bound credential')
      if (config.protocol === 'anthropic_messages') headers['x-api-key'] = credential.key
      else headers.Authorization = 'Bearer ' + credential.key
    }
    const raw = await this.post(endpoint, headers, providerRequest(config, state), signal)
    signal.throwIfAborted()
    const score = parseScore(config, raw)
    return {
      ...score,
      tier,
      model: config.model,
      protocol: config.protocol,
      latencyMs: Date.now() - started,
      injectionSuspected: score.injectionRisk >= config.injectionThreshold,
    }
  }
  async evaluate(
    subject: string,
    fingerprint: string,
    config: SmartConfig,
    state: string,
    complete: boolean,
    probe?: TierId,
  ): Promise<Scoring> {
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          subject,
          fingerprint,
          config,
          state,
          complete,
          this.secrets().version,
          probe,
        ]),
      )
      .digest('hex')
    const running = this.inflight.get(key)
    if (running) return { ...(await running), shared: true }
    const now = Date.now()
    for (const [id, times] of this.recent) if (times.at(-1)! < now - 10000) this.recent.delete(id)
    const times = (this.recent.get(subject) ?? []).filter((ts) => ts > now - 10000)
    if (times.length >= 10 || this.inflight.size >= 20)
      return { scores: [], decision: 'ask', hint: null, shared: false }
    this.recent.set(subject, [...times, now])
    const work = this.run(config, state, complete, probe)
    this.inflight.set(key, work)
    try {
      return await work
    } finally {
      if (this.inflight.get(key) === work) this.inflight.delete(key)
    }
  }
  private async run(
    config: SmartConfig,
    state: string,
    complete: boolean,
    probe?: TierId,
  ): Promise<Scoring> {
    const controller = new AbortController()
    this.controllers.add(controller)
    const { signal } = controller
    // One absolute budget includes queueing, DNS and both inference requests.
    const total = probe
      ? config[probe].timeoutMs
      : config.tier1.timeoutMs + (config.tier2.enabled ? config.tier2.timeoutMs : 0)
    const timer = setTimeout(() => controller.abort(), total)
    let acquired = false
    const scores: TierScore[] = []
    let hint: ShadowHint | null = null
    let decision: ShadowHint['verdict'] = 'ask'
    try {
      await this.slot(signal)
      acquired = true
      for (const tier of (probe ? [probe] : ['tier1', 'tier2']) as TierId[]) {
        const t = config[tier]
        if (!probe && !t.enabled) break
        const timeout = setTimeout(() => controller.abort(), t.timeoutMs)
        let abort: () => void = () => {}
        try {
          const cancelled = new Promise<never>((_, reject) => {
            abort = () => reject(Error('Deadline exceeded'))
            signal.addEventListener('abort', abort, { once: true })
          })
          signal.throwIfAborted()
          const s = await Promise.race([this.score(t, tier, state, signal), cancelled])
          scores.push(s)
          hint = {
            tier,
            model: t.model,
            verdict: s.verdict,
            confidence: s.confidence,
            injectionSuspected: s.injectionSuspected,
          }
          if (!complete || s.injectionSuspected) break
          if (
            (s.verdict === 'allow' && s.confidence >= t.allowConfidenceThreshold) ||
            (s.verdict === 'deny' && s.confidence >= t.denyConfidenceThreshold)
          ) {
            decision = s.verdict
            break
          }
        } finally {
          clearTimeout(timeout)
          signal.removeEventListener('abort', abort)
        }
      }
    } catch {
      decision = 'ask'
      if (!scores.length) hint = null
    } finally {
      clearTimeout(timer)
      this.controllers.delete(controller)
      if (acquired) {
        const next = this.queue.values().next().value
        if (next) next()
        else this.active--
      }
    }
    return { scores, decision, hint, shared: false }
  }
}
