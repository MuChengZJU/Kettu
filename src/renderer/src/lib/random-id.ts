export interface RandomIdCrypto {
  randomUUID?: () => string
  getRandomValues?: (array: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>
}

function formatUuidV4(bytes: Uint8Array): string {
  // RFC 4122 section 4.4: version 4 (0100) and variant 1 (10xx).
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  let hex = ''
  for (let i = 0; i < 16; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0')
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/**
 * Generates a unique identifier, preferring `crypto.randomUUID()` and falling back to an
 * RFC 4122 v4 UUID via `crypto.getRandomValues()` when running in a non-secure context (e.g.
 * plain HTTP over LAN/Tailscale). Never throws.
 */
export function randomId(source: RandomIdCrypto | null | undefined = globalThis.crypto): string {
  if (typeof source?.randomUUID === 'function') {
    try {
      return source.randomUUID()
    } catch {
      // Fall through to getRandomValues if randomUUID is blocked or throws.
    }
  }
  if (typeof source?.getRandomValues === 'function') {
    try {
      const bytes = new Uint8Array(16)
      source.getRandomValues(bytes)
      return formatUuidV4(bytes)
    } catch {
      // Fall through to timestamp + Math.random fallback.
    }
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`
}
