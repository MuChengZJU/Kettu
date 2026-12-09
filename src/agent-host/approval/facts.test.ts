import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildApprovalFacts,
  extractCommandFact,
  normalizeMcpToolName,
  realpathWithMissingTail,
} from './facts'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-approval-facts-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('normalizeMcpToolName', () => {
  it('normalizes agy-fast names across ACP, Pi, and DSH formats', () => {
    expect(normalizeMcpToolName('mcp_agy-fast_fast_batch_search')).toMatchObject({
      canonicalServer: 'agy-fast',
      tool: 'batch_search',
    })
    expect(normalizeMcpToolName('mcp__agy_fast__read_slices')).toMatchObject({
      canonicalServer: 'agy-fast',
      tool: 'read_slices',
    })
    expect(normalizeMcpToolName('mcp__agy_fast__apply_edits_1a2b3c4d')).toMatchObject({
      canonicalServer: 'agy-fast',
      tool: 'apply_edits',
    })
    expect(normalizeMcpToolName('mcp__context7__query_docs', ['context7'])).toMatchObject({
      canonicalServer: 'context7',
      tool: 'query_docs',
    })
  })
})

describe('extractCommandFact', () => {
  it('preserves exact argv when provided as string[]', () => {
    const { fact } = extractCommandFact(['git', 'status', '--short'], '/repo', 'posix')
    expect(fact.argv).toEqual(['git', 'status', '--short'])
    expect(fact.steps).toEqual([['git', 'status', '--short']])
    expect(fact.parseState).toBe('clean')
  })

  it('parses clean compound commands without marking them opaque', () => {
    const { fact } = extractCommandFact('cd src && git status && pnpm typecheck', '/repo', 'posix')
    expect(fact.parseState).toBe('compound_clean')
    expect(fact.steps).toEqual([
      ['cd', 'src'],
      ['git', 'status'],
      ['pnpm', 'typecheck'],
    ])
  })

  it('marks command substitution and unclosed quotes as opaque or unparseable', () => {
    expect(extractCommandFact('echo $(cat ~/.ssh/id_rsa)', '/repo', 'posix').fact.parseState).toBe(
      'opaque_compound',
    )
    expect(extractCommandFact('echo "unterminated', '/repo', 'posix').fact.parseState).toBe(
      'unparseable',
    )
  })
})

describe('buildApprovalFacts', () => {
  it('uses the exact lazy MCP origin for ambiguous server prefixes', async () => {
    const facts = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's',
      origin: 'user',
      toolCallId: 'tc',
      rawToolName: 'mcp_docs_admin_read',
      effectKind: 'mcp',
      cwd: null,
      knownMcpServers: ['docs_admin', 'docs'],
      mcpOrigin: { server: 'docs', tool: 'admin_read' },
    })
    expect(facts.mcp).toMatchObject({ canonicalServer: 'docs', tool: 'admin_read' })
  })

  it('unwraps agy-fast apply_edits write paths and verify command into deep-frozen facts', async () => {
    const dir = await makeTempDir()
    const facts = await buildApprovalFacts({
      harness: 'antigravity',
      agentId: 'antigravity',
      sessionId: 's1',
      origin: 'user',
      toolCallId: 'tc1',
      rawToolName: 'mcp_agy-fast_fast_apply_edits',
      effectKind: 'mcp',
      cwd: dir,
      rawArgs: {
        cwd: dir,
        edits: [{ path: 'src/index.ts', hunks: [] }],
        verify: 'pnpm typecheck',
      },
    })

    expect(Object.isFrozen(facts)).toBe(true)
    expect(Object.isFrozen(facts.paths)).toBe(true)
    expect(facts.mcp?.canonicalServer).toBe('agy-fast')
    expect(facts.mcp?.tool).toBe('apply_edits')
    expect(facts.mcp?.unwrappedEffect).toBe('write')
    expect(facts.paths.write).toHaveLength(1)
    expect(facts.paths.write[0]!.canonical).toContain('src/index.ts')
    expect(facts.commands).toHaveLength(1)
    expect(facts.commands[0]!.raw).toBe('pnpm typecheck')
  })

  it('resolves symlink targets via realpathWithMissingTail and returns null on symlink loops', async () => {
    if (process.platform === 'win32') return
    const dir = await makeTempDir()
    const targetFile = path.join(dir, 'secret.txt')
    await writeFile(targetFile, 'secret', 'utf8')
    const linkPath = path.join(dir, 'link.txt')
    await symlink(targetFile, linkPath)

    const resolved = await realpathWithMissingTail(linkPath, 'linux')
    expect(resolved).toBe(await realpathWithMissingTail(targetFile, 'linux'))

    const loopA = path.join(dir, 'loop-a')
    const loopB = path.join(dir, 'loop-b')
    await symlink(loopB, loopA)
    await symlink(loopA, loopB)
    expect(await realpathWithMissingTail(loopA, 'linux')).toBeNull()
  })
})
