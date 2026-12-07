import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_PROMPT_WIRE_BYTES, ANTIGRAVITY_RPC_ENVELOPE_BYTES } from '@shared/attachments'
import {
  Attachments,
  linkedAttachmentNotice,
  sendAttachment,
  serializedPromptBlockBytes,
  toArrayBuffer,
} from './attachments'

const AGY_BUDGET = ANTIGRAVITY_PROMPT_WIRE_BYTES - ANTIGRAVITY_RPC_ENVELOPE_BYTES
const FULL_PROMPT_CAPS = { image: true, audio: false, embeddedContext: true }
const INLINE_ONLY_CAPS = { image: true, audio: false, embeddedContext: false }

function pngBytes(size: number): Buffer {
  const buf = Buffer.alloc(size, 0x41)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  return buf
}

describe('attachments 64 KiB inline budget', () => {
  const dirs: string[] = []

  async function makeDir(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-att-test-'))
    dirs.push(dir)
    return dir
  }

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('degrades >64 KiB image and pasted text to resource_link with readable local path notice', async () => {
    const dir = await makeDir()
    const store = new Attachments({ userDataPath: dir, log: () => {} })
    await store.load()

    const largePng = pngBytes(55_000) // ~73.3 KiB base64
    const imgView = await store.add(
      {
        bytes: toArrayBuffer(largePng),
        mimeType: 'image/png',
        name: 'large.png',
      },
      null,
    )
    const imgRecord = store.get(imgView.id)
    const imgSent = await sendAttachment(store, imgRecord, FULL_PROMPT_CAPS, {
      maxInlineBytes: AGY_BUDGET,
      linkNotice: true,
    })
    expect(imgSent.block.type).toBe('resource_link')
    expect(imgSent.changes.sent).toBe('linked')
    expect(imgSent.changes.blob).toBe(imgRecord.hash)
    expect(imgSent.changes.uri).toMatch(/^file:\/\//)
    expect(imgSent.notice).toContain('large.png')
    expect(imgSent.notice).toContain(fileURLToPath(imgSent.changes.uri!))
    expect(await readFile(fileURLToPath(imgSent.changes.uri!))).toEqual(largePng)

    // Small image stays inline.
    const smallPng = pngBytes(4_000)
    const smallView = await store.add(
      {
        bytes: toArrayBuffer(smallPng),
        mimeType: 'image/png',
        name: 'small.png',
      },
      null,
    )
    const smallSent = await sendAttachment(store, store.get(smallView.id), FULL_PROMPT_CAPS, {
      maxInlineBytes: AGY_BUDGET,
      linkNotice: true,
    })
    expect(smallSent.block.type).toBe('image')
    expect(smallSent.changes.sent).toBe('image')
    expect(smallSent.notice).toBeUndefined()

    // Large pasted text degrades regardless of embeddedContext.
    const largeText = Buffer.from('x'.repeat(70_000), 'utf8')
    const textView = await store.add(
      {
        bytes: toArrayBuffer(largeText),
        mimeType: 'text/plain',
        name: 'paste.txt',
      },
      null,
    )
    const textSentEmbedded = await sendAttachment(store, store.get(textView.id), FULL_PROMPT_CAPS, {
      maxInlineBytes: AGY_BUDGET,
      linkNotice: true,
    })
    expect(textSentEmbedded.block.type).toBe('resource_link')
    expect(textSentEmbedded.changes.sent).toBe('linked')
    expect(textSentEmbedded.notice).toContain('paste.txt')

    const textSentInline = await sendAttachment(store, store.get(textView.id), INLINE_ONLY_CAPS, {
      maxInlineBytes: AGY_BUDGET,
      linkNotice: true,
    })
    expect(textSentInline.block.type).toBe('resource_link')
    expect(textSentInline.changes.sent).toBe('linked')
    expect(textSentInline.changes.uri).toMatch(/^file:\/\//)
    expect(textSentInline.notice).toContain(fileURLToPath(textSentInline.changes.uri!))
  })

  it('degrades 100 KiB granted text file under maxInlineBytes while keeping default embed without cap', async () => {
    const dir = await makeDir()
    const store = new Attachments({ userDataPath: dir, log: () => {} })
    await store.load()

    const filePath = path.join(dir, 'big-log.txt')
    await writeFile(filePath, 'a'.repeat(100_000), 'utf8')
    store.grant([{ grantId: 'grant-1', path: filePath, kind: 'file' }])
    const view = await store.add({ grantId: 'grant-1' }, null)
    const record = store.get(view.id)

    const capped = await sendAttachment(store, record, FULL_PROMPT_CAPS, {
      maxInlineBytes: AGY_BUDGET,
      linkNotice: true,
    })
    expect(capped.block.type).toBe('resource_link')
    expect(capped.changes.sent).toBe('linked')
    expect(capped.notice).toContain(filePath)

    // Without maxInlineBytes (e.g. claude-code / codex), 100 KiB text file stays embedded.
    const uncapped = await sendAttachment(store, record, FULL_PROMPT_CAPS)
    expect(uncapped.block.type).toBe('resource')
    expect(uncapped.changes.sent).toBe('embedded')
    expect(uncapped.notice).toBeUndefined()
  })

  it('saves raw bytes via sentBytes and computes serialized wire size', async () => {
    const dir = await makeDir()
    const store = new Attachments({ userDataPath: dir, log: () => {} })
    await store.load()

    const raw = pngBytes(1024)
    const uri = await store.sentBytes(raw, 'image/png', 'shot.png')
    expect(uri).toMatch(/^file:\/\/.*\.png$/)
    expect(await readFile(fileURLToPath(uri))).toEqual(raw)

    const notice = linkedAttachmentNotice({
      name: 'shot.png',
      uri,
      mimeType: 'image/png',
      size: raw.byteLength,
    })
    expect(notice).toContain(fileURLToPath(uri))
    expect(serializedPromptBlockBytes({ type: 'text', text: notice })).toBeGreaterThan(
      Buffer.byteLength(notice, 'utf8'),
    )
  })
})
