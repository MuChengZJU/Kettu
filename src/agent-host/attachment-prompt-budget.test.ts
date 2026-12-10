import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { Attachments, sendAttachment } from './attachments'

it('uses the readable protected-path copy in both the budget fallback and its notice', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'kettu-protected-budget-'))
  const store = new Attachments({ userDataPath: root, log: () => {} })
  try {
    await store.load()
    const original = path.join(root, 'protected.txt')
    const contents = '附件'.repeat(100)
    await writeFile(original, contents)
    const attachment = await store.addPath(original, 'file', null)
    const copy = path.join(store.sentFolder, 'readable.txt')
    const result = await sendAttachment(
      store,
      store.get(attachment.id),
      {
        image: false,
        audio: false,
        embeddedContext: true,
      },
      {
        maxInlineBytes: 64,
        linkNotice: true,
        async copyProtectedPath(file, folder) {
          await mkdir(folder, { recursive: true })
          await copyFile(file, copy)
          return copy
        },
      },
    )
    const uri = pathToFileURL(copy).href
    expect(result.block).toMatchObject({ type: 'resource_link', uri })
    expect(result.changes).toMatchObject({ sent: 'linked', uri, size: Buffer.byteLength(contents) })
    expect(result.notice).toContain(copy)
    expect(result.notice).not.toContain(original)
    expect(await readFile(copy, 'utf8')).toBe(contents)
  } finally {
    await store.flush()
    await rm(root, { recursive: true, force: true })
  }
})
