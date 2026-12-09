import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  PROVIDER_PROTOCOLS,
  type ApprovalSecretsPush,
  type CredentialInput,
  type CredentialMeta,
} from '@shared/approval-provider'
import { approvedEndpoint } from '../agent-host/approval/safe-outbound'
import { readJsonFile, writeFileAtomic } from './json-file'
import { createLogger } from './log'
import type { IdentityCipher } from './remote-identity'

function checked(input: CredentialInput): CredentialInput {
  if (
    !input ||
    typeof input.label !== 'string' ||
    !input.label.trim() ||
    input.label.length > 80 ||
    !PROVIDER_PROTOCOLS.includes(input.protocol) ||
    typeof input.endpoint !== 'string' ||
    input.endpoint.length > 2048 ||
    typeof input.key !== 'string' ||
    !/^[!-~]{1,4096}$/.test(input.key)
  )
    throw Error('Invalid approval credential')
  return {
    label: input.label.trim(),
    key: input.key,
    protocol: input.protocol,
    endpoint: approvedEndpoint(input.endpoint).href,
  }
}
export class ApprovalSecrets {
  private records = new Map<string, CredentialInput>()
  private version = 1
  private queue = Promise.resolve()
  private constructor(
    private file: string,
    private cipher: IdentityCipher | null,
    private changed: (push: ApprovalSecretsPush) => void,
  ) {}
  static async load(
    dataPath: string,
    cipher: IdentityCipher | null,
    changed: (push: ApprovalSecretsPush) => void,
  ): Promise<ApprovalSecrets> {
    const store = new ApprovalSecrets(join(dataPath, 'approval-secrets.json'), cipher, changed)
    if (!cipher) return store
    const saved = await readJsonFile(store.file)
    if (saved.kind === 'missing') return store
    if (
      saved.kind !== 'ok' ||
      !saved.value ||
      typeof saved.value !== 'object' ||
      !('version' in saved.value) ||
      saved.value.version !== 1 ||
      !('payload' in saved.value) ||
      typeof saved.value.payload !== 'string'
    )
      throw Error('Invalid encrypted approval credentials')
    if (!(await cipher.available()) || cipher.plainText()) {
      if (process.platform !== 'linux') throw Error('Secure storage is unavailable')
      createLogger('approval-secrets').warn(
        'Secure storage unavailable. Using memory-only approval credentials.',
      )
      store.cipher = null
      return store
    }
    const { result } = await cipher.decrypt(Buffer.from(saved.value.payload, 'base64'))
    const rows = JSON.parse(result) as Record<string, CredentialInput>
    for (const [id, row] of Object.entries(rows)) store.records.set(id, checked(row))
    return store
  }
  list(): CredentialMeta[] {
    return [...this.records].map(([id, { label, endpoint, protocol }]) => ({
      id,
      label,
      endpoint,
      protocol,
      keyHint: '••••',
    }))
  }
  push(): ApprovalSecretsPush {
    return {
      version: this.version,
      byId: Object.fromEntries(
        [...this.records].map(([id, { endpoint, protocol, key }]) => [
          id,
          { endpoint, protocol, key },
        ]),
      ),
    }
  }
  upsert(input: CredentialInput): Promise<CredentialMeta[]> {
    if (input.id !== undefined && (typeof input.id !== 'string' || !input.id.trim()))
      return Promise.reject(Error('Invalid approval credential id'))
    const row = checked(input)
    const id = input.id ?? randomUUID()
    return this.edit((next) => {
      if (input.id && !next.has(id)) throw Error('Unknown approval credential')
      next.set(id, row)
    })
  }
  delete(id: string): Promise<CredentialMeta[]> {
    return this.edit((next) => {
      next.delete(id)
    })
  }
  private edit(change: (next: Map<string, CredentialInput>) => void): Promise<CredentialMeta[]> {
    const operation = this.queue.then(async () => {
      const next = new Map(this.records)
      change(next)
      if (this.cipher) {
        if (!(await this.cipher.available()) || this.cipher.plainText())
          throw Error('Secure storage is unavailable')
        const payload = (
          await this.cipher.encrypt(JSON.stringify(Object.fromEntries(next)))
        ).toString('base64')
        await writeFileAtomic(this.file, JSON.stringify({ version: 1, payload }), 0o600)
      }
      this.records = next
      this.version++
      this.changed(this.push())
    })
    this.queue = operation.catch(() => {})
    return operation.then(() => this.list())
  }
}
