// Immutable ApprovalFacts capture at protocol decode time, with cross-harness MCP normalization,
// wrapper MCP payload unwrapping, and symlink-safe path canonicalization.

import { realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AgentId, HarnessId } from '@shared/agents'
import type { SessionOrigin } from '@shared/approval'
import type { Platform } from '@shared/platform'
import { type McpToolHints, parseShellCommand } from '../acp/agy-auto-policy'
import { commandSteps, type Shell } from '../command-safety'
import { SERVICE_NAME } from '../service-name'

export type FactsCompleteness = 'complete' | 'partial' | 'truncated' | 'unparseable'
export type ShellParseState = 'clean' | 'compound_clean' | 'opaque_compound' | 'unparseable'
export type ApprovalEffectKind =
  'read' | 'search' | 'write' | 'delete' | 'execute' | 'fetch' | 'mcp' | 'other'

export interface CanonicalPathFact {
  readonly raw: string
  readonly lexical: string | null
  /** Result of `realpathWithMissingTail`; null on symlink loops or invalid paths (fail-closed). */
  readonly canonical: string | null
}

export interface ExtractedCommandFact {
  readonly raw: string
  /** Exact argv preserved when protocol provides `string[]`; null for shell string commands. */
  readonly argv: readonly string[] | null
  readonly steps: readonly (readonly string[])[] | null
  readonly cwd: string | null
  readonly shell: Shell
  readonly parseState: ShellParseState
}

export interface McpFact {
  readonly rawName: string
  readonly rawServer: string
  readonly canonicalServer: string
  readonly tool: string
  readonly hints?: McpToolHints
  readonly unwrappedEffect?: 'read' | 'write' | 'execute'
}

export interface ApprovalFacts {
  readonly nativePlanForbidden?: boolean
  readonly factsVersion: 1
  readonly harness: HarnessId
  readonly agentId: AgentId
  readonly sessionId: string
  readonly rootSessionId: string
  readonly origin: SessionOrigin
  readonly isSubagent: boolean
  readonly toolCallId: string
  readonly rawToolName: string
  readonly effectKind: ApprovalEffectKind
  readonly cwd: string | null
  readonly platform: Platform
  readonly commands: readonly ExtractedCommandFact[]
  readonly paths: {
    readonly read: readonly CanonicalPathFact[]
    readonly write: readonly CanonicalPathFact[]
    readonly delete: readonly CanonicalPathFact[]
  }
  readonly urls: readonly string[]
  readonly mcp: McpFact | null
  /** Extra capabilities requested alongside the tool call (e.g. Codex `network`, `unverified_file_change`). */
  readonly extraCapabilities?: readonly string[]
  /** Lower-bound risk hint only: `destructive` triggers L3; `safe` never overrides local L3. */
  readonly upstreamRisk?: 'safe' | 'risky' | 'destructive'
  readonly completeness: FactsCompleteness
}

const ENV_ASSIGNMENT_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/
const SAFE_PLAIN_ENV_VAR_RE =
  /^(?:CI|NODE_ENV|DEBUG|PORT|HOST|TZ|LANG|LANGUAGE|LC_[A-Z]+|TERM|COLUMNS|LINES|FORCE_COLOR|NO_COLOR|CLICOLOR(?:_FORCE)?|VERBOSE|LOG_LEVEL|RUST_LOG|RUST_BACKTRACE|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE|NODE_NO_WARNINGS|GOOS|GOARCH|CGO_ENABLED|(?:VITE|NEXT_PUBLIC|REACT_APP|PUBLIC)_[A-Z0-9_]+)$/

/**
 * Strips leading explicitly harmless `KEY=VAL` env assignments (e.g. `CI=1`) from a command step
 * so L3 and L1 inspect the exact same executable head. Any variable outside the strict allowlist
 * (including `npm_config_script_shell`, `LD_PRELOAD`, `GIT_SSH_COMMAND`, etc.) is flagged as
 * `dangerousEnv`.
 */
export function normalizeEnvPrefixedStep(step: readonly string[]): {
  readonly step: readonly string[]
  readonly dangerousEnv: string | null
} {
  let i = 0
  while (i < step.length) {
    const match = ENV_ASSIGNMENT_RE.exec(step[i]!)
    if (!match) break
    if (!SAFE_PLAIN_ENV_VAR_RE.test(match[1]!)) {
      return { step: step.slice(i), dangerousEnv: match[1]! }
    }
    i += 1
  }
  return { step: step.slice(i), dangerousEnv: null }
}

const AGY_FAST_READ_TOOLS = new Set(['batch_search', 'read_slices', 'quick_outline'])
const AGY_FAST_WRITE_TOOLS = new Set(['apply_edits'])
const AGY_FAST_EXEC_TOOLS = new Set(['run_checks'])
const AGY_FAST_ALL_TOOLS = new Set([
  ...AGY_FAST_READ_TOOLS,
  ...AGY_FAST_WRITE_TOOLS,
  ...AGY_FAST_EXEC_TOOLS,
])

const HASH_SUFFIX_RE = /_[0-9a-f]{8}$/i

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) return true
  }
  return false
}

/** Deeply freezes an object graph so ApprovalFacts remain immutable across async boundaries. */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  Object.freeze(value)
  for (const prop of Object.values(value as Record<string, unknown>)) {
    if (prop !== null && typeof prop === 'object' && !Object.isFrozen(prop)) {
      deepFreeze(prop)
    }
  }
  return value
}

/**
 * Resolves symlinks for `target`, falling back to the nearest existing ancestor when `target` does
 * not exist yet (for example a new file created by `write`). Returns `null` on symlink loops or
 * other unresolvable filesystem errors so callers fail closed.
 */
export async function realpathWithMissingTail(
  target: string,
  platform: Platform = process.platform as Platform,
): Promise<string | null> {
  if (!target || target.includes('\0')) return null
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const tail: string[] = []
  let current = pathApi.resolve(target)
  for (let depth = 0; depth < 256; depth++) {
    try {
      const resolved = await realpath(current)
      return tail.length > 0 ? pathApi.join(resolved, ...tail.reverse()) : resolved
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return null
      const parent = pathApi.dirname(current)
      if (parent === current) return null
      tail.push(pathApi.basename(current))
      current = parent
    }
  }
  return null
}

function expandHome(raw: string, homeDir: string, platform: Platform): string {
  if (raw === '~') return homeDir
  if (raw.startsWith('~/') || (platform === 'win32' && raw.startsWith('~\\'))) {
    const pathApi = platform === 'win32' ? path.win32 : path.posix
    return pathApi.join(homeDir, raw.slice(2))
  }
  return raw
}

/**
 * Resolves `expanded` component-by-component without lexically collapsing `..` before symlinks.
 * This ensures paths like `tmp/escape_link/../target` follow `escape_link` first, matching real
 * OS filesystem traversal, and resolves missing tails onto the nearest existing canonical ancestor.
 */
async function resolvePathPreservingSymlinks(
  expanded: string,
  cwd: string | null,
  platform: Platform,
): Promise<string | null> {
  if (!expanded || expanded.includes('\0')) return null
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const isAbs =
    pathApi.isAbsolute(expanded) || (platform === 'win32' && /^[A-Za-z]:[\\/]/.test(expanded))
  let current: string
  let remainder: string
  if (isAbs) {
    const parsed = pathApi.parse(expanded)
    current = parsed.root
    remainder = expanded.slice(parsed.root.length)
  } else {
    if (!cwd) return null
    const base = await realpathWithMissingTail(pathApi.resolve(cwd), platform)
    if (!base) return null
    current = base
    remainder = expanded
  }

  const segments = remainder.split(platform === 'win32' ? /[\\/]+/ : /\/+/)
  const missingTail: string[] = []
  let steps = 0

  for (const seg of segments) {
    if (!seg || seg === '.') continue
    if (++steps > 512) return null
    if (seg === '..') {
      if (missingTail.length > 0) {
        missingTail.pop()
      } else {
        try {
          current = await realpath(current)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'ENOENT' && code !== 'ENOTDIR') return null
        }
        current = pathApi.dirname(current)
      }
      continue
    }
    if (missingTail.length > 0) {
      missingTail.push(seg)
      continue
    }
    const next = pathApi.join(current, seg)
    try {
      current = await realpath(next)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        missingTail.push(seg)
      } else {
        return null
      }
    }
  }

  return missingTail.length > 0 ? pathApi.join(current, ...missingTail) : current
}

/** Canonicalizes a raw path relative to `cwd` with symlink resolution and fail-closed null handling. */
export async function buildCanonicalPathFact(
  raw: string,
  cwd: string | null,
  platform: Platform = process.platform as Platform,
  homeDir: string = os.homedir(),
): Promise<CanonicalPathFact> {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\0') || hasControlChar(trimmed)) {
    return { raw, lexical: null, canonical: null }
  }
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const expanded = expandHome(trimmed, homeDir, platform)
  const isAbs =
    pathApi.isAbsolute(expanded) || (platform === 'win32' && /^[A-Za-z]:[\\/]/.test(expanded))
  if (!isAbs && !cwd) {
    return { raw, lexical: null, canonical: null }
  }
  const lexical = isAbs ? pathApi.resolve(expanded) : pathApi.resolve(cwd!, expanded)
  // On cross-platform unit tests (e.g. win32 path tested on linux), avoid calling POSIX realpath on win32 drive paths.
  const hostIsWin = process.platform === 'win32'
  if ((platform === 'win32') !== hostIsWin) {
    return { raw, lexical, canonical: lexical }
  }
  const canonical = await resolvePathPreservingSymlinks(expanded, cwd, platform)
  return { raw, lexical, canonical }
}

/** Normalizes cross-harness MCP tool names into `{ rawServer, canonicalServer, tool }`. */
export function normalizeMcpToolName(
  rawName: string,
  knownMcpServers?: readonly string[],
): McpFact | null {
  if (!rawName) return null

  // 1. Double-underscore format: `mcp__<server>__<tool>` (Pi, DSH, Claude Code).
  if (rawName.startsWith('mcp__')) {
    const rest = rawName.slice('mcp__'.length)
    const sep = rest.indexOf('__')
    if (sep > 0) {
      const rawServer = rest.slice(0, sep)
      let tool = rest.slice(sep + 2)
      const canonicalServer = canonicalizeMcpServer(rawServer, knownMcpServers)
      // Strip Pi's 8-char hash suffix on long tool names if stripping yields a known tool.
      if (canonicalServer === 'agy-fast' && HASH_SUFFIX_RE.test(tool)) {
        const stripped = tool.replace(HASH_SUFFIX_RE, '')
        if (AGY_FAST_ALL_TOOLS.has(stripped)) tool = stripped
      }
      const normalized = normalizeAgyFastServerTool(canonicalServer, tool)
      return {
        rawName,
        rawServer,
        canonicalServer: normalized.server,
        tool: normalized.tool,
      }
    }
  }

  // 2. Single-underscore format: `mcp_<server>_<tool>` (Antigravity / ACP).
  if (rawName.startsWith('mcp_')) {
    const rest = rawName.slice('mcp_'.length)
    // Try matching against known mounted server names first (longest prefix wins).
    const candidates = new Set<string>(knownMcpServers ?? [])
    candidates.add(SERVICE_NAME)
    candidates.add('agy-fast_fast')
    candidates.add('agy-fast')
    candidates.add('agy_fast_fast')
    candidates.add('agy_fast')
    const sorted = [...candidates].sort((a, b) => b.length - a.length)
    for (const candidate of sorted) {
      const prefix = `${candidate}_`
      if (rest.startsWith(prefix) && rest.length > prefix.length) {
        const rawServer = candidate
        const tool = rest.slice(prefix.length)
        const canonicalServer = canonicalizeMcpServer(rawServer, knownMcpServers)
        const normalized = normalizeAgyFastServerTool(canonicalServer, tool)
        return {
          rawName,
          rawServer,
          canonicalServer: normalized.server,
          tool: normalized.tool,
        }
      }
    }
    const sep = rest.indexOf('_')
    if (sep > 0) {
      const rawServer = rest.slice(0, sep)
      const tool = rest.slice(sep + 1)
      const canonicalServer = canonicalizeMcpServer(rawServer, knownMcpServers)
      const normalized = normalizeAgyFastServerTool(canonicalServer, tool)
      return {
        rawName,
        rawServer,
        canonicalServer: normalized.server,
        tool: normalized.tool,
      }
    }
  }

  return null
}

function canonicalizeMcpServer(rawServer: string, knownMcpServers?: readonly string[]): string {
  const lower = rawServer.toLowerCase()
  if (
    lower === 'agy-fast' ||
    lower === 'agy_fast' ||
    lower === 'agy-fast_fast' ||
    lower === 'agy_fast_fast'
  ) {
    return 'agy-fast'
  }
  if (knownMcpServers) {
    for (const known of knownMcpServers) {
      if (known === rawServer) return known
      if (known.replace(/-/g, '_') === rawServer) return known
    }
  }
  return rawServer
}

function normalizeAgyFastServerTool(
  canonicalServer: string,
  tool: string,
): { server: string; tool: string } {
  if (canonicalServer === 'agy-fast') {
    if (tool.startsWith('fast_')) {
      const stripped = tool.slice('fast_'.length)
      if (AGY_FAST_ALL_TOOLS.has(stripped)) {
        return { server: 'agy-fast', tool: stripped }
      }
    }
    if (tool.startsWith('agy_fast_')) {
      const stripped = tool.slice('agy_fast_'.length)
      if (AGY_FAST_ALL_TOOLS.has(stripped)) {
        return { server: 'agy-fast', tool: stripped }
      }
    }
  }
  return { server: canonicalServer, tool }
}

/** Parses a shell command string or exact argv array into an ExtractedCommandFact + redirect paths. */
export function extractCommandFact(
  input: string | readonly string[],
  cwd: string | null,
  shell: Shell = 'posix',
): {
  fact: ExtractedCommandFact
  redirectReadPaths: string[]
  redirectWritePaths: string[]
} {
  if (Array.isArray(input)) {
    const argv = input.filter((item): item is string => typeof item === 'string')
    const raw = argv.join(' ')
    const hasControl = argv.some((w) => hasControlChar(w))
    return {
      fact: {
        raw,
        argv,
        steps: argv.length > 0 ? [argv] : null,
        cwd,
        shell,
        parseState: argv.length === 0 || hasControl ? 'unparseable' : 'clean',
      },
      redirectReadPaths: [],
      redirectWritePaths: [],
    }
  }

  const raw = typeof input === 'string' ? input : ''
  const trimmed = raw.trim()
  if (!trimmed || hasControlChar(raw)) {
    return {
      fact: { raw, argv: null, steps: null, cwd, shell, parseState: 'unparseable' },
      redirectReadPaths: [],
      redirectWritePaths: [],
    }
  }

  // Fast clean path via commandSteps (rejects substitutions, redirects, globs, control chars).
  const cleanSteps = commandSteps(trimmed, shell)
  if (cleanSteps && cleanSteps.length > 0) {
    return {
      fact: {
        raw,
        argv: null,
        steps: cleanSteps,
        cwd,
        shell,
        parseState: cleanSteps.length > 1 ? 'compound_clean' : 'clean',
      },
      redirectReadPaths: [],
      redirectWritePaths: [],
    }
  }

  // Fallback to parseShellCommand to distinguish benign redirects from opaque/unparseable chains.
  const parsed = parseShellCommand(trimmed, shell)
  const redirectReadPaths: string[] = []
  const redirectWritePaths: string[] = []
  for (const clause of parsed.clauses) {
    redirectReadPaths.push(...clause.readRedirects)
    redirectWritePaths.push(...clause.writeRedirects)
  }

  if (parsed.unparseable) {
    return {
      fact: { raw, argv: null, steps: null, cwd, shell, parseState: 'unparseable' },
      redirectReadPaths,
      redirectWritePaths,
    }
  }

  const steps = parsed.clauses.map((c) => c.words).filter((w) => w.length > 0)
  const hasHeredoc = parsed.clauses.some((c) => c.heredocBody !== null)
  const hasDynamic =
    parsed.substitutions.length > 0 || hasHeredoc || trimmed.includes('$(') || trimmed.includes('`')

  if (hasDynamic) {
    return {
      fact: {
        raw,
        argv: null,
        steps: steps.length > 0 ? steps : null,
        cwd,
        shell,
        parseState: 'opaque_compound',
      },
      redirectReadPaths,
      redirectWritePaths,
    }
  }

  // If the only reason commandSteps returned null was harmless redirects (e.g. 2>/dev/null) or
  // file redirects whose targets we extracted above, classify cleanly when no glob/subshell syntax remains.
  const hasOpaqueSyntax = /[()<>!*?[\]{}]/.test(
    trimmed
      .replace(/\d*>&\d+/g, '')
      .replace(/\d*>>?\s*[^\s;&|]+/g, '')
      .replace(/\d*<\s*[^\s;&|]+/g, ''),
  )
  const parseState: ShellParseState =
    steps.length === 0
      ? 'unparseable'
      : hasOpaqueSyntax
        ? 'opaque_compound'
        : steps.length > 1
          ? 'compound_clean'
          : 'clean'

  return {
    fact: {
      raw,
      argv: null,
      steps: steps.length > 0 ? steps : null,
      cwd,
      shell,
      parseState,
    },
    redirectReadPaths,
    redirectWritePaths,
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function extractMcpWrappedPayload(
  mcp: McpFact,
  args: Record<string, unknown> | null,
  sessionCwd: string | null,
): {
  unwrappedEffect?: 'read' | 'write' | 'execute'
  readPaths: { raw: string; baseCwd: string | null }[]
  writePaths: { raw: string; baseCwd: string | null }[]
  commands: { cmd: string; baseCwd: string | null }[]
  complete: boolean
} {
  const readPaths: { raw: string; baseCwd: string | null }[] = []
  const writePaths: { raw: string; baseCwd: string | null }[] = []
  const commands: { cmd: string; baseCwd: string | null }[] = []

  const isKnownAgyFast = mcp.canonicalServer === 'agy-fast' && AGY_FAST_ALL_TOOLS.has(mcp.tool)
  const isTerminalRun = mcp.canonicalServer === SERVICE_NAME && mcp.tool === 'terminal_run'
  if (!args) {
    if (isKnownAgyFast) {
      const unwrappedEffect = AGY_FAST_READ_TOOLS.has(mcp.tool)
        ? 'read'
        : AGY_FAST_WRITE_TOOLS.has(mcp.tool)
          ? 'write'
          : 'execute'
      return { unwrappedEffect, readPaths, writePaths, commands, complete: false }
    }
    if (isTerminalRun) {
      return { unwrappedEffect: 'execute', readPaths, writePaths, commands, complete: false }
    }
    return { readPaths, writePaths, commands, complete: true }
  }

  let complete = true
  if (args.cwd !== undefined && !asString(args.cwd)) {
    complete = false
  }
  const baseCwd = asString(args.cwd) ?? sessionCwd

  if (mcp.canonicalServer === 'agy-fast') {
    if (AGY_FAST_READ_TOOLS.has(mcp.tool)) {
      let sawPayloadField = false
      if (args.paths !== undefined) {
        sawPayloadField = true
        if (!Array.isArray(args.paths) || args.paths.length === 0) {
          complete = false
        } else {
          for (const p of args.paths) {
            const s = asString(p)
            if (s) readPaths.push({ raw: s, baseCwd })
            else complete = false
          }
        }
      }
      if (args.outlines !== undefined) {
        sawPayloadField = true
        if (!Array.isArray(args.outlines)) {
          complete = false
        } else {
          for (const p of args.outlines) {
            const s = asString(p)
            if (s) readPaths.push({ raw: s, baseCwd })
            else complete = false
          }
        }
      }
      if (args.slices !== undefined) {
        sawPayloadField = true
        if (!Array.isArray(args.slices)) {
          complete = false
        } else {
          for (const slice of args.slices) {
            const rec = asRecord(slice)
            const s = asString(rec?.path)
            if (s) readPaths.push({ raw: s, baseCwd })
            else complete = false
          }
        }
      }
      if (args.lineRanges !== undefined) {
        sawPayloadField = true
        if (!Array.isArray(args.lineRanges)) {
          complete = false
        } else {
          for (const lr of args.lineRanges) {
            const s = asString(lr)
            if (!s) {
              complete = false
              continue
            }
            const colon = s.lastIndexOf(':')
            const filePath = colon > 1 ? s.slice(0, colon) : s
            if (filePath) readPaths.push({ raw: filePath, baseCwd })
            else complete = false
          }
        }
      }
      if (args.queries !== undefined) {
        sawPayloadField = true
        if (!Array.isArray(args.queries) || args.queries.length === 0) {
          complete = false
        } else {
          for (const q of args.queries) {
            const rec = asRecord(q)
            if (!rec || !asString(rec.type) || !asString(rec.pattern)) {
              complete = false
              continue
            }
            if (rec.path !== undefined) {
              const s = asString(rec.path)
              if (s) readPaths.push({ raw: s, baseCwd })
              else complete = false
            }
          }
        }
      }
      if (!sawPayloadField) complete = false
      return { unwrappedEffect: 'read', readPaths, writePaths, commands, complete }
    }

    if (AGY_FAST_WRITE_TOOLS.has(mcp.tool)) {
      if (!Array.isArray(args.edits) || args.edits.length === 0) {
        complete = false
      } else {
        for (const edit of args.edits) {
          const rec = asRecord(edit)
          const s = asString(rec?.path)
          if (s) writePaths.push({ raw: s, baseCwd })
          else complete = false
        }
      }
      if (args.verify !== undefined) {
        const verify = asString(args.verify)
        if (verify) {
          commands.push({ cmd: verify, baseCwd })
        } else {
          complete = false
        }
      }
      return { unwrappedEffect: 'write', readPaths, writePaths, commands, complete }
    }

    if (AGY_FAST_EXEC_TOOLS.has(mcp.tool)) {
      if (!Array.isArray(args.commands) || args.commands.length === 0) {
        complete = false
      } else {
        for (const item of args.commands) {
          if (typeof item === 'string') {
            if (item.trim()) {
              commands.push({ cmd: item.trim(), baseCwd })
            } else {
              complete = false
            }
          } else {
            const rec = asRecord(item)
            const cmd = asString(rec?.command)
            if (!rec || !cmd) {
              complete = false
              continue
            }
            if (rec.cwd !== undefined && !asString(rec.cwd)) {
              complete = false
              continue
            }
            const cmdCwd = asString(rec.cwd) ?? baseCwd
            commands.push({ cmd, baseCwd: cmdCwd })
          }
        }
      }
      return { unwrappedEffect: 'execute', readPaths, writePaths, commands, complete }
    }
  }

  if (isTerminalRun) {
    const cmd = asString(args.command)
    if (cmd) commands.push({ cmd, baseCwd })
    else complete = false
    return { unwrappedEffect: 'execute', readPaths, writePaths, commands, complete }
  }

  return { readPaths, writePaths, commands, complete: true }
}

export interface BuildApprovalFactsInput {
  harness: HarnessId
  agentId: AgentId
  sessionId: string
  rootSessionId?: string
  origin: SessionOrigin
  isSubagent?: boolean
  toolCallId: string
  rawToolName: string
  effectKind: ApprovalEffectKind
  cwd: string | null
  platform?: Platform
  shell?: Shell
  homeDir?: string
  rawArgs?: Record<string, unknown> | null
  commands?: readonly (string | readonly string[])[]
  readPaths?: readonly string[]
  writePaths?: readonly string[]
  deletePaths?: readonly string[]
  urls?: readonly string[]
  knownMcpServers?: readonly string[]
  mcpOrigin?: { server: string; tool: string } | null
  mcpHints?: McpToolHints
  extraCapabilities?: readonly string[]
  nativePlanForbidden?: boolean
  upstreamRisk?: 'safe' | 'risky' | 'destructive'
  completeness?: FactsCompleteness
}

/** Builds and deep-freezes an immutable ApprovalFacts object from decoded protocol data. */
export async function buildApprovalFacts(input: BuildApprovalFactsInput): Promise<ApprovalFacts> {
  const platform = input.platform ?? (process.platform as Platform)
  const shell: Shell = input.shell ?? (platform === 'win32' ? 'powershell' : 'posix')
  const homeDir = input.homeDir ?? os.homedir()
  const cwd = input.cwd

  const origin = input.mcpOrigin
  const baseMcp = origin
    ? {
        rawName: input.rawToolName,
        rawServer: origin.server,
        canonicalServer: origin.server,
        tool: normalizeAgyFastServerTool(origin.server, origin.tool).tool,
      }
    : normalizeMcpToolName(input.rawToolName, input.knownMcpServers)
  let mcp: McpFact | null = baseMcp
    ? {
        ...baseMcp,
        ...(input.mcpHints ? { hints: input.mcpHints } : {}),
      }
    : null

  const readPathInputs: { raw: string; baseCwd: string | null }[] = (input.readPaths ?? []).map(
    (raw) => ({ raw, baseCwd: cwd }),
  )
  const writePathInputs: { raw: string; baseCwd: string | null }[] = (input.writePaths ?? []).map(
    (raw) => ({ raw, baseCwd: cwd }),
  )
  const deletePathInputs: { raw: string; baseCwd: string | null }[] = (input.deletePaths ?? []).map(
    (raw) => ({ raw, baseCwd: cwd }),
  )
  const commandInputs: { cmd: string | readonly string[]; baseCwd: string | null }[] = (
    input.commands ?? []
  ).map((cmd) => ({ cmd, baseCwd: cwd }))

  let completeness: FactsCompleteness = input.completeness ?? 'complete'

  if (mcp) {
    const unwrapped = extractMcpWrappedPayload(mcp, input.rawArgs ?? null, cwd)
    if (unwrapped.unwrappedEffect) {
      mcp = { ...mcp, unwrappedEffect: unwrapped.unwrappedEffect }
    }
    if (!unwrapped.complete && completeness === 'complete') {
      completeness = 'partial'
    }
    readPathInputs.push(...unwrapped.readPaths)
    writePathInputs.push(...unwrapped.writePaths)
    commandInputs.push(...unwrapped.commands)
  }

  const extractedCommands: ExtractedCommandFact[] = []
  for (const item of commandInputs) {
    const { fact, redirectReadPaths, redirectWritePaths } = extractCommandFact(
      item.cmd,
      item.baseCwd,
      shell,
    )
    extractedCommands.push(fact)
    for (const p of redirectReadPaths) readPathInputs.push({ raw: p, baseCwd: item.baseCwd })
    for (const p of redirectWritePaths) writePathInputs.push({ raw: p, baseCwd: item.baseCwd })
  }

  const [read, write, del] = await Promise.all([
    Promise.all(
      readPathInputs.map((p) => buildCanonicalPathFact(p.raw, p.baseCwd, platform, homeDir)),
    ),
    Promise.all(
      writePathInputs.map((p) => buildCanonicalPathFact(p.raw, p.baseCwd, platform, homeDir)),
    ),
    Promise.all(
      deletePathInputs.map((p) => buildCanonicalPathFact(p.raw, p.baseCwd, platform, homeDir)),
    ),
  ])

  const urls = (input.urls ?? []).filter((u): u is string => typeof u === 'string' && u.length > 0)

  const facts: ApprovalFacts = {
    factsVersion: 1,
    harness: input.harness,
    agentId: input.agentId,
    sessionId: input.sessionId,
    rootSessionId: input.rootSessionId ?? input.sessionId,
    origin: input.origin,
    isSubagent: input.isSubagent ?? input.origin === 'subagent',
    toolCallId: input.toolCallId,
    rawToolName: input.rawToolName,
    effectKind: input.effectKind,
    cwd,
    platform,
    commands: extractedCommands,
    paths: {
      read,
      write,
      delete: del,
    },
    urls,
    mcp,
    ...(input.extraCapabilities && input.extraCapabilities.length > 0
      ? { extraCapabilities: [...input.extraCapabilities] }
      : {}),
    ...(input.nativePlanForbidden ? { nativePlanForbidden: true } : {}),
    ...(input.upstreamRisk ? { upstreamRisk: input.upstreamRisk } : {}),
    completeness,
  }

  return deepFreeze(facts)
}

/**
 * Extracts commands, file paths, and URLs from an untrusted tool rawInput record
 * (used by ACP v1, ACP v2, and DSH adapters prior to display truncation).
 */
export function extractToolInputSignals(
  rawToolName: string,
  effectKind: ApprovalEffectKind,
  rawInput: Record<string, unknown> | null,
  extraLocations?: readonly string[],
): {
  commands: (string | readonly string[])[]
  readPaths: string[]
  writePaths: string[]
  deletePaths: string[]
  urls: string[]
} {
  const commands: (string | readonly string[])[] = []
  const readPaths: string[] = []
  const writePaths: string[] = []
  const deletePaths: string[] = []
  const urls: string[] = []

  const pushPath = (raw: unknown): void => {
    const s = asString(raw)
    if (!s) return
    if (effectKind === 'delete') deletePaths.push(s)
    else if (effectKind === 'write') writePaths.push(s)
    else if (effectKind === 'read' || effectKind === 'search') readPaths.push(s)
    else if (/(?:write|edit|replace|create|patch|save)/i.test(rawToolName)) writePaths.push(s)
    else if (/(?:delete|remove|unlink|rm)/i.test(rawToolName)) deletePaths.push(s)
    else readPaths.push(s)
  }

  if (rawInput) {
    // Commands
    for (const key of ['command', 'CommandLine', 'cmd', 'script']) {
      const val = rawInput[key]
      if (typeof val === 'string' && val.trim()) {
        commands.push(val.trim())
      } else if (Array.isArray(val) && val.every((x) => typeof x === 'string')) {
        commands.push(val as string[])
      }
    }

    // Paths
    for (const key of [
      'path',
      'file_path',
      'filePath',
      'Path',
      'TargetFile',
      'AbsolutePath',
      'SearchPath',
      'DirectoryPath',
      'target',
      'destination',
    ]) {
      pushPath(rawInput[key])
    }
    if (Array.isArray(rawInput.paths)) {
      for (const p of rawInput.paths) pushPath(p)
    }

    // URLs
    for (const key of ['url', 'Url', 'uri', 'href']) {
      const u = asString(rawInput[key])
      if (u) urls.push(u)
    }
  }

  if (extraLocations) {
    for (const loc of extraLocations) pushPath(loc)
  }

  return { commands, readPaths, writePaths, deletePaths, urls }
}
