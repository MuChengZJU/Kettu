import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import type { ApprovalSecretsPush } from '@shared/approval-provider'
import { ApprovalSecrets } from './approval-secrets'

const input = {
  label: 'test',
  endpoint: 'http://127.0.0.1:8787/custom',
  protocol: 'jev_decisions',
  key: 'synthetic-value',
} as const
describe('approval credential storage', () => {
  it('replaces child snapshots on rotation and deletion without daemon persistence', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'approval-memory-'))
    try {
      const pushes: ApprovalSecretsPush[] = []
      const store = await ApprovalSecrets.load(dir, null, (p) => pushes.push(p))
      const [meta] = await store.upsert(input)
      expect(JSON.stringify(meta)).not.toContain(input.key)
      await store.upsert({ ...input, id: meta!.id, key: 'rotated-test-value' })
      await store.delete(meta!.id)
      expect(pushes.map((p) => p.version)).toEqual([2, 3, 4])
      expect(pushes.at(-1)?.byId).toEqual({})
      expect(await readdir(dir)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('requires a secure cipher and restricts access to the encrypted file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'approval-encrypted-'))
    const cipher = {
      available: async () => true,
      plainText: () => false,
      encrypt: async (s: string) => Buffer.from(s.split('').reverse().join('')),
      decrypt: async (b: Buffer) => ({
        result: b.toString().split('').reverse().join(''),
        shouldReEncrypt: false,
      }),
    }
    try {
      const store = await ApprovalSecrets.load(dir, cipher, () => {})
      await store.upsert(input)
      const file = join(dir, 'approval-secrets.json')
      expect((await stat(file)).mode & 0o777).toBe(0o600)
      expect(await readFile(file, 'utf8')).not.toContain(input.key)
      expect((await ApprovalSecrets.load(dir, cipher, () => {})).push().byId).toEqual(
        store.push().byId,
      )
      const unavailable = ApprovalSecrets.load(dir, { ...cipher, plainText: () => true }, () => {})
      if (process.platform === 'linux') {
        const encrypted = await readFile(file)
        const memory = await unavailable
        expect(memory.list()).toEqual([])
        await memory.upsert(input)
        expect(await readFile(file)).toEqual(encrypted)
      } else await expect(unavailable).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
