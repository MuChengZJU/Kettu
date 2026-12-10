import { isFullAccessMode } from '@shared/agents'
import type { WorkflowPermissionMode } from '@shared/permission-modes'
// L1 deterministic approval rule engine with strict priority pipeline and hot-reloadable policy version.

import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_APPROVAL_SETTINGS,
  normalizeApprovalSettings,
  type RedlineCode,
  type ApprovalSettings,
  type PersistentApprovalGrant,
} from '@shared/approval'
import { compileRules, resolveRulePaths, coversEffects, matchesRestriction } from './rule-parser'
import { READ_ONLY_TOOLS } from '@shared/approval-rules'
import type { Platform } from '@shared/platform'
import { normalizePath, type AgyAskRule } from '../acp/agy-auto-policy'
import { commandSteps, unsafeArgvPrefix, unsafeCommand } from '../command-safety'
import { SERVICE_NAME } from '../service-name'
import {
  buildCanonicalPathFact,
  normalizeEnvPrefixedStep,
  deepFreeze,
  realpathWithMissingTail,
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
  readonly fullAccessRedlineCoverage?: import('@shared/agents').FullAccessRedlineCoverage
  readonly mode: string | null
  /** Explicit mode on the owning Routine, before ancestor ceilings are intersected. */
  readonly routinePermissionMode?: WorkflowPermissionMode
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
  readonly agyUserAllowRules?: readonly AgyAskRule[]
  readonly autoAllowedTools?: ReadonlySet<string>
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

/** Harmless display/encoding git `-c` config keys that cannot execute arbitrary commands. */
const SAFE_GIT_CONFIG_KEYS = new Set([
  'core.quotepath',
  'color.ui',
  'color.status',
  'color.diff',
  'color.branch',
  'i18n.logoutputencoding',
  'i18n.commitencoding',
  'log.decorate',
  'diff.noprefix',
  'advice.detachedhead',
])
const SAFE_GIT_CONFIG_VALUE_RE = /^[a-zA-Z0-9._-]+$/
const SENSITIVE_MCP_SERVER_RE =
  /(?:^|[-_])(?:admin|prod|production|billing|payment|finance|vault|secrets?)(?:$|[-_])/i
const SAFE_VERIFY_SCRIPT_NAME_RE =
  /^(?:test|typecheck|lint|check|build|verify|fmt|format)(?:[:_-][a-z0-9_-]+)?$/i
const UNSAFE_VERIFY_FLAGS = new Set([
  '--require',
  '-r',
  '--import',
  '--loader',
  '--eval',
  '-e',
  '--exec',
  '--command',
  '--plugin',
  '--config',
  '-c',
  '--experimental-loader',
])

const SAFE_DIRECT_VERIFY_BINS = new Set([
  'tsc',
  'vitest',
  'jest',
  'mocha',
  'ava',
  'pytest',
  'mypy',
  'pyright',
  'ruff',
  'flake8',
  'black',
  'isort',
  'eslint',
  'prettier',
  'oxlint',
  'biome',
  'svelte-check',
  'vue-tsc',
])
const SAFE_PKG_MANAGER_SUBCMDS = new Set([
  'test',
  't',
  'typecheck',
  'lint',
  'check',
  'build',
  'vitest',
  'jest',
  'tsc',
  'eslint',
  'prettier',
  'oxlint',
  'biome',
  'list',
  'ls',
  'outdated',
  'why',
  'info',
  'view',
  'format',
  'fmt',
])
const UNSAFE_RUN_SCRIPT_RE =
  /(?:^|[:_-])(?:deploy|publish|release|delete|destroy|drop|reset|clean|purge|migrate|wipe|nuke)(?:$|[:_-])/i
const SAFE_CARGO_SUBCMDS = new Set([
  'test',
  'check',
  'clippy',
  'fmt',
  'build',
  'doc',
  'metadata',
  'tree',
  '--version',
  '-v',
])
const SAFE_GO_SUBCMDS = new Set(['test', 'vet', 'build', 'fmt', 'list', 'version'])
const SAFE_PYTHON_MODULES = new Set([
  'pytest',
  'unittest',
  'mypy',
  'ruff',
  'py_compile',
  'compileall',
  'flake8',
  'black',
  'isort',
])
const SAFE_MAKE_TARGETS = new Set(['test', 'check', 'lint', 'build', 'typecheck', 'fmt', 'format'])
const SAFE_DOTNET_SUBCMDS = new Set(['test', 'build', 'format', '--version'])
const SAFE_JVM_BUILD_SUBCMDS = new Set(['test', 'check', 'compile', 'verify', '--version'])
const AUTO_MCP_READONLY_OR_REVERSIBLE_VERBS = new Set([
  'get',
  'list',
  'read',
  'search',
  'find',
  'query',
  'fetch',
  'view',
  'show',
  'describe',
  'inspect',
  'check',
  'status',
  'create',
  'add',
  'update',
  'edit',
  'set',
  'save',
  'draft',
  'open',
  'post',
  'comment',
  'reply',
  'assign',
  'label',
])
const AUTO_MCP_SENSITIVE_OR_DESTRUCTIVE_VERBS = new Set([
  'delete',
  'remove',
  'drop',
  'destroy',
  'purge',
  'wipe',
  'merge',
  'push',
  'force',
  'deploy',
  'publish',
  'release',
  'share',
  'retire',
  'submit',
  'overwrite',
  'revoke',
  'grant',
  'approve',
  'transfer',
  'pay',
  'charge',
  'send',
  'email',
  'invite',
])

function commandBase(word: string): string {
  const norm = word.replace(/\\/g, '/')
  const base = norm.split('/').at(-1) ?? norm
  return base.toLowerCase().replace(/\.exe$/i, '')
}

/** Strips safe leading `KEY=VAL` env assignments via the shared L3/L1 helper. */
function stripSafeEnvPrefix(step: readonly string[]): readonly string[] | null {
  const normalized = normalizeEnvPrefixedStep(step)
  if (normalized.dangerousEnv !== null) return null
  return normalized.step.length > 0 ? normalized.step : null
}

/** Ensures the executable is either a bare command name or cleanly resides in a standard system bin dir. */
function hasTrustedExecutableIdentity(word: string): boolean {
  const norm = word.replace(/\\/g, '/')
  if (!norm.includes('/')) return true
  if (norm.split('/').includes('..')) return false
  const canonical = path.posix.normalize(norm)
  return TRUSTED_BIN_PREFIXES.some(
    (prefix) => canonical.startsWith(prefix) && !canonical.slice(prefix.length).includes('/'),
  )
}

function isSafeGitConfigPair(pair: string): boolean {
  const eq = pair.indexOf('=')
  if (eq <= 0) return false
  const key = pair.slice(0, eq).trim().toLowerCase()
  const val = pair.slice(eq + 1).trim()
  return SAFE_GIT_CONFIG_KEYS.has(key) && SAFE_GIT_CONFIG_VALUE_RE.test(val)
}

/** Parses git global flags prior to the subcommand; returns null if any unsafe config flag is present. */
function parseSafeGitGlobalFlags(
  args: readonly string[],
): { sub: string; rest: readonly string[] } | null {
  let idx = 0
  while (idx < args.length && args[idx]!.startsWith('-')) {
    const flag = args[idx]!
    if (flag === '--config-env' || flag.startsWith('--config-env=')) return null
    if (flag === '-c') {
      const pair = args[idx + 1]
      if (!pair || !isSafeGitConfigPair(pair)) return null
      idx += 2
      continue
    }
    if (flag.startsWith('-c=')) {
      if (!isSafeGitConfigPair(flag.slice(3))) return null
      idx += 1
      continue
    }
    if (flag === '-C' || flag === '--git-dir' || flag === '--work-tree' || flag === '--namespace') {
      if (idx + 1 >= args.length) return null
      idx += 2
      continue
    }
    if (
      flag === '--no-pager' ||
      flag === '--no-optional-locks' ||
      flag === '--literal-pathspecs' ||
      flag === '--bare' ||
      flag.startsWith('--git-dir=') ||
      flag.startsWith('--work-tree=') ||
      flag.startsWith('--namespace=')
    ) {
      idx += 1
      continue
    }
    return null
  }
  const sub = args[idx]?.toLowerCase()
  if (!sub) return null
  return { sub, rest: args.slice(idx + 1) }
}

function hasUnsafeGitSubFlags(rest: readonly string[]): boolean {
  return rest.some(
    (a) =>
      a === '-o' ||
      a.startsWith('--output') ||
      a === '--ext-diff' ||
      a === '--exec' ||
      a.startsWith('--exec=') ||
      a === '--upload-pack' ||
      a.startsWith('--upload-pack=') ||
      a === '-u' ||
      a.startsWith('-u='),
  )
}

function isReadOnlyGitStep(args: readonly string[]): boolean {
  const parsed = parseSafeGitGlobalFlags(args)
  if (!parsed) return false
  const { sub, rest } = parsed
  if (hasUnsafeGitSubFlags(rest)) return false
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

function hasGitForceFlag(rest: readonly string[]): boolean {
  return rest.some(
    (a) =>
      a === '-f' || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a) || /^--fo(?:r(?:c(?:e)?)?)?(?:$|[-=])/.test(a),
  )
}

const SAFE_GIT_RESET_FLAGS = new Set(['--soft', '--mixed', '-q', '--quiet', '--'])

/** Harmless non-destructive mutating git commands allowed in L1 (blocked in plan/read-only by Stage 3). */
function isHarmlessMutatingGitStep(args: readonly string[]): boolean {
  const parsed = parseSafeGitGlobalFlags(args)
  if (!parsed) return false
  const { sub, rest } = parsed
  if (hasUnsafeGitSubFlags(rest)) return false
  if (sub === 'fetch' || sub === 'pull') {
    return !hasGitForceFlag(rest)
  }
  if (sub === 'merge') {
    return !hasGitForceFlag(rest)
  }
  if (sub === 'reset') {
    // Allowlist only explicit safe soft/mixed flags; reject any unknown or abbreviated option (`--ha`, `--me`, `--ke`).
    let afterSep = false
    for (const arg of rest) {
      if (afterSep) continue
      if (arg === '--') {
        afterSep = true
        continue
      }
      if (arg.startsWith('-') && !SAFE_GIT_RESET_FLAGS.has(arg)) return false
    }
    return true
  }
  if (sub === 'switch' || sub === 'checkout') {
    if (rest.includes('--')) return false
    if (hasGitForceFlag(rest) || rest.some((a) => a === '--discard-changes')) return false
    if (rest.some((a) => a === '.' || a === './' || a === ':/')) return false
    return true
  }
  if (sub === 'stash') {
    const action = rest[0]?.toLowerCase()
    if (!action) return true
    return ['push', 'save', 'list', 'show', 'apply', 'pop'].includes(action)
  }
  return false
}

function hasUnsafeVerifyArgs(args: readonly string[]): boolean {
  return args.some((a) => {
    const lower = a.toLowerCase()
    const eq = lower.indexOf('=')
    const flag = eq > 0 ? lower.slice(0, eq) : lower
    return UNSAFE_VERIFY_FLAGS.has(flag)
  })
}

/** Safe local dev/test/lint/typecheck verification steps allowed inside trusted `run_checks` or Auto mode. */
function isSafeVerificationStep(rawStep: readonly string[], allowDevGit = false): boolean {
  const step = stripSafeEnvPrefix(rawStep)
  if (!step || step.length === 0) return false
  if (!hasTrustedExecutableIdentity(step[0]!)) return false
  const head = commandBase(step[0]!)
  const args = step.slice(1)

  if (isReadOnlyStep(step)) return true
  if (head === 'git') {
    if (isHarmlessMutatingGitStep(args)) return true
    if (allowDevGit) {
      const parsed = parseSafeGitGlobalFlags(args)
      if (!parsed || hasUnsafeGitSubFlags(parsed.rest)) return false
      const { sub, rest } = parsed
      if (sub === 'add' || sub === 'commit' || sub === 'init') return true
      if (sub === 'branch') {
        return !rest.some((a) => a === '-d' || a === '-D' || a === '--delete' || a === '-M')
      }
      if (sub === 'tag') {
        return !rest.some((a) => a === '-d' || a === '--delete')
      }
      if (sub === 'worktree') {
        const action = rest[0]?.toLowerCase()
        return action !== 'remove' && action !== 'prune'
      }
    }
    return false
  }
  if (SAFE_DIRECT_VERIFY_BINS.has(head)) {
    return !hasUnsafeVerifyArgs(args)
  }
  if (head === 'pnpm' || head === 'npm' || head === 'yarn' || head === 'bun') {
    let idx = 0
    while (idx < args.length && args[idx]!.startsWith('-')) {
      const flag = args[idx]!
      if (flag === '--dir' || flag === '-C' || flag === '--filter' || flag === '--prefix') {
        if (idx + 1 >= args.length) return false
        idx += 2
      } else if (
        flag === '--silent' ||
        flag === '-s' ||
        flag === '--no-color' ||
        flag === '--color' ||
        flag.startsWith('--dir=') ||
        flag.startsWith('--filter=') ||
        flag.startsWith('--prefix=')
      ) {
        idx += 1
      } else {
        // Reject unknown leading flags (e.g. `--script-shell=...`, `--userconfig=...`).
        return false
      }
    }
    const sub = args[idx]?.toLowerCase()
    if (!sub) return false
    const tail = args.slice(idx + 1)
    if (sub === 'run') {
      const script = tail[0]
      return Boolean(
        script &&
        SAFE_VERIFY_SCRIPT_NAME_RE.test(script) &&
        !UNSAFE_RUN_SCRIPT_RE.test(script) &&
        !hasUnsafeVerifyArgs(tail.slice(1)),
      )
    }
    if (sub === 'exec') {
      return tail.length > 0 && isSafeVerificationStep(tail, allowDevGit)
    }
    return SAFE_PKG_MANAGER_SUBCMDS.has(sub) && !hasUnsafeVerifyArgs(tail)
  }
  if (head === 'npx' || head === 'pnpx' || head === 'bunx') {
    const firstNonFlagIdx = args.findIndex((a) => !a.startsWith('-'))
    if (firstNonFlagIdx < 0) return false
    const leading = args.slice(0, firstNonFlagIdx)
    if (
      leading.some((f) => f !== '--no-install' && f !== '--no' && f !== '-q' && f !== '--quiet')
    ) {
      return false
    }
    const bin = args[firstNonFlagIdx]!
    return (
      SAFE_DIRECT_VERIFY_BINS.has(commandBase(bin)) &&
      !hasUnsafeVerifyArgs(args.slice(firstNonFlagIdx + 1))
    )
  }
  if (head === 'cargo') {
    const sub = args[0]?.toLowerCase()
    if (!sub || !SAFE_CARGO_SUBCMDS.has(sub)) return false
    return !hasUnsafeVerifyArgs(args.slice(1))
  }
  if (head === 'go') {
    const sub = args[0]?.toLowerCase()
    if (!sub) return false
    const goTail = args.slice(1)
    if (
      goTail.some((a) => {
        const lower = a.toLowerCase()
        return (
          lower === '-exec' ||
          lower.startsWith('-exec=') ||
          lower === '-toolexec' ||
          lower.startsWith('-toolexec=') ||
          lower === '-overlay' ||
          lower.startsWith('-overlay=') ||
          lower === '-modfile' ||
          lower.startsWith('-modfile=')
        )
      })
    ) {
      return false
    }
    if (SAFE_GO_SUBCMDS.has(sub)) return true
    if (sub === 'mod') {
      const modSub = args[1]?.toLowerCase()
      return modSub === 'tidy' || modSub === 'verify' || modSub === 'graph'
    }
    return false
  }
  if (head === 'uv') {
    const sub = args[0]?.toLowerCase()
    if (!sub) return false
    if (sub === 'version' || sub === '--version' || sub === 'tree') return true
    if (sub === 'pip') {
      const pipSub = args[1]?.toLowerCase()
      return pipSub === 'list' || pipSub === 'freeze' || pipSub === 'check' || pipSub === 'show'
    }
    if (sub === 'run') {
      let idx = 1
      while (idx < args.length && args[idx]!.startsWith('-')) {
        if (args[idx] === '--directory' || args[idx] === '--project' || args[idx] === '--with') {
          idx += 2
        } else {
          idx += 1
        }
      }
      const inner = args.slice(idx)
      return inner.length > 0 && isSafeVerificationStep(inner, allowDevGit)
    }
    return false
  }
  if (head === 'python' || head === 'python3') {
    if (args.length === 1 && (args[0] === '--version' || args[0] === '-V')) return true
    if (args[0] === '-m' && args[1]) {
      return SAFE_PYTHON_MODULES.has(args[1].toLowerCase())
    }
    return false
  }
  if (head === 'node') {
    if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) return true
    if (args[0] === '--check' || args[0] === '-c') return true
    return false
  }
  if (head === 'make') {
    const targets = args.filter((a) => !a.startsWith('-') && !a.includes('='))
    return targets.length > 0 && targets.every((t) => SAFE_MAKE_TARGETS.has(t.toLowerCase()))
  }
  if (head === 'dotnet') {
    const sub = args[0]?.toLowerCase()
    return Boolean(sub && SAFE_DOTNET_SUBCMDS.has(sub))
  }
  if (head === 'mvn' || head === 'gradle' || head === 'gradlew') {
    const sub = args.find((a) => !a.startsWith('-'))?.toLowerCase()
    return Boolean(sub && SAFE_JVM_BUILD_SUBCMDS.has(sub))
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

const SAFE_PERSISTABLE_GIT_SUBCOMMANDS = new Set([
  'push',
  'pull',
  'fetch',
  'merge',
  'rebase',
  'cherry-pick',
  'commit',
  'add',
  'branch',
  'tag',
  'stash',
  'switch',
  'submodule',
  'worktree',
])

/**
 * Validates whether a command prefix (for `allowedCommandPrefixes` or persistent "Always allow")
 * is safe to store. Preserves `unsafeArgvPrefix` for non-git executables while allowing explicit
 * non-destructive git subcommands like `git push` (L3 redlines still block `--force`/`--hard`).
 */
function isSafeAllowedCommandPrefix(words: readonly string[]): boolean {
  if (words.length === 0) return false
  if (!hasTrustedExecutableIdentity(words[0]!)) return false
  if (commandBase(words[0]!) === 'git') {
    if (words.length < 2) return false
    const sub = words[1]!.toLowerCase()
    if (!SAFE_PERSISTABLE_GIT_SUBCOMMANDS.has(sub)) return false
    return words.every((w) => /^[^\s'"`$\\;&|<>(){}!*?[\]#]+$/.test(w))
  }
  return !unsafeArgvPrefix(words)
}

function isSafeCommandFact(
  cmd: ExtractedCommandFact,
  allowedPrefixes: readonly (readonly string[])[],
  options: {
    allowHarmlessGit?: boolean
    allowVerification?: boolean
    allowDevGit?: boolean
  } = {},
): boolean {
  if (cmd.parseState !== 'clean' && cmd.parseState !== 'compound_clean') return false
  const steps = cmd.steps ?? (cmd.argv ? [cmd.argv] : null)
  if (!steps || steps.length === 0) return false
  // Ensure the raw shell line parses cleanly without hidden expansions, globs, or redirections.
  if (commandSteps(cmd.raw, cmd.shell) === null) return false
  return steps.every((rawStep) => {
    const step = stripSafeEnvPrefix(rawStep)
    if (!step || step.length === 0) return false
    if (isReadOnlyStep(step)) return true
    if (options.allowHarmlessGit && commandBase(step[0]!) === 'git') {
      if (hasTrustedExecutableIdentity(step[0]!) && isHarmlessMutatingGitStep(step.slice(1))) {
        return true
      }
    }
    if (options.allowVerification && isSafeVerificationStep(step, options.allowDevGit)) {
      return true
    }
    if (matchesUserAllowedPrefixes(step, allowedPrefixes)) {
      if (commandBase(step[0]!) === 'git') {
        const parsed = parseSafeGitGlobalFlags(step.slice(1))
        return Boolean(parsed && !hasUnsafeGitSubFlags(parsed.rest))
      }
      return !unsafeCommand(step.join(' '), cmd.shell)
    }
    return false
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

function trustedMcpMatchKind(
  facts: ApprovalFacts,
  trustedList: readonly string[],
): 'none' | 'server' | 'exact_tool' {
  if (!facts.mcp) return 'none'
  const canonicalServer = facts.mcp.canonicalServer.toLowerCase()
  const rawServer = facts.mcp.rawServer.toLowerCase()
  const tool = facts.mcp.tool.toLowerCase()
  const canonicalFull = `${canonicalServer}/${tool}`
  const rawFull = `${rawServer}/${tool}`
  let serverMatch = false
  for (const entry of trustedList) {
    const norm = entry.trim().toLowerCase()
    if (!norm) continue
    if (norm === canonicalFull || norm === rawFull) return 'exact_tool'
    if (norm === canonicalServer || norm === rawServer) serverMatch = true
  }
  return serverMatch ? 'server' : 'none'
}

function isInsideAgyBrain(
  canonicalPath: string,
  safeTempCtx: SafeTempContext,
  platform: Platform,
  homeDir: string,
): boolean {
  if (!safeTempCtx.agentHome) return false
  const brainBase = normalizePath(
    path.join(
      safeTempCtx.agentHome,
      '.gemini',
      safeTempCtx.agyAppDataDir ?? 'antigravity-cli',
      'brain',
    ),
    null,
    platform,
    homeDir,
  )
  return isStrictlyInsideDir(canonicalPath, brainBase, platform)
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

function matchesAgyMcpTarget(mcp: NonNullable<ApprovalFacts['mcp']>, target: string): boolean {
  const needle = target.trim().toLowerCase()
  if (!needle) return false
  if (needle === '*') return true
  const canonicalServer = mcp.canonicalServer.toLowerCase()
  const rawServer = mcp.rawServer.toLowerCase()
  const tool = mcp.tool.toLowerCase()
  const rawName = mcp.rawName.toLowerCase()
  const rawBody = rawName.startsWith('mcp_')
    ? rawName.slice('mcp_'.length)
    : rawName.startsWith('mcp__')
      ? rawName.slice('mcp__'.length)
      : rawName
  if (needle.endsWith('/*')) {
    const srv = needle.slice(0, -2)
    return (
      canonicalServer === srv ||
      rawServer === srv ||
      rawBody.startsWith(`${srv}_`) ||
      rawBody.startsWith(`${srv}__`)
    )
  }
  const candidates = [`${canonicalServer}/${tool}`, `${rawServer}/${tool}`, rawName, rawBody]
  return candidates.some((c) => simpleGlobMatch(needle, c))
}

function matchesAgySingleCommandTarget(stepText: string, target: string): boolean {
  const trimmed = stepText.trim()
  const t = target.trim()
  if (!t || !trimmed) return false
  if (t === '*') return true
  if (t.startsWith('regex:')) {
    const pattern = t.slice('regex:'.length)
    try {
      return new RegExp(`^(?:${pattern})$`, 'i').test(trimmed)
    } catch {
      return false
    }
  }
  const lowerStep = trimmed.toLowerCase()
  const lowerTarget = t.toLowerCase()
  if (lowerTarget.includes('*')) return simpleGlobMatch(lowerTarget, lowerStep)
  return (
    lowerStep === lowerTarget ||
    lowerStep.startsWith(`${lowerTarget} `) ||
    lowerStep.startsWith(`${lowerTarget}\t`)
  )
}

function matchesAgyPathTarget(
  canonicalPath: string,
  target: string,
  cwd: string | null,
  platform: Platform,
  homeDir: string,
): boolean {
  const t = target.trim()
  if (!t) return false
  if (t === '*') return true
  if (t.includes('*')) {
    return simpleGlobMatch(t.toLowerCase(), canonicalPath.toLowerCase())
  }
  const normTarget = normalizePath(t, cwd, platform, homeDir)
  return canonicalPath === normTarget || isStrictlyInsideDir(canonicalPath, normTarget, platform)
}

function matchesAgyUrlTarget(rawUrl: string, target: string): boolean {
  const t = target.trim().toLowerCase()
  if (!t) return false
  if (t === '*') return true
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    return host === t || host.endsWith(`.${t}`) || simpleGlobMatch(t, host)
  } catch {
    return false
  }
}

function matchesAgyUserAskRules(
  facts: ApprovalFacts,
  rules: readonly AgyAskRule[] | undefined,
  cwd: string | null,
  platform: Platform,
  homeDir: string,
): boolean {
  if (!rules || rules.length === 0) return false
  for (const rule of rules) {
    const action = rule.action.toLowerCase()
    if (
      action === 'command' ||
      action === 'run_command' ||
      action === 'bash' ||
      action === 'unsandboxed'
    ) {
      for (const cmd of facts.commands) {
        if (matchesAgySingleCommandTarget(cmd.raw, rule.target)) return true
        const steps = cmd.steps ?? (cmd.argv ? [cmd.argv] : null)
        if (steps?.some((step) => matchesAgySingleCommandTarget(step.join(' '), rule.target))) {
          return true
        }
      }
    } else if (action === 'mcp' && facts.mcp) {
      if (matchesAgyMcpTarget(facts.mcp, rule.target)) return true
    } else if (action === 'read_url' || action === 'execute_url') {
      for (const url of facts.urls) {
        if (matchesAgyUrlTarget(url, rule.target)) return true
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
        const lexical = normalizePath(p.raw, cwd, platform, homeDir)
        if (matchesAgyPathTarget(lexical, rule.target, cwd, platform, homeDir)) return true
        if (p.canonical && matchesAgyPathTarget(p.canonical, rule.target, cwd, platform, homeDir)) {
          return true
        }
      }
    }
  }
  return false
}

/**
 * Evaluates Antigravity `settings.json` `permissions.allow` rules strictly below L3 redlines,
 * session ceilings, and `permissions.ask`. Every sub-step/path must pass safely (no compound bypass).
 */
function matchesAgyUserAllowRules(
  facts: ApprovalFacts,
  rules: readonly AgyAskRule[] | undefined,
  cwd: string | null,
  additionalDirs: readonly string[] | undefined,
  safeTempRoots: readonly string[],
  safeTempCtx: SafeTempContext,
  platform: Platform,
  homeDir: string,
): boolean {
  if (!rules || rules.length === 0 || facts.urls.length || facts.paths.delete.length) return false
  if (facts.completeness !== 'complete') return false

  // MCP allow rules
  if (facts.mcp) {
    const mcpRules = rules.filter((r) => r.action.toLowerCase() === 'mcp')
    if (mcpRules.some((r) => matchesAgyMcpTarget(facts.mcp!, r.target))) {
      // Wrapper safety: unwrapped commands/writes must still be structurally clean and in bounds.
      if (facts.mcp.unwrappedEffect === 'write') {
        const writesOk =
          facts.paths.write.length > 0 &&
          facts.paths.write.every(
            (p) =>
              p.canonical !== null &&
              isInsideWorkspaceOrAllowed(
                p.canonical,
                cwd,
                additionalDirs,
                safeTempRoots,
                safeTempCtx,
                platform,
              ),
          )
        const cmdsOk = facts.commands.every((cmd) =>
          isSafeCommandFact(cmd, [], { allowVerification: true }),
        )
        return writesOk && cmdsOk
      }
      if (facts.mcp.unwrappedEffect === 'execute') {
        return (
          !facts.paths.write.length &&
          facts.commands.length > 0 &&
          facts.commands.every(
            (cmd) =>
              (cmd.parseState === 'clean' || cmd.parseState === 'compound_clean') &&
              !unsafeCommand(cmd.raw, cmd.shell),
          )
        )
      }
      return !facts.commands.length && !facts.paths.write.length
    }
    return false
  }

  // Command allow rules: reject blanket `command(*)` and verify EVERY step in compound commands.
  if (
    facts.effectKind === 'execute' &&
    facts.commands.length > 0 &&
    !facts.paths.write.length &&
    facts.paths.delete.length === 0
  ) {
    const cmdRules = rules.filter((r) => {
      const a = r.action.toLowerCase()
      return (a === 'command' || a === 'run_command' || a === 'bash') && r.target.trim() !== '*'
    })
    if (cmdRules.length > 0) {
      const allCommandsMatched = facts.commands.every((cmd) => {
        if (cmd.parseState !== 'clean' && cmd.parseState !== 'compound_clean') return false
        if (unsafeCommand(cmd.raw, cmd.shell)) return false
        const steps = cmd.steps ?? (cmd.argv ? [cmd.argv] : null)
        if (!steps || steps.length === 0) return false
        return steps.every((rawStep) => {
          const step = stripSafeEnvPrefix(rawStep)
          if (!step || step.length === 0 || !hasTrustedExecutableIdentity(step[0]!)) return false
          if (isReadOnlyStep(step)) return true
          const stepText = step.join(' ')
          return cmdRules.some((r) => matchesAgySingleCommandTarget(stepText, r.target))
        })
      })
      if (allCommandsMatched) return true
    }
  }

  // File write allow rules (never wildcard `*`)
  if (
    facts.effectKind === 'write' &&
    facts.paths.write.length > 0 &&
    facts.paths.delete.length === 0 &&
    facts.commands.length === 0
  ) {
    const writeRules = rules.filter((r) => {
      const a = r.action.toLowerCase()
      return (a === 'write' || a === 'write_file' || a === 'edit_file') && r.target.trim() !== '*'
    })
    if (
      writeRules.length > 0 &&
      facts.paths.write.every(
        (p) =>
          p.canonical !== null &&
          writeRules.some((r) =>
            matchesAgyPathTarget(p.canonical!, r.target, cwd, platform, homeDir),
          ),
      )
    ) {
      return true
    }
  }

  // File read allow rules
  if (
    (facts.effectKind === 'read' || facts.effectKind === 'search') &&
    facts.paths.read.length > 0 &&
    facts.paths.write.length === 0 &&
    facts.paths.delete.length === 0 &&
    facts.commands.length === 0
  ) {
    const readRules = rules.filter((r) => {
      const a = r.action.toLowerCase()
      return a === 'read' || a === 'read_file'
    })
    if (
      readRules.length > 0 &&
      facts.paths.read.every(
        (p) =>
          p.canonical !== null &&
          readRules.some((r) =>
            matchesAgyPathTarget(p.canonical!, r.target, cwd, platform, homeDir),
          ),
      )
    ) {
      return true
    }
  }

  return false
}

function tokenizeToolVerb(toolName: string): string[] {
  return toolName
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function isSafeAutoExternalMcp(facts: ApprovalFacts): boolean {
  if (
    !facts.mcp ||
    facts.commands.length ||
    facts.paths.write.length ||
    facts.paths.delete.length ||
    facts.urls.length
  )
    return false
  if (facts.mcp.unwrappedEffect !== undefined) return false
  if (facts.mcp.canonicalServer === 'agy-fast' || facts.mcp.canonicalServer === SERVICE_NAME) {
    return false
  }
  if (facts.mcp.hints?.destructiveHint === true) return false
  const tokens = tokenizeToolVerb(facts.mcp.tool)
  if (tokens.some((tok) => AUTO_MCP_SENSITIVE_OR_DESTRUCTIVE_VERBS.has(tok))) return false
  if (facts.mcp.hints?.readOnlyHint === true) return true
  if (SENSITIVE_MCP_SERVER_RE.test(facts.mcp.canonicalServer)) {
    const first = tokens[0]
    return Boolean(
      first &&
      [
        'get',
        'list',
        'read',
        'search',
        'find',
        'query',
        'view',
        'show',
        'describe',
        'inspect',
      ].includes(first),
    )
  }
  const first = tokens[0]
  return Boolean(first && AUTO_MCP_READONLY_OR_REVERSIBLE_VERBS.has(first))
}

const SUBCOMMAND_EXECUTABLES = new Set([
  'git',
  'gh',
  'pnpm',
  'npm',
  'yarn',
  'bun',
  'cargo',
  'go',
  'uv',
  'docker',
  'kubectl',
  'helm',
  'terraform',
  'dotnet',
  'brew',
  'apt',
  'pip',
  'pip3',
  'systemctl',
  'fly',
  'vercel',
  'wrangler',
  'firebase',
  'aws',
  'gcloud',
  'az',
])

/**
 * Derives a safe persistent ApprovalSettings grant (MCP server/tool or command prefix) from a
 * non-redline ApprovalFacts snapshot. Returns null whenever a safe persistent rule cannot be built.
 */
export function derivePersistentGrant(
  facts: ApprovalFacts,
  settings: ApprovalSettings,
): PersistentApprovalGrant | null {
  if (facts.completeness !== 'complete' || facts.extraCapabilities?.length) return null
  if (facts.upstreamRisk === 'destructive') return null

  const trustedLower = new Set(settings.trustedMcpServers.map((s) => s.trim().toLowerCase()))
  const prefixLower = new Set(settings.allowedCommandPrefixes.map((p) => p.trim().toLowerCase()))

  if (facts.mcp) {
    if (facts.mcp.hints?.destructiveHint === true) return null
    const server = facts.mcp.canonicalServer
    const full = `${server}/${facts.mcp.tool}`

    // Known wrappers (`agy-fast`, `kettu/terminal_run`) already trusted at server level:
    // for `run_checks` / `terminal_run`, offer persisting the underlying safe command prefix instead.
    if (facts.mcp.unwrappedEffect === 'execute' && trustedLower.has(server.toLowerCase())) {
      return deriveCommandPrefixGrant(facts.commands, prefixLower)
    }
    if (facts.mcp.unwrappedEffect === 'write' && trustedLower.has(server.toLowerCase())) {
      return null
    }
    if (server === 'agy-fast') {
      if (trustedLower.has('agy-fast')) return null
      return { kind: 'mcp_server', server: 'agy-fast', label: 'agy-fast' }
    }
    const sensitiveOrBuiltin = server === SERVICE_NAME || SENSITIVE_MCP_SERVER_RE.test(server)
    if (sensitiveOrBuiltin || trustedLower.has(server.toLowerCase())) {
      if (trustedLower.has(full.toLowerCase())) return null
      return { kind: 'mcp_server', server: full, label: full }
    }
    return { kind: 'mcp_server', server, label: server }
  }

  if (facts.effectKind === 'execute' && facts.paths.delete.length === 0) {
    return deriveCommandPrefixGrant(facts.commands, prefixLower)
  }

  return null
}

function deriveCommandPrefixGrant(
  commands: readonly ExtractedCommandFact[],
  existingPrefixesLower: ReadonlySet<string>,
): PersistentApprovalGrant | null {
  if (commands.length !== 1) return null
  const cmd = commands[0]!
  if (cmd.parseState !== 'clean') return null
  if (commandSteps(cmd.raw, cmd.shell) === null) return null
  const rawStep = cmd.steps?.[0] ?? cmd.argv
  if (!rawStep || rawStep.length === 0) return null
  const step = stripSafeEnvPrefix(rawStep)
  if (!step || step.length === 0 || !hasTrustedExecutableIdentity(step[0]!)) return null
  const head = commandBase(step[0]!)
  if (head !== 'git' && unsafeCommand(cmd.raw, cmd.shell)) return null
  if (head === 'git') {
    const parsed = parseSafeGitGlobalFlags(step.slice(1))
    if (!parsed || hasUnsafeGitSubFlags(parsed.rest)) return null
    const prefixWords = ['git', parsed.sub]
    if (!isSafeAllowedCommandPrefix(prefixWords)) return null
    const prefix = prefixWords.join(' ')
    if (existingPrefixesLower.has(prefix.toLowerCase())) return null
    return { kind: 'command_prefix', prefix, label: prefix }
  }
  const second = step[1]
  const useTwoWords =
    Boolean(second) &&
    !second!.startsWith('-') &&
    !second!.includes('/') &&
    !second!.includes('\\') &&
    !second!.includes('=') &&
    (SUBCOMMAND_EXECUTABLES.has(head) || second!.length <= 24)
  const prefixWords = useTwoWords ? [head, second!] : [head]
  if (!isSafeAllowedCommandPrefix(prefixWords)) return null
  const prefix = prefixWords.join(' ')
  if (existingPrefixesLower.has(prefix.toLowerCase())) return null
  return { kind: 'command_prefix', prefix, label: prefix }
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
      if (!isSafeAllowedCommandPrefix(words)) continue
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
      protectedPath(p.canonical ?? p.lexical, true),
    )
    if (!targetsPolicy) {
      for (const cmd of facts.commands) {
        if (
          !['clean', 'compound_clean'].includes(cmd.parseState) &&
          (/settings\.json|approval-secrets\.json/i.test(cmd.raw) ||
            (safeTempCtx.userDataPath &&
              pathKey(cmd.raw).includes(pathKey(safeTempCtx.userDataPath))))
        ) {
          targetsPolicy = true
          break
        }
        if (!protectedTargets.length) continue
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
            const fact = await buildCanonicalPathFact(
              value,
              cmd.cwd ?? safeTempCtx.cwd ?? null,
              platform,
              homeDir,
            )
            if (protectedPath(fact.canonical ?? fact.lexical, includeParents)) {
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
    const denied = (await resolveRulePaths(compiledRules.deny, facts.cwd, platform)).find((rule) =>
      matchesRestriction(rule, facts),
    )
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

    if (facts.harness === 'pi' && facts.nativePlanForbidden) {
      return {
        kind: 'hard_deny',
        ruleId: 'pi:native_plan',
        detail: 'Pi Plan permits only read and search tools',
        redlineCode: redline?.code,
        policyVersion,
      }
    }

    if (redline && ctx.ceiling.routinePermissionMode === 'full-access') {
      return {
        kind: 'hard_deny',
        ruleId: 'routine:full_access_redline',
        detail: redline.detail,
        redlineCode: redline.code,
        policyVersion,
      }
    }

    if (
      redline &&
      (ctx.ceiling.fullAccessRedlineCoverage || isFullAccessMode(ctx.ceiling.mode ?? undefined))
    ) {
      return {
        kind: 'hard_deny',
        ruleId: 'mode:full_access_redline',
        redlineCode: redline.code,
        detail: redline.detail,
        policyVersion,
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
    const isExplicitlyReadOnlyMcp =
      facts.mcp !== null &&
      facts.paths.write.length === 0 &&
      facts.paths.delete.length === 0 &&
      facts.commands.length === 0 &&
      ((facts.mcp.canonicalServer === SERVICE_NAME && READ_ONLY_TOOLS.has(facts.mcp.tool)) ||
        facts.mcp.unwrappedEffect === 'read' ||
        (facts.mcp.unwrappedEffect === undefined && facts.mcp.hints?.readOnlyHint === true))
    const knownRead =
      facts.effectKind === 'read' ||
      facts.effectKind === 'search' ||
      (facts.mcp?.canonicalServer === SERVICE_NAME && READ_ONLY_TOOLS.has(facts.mcp.tool)) ||
      isExplicitlyReadOnlyMcp
    const isMutating =
      (!knownRead && !isReadOnlyExec) ||
      (facts.commands.length > 0 && !isReadOnlyExec) ||
      facts.urls.length > 0 ||
      facts.effectKind === 'write' ||
      facts.effectKind === 'delete' ||
      facts.paths.write.length > 0 ||
      facts.paths.delete.length > 0 ||
      facts.mcp?.unwrappedEffect === 'write' ||
      ((facts.mcp !== null || facts.effectKind === 'mcp') && !isExplicitlyReadOnlyMcp) ||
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

    const asked = (await resolveRulePaths(compiledRules.ask, facts.cwd, platform)).find((rule) =>
      matchesRestriction(rule, facts),
    )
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

    if (matchesAgyUserAskRules(facts, ctx.agyUserAskRules, facts.cwd, platform, homeDir)) {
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
    if (facts.completeness === 'complete' && !facts.extraCapabilities?.length) {
      const canonicalCwd =
        compiledRules.allow.length && safeTempCtx.cwd
          ? await realpathWithMissingTail(safeTempCtx.cwd, platform)
          : null
      if (
        coversEffects(
          await resolveRulePaths(compiledRules.allow, facts.cwd, platform),
          facts,
          (p) =>
            isInsideWorkspaceOrAllowed(
              p,
              canonicalCwd,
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
        !['write', 'delete', 'execute'].includes(facts.effectKind) &&
        (!facts.mcp?.unwrappedEffect || facts.mcp.unwrappedEffect === 'read') &&
        (ctx.autoAllowedTools?.has(facts.rawToolName) ||
          (facts.mcp
            ? facts.mcp.canonicalServer === SERVICE_NAME && READ_ONLY_TOOLS.has(facts.mcp.tool)
            : READ_ONLY_TOOLS.has(facts.rawToolName)))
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
      // fallback on `agy-fast` / `kettu` is intentionally disallowed.
      const trustedMatch = trustedMcpMatchKind(facts, settings.trustedMcpServers)
      if (facts.mcp && trustedMatch !== 'none') {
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
            isSafeCommandFact(cmd, compiledPrefixes, {
              allowHarmlessGit: true,
              allowVerification: true,
            }),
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
            facts.commands.every((cmd) =>
              isSafeCommandFact(cmd, compiledPrefixes, {
                allowHarmlessGit: true,
                allowVerification: true,
              }),
            )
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
          (facts.mcp.unwrappedEffect === 'read' ||
            facts.mcp.hints?.readOnlyHint === true ||
            trustedMatch === 'exact_tool' ||
            (trustedMatch === 'server' &&
              facts.mcp.canonicalServer !== 'agy-fast' &&
              facts.mcp.canonicalServer !== SERVICE_NAME &&
              !SENSITIVE_MCP_SERVER_RE.test(facts.mcp.canonicalServer))) &&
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

      // 5d. Safe read-only commands, harmless Git commands, & user-whitelisted command prefixes
      if (
        facts.effectKind === 'execute' &&
        !facts.mcp &&
        facts.commands.length > 0 &&
        facts.paths.write.length === 0 &&
        facts.paths.delete.length === 0
      ) {
        if (
          facts.commands.every((cmd) =>
            isSafeCommandFact(cmd, compiledPrefixes, { allowHarmlessGit: true }),
          )
        ) {
          return {
            kind: 'l1_allow',
            ruleId: 'l1:safe_command',
            summaryNote: '安全命令',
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

      // 5f. Antigravity settings.json `permissions.allow` (strictly below L3 redlines, ceiling, & `ask`)
      if (
        matchesAgyUserAllowRules(
          facts,
          ctx.agyUserAllowRules,
          facts.cwd,
          ctx.ceiling.additionalDirectories,
          safeTempRoots,
          safeTempCtx,
          platform,
          homeDir,
        )
      ) {
        return {
          kind: 'l1_allow',
          ruleId: 'l1:agy_user_allow',
          summaryNote: '用户允许规则',
          policyVersion,
        }
      }

      // 5g. Unified Antigravity managed Auto / Accept-Edits rules (replaces duplicate agy-auto-policy)
      if (
        facts.harness === 'antigravity' &&
        (ceilingMode === 'auto' || ceilingMode === 'accept-edits')
      ) {
        if (
          facts.effectKind === 'write' &&
          facts.commands.length === 0 &&
          facts.paths.delete.length === 0 &&
          facts.paths.write.length > 0 &&
          facts.paths.write.every(
            (p) =>
              p.canonical !== null &&
              (isInsideWorkspaceOrAllowed(
                p.canonical,
                facts.cwd,
                ctx.ceiling.additionalDirectories,
                safeTempRoots,
                safeTempCtx,
                platform,
              ) ||
                isInsideAgyBrain(p.canonical, safeTempCtx, platform, homeDir)),
          )
        ) {
          return {
            kind: 'l1_allow',
            ruleId: 'l1:managed_auto_write',
            summaryNote: '工作区编辑',
            policyVersion,
          }
        }

        if (ceilingMode === 'auto') {
          if (
            facts.effectKind === 'execute' &&
            facts.commands.length > 0 &&
            facts.paths.delete.length === 0 &&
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
            ) &&
            facts.commands.every((cmd) =>
              isSafeCommandFact(cmd, compiledPrefixes, {
                allowHarmlessGit: true,
                allowVerification: true,
                allowDevGit: true,
              }),
            )
          ) {
            return {
              kind: 'l1_allow',
              ruleId: 'l1:managed_auto_command',
              summaryNote: '常规研发命令',
              policyVersion,
            }
          }

          if (
            facts.effectKind === 'fetch' &&
            facts.urls.length > 0 &&
            facts.urls.every((u) => {
              try {
                const parsed = new URL(u)
                return parsed.protocol === 'http:' || parsed.protocol === 'https:'
              } catch {
                return false
              }
            })
          ) {
            return {
              kind: 'l1_allow',
              ruleId: 'l1:managed_auto_web',
              summaryNote: '公开网页读取',
              policyVersion,
            }
          }

          if (isSafeAutoExternalMcp(facts)) {
            return {
              kind: 'l1_allow',
              ruleId: `l1:managed_auto_mcp:${facts.mcp!.canonicalServer}`,
              summaryNote: '常规 MCP 工具',
              policyVersion,
            }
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
    if (
      isFullAccessMode(ceilingMode ?? undefined) &&
      facts.completeness === 'complete' &&
      !facts.extraCapabilities?.length &&
      facts.effectKind !== 'other' &&
      ctx.allowOnceOptionId
    ) {
      return {
        kind: 'l1_allow',
        ruleId: 'mode:full_access',
        summaryNote: 'Full access',
        policyVersion,
      }
    }
    // Stage 6: Surviving scope candidate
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

    return { kind: 'no_match', policyVersion }
  }
}
