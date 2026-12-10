import { mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ApprovalAuditLog, redactSecrets, type AuditWriter } from './audit'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-approval-audit-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('ApprovalAuditLog', () => {
  it('redacts secrets in commands and targets before persisting', async () => {
    const dir = await makeTempDir()
    const audit = new ApprovalAuditLog({ dirPath: dir })
    const raw =
      'curl -H "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig" https://alice:s3cr3t@api.example.com OPENAI_API_KEY=sk-proj-1234567890abcdef'
    expect(redactSecrets(raw)).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(redactSecrets(raw)).not.toContain('s3cr3t')
    expect(redactSecrets(raw)).not.toContain('sk-proj-1234567890abcdef')

    const seen: string[] = []
    const unsub = audit.subscribe((ev) => seen.push(ev.redactedTarget))

    const res = await audit.record({
      requestId: 'req-1',
      stage: 'auto_approved',
      policyVersion: 1,
      hostId: 'local',
      sessionId: 's1',
      rootSessionId: 's1',
      origin: 'user',
      harness: 'pi',
      agentId: 'pi',
      mode: 'default',
      toolName: 'bash',
      effectKind: 'execute',
      mcpServer: null,
      mcpTool: null,
      redactedTarget: raw,
      decisionSource: 'l1:safe_command',
      ruleId: 'l1:safe_command',
      redlineCode: null,
      manualOnce: false,
      actor: 'engine',
      deviceId: null,
      explanation: '安全只读命令',
    })
    unsub()

    expect(res.ok).toBe(true)
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(seen[0]).not.toContain('sk-proj-1234567890abcdef')

    const recent = await audit.readRecent(10)
    expect(recent).toHaveLength(1)
    expect(recent[0]!.redactedTarget).toContain('[REDACTED]')
  })

  it('rotates audit files when size exceeds maxFileBytes', async () => {
    const dir = await makeTempDir()
    const audit = new ApprovalAuditLog({
      dirPath: dir,
      maxFileBytes: 400,
      maxRotatedFiles: 3,
    })

    for (let i = 0; i < 6; i++) {
      const res = await audit.record({
        requestId: `req-${i}`,
        stage: 'auto_approved',
        policyVersion: 1,
        hostId: 'local',
        sessionId: 's1',
        rootSessionId: 's1',
        origin: 'user',
        harness: 'pi',
        agentId: 'pi',
        mode: 'default',
        toolName: 'read',
        effectKind: 'read',
        mcpServer: null,
        mcpTool: null,
        redactedTarget: `/repo/file-${i}.ts`,
        decisionSource: 'l1:safe_read',
        ruleId: 'l1:safe_read',
        redlineCode: null,
        manualOnce: false,
        actor: 'engine',
        deviceId: null,
        explanation: '安全只读',
      })
      expect(res.ok).toBe(true)
    }

    const files = await readdir(dir)
    expect(files).toContain('audit.jsonl')
    expect(files).toContain('audit.jsonl.1')
    expect(files).not.toContain('audit.jsonl.3')
  })

  it('marks itself unhealthy when the writer fails with ENOSPC', async () => {
    const failingWriter: AuditWriter = {
      async appendLine() {
        const err = new Error('ENOSPC: no space left on device') as NodeJS.ErrnoException
        err.code = 'ENOSPC'
        throw err
      },
      async sizeOf() {
        return 0
      },
      async rotate() {},
      async readTail() {
        return ''
      },
    }

    const errors: unknown[] = []
    const audit = new ApprovalAuditLog({
      dirPath: '/nonexistent',
      writer: failingWriter,
      onError: (err) => errors.push(err),
    })

    expect(audit.isHealthy()).toBe(true)
    const res = await audit.record({
      requestId: 'req-fail',
      stage: 'auto_approved',
      policyVersion: 1,
      hostId: 'local',
      sessionId: 's1',
      rootSessionId: 's1',
      origin: 'user',
      harness: 'pi',
      agentId: 'pi',
      mode: 'default',
      toolName: 'read',
      effectKind: 'read',
      mcpServer: null,
      mcpTool: null,
      redactedTarget: '/repo/a.ts',
      decisionSource: 'l1:safe_read',
      ruleId: 'l1:safe_read',
      redlineCode: null,
      manualOnce: false,
      actor: 'engine',
      deviceId: null,
      explanation: '安全只读',
    })

    expect(res.ok).toBe(false)
    expect(audit.isHealthy()).toBe(false)
    expect(errors).toHaveLength(1)
  })
})
