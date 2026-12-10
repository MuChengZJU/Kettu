// Append-only JSONL approval audit log with secret redaction, size rotation,
// read-only subscription, and Write-Ahead failure circuit breaker.

import { randomUUID } from 'node:crypto'
import { appendFile, chmod, mkdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { AgentId, HarnessId } from '@shared/agents'
import type {
  ApprovalAnswerActor,
  ApprovalAuditStage,
  RedlineCode,
  SessionOrigin,
} from '@shared/approval'
import type { ApprovalEffectKind } from './facts'

export interface ApprovalAuditEvent {
  readonly model?: string
  readonly protocol?: string
  readonly confidence?: number
  readonly injectionRisk?: number
  readonly latencyMs?: number
  readonly shared?: boolean
  readonly scoreVerdict?: 'allow' | 'deny' | 'ask'
  readonly hintShown?: boolean
  readonly ts: string
  readonly auditId: string
  readonly requestId: string
  readonly stage: ApprovalAuditStage
  readonly policyVersion: number
  readonly hostId: string
  readonly sessionId: string
  readonly rootSessionId: string
  readonly origin: SessionOrigin
  readonly harness: HarnessId
  readonly agentId: AgentId
  readonly fullAccessRedlineCoverage?: import('@shared/agents').FullAccessRedlineCoverage
  readonly mode: string | null
  readonly toolName: string
  readonly effectKind: ApprovalEffectKind
  readonly mcpServer: string | null
  readonly mcpTool: string | null
  readonly redactedTarget: string
  readonly decisionSource: string
  readonly ruleId: string | null
  readonly redlineCode: RedlineCode | null
  readonly manualOnce: boolean
  readonly actor: ApprovalAnswerActor | 'engine' | null
  readonly deviceId: string | null
  readonly explanation: string | null
}

export type ApprovalAuditInput = Omit<ApprovalAuditEvent, 'ts' | 'auditId'> & {
  readonly ts?: string
  readonly auditId?: string
}

export type AuditRecordResult =
  | { readonly ok: true; readonly event: ApprovalAuditEvent }
  | { readonly ok: false; readonly error: string }

export interface AuditWriter {
  appendLine(filePath: string, line: string): Promise<void>
  sizeOf(filePath: string): Promise<number>
  rotate(basePath: string, maxFiles: number): Promise<void>
  readTail(filePath: string): Promise<string>
}

export interface ApprovalAuditOptions {
  readonly dirPath: string
  readonly fileName?: string
  readonly maxFileBytes?: number
  readonly maxRotatedFiles?: number
  readonly writer?: AuditWriter
  readonly onError?: (error: unknown) => void
}

const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024 // 10 MiB
const DEFAULT_MAX_ROTATED_FILES = 5
const MAX_FIELD_LEN = 1024

const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]{6,}=*/gi
const OPENAI_KEY_RE = /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{8,}\b/g
const GITHUB_TOKEN_RE = /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{8,}\b/g
const GITHUB_PAT_RE = /\bgithub_pat_[A-Za-z0-9_]{10,}\b/g
const AWS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/g
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
const URL_CREDS_RE = /([a-z][a-z0-9+.-]*:\/\/)([^:@/\s]+):([^@/\s]+)@/gi
const ENV_SECRET_RE =
  /\b([A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)[A-Z0-9_]*)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s;&|]+)/gi
const CLI_SECRET_FLAG_RE =
  /(--?(?:token|api[-_]?key|secret|password|passwd|auth|header|user|u|H)\b[=\s]+)(?:"[^"]*"|'[^']*'|[^\s;&|]+)/gi

/** Redacts common secrets, tokens, and credentials from strings before audit persistence. */
export function redactSecrets(input: string): string {
  return input
    .replace(BEARER_RE, '$1 [REDACTED]')
    .replace(OPENAI_KEY_RE, '[REDACTED_KEY]')
    .replace(GITHUB_TOKEN_RE, '[REDACTED_TOKEN]')
    .replace(GITHUB_PAT_RE, '[REDACTED_TOKEN]')
    .replace(AWS_KEY_RE, '[REDACTED_AWS_KEY]')
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(URL_CREDS_RE, '$1[REDACTED]@')
    .replace(ENV_SECRET_RE, '$1=[REDACTED]')
    .replace(CLI_SECRET_FLAG_RE, '$1[REDACTED]')
}

function stripControlChars(input: string): string {
  let out = ''
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) {
      out += ' '
    } else {
      out += input[i]!
    }
  }
  return out
}

function sanitizeField(value: string | null | undefined): string {
  if (!value) return ''
  const redacted = stripControlChars(redactSecrets(value))
  return redacted.length > MAX_FIELD_LEN ? `${redacted.slice(0, MAX_FIELD_LEN - 1)}…` : redacted
}

function sanitizeNullableField(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const cleaned = sanitizeField(value)
  return cleaned.length > 0 ? cleaned : null
}

function createFsAuditWriter(): AuditWriter {
  return {
    async appendLine(filePath: string, line: string): Promise<void> {
      const dir = path.dirname(filePath)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await appendFile(filePath, line, { encoding: 'utf8', mode: 0o600 })
      // Best-effort permission tightening on POSIX; ignore on Windows.
      if (process.platform !== 'win32') {
        await chmod(filePath, 0o600).catch(() => {})
      }
    },
    async sizeOf(filePath: string): Promise<number> {
      try {
        const st = await stat(filePath)
        return st.size
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0
        throw err
      }
    },
    async rotate(basePath: string, maxFiles: number): Promise<void> {
      const ignoreMissing = (err: unknown): void => {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return
        throw err
      }
      const keepBackups = Math.max(1, maxFiles - 1)
      // Delete oldest backup if present; propagate real filesystem failures so circuit breaker trips.
      await unlink(`${basePath}.${keepBackups}`).catch(ignoreMissing)
      for (let i = keepBackups - 1; i >= 1; i--) {
        await rename(`${basePath}.${i}`, `${basePath}.${i + 1}`).catch(ignoreMissing)
      }
      await rename(basePath, `${basePath}.1`).catch(ignoreMissing)
    },
    async readTail(filePath: string): Promise<string> {
      try {
        return await readFile(filePath, 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return ''
        throw err
      }
    },
  }
}

/**
 * Append-only JSONL audit log for approval lifecycle events.
 * On any write failure, marks itself unhealthy so the engine immediately degrades silent
 * auto-approvals to manual approval cards.
 */
export class ApprovalAuditLog {
  readonly filePath: string
  private readonly maxFileBytes: number
  private readonly maxRotatedFiles: number
  private readonly writer: AuditWriter
  private readonly onError?: (error: unknown) => void
  private readonly listeners = new Set<(event: ApprovalAuditEvent) => void>()
  private queue: Promise<void> = Promise.resolve()
  private healthy = true

  constructor(options: ApprovalAuditOptions) {
    this.filePath = path.join(options.dirPath, options.fileName ?? 'audit.jsonl')
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
    this.maxRotatedFiles = options.maxRotatedFiles ?? DEFAULT_MAX_ROTATED_FILES
    this.writer = options.writer ?? createFsAuditWriter()
    this.onError = options.onError
  }

  isHealthy(): boolean {
    return this.healthy
  }

  subscribe(listener: (event: ApprovalAuditEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Serialized Write-Ahead append. Returns `{ ok: false }` and trips circuit breaker on failure. */
  async record(input: ApprovalAuditInput): Promise<AuditRecordResult> {
    const event: ApprovalAuditEvent = {
      ts: input.ts ?? new Date().toISOString(),
      auditId: input.auditId ?? randomUUID(),
      requestId: sanitizeField(input.requestId),
      stage: input.stage,
      model: input.model && sanitizeField(input.model),
      protocol: input.protocol,
      confidence: input.confidence,
      injectionRisk: input.injectionRisk,
      latencyMs: input.latencyMs,
      shared: input.shared,
      scoreVerdict: input.scoreVerdict,
      hintShown: input.hintShown,
      policyVersion: input.policyVersion,
      hostId: sanitizeField(input.hostId),
      sessionId: sanitizeField(input.sessionId),
      rootSessionId: sanitizeField(input.rootSessionId),
      origin: input.origin,
      harness: input.harness,
      agentId: input.agentId,
      mode: sanitizeNullableField(input.mode),
      ...(input.fullAccessRedlineCoverage
        ? { fullAccessRedlineCoverage: input.fullAccessRedlineCoverage }
        : {}),
      toolName: sanitizeField(input.toolName),
      effectKind: input.effectKind,
      mcpServer: sanitizeNullableField(input.mcpServer),
      mcpTool: sanitizeNullableField(input.mcpTool),
      redactedTarget: sanitizeField(input.redactedTarget),
      decisionSource: sanitizeField(input.decisionSource),
      ruleId: sanitizeNullableField(input.ruleId),
      redlineCode: input.redlineCode ?? null,
      manualOnce: Boolean(input.manualOnce),
      actor: input.actor ?? null,
      deviceId: sanitizeNullableField(input.deviceId),
      explanation: sanitizeNullableField(input.explanation),
    }

    const line = `${JSON.stringify(event)}\n`
    const lineBytes = Buffer.byteLength(line, 'utf8')

    let result: AuditRecordResult = { ok: true, event }
    const run = async (): Promise<void> => {
      try {
        const currentSize = await this.writer.sizeOf(this.filePath)
        if (currentSize > 0 && currentSize + lineBytes > this.maxFileBytes) {
          await this.writer.rotate(this.filePath, this.maxRotatedFiles)
        }
        await this.writer.appendLine(this.filePath, line)
        result = { ok: true, event }
      } catch (err) {
        this.healthy = false
        this.onError?.(err)
        const message = err instanceof Error ? err.message : String(err)
        result = { ok: false, error: message }
      }
    }

    this.queue = this.queue.then(run, run)
    await this.queue

    if (result.ok) {
      for (const listener of this.listeners) {
        try {
          listener(event)
        } catch {
          // Subscriber errors must never disrupt approval auditing.
        }
      }
    }
    return result
  }

  /** Reads up to `limit` most recent audit events from the active JSONL file. */
  async readRecent(limit = 100): Promise<ApprovalAuditEvent[]> {
    await this.queue
    const raw = await this.writer.readTail(this.filePath)
    if (!raw) return []
    const lines = raw.split('\n').filter((l) => l.trim().length > 0)
    const slice = lines.slice(-Math.max(1, limit))
    const events: ApprovalAuditEvent[] = []
    for (const line of slice) {
      try {
        const parsed = JSON.parse(line) as ApprovalAuditEvent
        if (parsed && typeof parsed.auditId === 'string' && typeof parsed.stage === 'string') {
          events.push(parsed)
        }
      } catch {
        // Skip corrupt lines without crashing readers.
      }
    }
    return events
  }
}
