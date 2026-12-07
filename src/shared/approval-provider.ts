export const PROVIDER_PROTOCOLS = ['jev_decisions', 'openai_chat', 'anthropic_messages'] as const
export type ApprovalProtocol = (typeof PROVIDER_PROTOCOLS)[number]

export interface CredentialInput {
  id?: string
  label: string
  endpoint: string
  protocol: ApprovalProtocol
  key: string
}
export interface CredentialMeta {
  id: string
  label: string
  endpoint: string
  protocol: ApprovalProtocol
  keyHint: string
}
export interface ApprovalSecretsPush {
  version: number
  byId: Record<string, { endpoint: string; protocol: ApprovalProtocol; key: string }>
}

export type TierId = 'tier1' | 'tier2'
export interface TierConfig {
  enabled: boolean
  protocol: ApprovalProtocol
  endpoint: string
  model: string
  credentialRef: string | null
  timeoutMs: number
  allowConfidenceThreshold: number
  denyConfidenceThreshold: number
  injectionThreshold: number
}
export interface SmartConfig {
  shadowMode: boolean
  tier1: TierConfig
  tier2: TierConfig
}
export interface ShadowHint {
  verdict: 'allow' | 'ask' | 'deny'
  tier: TierId
  model: string
  confidence: number
  injectionSuspected: boolean
}
const tierDefaults: TierConfig = {
  enabled: false,
  protocol: 'jev_decisions',
  endpoint: 'https://openrouter.ai/api/alpha/decisions',
  model: 'typesafe/jev-1.13',
  credentialRef: null,
  timeoutMs: 2000,
  allowConfidenceThreshold: 0.85,
  denyConfidenceThreshold: 0.9,
  injectionThreshold: 0.25,
}
export const DEFAULT_SMART: SmartConfig = {
  shadowMode: true,
  tier1: tierDefaults,
  tier2: { ...tierDefaults, protocol: 'openai_chat', model: '', endpoint: '', timeoutMs: 4000 },
}
export function smartConfig(value: unknown, base = DEFAULT_SMART): SmartConfig {
  function record(v: unknown, keys: string[]): Record<string, unknown> {
    if (
      !v ||
      typeof v !== 'object' ||
      Array.isArray(v) ||
      Object.keys(v).some((key) => !keys.includes(key))
    )
      throw Error('Invalid smart approval field')
    return v as Record<string, unknown>
  }
  const patch = record(value ?? {}, Object.keys(DEFAULT_SMART))
  function tier(id: TierId): TierConfig {
    const t = { ...base[id], ...record(patch[id] ?? {}, Object.keys(tierDefaults)) }
    if (
      typeof t.enabled !== 'boolean' ||
      !PROVIDER_PROTOCOLS.includes(t.protocol) ||
      (id === 'tier2' && t.protocol === 'jev_decisions') ||
      typeof t.model !== 'string' ||
      t.model.length > 200 ||
      typeof t.endpoint !== 'string' ||
      t.endpoint.length > 2048 ||
      (t.credentialRef !== null &&
        (typeof t.credentialRef !== 'string' || !/^[\w-]{1,128}$/.test(t.credentialRef))) ||
      !Number.isInteger(t.timeoutMs) ||
      t.timeoutMs < (id === 'tier1' ? 300 : 500) ||
      t.timeoutMs > (id === 'tier1' ? 15000 : 30000) ||
      ![t.allowConfidenceThreshold, t.denyConfidenceThreshold].every(
        (v) => Number.isFinite(v) && v >= 0.5 && v <= 0.99,
      ) ||
      !Number.isFinite(t.injectionThreshold) ||
      t.injectionThreshold < 0.05 ||
      t.injectionThreshold > 0.95
    )
      throw Error('Invalid approval tier configuration')
    return t
  }
  const shadowMode = patch.shadowMode === undefined ? base.shadowMode : patch.shadowMode
  if (typeof shadowMode !== 'boolean') throw Error('Invalid shadow mode')
  return { shadowMode, tier1: tier('tier1'), tier2: tier('tier2') }
}
