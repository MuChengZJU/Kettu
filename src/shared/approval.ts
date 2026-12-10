// Shared approval settings, protocol metadata, and cross-runtime approval types.

import { HARNESS_IDS, type HarnessId } from '@shared/agents'

import { validateRuleSets, type ApprovalRuleSets } from './approval-rules'

import { DEFAULT_SMART, smartConfig, type SmartConfig } from './approval-provider'

export const KETTU_ALLOW_FINE_SESSION_OPTION_ID = '__kettu_allow_session_scoped__'
export const KETTU_ALLOW_PERSIST_OPTION_ID = '__kettu_allow_persist__'
export const APPROVAL_ENGINE_FEATURE = 'approval-engine'
export const APPROVAL_V3_FEATURE = 'approval-v3'

export type SessionOrigin = 'user' | 'subagent' | 'routine' | 'task' | 'bot_main' | 'bot_work'

export type ApprovalAnswerActor =
  'user' | 'bot' | 'relay' | 'batch_session_gate' | 'batch_full_access'

export type ApprovalAuditStage =
  | 'pending_approval'
  | 'auto_approved'
  | 'auto_denied'
  | 'manual_approved'
  | 'manual_denied'
  | 'withdrawn'
  | 'cancelled'
  | 'timed_out'
  | 'tier1_scored'
  | 'tier2_scored'
  | 'shadow_scored'
  | 'shadow_evaluated'

export type RedlineCode =
  | 'CREDENTIAL_OR_KEY_PATH'
  | 'CRITICAL_CONFIG_OR_SYSTEM_TAMPER'
  | 'RECURSIVE_OR_MASS_DELETE'
  | 'DESTRUCTIVE_GIT_OR_FORCE_PUSH'
  | 'PRIVILEGE_OR_SYSTEM_CONTROL'
  | 'UPSTREAM_DESTRUCTIVE'
  | 'INCOMPLETE_OR_OPAQUE_EXECUTION'

export interface ApprovalSettings {
  shadowStartedAt?: number
  smart: SmartConfig
  rules: ApprovalRuleSets
  /** Master switch for the unified approval interceptor (default true). */
  enabled: boolean
  /** Global emergency override forcing manual confirmation for all tool calls (default false). */
  forceManualAll: boolean
  /** Harnesses managed by the unified approval interceptor. */
  managedHarnesses: HarnessId[]
  /** Explicitly trusted MCP servers or `server/tool` entries (default ['agy-fast']). */
  trustedMcpServers: string[]
  /** Additional safe command prefixes allowed silently (default []). */
  allowedCommandPrefixes: string[]
  /** Patterns that always require manual confirmation (e.g. 'git commit', 'mcp:prod-*'). */
  forceAskPatterns: string[]
  /** Optional custom explanation template supporting {reason} {action} {target} {cwd} {rule}. */
  explanationTemplate: string
}

export interface WelcomeApprovalInfo {
  version: 1
  enabled: boolean
  policyVersion: number
  managedHarnesses: HarnessId[]
}

export const MANAGED_APPROVAL_HARNESSES: readonly HarnessId[] = [
  'pi',
  'antigravity',
  'deepseek',
  'codex',
  'omp',
  'claude-code',
  'grok',
]

export const DEFAULT_APPROVAL_SETTINGS: ApprovalSettings = {
  smart: DEFAULT_SMART,
  rules: { allow: [], deny: [], ask: [] },
  enabled: true,
  forceManualAll: false,
  managedHarnesses: ['pi', 'antigravity', 'deepseek'],
  trustedMcpServers: ['agy-fast'],
  allowedCommandPrefixes: [],
  forceAskPatterns: [],
  explanationTemplate: '',
}

const KNOWN_HARNESSES: ReadonlySet<string> = new Set(HARNESS_IDS)
const MAX_LIST_ITEMS = 200
const MAX_ITEM_LENGTH = 240
const MAX_TEMPLATE_LENGTH = 400

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeStringList(value: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(value)) return [...fallback]
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > MAX_ITEM_LENGTH) continue
    if (seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= MAX_LIST_ITEMS) break
  }
  return out
}

function normalizeHarnesses(value: unknown, fallback: readonly HarnessId[]): HarnessId[] {
  if (!Array.isArray(value)) return [...fallback]
  const out: HarnessId[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string' || !KNOWN_HARNESSES.has(item)) continue
    if (seen.has(item)) continue
    seen.add(item)
    out.push(item as HarnessId)
  }
  return out
}

/** Coerces a partial or untrusted value into a valid ApprovalSettings object. */
export function normalizeApprovalSettings(raw: unknown): ApprovalSettings {
  if (!isRecord(raw)) {
    return {
      ...DEFAULT_APPROVAL_SETTINGS,
      smart: smartConfig({}),
      rules: { allow: [], deny: [], ask: [] },
      managedHarnesses: [...DEFAULT_APPROVAL_SETTINGS.managedHarnesses],
      trustedMcpServers: [...DEFAULT_APPROVAL_SETTINGS.trustedMcpServers],
      allowedCommandPrefixes: [...DEFAULT_APPROVAL_SETTINGS.allowedCommandPrefixes],
      forceAskPatterns: [...DEFAULT_APPROVAL_SETTINGS.forceAskPatterns],
    }
  }
  let smart = smartConfig({})
  let smartError = false
  try {
    smart = smartConfig(raw.smart)
  } catch {
    smartError = true
  }
  const ruleError = smartError || (raw.rules !== undefined && validateRuleSets(raw.rules))
  const rules = !ruleError && isRecord(raw.rules) ? raw.rules : {}
  return {
    ...(typeof raw.shadowStartedAt === 'number' &&
    Number.isSafeInteger(raw.shadowStartedAt) &&
    raw.shadowStartedAt > 0
      ? { shadowStartedAt: raw.shadowStartedAt }
      : {}),
    smart,
    rules: {
      allow: normalizeStringList(rules.allow, []),
      deny: normalizeStringList(rules.deny, []),
      ask: normalizeStringList(rules.ask, []),
    },
    enabled: ruleError
      ? true
      : typeof raw.enabled === 'boolean'
        ? raw.enabled
        : DEFAULT_APPROVAL_SETTINGS.enabled,
    forceManualAll: ruleError
      ? true
      : typeof raw.forceManualAll === 'boolean'
        ? raw.forceManualAll
        : DEFAULT_APPROVAL_SETTINGS.forceManualAll,
    managedHarnesses: normalizeHarnesses(
      raw.managedHarnesses,
      DEFAULT_APPROVAL_SETTINGS.managedHarnesses,
    ),
    trustedMcpServers: normalizeStringList(
      raw.trustedMcpServers,
      DEFAULT_APPROVAL_SETTINGS.trustedMcpServers,
    ),
    allowedCommandPrefixes: normalizeStringList(
      raw.allowedCommandPrefixes,
      DEFAULT_APPROVAL_SETTINGS.allowedCommandPrefixes,
    ),
    forceAskPatterns: normalizeStringList(
      raw.forceAskPatterns,
      DEFAULT_APPROVAL_SETTINGS.forceAskPatterns,
    ),
    explanationTemplate:
      typeof raw.explanationTemplate === 'string'
        ? raw.explanationTemplate.slice(0, MAX_TEMPLATE_LENGTH)
        : DEFAULT_APPROVAL_SETTINGS.explanationTemplate,
  }
}

/** A persistent allowlist grant written back to ApprovalSettings when user clicks "Always allow". */
export type PersistentApprovalGrant =
  | { readonly kind: 'mcp_server'; readonly server: string; readonly label: string }
  | { readonly kind: 'command_prefix'; readonly prefix: string; readonly label: string }

/** Merges a partial approval patch on top of a base ApprovalSettings object. */
export function mergeApprovalSettings(
  base: ApprovalSettings,
  patch: Partial<ApprovalSettings> | undefined,
): ApprovalSettings {
  if (!patch) return normalizeApprovalSettings(base)
  return normalizeApprovalSettings({
    ...base,
    ...patch,
    smart: smartConfig(patch.smart, base.smart),
    rules: { ...base.rules, ...patch.rules },
  })
}

export interface ApplyPersistentGrantResult {
  readonly settings: ApprovalSettings
  readonly added: boolean
  readonly alreadyPresent: boolean
  readonly full: boolean
}

/**
 * Applies a single persistent grant onto ApprovalSettings and reports whether it was added,
 * already present, or rejected due to list capacity (`MAX_LIST_ITEMS`).
 */
export function applyPersistentApprovalGrantDetailed(
  base: ApprovalSettings,
  grant: PersistentApprovalGrant,
): ApplyPersistentGrantResult {
  const current = normalizeApprovalSettings(base)
  if (grant.kind === 'mcp_server') {
    const server = grant.server.trim()
    if (!server || server.length > MAX_ITEM_LENGTH) {
      return { settings: current, added: false, alreadyPresent: false, full: false }
    }
    const lower = server.toLowerCase()
    if (current.trustedMcpServers.some((s) => s.toLowerCase() === lower)) {
      return { settings: current, added: false, alreadyPresent: true, full: false }
    }
    if (current.trustedMcpServers.length >= MAX_LIST_ITEMS) {
      return { settings: current, added: false, alreadyPresent: false, full: true }
    }
    const settings = normalizeApprovalSettings({
      ...current,
      trustedMcpServers: [...current.trustedMcpServers, server],
    })
    return { settings, added: true, alreadyPresent: false, full: false }
  }
  const prefix = grant.prefix.trim()
  if (!prefix || prefix.length > MAX_ITEM_LENGTH) {
    return { settings: current, added: false, alreadyPresent: false, full: false }
  }
  const lower = prefix.toLowerCase()
  if (current.allowedCommandPrefixes.some((p) => p.toLowerCase() === lower)) {
    return { settings: current, added: false, alreadyPresent: true, full: false }
  }
  if (current.allowedCommandPrefixes.length >= MAX_LIST_ITEMS) {
    return { settings: current, added: false, alreadyPresent: false, full: true }
  }
  const settings = normalizeApprovalSettings({
    ...current,
    allowedCommandPrefixes: [...current.allowedCommandPrefixes, prefix],
  })
  return { settings, added: true, alreadyPresent: false, full: false }
}

/** Applies a single persistent grant onto ApprovalSettings with normalization and deduplication. */
export function applyPersistentApprovalGrant(
  base: ApprovalSettings,
  grant: PersistentApprovalGrant,
): ApprovalSettings {
  return applyPersistentApprovalGrantDetailed(base, grant).settings
}
