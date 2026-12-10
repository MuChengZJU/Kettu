import { describe, it, expect } from 'vitest'
import { approvedEndpoint, permittedAddress } from './safe-outbound'

describe('approval egress', () => {
  it.each(['127.0.0.1', '::1', '10.1.2.3', '192.168.1.2', '100.67.8.9', 'fd7a:115c:a1e0::1'])(
    'permits configured local peer %s',
    (ip) => expect(permittedAddress(ip)).toBe(true),
  )
  it.each([
    '169.254.169.254',
    '169.254.1.1',
    '100.100.100.200',
    'fe80::1',
    '::ffff:a9fe:a9fe',
    '::ffff:6464:64c8',
    'fd00:ec2::254',
  ])('rejects reserved address %s', (ip) => expect(permittedAddress(ip)).toBe(false))
  it.each([
    'http://0xa9fea9fe/a',
    'file:///tmp/f',
    'http://user@localhost/a',
    'http://metadata.google.internal./',
  ])('rejects endpoint %s', (url) => expect(() => approvedEndpoint(url)).toThrow())
})
