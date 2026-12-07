// L1 deterministic approval rule engine with strict priority pipeline and hot-reloadable policy version.

import os from 'node:os'
import {
  DEFAULT_APPROVAL_SETTINGS,
  normalizeApprovalSettings,
  type RedlineCode,
  type ApprovalSettings,
} from '@shared/approval'
import { compileRules, coversEffects, matchesRestriction } from './rule-parser'
import { READ_ONLY_TOOLS } from '@shared/approval-rules'
import type { Platform } from '@shared/platform'
import type { AgyAskRule } from '../acp/agy-auto-policy'
import { commandSteps, unsafeArgvPrefix, unsafeCommand } from '../command-safety'
import { SERVICE_NAME } from '../service-name'
import {
  deepFreeze,
  buildCanonicalPathFact,
  type ApprovalFacts,
  type ExtractedCommandFact,
} from './facts'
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
  readonly sessionGrant?: () => boolean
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
      readonly redlineCode?: RedlineCode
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

const READ_ONLY_MODES = new Set(['plan', 'read-only', 'readonly'])

const TRUSTED_BIN_PREFIXES = ['/bin/', '/usr/bin/', '/usr/local/bin/', '/opt/homebrew/bin/']

function commandBase(word: string): string {
  const norm = word.replace(/\\/g, '/')
  const base = norm.split('/').at(-1) ?? norm
  return base.toLowerCase().replace(/\.exe$/i, '')
}

/** Ensures the executable is either a bare command name or resides in a standard system bin dir. */
function hasTrustedExecutableIdentity(word: string): boolean {
  const norm = word.replace(/\\/g, '/')
  if (!norm.includes('/')) return true
  return TRUSTED_BIN_PREFIXES.includes(norm.slice(0, norm.lastIndexOf('/') + 1))
}

function isReadOnlyGitStep(args: readonly string[]): boolean {
  let idx = 0
  while (idx < args.length && args[idx]!.startsWith('-')) {
    const flag = args[idx]!
    // Reject `-c` / `--config-env` because git config overrides (e.g. core.pager, diff.external,
    // core.fsmonitor) can execute arbitrary commands.
    if (flag === '-c' || flag.startsWith('-c=') || flag === '--config-env') return false
    if (flag === '-C' || flag === '--git-dir' || flag === '--work-tree') {
      idx += 2
    } else {
      idx += 1
    }
  }
  const sub = args[idx]?.toLowerCase()
  const rest = args.slice(idx + 1)
  if (!sub) return false
  // Reject flags that write output files or spawn external diff/exec helpers.
  if (
    rest.some(
      (a) =>
        a === '-o' ||
        a.startsWith('--output') ||
        a === '--ext-diff' ||
        a === '--exec' ||
        a.startsWith('--exec='),
    )
  ) {
    return false
  }
  if (GIT_READ_ONLY_SUBCOMMANDS.has(sub)) return true
  if (sub === 'branch') {
    return isReadOnlyGitBranchArgs(rest)
  }
  if (sub === 'tag') {
    return isReadOnlyGitTagArgs(rest)
  }
  if (sub === 'remote') {
    return rest.length === 0 || rest.every((a) => a === '-v' || a === '--verbose' || a === 'show')
  }
  if (sub === 'config') {
    return (
      rest.some((a) => a === '--get' || a === '--get-all' || a === '--list' || a === '-l') &&
      !rest.some(
        (a) =>
          a === '--unset' ||
          a === '--unset-all' ||
          a === '--add' ||
          a === '--replace-all' ||
          a === '--edit' ||
          a === '-e',
      )
    )
  }
  return false
}

const GIT_BRANCH_RO_BOOL_FLAGS = new Set([
  '-l',
  '--list',
  '-a',
  '--all',
  '-r',
  '--remotes',
  '--show-current',
  '-v',
  '-vv',
  '--verbose',
  '--abbrev',
  '--no-abbrev',
  '--color',
  '--no-color',
  '--column',
  '--no-column',
  '-i',
  '--ignore-case',
  '--merged',
  '--no-merged',
  '--contains',
  '--no-contains',
])

const GIT_BRANCH_RO_VALUE_FLAGS = new Set([
  '--contains',
  '--no-contains',
  '--merged',
  '--no-merged',
  '--points-at',
  '--format',
  '--sort',
  '--abbrev',
  '--color',
  '--column',
])

/** True only for explicit read-only `git branch` listing/query forms (never branch creation/mutation). */
function isReadOnlyGitBranchArgs(rest: readonly string[]): boolean {
  if (rest.length === 0) return true
  let hasListFlag = false
  let hasPositional = false
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (arg === '--') {
      if (i + 1 < rest.length) hasPositional = true
      break
    }
    if (!arg.startsWith('-')) {
      hasPositional = true
      continue
    }
    if (arg === '-l' || arg === '--list') {
      hasListFlag = true
      continue
    }
    if (/^-[alrvi]+$/.test(arg)) {
      if (arg.includes('l')) hasListFlag = true
      continue
    }
    const eqIdx = arg.indexOf('=')
    if (eqIdx > 0) {
      const flag = arg.slice(0, eqIdx)
      if (GIT_BRANCH_RO_VALUE_FLAGS.has(flag)) continue
      return false
    }
    if (GIT_BRANCH_RO_VALUE_FLAGS.has(arg)) {
      if (i + 1 < rest.length && !rest[i + 1]!.startsWith('-')) {
        i += 1
        continue
      }
      if (GIT_BRANCH_RO_BOOL_FLAGS.has(arg)) continue
      return false
    }
    if (GIT_BRANCH_RO_BOOL_FLAGS.has(arg)) continue
    return false
  }
  return !hasPositional || hasListFlag
}

const GIT_TAG_RO_BOOL_FLAGS = new Set([
  '-l',
  '--list',
  '-n',
  '-i',
  '--ignore-case',
  '--color',
  '--no-color',
  '--column',
  '--no-column',
  '--merged',
  '--no-merged',
  '--contains',
  '--no-contains',
])

const GIT_TAG_RO_VALUE_FLAGS = new Set([
  '-n',
  '--contains',
  '--no-contains',
  '--merged',
  '--no-merged',
  '--points-at',
  '--format',
  '--sort',
  '--color',
  '--column',
])

/** True only for explicit read-only `git tag` listing/query forms (never tag creation/deletion). */
function isReadOnlyGitTagArgs(rest: readonly string[]): boolean {
  if (rest.length === 0) return true
  let hasListFlag = false
  let hasPositional = false
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (arg === '--') {
      if (i + 1 < rest.length) hasPositional = true
      break
    }
    if (!arg.startsWith('-')) {
      hasPositional = true
      continue
    }
    if (arg === '-l' || arg === '--list') {
      hasListFlag = true
      continue
    }
    if (/^-n\d+$/.test(arg)) {
      hasListFlag = true
      continue
    }
    const eqIdx = arg.indexOf('=')
    if (eqIdx > 0) {
      const flag = arg.slice(0, eqIdx)
      if (GIT_TAG_RO_VALUE_FLAGS.has(flag)) continue
      return false
    }
    if (GIT_TAG_RO_VALUE_FLAGS.has(arg)) {
      if (arg === '-n') hasListFlag = true
      if (i + 1 < rest.length && !rest[i + 1]!.startsWith('-')) {
        i += 1
        continue
      }
      if (GIT_TAG_RO_BOOL_FLAGS.has(arg)) continue
      return false
    }
    if (GIT_TAG_RO_BOOL_FLAGS.has(arg)) continue
    return false
  }
  return !hasPositional || hasListFlag
}

function hasWriteOrExecFlagForReadOnlyCommand(head: string, args: readonly string[]): boolean {
  if (head === 'sort') {
    return args.some(
      (a) => a === '-o' || a.startsWith('-o') || a === '--output' || a.startsWith('--output='),
    )
  }
  if (head === 'fd' || head === 'fdfind') {
    return args.some(
      (a) =>
        a === '-x' ||
        a === '-X' ||
        a === '--exec' ||
        a === '--exec-batch' ||
        a.startsWith('--exec='),
    )
  }
  if (head === 'rg' || head === 'grep' || head === 'egrep' || head === 'fgrep') {
    return args.some((a) => a === '--pre' || a.startsWith('--pre=') || a === '--pre-glob')
  }
  if (head === 'tree') {
    return args.some((a) => a === '-o' || a.startsWith('-o'))
  }
  if (head === 'less' || head === 'more') {
    return args.some(
      (a) =>
        a === '-o' ||
        a === '-O' ||
        a.startsWith('-o') ||
        a.startsWith('-O') ||
        a === '--log-file' ||
        a.startsWith('--log-file='),
    )
  }
  if (head === 'printf') {
    return args.some((a) => a === '-v' || a.startsWith('-v'))
  }
  if (head === 'env') {
    // `env VAR=val cmd` executes `cmd`; only bare `env` or `env -0` / `env --null` is read-only.
    return args.some((a) => a !== '-0' && a !== '--null')
  }
  if (head === 'uniq') {
    // `uniq input output` writes to the second positional argument.
    const positionals = args.filter((a) => !a.startsWith('-'))
    return positionals.length > 1
  }
  return false
}

function isReadOnlyStep(step: readonly string[]): boolean {
  if (step.length === 0) return false
  if (!hasTrustedExecutableIdentity(step[0]!)) return false
  const head = commandBase(step[0]!)
  const args = step.slice(1)
  if (READ_ONLY_COMMANDS.has(head)) {
    return !hasWriteOrExecFlagForReadOnlyCommand(head, args)
  }
  if (head === 'git') return isReadOnlyGitStep(args)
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
  if (step.length === 0 || !hasTrustedExecutableIdentity(step[0]!)) return false
  const head = commandBase(step[0]!)
  if (READ_ONLY_COMMANDS.has(head) && !isReadOnlyStep(step)) return false
  return allowedPrefixes.some(
    (prefix) =>
      matchesPrefixWords(step, prefix) &&
      step
        .slice(prefix.length)
        .every(
          (arg) =>
            /^[\w./-]+$/.test(arg) &&
            (!arg.startsWith('-') || ['--run', '--verbose', '--quiet'].includes(arg)),
        ),
  )
}

function isSafeCommandFact(
  cmd: ExtractedCommandFact,
  allowedPrefixes: readonly (readonly string[])[],
): boolean {
  if (cmd.parseState !== 'clean' && cmd.parseState !== 'compound_clean') return false
  const steps = cmd.steps ?? (cmd.argv ? [cmd.argv] : null)
  if (!steps || steps.length === 0) return false
  if (unsafeCommand(cmd.raw, cmd.shell)) return false
  return steps.every((step) => {
    if (isReadOnlyStep(step)) return true
    return matchesUserAllowedPrefixes(step, allowedPrefixes)
  })
}

async function isSafeTempDeleteCommand(
  cmd: ExtractedCommandFact,
  safeTempRoots: readonly string[],
  safeTempCtx: SafeTempContext,
  platform: Platform,
  homeDir: string,
): Promise<boolean> {
  if (cmd.parseState !== 'clean' && cmd.parseState !== 'compound_clean') return false
  const steps = cmd.steps ?? (cmd.argv ? [cmd.argv] : null)
  if (!steps || steps.length === 0) return false
  for (const step of steps) {
    if (step.length === 0 || !hasTrustedExecutableIdentity(step[0]!)) return false
    const head = commandBase(step[0]!)
    if (head !== 'rm' && head !== 'rimraf' && head !== 'rmdir') return false
    const targets = step.slice(1).filter((a) => !a.startsWith('-'))
    if (targets.length === 0) return false
    for (const t of targets) {
      const fact = await buildCanonicalPathFact(t, cmd.cwd, platform, homeDir)
      if (
        fact.canonical === null ||
        !isStrictlyInSafeTemp(fact.canonical, safeTempRoots, safeTempCtx)
      ) {
        return false
      }
    }
  }
  return true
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
  private compiledRules: ReturnType<typeof compileRules>
  private policyVersion = 1

  constructor(initial?: Partial<ApprovalSettings>) {
    this.settings = deepFreeze(normalizeApprovalSettings(initial ?? DEFAULT_APPROVAL_SETTINGS))
    try {
      this.compiledRules = compileRules(this.settings.rules)
    } catch {
      this.settings = deepFreeze(normalizeApprovalSettings({ forceManualAll: true }))
      this.compiledRules = compileRules(this.settings.rules)
    }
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
    let compiled: ReturnType<typeof compileRules>
    try {
      compiled = compileRules(next.rules ?? DEFAULT_APPROVAL_SETTINGS.rules)
    } catch (cause) {
      throw new Error('Invalid approval rules; effective policy version ' + this.policyVersion, {
        cause,
      })
    }
    this.settings = deepFreeze(normalizeApprovalSettings(next))
    this.compiledRules = compiled
    this.compiledPrefixes = this.compileAllowedPrefixes(this.settings.allowedCommandPrefixes)
    this.policyVersion += 1
    return this.policyVersion
  }

  private compileAllowedPrefixes(prefixes: readonly string[]): (readonly string[])[] {
    const out: (readonly string[])[] = []
    for (const raw of prefixes) {
      const steps = commandSteps(raw.trim(), process.platform === 'win32' ? 'powershell' : 'posix')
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
    const { settings, compiledRules, compiledPrefixes, policyVersion } = this
    const platform = ctx.safeTemp.platform ?? facts.platform
    const homeDir = ctx.safeTemp.homeDir ?? os.homedir()
    const safeTempCtx: SafeTempContext = {
      ...ctx.safeTemp,
      cwd: ctx.safeTemp.cwd ?? facts.cwd,
      platform,
      homeDir,
    }
    const safeTempRoots = await resolveSafeTempRoots(safeTempCtx)

    const redline = await evaluateRedlines(facts, safeTempCtx)

    const protectedTargets = safeTempCtx.userDataPath
      ? await Promise.all(
          ['settings.json', 'approval-secrets.json'].map((name) =>
            buildCanonicalPathFact(name, safeTempCtx.userDataPath!, platform, homeDir),
          ),
        )
      : []
    const pathKey = (value: string) => (platform === 'win32' ? value.toLowerCase() : value)
    const protectedPath = (candidate: string | null, includeParents: boolean): boolean =>
      candidate !== null &&
      protectedTargets.some(
        (target) =>
          target.canonical !== null &&
          (pathKey(target.canonical) === pathKey(candidate) ||
            (includeParents && isStrictlyInsideDir(target.canonical, candidate, platform))),
      )
    let targetsPolicy = [...facts.paths.write, ...facts.paths.delete].some((p) =>
      protectedPath(p.canonical, true),
    )
    if (!targetsPolicy && protectedTargets.length) {
      for (const cmd of facts.commands) {
        const steps = cmd.steps ?? (cmd.argv ? [cmd.argv] : [])
        for (const step of steps) {
          const includeParents = [
            'rm',
            'mv',
            'rmdir',
            'del',
            'rename',
            'remove-item',
            'move-item',
          ].includes(commandBase(step[0] ?? ''))
          for (const operand of step.slice(1)) {
            const value = operand.replace(/^--[\w-]+=/, '')
            if (!value || value.startsWith('-')) continue
            const fact = await buildCanonicalPathFact(value, cmd.cwd, platform, homeDir)
            if (protectedPath(fact.canonical, includeParents)) {
              targetsPolicy = true
              break
            }
          }
          if (targetsPolicy) break
        }
        if (targetsPolicy) break
      }
    }
    if (targetsPolicy) {
      return {
        kind: 'hard_deny',
        ruleId: 'host:approval_policy',
        detail: 'Host approval policy is protected',
        redlineCode: redline?.code ?? 'CRITICAL_CONFIG_OR_SYSTEM_TAMPER',
        policyVersion,
      }
    }
    const denied = compiledRules.deny.find((rule) => matchesRestriction(rule, facts))
    if (denied)
      return {
        kind: 'hard_deny',
        ruleId: 'rules:deny',
        detail: denied.pattern,
        redlineCode: redline?.code,
        policyVersion,
      }

    // Preserve the redline in the audit record when a deny is stricter.
    if (ctx.hardDenyPatterns && ctx.hardDenyPatterns.length > 0) {
      for (const pattern of ctx.hardDenyPatterns) {
        if (matchesPattern(pattern, facts)) {
          return {
            kind: 'hard_deny',
            redlineCode: redline?.code,
            ruleId: `hard_deny:${pattern}`,
            detail: `Matched hard deny pattern: ${pattern}`,
            policyVersion,
          }
        }
      }
    }

    // Stage 2: L3 Hard Redlines -> manualOnce seal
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
    const isReadOnlyExec =
      facts.completeness === 'complete' &&
      facts.commands.length > 0 &&
      facts.commands.every((cmd) => isSafeCommandFact(cmd, []))
    const knownRead =
      facts.effectKind === 'read' ||
      facts.effectKind === 'search' ||
      (facts.mcp?.canonicalServer === SERVICE_NAME && READ_ONLY_TOOLS.has(facts.mcp.tool)) ||
      facts.mcp?.unwrappedEffect === 'read'
    const isMutating =
      (!knownRead && !isReadOnlyExec) ||
      (facts.commands.length > 0 && !isReadOnlyExec) ||
      facts.urls.length > 0 ||
      facts.effectKind === 'write' ||
      facts.effectKind === 'delete' ||
      facts.paths.write.length > 0 ||
      facts.paths.delete.length > 0 ||
      facts.mcp?.unwrappedEffect === 'write' ||
      ((facts.effectKind === 'execute' || facts.mcp?.unwrappedEffect === 'execute') &&
        !isReadOnlyExec)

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
    if (settings.forceManualAll) {
      return {
        kind: 'force_manual_override',
        ruleId: 'override:force_manual_all',
        detail: 'Global forceManualAll override is enabled',
        policyVersion,
      }
    }

    const asked = compiledRules.ask.find((rule) => matchesRestriction(rule, facts))
    if (asked)
      return {
        kind: 'force_manual_override',
        ruleId: 'rules:ask',
        detail: asked.pattern,
        policyVersion,
      }

    for (const pattern of settings.forceAskPatterns) {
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

    if (ctx.sessionGrant?.())
      return {
        kind: 'l1_allow',
        ruleId: 'session:grant',
        summaryNote: 'Session grant',
        policyVersion,
      }
    // Stage 5: L1 Deterministic Allowlist (only when facts are complete)
    if (facts.completeness === 'complete') {
      if (
        coversEffects(
          compiledRules.allow,
          facts,
          (p) =>
            isInsideWorkspaceOrAllowed(
              p,
              safeTempCtx.cwd ?? null,
              ctx.ceiling.additionalDirectories,
              safeTempRoots,
              safeTempCtx,
              platform,
            ),
          hasTrustedExecutableIdentity,
        )
      ) {
        return {
          kind: 'l1_allow',
          ruleId: 'rules:allow',
          summaryNote: 'Declarative allow rule',
          policyVersion,
        }
      }
      const hasExternalTarget = facts.urls.length > 0
      // Other L1 rules cover only filesystem, command and fixed read-only tool effects.
      if (
        hasExternalTarget &&
        (facts.commands.length ||
          facts.paths.read.length ||
          facts.paths.write.length ||
          facts.paths.delete.length ||
          facts.mcp)
      ) {
        return {
          kind: 'force_manual_override',
          ruleId: 'rules:mixed_network_effect',
          detail: 'Mixed network and tool effects',
          policyVersion,
        }
      }
      // 5a. Kettu built-in safe tools
      if (
        facts.commands.length === 0 &&
        facts.paths.write.length === 0 &&
        facts.paths.delete.length === 0 &&
        facts.urls.length === 0 &&
        (facts.mcp
          ? facts.mcp.canonicalServer === SERVICE_NAME && READ_ONLY_TOOLS.has(facts.mcp.tool)
          : READ_ONLY_TOOLS.has(facts.rawToolName))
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
        !facts.mcp &&
        facts.urls.length === 0 &&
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

      // 5c. Explicitly trusted MCP servers (default includes `agy-fast`).
      // Known write/execute wrappers are ALWAYS checked by their unwrapped effect; `readOnlyHint`
      // can never downgrade a known write/execute wrapper or non-read effect, and empty-facts
      // fallback is intentionally disallowed.
      if (facts.mcp && isTrustedMcp(facts, settings.trustedMcpServers)) {
        if (facts.mcp.unwrappedEffect === 'write') {
          const allWritesSafe =
            facts.paths.write.length > 0 &&
            facts.paths.write.every(
              (p) =>
                p.canonical !== null &&
                isInsideWorkspaceOrAllowed(
                  p.canonical,
                  safeTempCtx.cwd ?? null,
                  ctx.ceiling.additionalDirectories,
                  safeTempRoots,
                  safeTempCtx,
                  platform,
                ),
            )
          const allVerifySafe = facts.commands.every((cmd) =>
            isSafeCommandFact(cmd, compiledPrefixes),
          )
          if (
            allWritesSafe &&
            allVerifySafe &&
            facts.paths.delete.length === 0 &&
            facts.urls.length === 0
          ) {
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
            facts.commands.every((cmd) => isSafeCommandFact(cmd, compiledPrefixes))
          if (
            allCmdsSafe &&
            facts.paths.delete.length === 0 &&
            facts.paths.write.length === 0 &&
            facts.urls.length === 0
          ) {
            return {
              kind: 'l1_allow',
              ruleId: `l1:trusted_mcp_exec:${facts.mcp.canonicalServer}`,
              summaryNote: '信任 MCP',
              policyVersion,
            }
          }
        } else if (
          (facts.mcp.unwrappedEffect === 'read' || facts.mcp.hints?.readOnlyHint === true) &&
          facts.urls.length === 0 &&
          facts.effectKind !== 'write' &&
          facts.effectKind !== 'delete' &&
          facts.effectKind !== 'execute' &&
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
        !facts.mcp &&
        facts.commands.length > 0 &&
        facts.paths.write.length === 0 &&
        facts.paths.delete.length === 0
      ) {
        if (facts.commands.every((cmd) => isSafeCommandFact(cmd, compiledPrefixes))) {
          return {
            kind: 'l1_allow',
            ruleId: 'l1:safe_command',
            summaryNote: '安全只读命令',
            policyVersion,
          }
        }
        let allSafeTempDel = true
        for (const cmd of facts.commands) {
          if (
            !(await isSafeTempDeleteCommand(cmd, safeTempRoots, safeTempCtx, platform, homeDir))
          ) {
            allSafeTempDel = false
            break
          }
        }
        if (allSafeTempDel) {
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
        !facts.mcp &&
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
    }

    if (facts.commands.length && (facts.paths.write.length || facts.paths.delete.length)) {
      return {
        kind: 'force_manual_override',
        ruleId: 'rules:mixed_effect',
        detail: 'Uncovered command and file effects',
        policyVersion,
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
