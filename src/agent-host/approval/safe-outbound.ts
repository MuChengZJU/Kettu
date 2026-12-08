import { lookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'

const blocked = new BlockList()
for (const [network, bits] of [
  ['0.0.0.0', 8],
  ['169.254.0.0', 16],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(network, bits, 'ipv4')
blocked.addAddress('100.100.100.200', 'ipv4')
for (const [network, bits] of [
  ['fe80::', 10],
  ['ff00::', 8],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2002::', 16],
  ['2001::', 32],
  ['::', 96],
] as const)
  blocked.addSubnet(network, bits, 'ipv6')
blocked.addAddress('fd00:ec2::254', 'ipv6')

export function permittedAddress(ip: string): boolean {
  if (ip === '::1') return true
  const family = isIP(ip)
  return !!family && !ip.includes('%') && !blocked.check(ip, family === 4 ? 'ipv4' : 'ipv6')
}
export function approvedEndpoint(value: string): URL {
  const url = new URL(value)
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    [...url.searchParams].some(
      ([key, value]) => !/^(api-version|version)$/i.test(key) || !/^[\w.-]+$/.test(value),
    ) ||
    host === 'metadata.google.internal' ||
    (isIP(host) && !permittedAddress(host))
  )
    throw Error('Invalid approval provider endpoint')
  return url
}
export async function postApprovalJson(
  endpoint: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  const url = approvedEndpoint(endpoint)
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  signal.throwIfAborted()
  const addresses = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await lookup(hostname, { all: true, verbatim: true })
  signal.throwIfAborted()
  if (!addresses.length || addresses.some((row) => !permittedAddress(row.address)))
    throw Error('Blocked approval provider address')
  const pinnedFamily = { autoSelectFamily: false }
  for (const peer of addresses) {
    signal.throwIfAborted()
    try {
      return await new Promise((resolve, reject) => {
        const request = url.protocol === 'https:' ? httpsRequest : httpRequest
        const req = request(
          url,
          {
            method: 'POST',
            agent: false,
            signal,
            family: peer.family,
            ...pinnedFamily,
            lookup: (_name, opts, done) =>
              opts.all ? done(null, [peer]) : done(null, peer.address, peer.family),
            headers: { ...headers, 'content-type': 'application/json', accept: 'application/json' },
          },
          (res) => {
            if (res.statusCode !== 200) {
              res.destroy()
              reject(Error('Provider HTTP failure'))
              return
            }
            const chunks: Buffer[] = []
            let size = 0
            res.on('error', () => reject(Error('Provider read failed')))
            res.on('data', (chunk: Buffer) => {
              size += chunk.length
              if (size > 65536) {
                res.destroy()
                reject(Error('Provider response too large'))
                return
              }
              chunks.push(chunk)
            })
            res.on('end', () => {
              try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown)
              } catch {
                reject(Error('Invalid provider JSON'))
              }
            })
          },
        )
        req.on('error', reject)
        req.end(JSON.stringify(body))
      })
    } catch (error) {
      if (
        !['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        throw error
    }
  }
  throw Error('Provider connection failed')
}
