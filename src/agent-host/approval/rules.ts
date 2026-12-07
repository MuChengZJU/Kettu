// L1 deterministic approval rule engine with strict priority pipeline and hot-reloadable policy version.

import os from 'node:os'
import {
  DEFAULT_APPROVAL_SETTINGS,
  normalizeApprovalSettings,
  type ApprovalSettings,
} from '@shared/approval'
import type { Platform } from '@shared/platform'
import { normalizePath, type AgyAskRule } from '../acp/agy-auto-policy'
import { commandSteps, unsafeArgvPrefix, unsafeCommand } from '../command-safety'
import { SERVICE_NAME } from '../service-name'
import type { ApprovalFacts, ExtractedCommandFact } from './facts'
import {
  evaluateRedlines,
  isStrictlyInSafeTemp,
  isStrictlyInsideDir,
  resolveSafeTempRoots,
  type RedlineVerdict,
  type SafeTempContext,
} from './redlines'

export interface AdapterCandidate {
  readonly source: 'agy_always' | 'agy_session_grant' | 'agy_auto' | 'pi_ordinary' | 'full_access'
  readonly optionId: string
}

export interface EffectiveCeiling {
  readonly mode: string | null
  readonly scopeActive: boolean
  readonly withinScope: boolean
  readonly scopeBy?: 'routine' | 'task' | 'bot'
  readonly startedModeHold?: boolean
  readonly additionalDirectories?: readonly string[]
}

export interface RuleEvalContext {
  readonly ceiling: EffectiveCeiling
  readonly safeTemp: SafeTempContext
  readonly adapterCandidate?: AdapterCandidate
  readonly agyUserAskRules?: readonly AgyAskRule[]
  readonly allowOnceOptionId?: string | null
  readonly hardDenyPatterns?: readonly string[]
}

export type RuleEvaluation =
  | {
      readonly kind: 'hard_deny'
      readonly ruleId: string
      readonly detail: string
      readonly policyVersion: number
    }
  | {
      readonly kind: 'l3_manual_once'
      readonly ruleId: string
      readonly redline: RedlineVerdict
      readonly policyVersion: number
    }
  | {
      readonly kind: 'ceiling_exceeded'
      readonly ruleId: string
      readonly detail: string
      readonly policyVersion: number
    }
  | {
      readonly kind: 'force_manual_override'
      readonly ruleId: string
      readonly detail: string
      readonly policyVersion: number
    }
  | {
      readonly kind: 'l1_allow'
      readonly ruleId: string
      readonly summaryNote: string
      readonly policyVersion: number
    }
  | {
      readonly kind: 'candidate_allow'
      readonly ruleId: string
      readonly by: 'policy' | 'routine' | 'task' | 'bot'
      readonly optionId: string
      readonly summaryNote: string
      readonly policyVersion: number
    }
  | { readonly kind: 'no_match'; readonly policyVersion: number }

const KETTU_SAFE_BUILTIN_TOOLS = new Set([
  'tool_search',
  'read_kettu_guide',
  'read_artifact',
  'list_artifacts',
  'list_skills',
  'read_skill',
  'list_memories',
  'read_memory',
  'list_workflows',
  'list_targets',
  'list_agents',
  'list_sessions',
  'get_session',
  'device_list',
  'plan',
])

const READ_ONLY_COMMANDS = new Set([
  'ls',
  'dir',
  'pwd',
  'cat',
  'head',
  'tail',
  'wc',
  'stat',
  'file',
  'rg',
  'grep',
  'egrep',
  'fgrep',
  'fd',
  'fdfind',
  'which',
  'where',
  'type',
  'uname',
  'whoami',
  'id',
  'hostname',
  'date',
  'env',
  'printenv',
  'echo',
  'printf',
  'realpath',
  'readlink',
  'dirname',
  'basename',
  'tree',
  'du',
  'df',
  'ps',
  'true',
  'false',
  'test',
  '[',
  'sort',
  'uniq',
  'cut',
  'tr',
  'nl',
  'less',
  'more',
  'cd',
])

const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'describe',
  'ls-files',
  'ls-tree',
  'blame',
  'shortlog',
  'merge-base',
  'cat-file',
  'rev-list',
])

const PACKAGE_RUNNERS = new Set(['pnpm', 'npm', 'yarn', 'bun'])
const SAFE_RUNNER_SCRIPTS = new Set([
  'typecheck',
  'lint',
  'format:check',
  'test',
  'test:unit',
  'test:changed',
  'check',
  'build',
])
const DIRECT_CHECK_RUNNERS = new Set(['tsc', 'eslint', 'vitest', 'jest', 'pytest'])

const READ_ONLY_MODES = new Set(['plan', 'read-only', 'readonly'])

function commandBase(word: string): string {
  const norm = word.replace(/\\/g, '/')
  const base = norm.split('/').at(-1) ?? norm
  return base.toLowerCase().replace(/\.exe$/i, '')
}

function isReadOnlyGitStep(args: readonly string[]): boolean {
  let idx = 0
  while (idx < args.length && args[idx]!.startsWith('-')) {
    const flag = args[idx]!
    if (flag === '-C' || flag === '-c' || flag === '--git-dir' || flag === '--work-tree') {
      idx += 2
    } else {
      idx += 1
    }
  }
  const sub = args[idx]?.toLowerCase()
  const rest = args.slice(idx + 1)
  if (!sub) return false
  if (GIT_READ_ONLY_SUBCOMMANDS.has(sub)) return true
  if (sub === 'branch') {
    return !rest.some(
      (a) => /^-.*[dDmM]/.test(a) || a === '--delete' || a === '--move' || a === '--copy',
    )
  }
  if (sub === 'tag') {
    return (
      rest.length === 0 || rest.every((a) => a === '-l' || a === '--list' || !a.startsWith('-'))
    )
  }
  if (sub === 'remote') {
    return rest.length === 0 || rest.every((a) => a === '-v' || a === '--verbose' || a === 'show')
  }
  if (sub === 'config') {
    return rest.some((a) => a === '--get' || a === '--get-all' || a === '--list' || a === '-l')
  }
  return false
}

function isReadOnlyStep(step: readonly string[]): boolean {
  if (step.length === 0) return false
  const head = commandBase(step[0]!)
  const args = step.slice(1)
  if (READ_ONLY_COMMANDS.has(head)) return true
  if (head === 'git') return isReadOnlyGitStep(args)
  return false
}

function isSafeCheckStep(step: readonly string[]): boolean {
  if (isReadOnlyStep(step)) return true
  if (step.length === 0) return false
  const head = commandBase(step[0]!)
  const args = step.slice(1)
  if (DIRECT_CHECK_RUNNERS.has(head)) return true
  if (head === 'prettier') return args.includes('--check') || args.includes('-c')
  if (head === 'cargo') return args[0] === 'check' || args[0] === 'test' || args[0] === 'clippy'
  if (head === 'go') return args[0] === 'test' || args[0] === 'vet'
  if (PACKAGE_RUNNERS.has(head)) {
    const first = args[0] === 'run' ? args[1] : args[0]
    if (!first) return false
    if (SAFE_RUNNER_SCRIPTS.has(first)) return true
    if (first === 'vitest' || first === 'tsc' || first === 'eslint') return true
  }
  return false
}

function matchesPrefixWords(step: readonly string[], prefixWords: readonly string[]): boolean {
  if (prefixWords.length === 0 || step.length < prefixWords.length) return false
  for (let i = 0; i < prefixWords.length; i++) {
    const expected = i === 0 ? commandBase(prefixWords[i]!) : prefixWords[i]!
    const actual = i === 0 ? commandBase(step[i]!) : step[i]!
    if (actual !== expected) return false
  }
  return true
}

function matchesUserAllowedPrefixes(
  step: readonly string[],
  allowedPrefixes: readonly (readonly string[])[],
): boolean {
  return allowedPrefixes.some((prefix) => matchesPrefixWords(step, prefix))
}

function isSafeCommandFact(
  cmd: ExtractedCommandFact,
  allowedPrefixes: readonly (readonly string[])[],
  allowCheckRunners: boolean,
): boolean {
  if (cmd.parseState !== 'clean' && cmd.parseState !== 'compound_clean') return false
  const steps = cmd.steps ?? (cmd.argv ? [cmd.argv] : null)
  if (!steps || steps.length === 0) return false
  if (unsafeCommand(cmd.raw, cmd.shell)) return false
  return steps.every((step) => {
    if (allowCheckRunners && isSafeCheckStep(step)) return true
    if (isReadOnlyStep(step)) return true
    return matchesUserAllowedPrefixes(step, allowedPrefixes)
  })
}

function isSafeTempDeleteCommand(
  cmd: ExtractedCommandFact,
  safeTempRoots: readonly string[],
  safeTempCtx: SafeTempContext,
  platform: Platform,
  homeDir: string,
): boolean {
  if (cmd.parseState !== 'clean' && cmd.parseState !== 'compound_clean') return false
  const steps = cmd.steps ?? (cmd.argv ? [cmd.argv] : null)
  if (!steps || steps.length === 0) return false
  return steps.every((step) => {
    if (step.length === 0) return false
    const head = commandBase(step[0]!)
    if (head !== 'rm' && head !== 'rimraf' && head !== 'rmdir') return false
    const targets = step.slice(1).filter((a) => !a.startsWith('-'))
    if (targets.length === 0) return false
    return targets.every((t) => {
      const norm = normalizePath(t, cmd.cwd, platform, homeDir)
      return isStrictlyInSafeTemp(norm, safeTempRoots, safeTempCtx)
    })
  })
}

function matchesPattern(pattern: string, facts: ApprovalFacts): boolean {
  const trimmed = pattern.trim()
  if (!trimmed) return false

  // `mcp:<glob>` matches canonicalServer, `server/tool`, or rawName.
  if (trimmed.toLowerCase().startsWith('mcp:')) {
    if (!facts.mcp) return false
    const needle = trimmed.slice(4).trim().toLowerCase()
    const haystacks = [
      facts.mcp.canonicalServer.toLowerCase(),
      `${facts.mcp.canonicalServer}/${facts.mcp.tool}`.toLowerCase(),
      facts.mcp.rawName.toLowerCase(),
    ]
    return haystacks.some((h) => simpleGlobMatch(needle, h))
  }

  // Match against raw commands or raw tool name.
  const lowerPattern = trimmed.toLowerCase()
  if (facts.rawToolName.toLowerCase() === lowerPattern) return true
  for (const cmd of facts.commands) {
    const rawLower = cmd.raw.trim().toLowerCase()
    if (
      rawLower === lowerPattern ||
      rawLower.startsWith(`${lowerPattern} `) ||
      simpleGlobMatch(lowerPattern, rawLower)
    ) {
      return true
    }
  }
  return false
}

function simpleGlobMatch(pattern: string, text: string): boolean {
  if (!pattern.includes('*')) return text === pattern
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 'i').test(text)
}

function isTrustedMcp(facts: ApprovalFacts, trustedList: readonly string[]): boolean {
  if (!facts.mcp) return false
  const server = facts.mcp.canonicalServer.toLowerCase()
  const full = `${server}/${facts.mcp.tool.toLowerCase()}`
  return trustedList.some((entry) => {
    const norm = entry.trim().toLowerCase()
    return norm === server || norm === full
  })
}

function isInsideWorkspaceOrAllowed(
  canonicalPath: string,
  cwd: string | null,
  additionalDirs: readonly string[] | undefined,
  safeTempRoots: readonly string[],
  safeTempCtx: SafeTempContext,
  platform: Platform,
): boolean {
  if (isStrictlyInSafeTemp(canonicalPath, safeTempRoots, safeTempCtx)) return true
  if (cwd && isStrictlyInsideDir(canonicalPath, cwd, platform)) return true
  if (additionalDirs) {
    for (const dir of additionalDirs) {
      if (dir && isStrictlyInsideDir(canonicalPath, dir, platform)) return true
    }
  }
  return false
}

function matchesAgyUserAskRules(
  facts: ApprovalFacts,
  rules: readonly AgyAskRule[] | undefined,
): boolean {
  if (!rules || rules.length === 0) return false
  for (const rule of rules) {
    const action = rule.action.toLowerCase()
    if (action === 'command' || action === 'run_command' || action === 'bash') {
      for (const cmd of facts.commands) {
        if (simpleGlobMatch(rule.target.toLowerCase(), cmd.raw.trim().toLowerCase())) return true
        if (cmd.raw.trim().toLowerCase().startsWith(rule.target.toLowerCase())) return true
      }
    } else if (action === 'mcp' && facts.mcp) {
      const full = `${facts.mcp.canonicalServer}/${facts.mcp.tool}`.toLowerCase()
      if (
        simpleGlobMatch(rule.target.toLowerCase(), full) ||
        simpleGlobMatch(rule.target.toLowerCase(), facts.mcp.rawName.toLowerCase())
      ) {
        return true
      }
    } else if (
      action === 'read' ||
      action === 'read_file' ||
      action === 'write' ||
      action === 'write_file' ||
      action === 'edit_file'
    ) {
      const list = action.startsWith('read') ? facts.paths.read : facts.paths.write
      for (const p of list) {
        const target = (p.canonical ?? p.raw).toLowerCase()
        if (simpleGlobMatch(rule.target.toLowerCase(), target)) return true
      }
    }
  }
  return false
}

export class RuleEngine {
  private settings: ApprovalSettings
  private compiledPrefixes: (readonly string[])[] = []
  private policyVersion = 1

  constructor(initial?: Partial<ApprovalSettings>) {
    this.settings = normalizeApprovalSettings(initial ?? DEFAULT_APPROVAL_SETTINGS)
    this.compiledPrefixes = this.compileAllowedPrefixes(this.settings.allowedCommandPrefixes)
  }

  getSettings(): ApprovalSettings {
    return this.settings
  }

  getPolicyVersion(): number {
    return this.policyVersion
  }

  /** Atomically swaps the in-memory rule snapshot and bumps policyVersion. */
  updateConfig(next: ApprovalSettings): number {
    this.settings = normalizeApprovalSettings(next)
    this.compiledPrefixes = this.compileAllowedPrefixes(this.settings.allowedCommandPrefixes)
    this.policyVersion += 1
    return this.policyVersion
  }

  private compileAllowedPrefixes(prefixes: readonly string[]): (readonly string[])[] {
    const out: (readonly string[])[] = []
    for (const raw of prefixes) {
      const steps = commandSteps(raw.trim(), 'posix')
      if (!steps || steps.length !== 1) continue
      const words = steps[0]!
      // Reject dangerous prefixes like `sh -c`, `rm`, `sudo`, etc.
      if (unsafeArgvPrefix(words)) continue
      out.push(words)
    }
    return out
  }

  /** Evaluates a single ApprovalFacts snapshot against the strict 6-stage rule pipeline. */
  async evaluate(facts: ApprovalFacts, ctx: RuleEvalContext): Promise<RuleEvaluation> {
    const policyVersion = this.policyVersion
    const platform = ctx.safeTemp.platform ?? facts.platform
    const homeDir = ctx.safeTemp.homeDir ?? os.homedir()
    const safeTempCtx: SafeTempContext = {
      ...ctx.safeTemp,
      cwd: ctx.safeTemp.cwd ?? facts.cwd,
      platform,
      homeDir,
    }
    const safeTempRoots = await resolveSafeTempRoots(safeTempCtx)

    // Stage 1: Hard Deny
    if (ctx.hardDenyPatterns && ctx.hardDenyPatterns.length > 0) {
      for (const pattern of ctx.hardDenyPatterns) {
        if (matchesPattern(pattern, facts)) {
          return {
            kind: 'hard_deny',
            ruleId: `hard_deny:${pattern}`,
            detail: `Matched hard deny pattern: ${pattern}`,
            policyVersion,
          }
        }
      }
    }

    // Stage 2: L3 Hard Redlines -> manualOnce seal
    const redline = await evaluateRedlines(facts, safeTempCtx)
    if (redline) {
      return {
        kind: 'l3_manual_once',
        ruleId: `redline:${redline.code}`,
        redline,
        policyVersion,
      }
    }

    // Stage 3: Permission Ceiling (plan / read-only / active routineScope / stepScope / botCeiling)
    const ceilingMode = ctx.ceiling.mode?.toLowerCase() ?? null
    const isReadOnlyMode = ceilingMode !== null && READ_ONLY_MODES.has(ceilingMode)
    const isMutating =
      facts.effectKind === 'write' ||
      facts.effectKind === 'delete' ||
      facts.paths.write.length > 0 ||
      facts.paths.delete.length > 0 ||
      facts.mcp?.unwrappedEffect === 'write' ||
      (facts.effectKind === 'execute' &&
        !facts.commands.every((cmd) => isSafeCommandFact(cmd, [], false)))

    if (isReadOnlyMode && isMutating) {
      return {
        kind: 'ceiling_exceeded',
        ruleId: `ceiling:mode:${ceilingMode}`,
        detail: `Session mode ${ceilingMode} forbids mutating operations`,
        policyVersion,
      }
    }

    if (ctx.ceiling.startedModeHold && isMutating) {
      return {
        kind: 'ceiling_exceeded',
        ruleId: 'ceiling:started_mode_hold',
        detail: 'Session started in a read-only mode ceiling',
        policyVersion,
      }
    }

    if (ctx.ceiling.scopeActive && !ctx.ceiling.withinScope) {
      return {
        kind: 'ceiling_exceeded',
        ruleId: `ceiling:scope:${ctx.ceiling.scopeBy ?? 'scoped'}`,
        detail: 'Operation exceeds active session scope',
        policyVersion,
      }
    }

    // Stage 4: Forced Manual Confirmation Override
    if (this.settings.forceManualAll) {
      return {
        kind: 'force_manual_override',
        ruleId: 'override:force_manual_all',
        detail: 'Global forceManualAll override is enabled',
        policyVersion,
      }
    }

    for (const pattern of this.settings.forceAskPatterns) {
      if (matchesPattern(pattern, facts)) {
        return {
          kind: 'force_manual_override',
          ruleId: `override:force_ask:${pattern}`,
          detail: `Matched user forceAsk pattern: ${pattern}`,
          policyVersion,
        }
      }
    }

    if (matchesAgyUserAskRules(facts, ctx.agyUserAskRules)) {
      return {
        kind: 'force_manual_override',
        ruleId: 'override:agy_user_ask',
        detail: 'Matched Antigravity permissions.ask rule',
        policyVersion,
      }
    }

    // Stage 5: L1 Deterministic Allowlist
    // 5a. Kettu built-in safe tools
    if (
      KETTU_SAFE_BUILTIN_TOOLS.has(facts.rawToolName) ||
      (facts.mcp?.canonicalServer === SERVICE_NAME && KETTU_SAFE_BUILTIN_TOOLS.has(facts.mcp.tool))
    ) {
      return {
        kind: 'l1_allow',
        ruleId: 'l1:kettu_builtin_safe',
        summaryNote: '内置只读工具',
        policyVersion,
      }
    }

    // 5b. Cross-directory safe read & search (already passed L3 credential checks)
    if (
      (facts.effectKind === 'read' || facts.effectKind === 'search') &&
      facts.paths.write.length === 0 &&
      facts.paths.delete.length === 0 &&
      facts.commands.length === 0
    ) {
      return {
        kind: 'l1_allow',
        ruleId: 'l1:safe_read',
        summaryNote: '安全只读',
        policyVersion,
      }
    }

    // 5c. Explicitly trusted MCP servers (default includes `agy-fast`)
    if (facts.mcp && isTrustedMcp(facts, this.settings.trustedMcpServers)) {
      if (facts.mcp.unwrappedEffect === 'read' || facts.mcp.hints?.readOnlyHint === true) {
        return {
          kind: 'l1_allow',
          ruleId: `l1:trusted_mcp:${facts.mcp.canonicalServer}`,
          summaryNote: '信任 MCP',
          policyVersion,
        }
      }
      if (facts.mcp.unwrappedEffect === 'write') {
        const allWritesSafe =
          facts.paths.write.length > 0 &&
          facts.paths.write.every(
            (p) =>
              p.canonical !== null &&
              isInsideWorkspaceOrAllowed(
                p.canonical,
                facts.cwd,
                ctx.ceiling.additionalDirectories,
                safeTempRoots,
                safeTempCtx,
                platform,
              ),
          )
        const allVerifySafe = facts.commands.every((cmd) =>
          isSafeCommandFact(cmd, this.compiledPrefixes, true),
        )
        if (allWritesSafe && allVerifySafe) {
          return {
            kind: 'l1_allow',
            ruleId: `l1:trusted_mcp_write:${facts.mcp.canonicalServer}`,
            summaryNote: '信任 MCP',
            policyVersion,
          }
        }
      } else if (facts.mcp.unwrappedEffect === 'execute') {
        const allCmdsSafe =
          facts.commands.length > 0 &&
          facts.commands.every((cmd) => isSafeCommandFact(cmd, this.compiledPrefixes, true))
        if (allCmdsSafe) {
          return {
            kind: 'l1_allow',
            ruleId: `l1:trusted_mcp_exec:${facts.mcp.canonicalServer}`,
            summaryNote: '信任 MCP',
            policyVersion,
          }
        }
      } else if (
        facts.paths.write.length === 0 &&
        facts.paths.delete.length === 0 &&
        facts.commands.length === 0
      ) {
        return {
          kind: 'l1_allow',
          ruleId: `l1:trusted_mcp:${facts.mcp.canonicalServer}`,
          summaryNote: '信任 MCP',
          policyVersion,
        }
      }
    }

    // 5d. Safe read-only commands & user-whitelisted command prefixes
    if (
      facts.effectKind === 'execute' &&
      facts.commands.length > 0 &&
      facts.paths.write.length === 0 &&
      facts.paths.delete.length === 0
    ) {
      if (facts.commands.every((cmd) => isSafeCommandFact(cmd, this.compiledPrefixes, false))) {
        return {
          kind: 'l1_allow',
          ruleId: 'l1:safe_command',
          summaryNote: '安全只读命令',
          policyVersion,
        }
      }
      if (
        facts.commands.every((cmd) =>
          isSafeTempDeleteCommand(cmd, safeTempRoots, safeTempCtx, platform, homeDir),
        )
      ) {
        return {
          kind: 'l1_allow',
          ruleId: 'l1:safe_temp_cleanup',
          summaryNote: '临时目录',
          policyVersion,
        }
      }
    }

    // 5e. Safe temporary directory reads, writes, and local deletions
    if (
      (facts.effectKind === 'write' || facts.effectKind === 'delete') &&
      facts.commands.length === 0
    ) {
      const targetPaths = [...facts.paths.write, ...facts.paths.delete]
      if (
        targetPaths.length > 0 &&
        targetPaths.every(
          (p) =>
            p.canonical !== null && isStrictlyInSafeTemp(p.canonical, safeTempRoots, safeTempCtx),
        )
      ) {
        return {
          kind: 'l1_allow',
          ruleId: 'l1:safe_temp_dir',
          summaryNote: '临时目录',
          policyVersion,
        }
      }
    }

    // Stage 6: Surviving Scoped / Adapter Candidate
    if (ctx.ceiling.scopeActive && ctx.ceiling.withinScope && ctx.allowOnceOptionId) {
      return {
        kind: 'candidate_allow',
        ruleId: `scope:${ctx.ceiling.scopeBy ?? 'routine'}`,
        by: ctx.ceiling.scopeBy ?? 'routine',
        optionId: ctx.allowOnceOptionId,
        summaryNote: '会话范围放行',
        policyVersion,
      }
    }

    if (ctx.adapterCandidate && ctx.adapterCandidate.optionId) {
      return {
        kind: 'candidate_allow',
        ruleId: `adapter:${ctx.adapterCandidate.source}`,
        by: 'policy',
        optionId: ctx.adapterCandidate.optionId,
        summaryNote:
          ctx.adapterCandidate.source === 'agy_session_grant'
            ? '会话授权'
            : ctx.adapterCandidate.source === 'full_access'
              ? 'Full 模式'
              : '常规研发操作',
        policyVersion,
      }
    }

    return { kind: 'no_match', policyVersion }
  }
}
