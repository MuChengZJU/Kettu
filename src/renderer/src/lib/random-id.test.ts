import { describe, expect, it, vi } from 'vitest'
import { randomId } from './random-id'

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('randomId', () => {
  it('uses crypto.randomUUID directly when available', () => {
    const fixed = '11111111-2222-4333-8444-555555555555'
    const randomUUID = vi.fn(() => fixed)
    const getRandomValues = vi.fn()

    expect(randomId({ randomUUID, getRandomValues })).toBe(fixed)
    expect(randomUUID).toHaveBeenCalledTimes(1)
    expect(getRandomValues).not.toHaveBeenCalled()
  })

  it('falls back to an RFC 4122 v4 UUID via getRandomValues when randomUUID is unavailable', () => {
    const getRandomValues = vi.fn((array: Uint8Array<ArrayBuffer>) =>
      globalThis.crypto.getRandomValues(array),
    )

    const id = randomId({ getRandomValues })
    expect(id).toMatch(UUID_V4_RE)
    expect(getRandomValues).toHaveBeenCalledTimes(1)
  })

  it('sets RFC 4122 version 4 and variant 10xx bits for extreme byte inputs', () => {
    const zeroId = randomId({
      getRandomValues: (array) => array.fill(0x00),
    })
    expect(zeroId).toBe('00000000-0000-4000-8000-000000000000')
    expect(zeroId).toMatch(UUID_V4_RE)

    const maxId = randomId({
      getRandomValues: (array) => array.fill(0xff),
    })
    expect(maxId).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff')
    expect(maxId).toMatch(UUID_V4_RE)
  })

  it('falls back to getRandomValues if randomUUID throws', () => {
    const id = randomId({
      randomUUID: () => {
        throw new Error('blocked')
      },
      getRandomValues: (array) => array.fill(0xab),
    })
    expect(id).toMatch(UUID_V4_RE)
  })

  it('falls back cleanly without throwing when crypto APIs are unavailable', () => {
    const fromNull = randomId(null)
    const fromEmpty = randomId({})
    const fromBroken = randomId({
      getRandomValues: () => {
        throw new Error('unavailable')
      },
    })

    for (const id of [fromNull, fromEmpty, fromBroken]) {
      expect(typeof id).toBe('string')
      expect(id.length).toBeGreaterThan(8)
    }
  })

  it('returns a valid UUID with default globalThis.crypto', () => {
    expect(randomId()).toMatch(UUID_V4_RE)
  })
})
