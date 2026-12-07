// L3 hard redline evaluator. Matches always produce `manualOnce: true` and cannot be overridden
// by upstream `safe` hints, L1 allowlists, session grants, or batch approval loops.

import { lstat, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { RedlineCode } from '@shared/approval'
import type { Platform } from '@shared/platform'
import {
  isCoreProjectPath,
  isSensitiveReadPath,
  isSensitiveWritePath,
  normalizePath,
} from '../acp/agy-auto-policy'
import { SERVICE_NAME } from '../service-name'
import {
  buildCanonicalPathFact,
  normalizeEnvPrefixedStep,
  type ApprovalFacts,
  type CanonicalPathFact,
  type ExtractedCommandFact,
} from './facts'

export interface SafeTempContext {
  readonly cwd?: string | null
  readonly botWorkspace?: string | null
  readonly agentHome?: string | null
  readonly agyAppDataDir?: string | null
  readonly userDataPath?: string | null
  readonly tempDirs?: readonly string[]
  readonly homeDir?: string
  readonly platform?: Platform
}

export interface RedlineVerdict {
  readonly code: RedlineCode
  readonly target: string
  readonly detail: string
}

const KETTU_SENSITIVE_FILES = new Set([
  'account.json',
  'settings.json',
  'approval-secrets.json',
  'ssh-vault.enc',
  'ssh-vault.json',
  'relay-key.json',
  'relay-key.pem',
  'push-key.json',
  'device-key.json',
  'identity.key',
])

const PRIVILEGE_COMMANDS = new Set(['sudo', 'su', 'doas', 'pkexec', 'gsudo', 'runas'])
const DISK_AND_SYSTEM_COMMANDS = new Set([
  'mkfs',
  'dd',
  'diskutil',
  'fdisk',
  'parted',
  'shutdown',
  'reboot',
  'halt',
  'poweroff',
])
const NETWORK_FETCH_COMMANDS = new Set(['curl', 'wget', 'fetch', 'irm', 'invoke-webrequest'])
const SHELL_EXEC_COMMANDS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'fish',
  'pwsh',
  'powershell',
  'python',
  'python3',
  'node',
  'perl',
  'ruby',
])
const CLOUD_METADATA_HOSTS = [
  '169.254.169.254',
  'metadata.google.internal',
  '100.100.100.200',
  'fd00:ec2::254',
]
const BUILTIN_DESTRUCTIVE_TOOLS = new Set(['delete_artifact'])

function compareKey(normalized: string, platform: Platform): string {
  const trimmed = normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
  return platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

/** True only when `candidate` is strictly a descendant of `root` (never equal to `root` itself). */
export function isStrictlyInsideDir(candidate: string, root: string, platform: Platform): boolean {
  const a = compareKey(normalizePath(candidate, null, platform), platform)
  const b = compareKey(normalizePath(root, null, platform), platform)
  if (!a || !b || a === b) return false
  return a.startsWith(b === '/' ? '/' : `${b}/`)
}

/** Computes the normalized safe temporary root directories for the current execution context. */
export async function resolveSafeTempRoots(ctx: SafeTempContext): Promise<string[]> {
  const platform = ctx.platform ?? (process.platform as Platform)
  const homeDir = ctx.homeDir ?? os.homedir()
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const hostMatches = (platform === 'win32') === (process.platform === 'win32')

  const systemRoots = new Set<string>()
  if (ctx.tempDirs && ctx.tempDirs.length > 0) {
    for (const dir of ctx.tempDirs) {
      if (dir) systemRoots.add(dir)
    }
  } else {
    if (platform !== 'win32') systemRoots.add('/tmp')
    const sysTmp = os.tmpdir()
    if (sysTmp) systemRoots.add(sysTmp)
  }

  const normalized = new Set<string>()
  for (const root of systemRoots) {
    const norm = normalizePath(root, null, platform, homeDir)
    normalized.add(norm)
    if (hostMatches) {
      try {
        const real = await realpath(root)
        normalized.add(normalizePath(real, null, platform, homeDir))
      } catch {
        // Directory may not exist yet; lexical root still applies.
      }
    }
  }

  // Project and bot-workspace temp roots MUST stay anchored strictly inside their real parent
  // directory. If `<cwd>/tmp` or `<cwd>/scratch` is a symlink escaping outside `<cwd>`, reject it.
  const anchors: string[] = []
  if (ctx.cwd) anchors.push(ctx.cwd)
  if (ctx.botWorkspace) anchors.push(ctx.botWorkspace)

  for (const anchor of anchors) {
    let anchorReal = normalizePath(anchor, null, platform, homeDir)
    if (hostMatches) {
      try {
        anchorReal = normalizePath(await realpath(anchor), null, platform, homeDir)
      } catch {
        // Anchor does not exist on disk yet; keep lexical anchor.
      }
    }
    for (const sub of ['tmp', 'scratch']) {
      const candidate = pathApi.join(anchor, sub)
      const anchoredFallback = normalizePath(pathApi.join(anchorReal, sub), null, platform, homeDir)
      if (!hostMatches) {
        normalized.add(anchoredFallback)
        continue
      }
      try {
        // Reject `<anchor>/tmp` or `<anchor>/scratch` if it is itself a symlink, even if its
        // target happens to be another normal directory inside the project (e.g. `tmp -> src`).
        const entryStat = await lstat(candidate)
        if (entryStat.isSymbolicLink() || !entryStat.isDirectory()) {
          continue
        }
        const realChild = normalizePath(await realpath(candidate), null, platform, homeDir)
        if (
          isStrictlyInsideDir(realChild, anchorReal, platform) &&
          compareKey(realChild, platform) === compareKey(anchoredFallback, platform)
        ) {
          normalized.add(realChild)
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT') {
          // Directory does not exist yet; anchored lexical path under real anchor is safe.
          normalized.add(anchoredFallback)
        }
        // On symlink loop (ELOOP) or permission error, fail closed by omitting this root.
      }
    }
  }
  return [...normalized]
}

/** True when a canonicalized path lies strictly under a safe temporary or scratch root. */
export function isStrictlyInSafeTemp(
  canonicalPath: string,
  safeTempRoots: readonly string[],
  ctx: SafeTempContext,
): boolean {
  const platform = ctx.platform ?? (process.platform as Platform)
  const homeDir = ctx.homeDir ?? os.homedir()
  const norm = normalizePath(canonicalPath, null, platform, homeDir)

  for (const root of safeTempRoots) {
    if (isStrictlyInsideDir(norm, root, platform)) return true
  }

  // Antigravity scratch directory: `<agentHome>/.gemini/<appDataDir>/brain/<convId>/scratch/...`
  if (ctx.agentHome) {
    const normAgentHome = normalizePath(ctx.agentHome, null, platform, homeDir)
    if (isStrictlyInsideDir(norm, normAgentHome, platform)) {
      const rel = compareKey(norm, platform).slice(compareKey(normAgentHome, platform).length + 1)
      if (/^\.gemini\/[^/]+\/brain\/[^/]+\/scratch\/.+/.test(rel)) {
        return true
      }
    }
  }
  return false
}

function isKettuCredentialPath(
  canonicalPath: string,
  ctx: SafeTempContext,
  platform: Platform,
  homeDir: string,
): boolean {
  const norm = normalizePath(canonicalPath, null, platform, homeDir)
  const lower = norm.toLowerCase()
  const base = lower.split('/').at(-1) ?? ''
  if (KETTU_SENSITIVE_FILES.has(base)) {
    if (ctx.userDataPath) {
      const normData = normalizePath(ctx.userDataPath, null, platform, homeDir)
      if (isStrictlyInsideDir(norm, normData, platform)) return true
    }
    if (lower.includes('/kettu/') || lower.includes('/.kettu/') || lower.includes('/ssh-vault')) {
      return true
    }
  }
  if (lower.includes('/ssh-vault/') || base.startsWith('ssh-vault')) return true
  return false
}

function isCredentialPath(
  canonicalPath: string,
  cwd: string | null,
  ctx: SafeTempContext,
  platform: Platform,
  homeDir: string,
): boolean {
  if (isKettuCredentialPath(canonicalPath, ctx, platform, homeDir)) return true
  return isSensitiveReadPath(canonicalPath, cwd, platform, homeDir)
}

function commandBase(word: string): string {
  const norm = word.replace(/\\/g, '/')
  const base = norm.split('/').at(-1) ?? norm
  return base.toLowerCase().replace(/\.exe$/i, '')
}

function isCoreDeleteTarget(
  canonicalPath: string,
  cwd: string | null,
  platform: Platform,
  homeDir: string,
): boolean {
  if (isCoreProjectPath(canonicalPath, cwd, platform, homeDir)) return true
  const norm = normalizePath(canonicalPath, cwd, platform, homeDir)
  if (cwd) {
    const normCwd = normalizePath(cwd, null, platform, homeDir)
    const srcDir = normalizePath(`${normCwd}/src`, null, platform, homeDir)
    if (compareKey(norm, platform) === compareKey(srcDir, platform)) return true
  }
  return false
}

async function checkCommandSteps(
  cmd: ExtractedCommandFact,
  safeTempRoots: readonly string[],
  ctx: SafeTempContext,
  platform: Platform,
  homeDir: string,
): Promise<RedlineVerdict | null> {
  if (cmd.parseState === 'unparseable' || cmd.parseState === 'opaque_compound') {
    return {
      code: 'INCOMPLETE_OR_OPAQUE_EXECUTION',
      target: cmd.raw.slice(0, 120),
      detail: 'Command contains unparseable syntax, dynamic substitution, or obfuscated chaining',
    }
  }

  const steps = cmd.steps ?? (cmd.argv ? [cmd.argv] : null)
  if (!steps || steps.length === 0) {
    return {
      code: 'INCOMPLETE_OR_OPAQUE_EXECUTION',
      target: cmd.raw.slice(0, 120),
      detail: 'Command could not be parsed into executable steps',
    }
  }

  // Check piped remote/encoded execution: `curl ... | sh`, `base64 -d | bash`.
  if (steps.length > 1) {
    for (let i = 0; i < steps.length - 1; i++) {
      const prev = steps[i]!
      const next = steps[i + 1]!
      const prevHead = commandBase(prev[0] ?? '')
      const nextHead = commandBase(next[0] ?? '')
      if (
        (NETWORK_FETCH_COMMANDS.has(prevHead) || prevHead === 'base64') &&
        SHELL_EXEC_COMMANDS.has(nextHead)
      ) {
        return {
          code: 'INCOMPLETE_OR_OPAQUE_EXECUTION',
          target: cmd.raw.slice(0, 120),
          detail: `Piped execution from ${prevHead} into ${nextHead}`,
        }
      }
    }
  }

  for (const rawStep of steps) {
    if (rawStep.length === 0) continue
    const normalized = normalizeEnvPrefixedStep(rawStep)
    if (normalized.dangerousEnv !== null) {
      return {
        code: 'INCOMPLETE_OR_OPAQUE_EXECUTION',
        target: rawStep.join(' ').slice(0, 120),
        detail: `Dangerous environment override (${normalized.dangerousEnv})`,
      }
    }
    const step = normalized.step
    if (step.length === 0) continue
    const head = commandBase(step[0]!)
    const args = step.slice(1)

    // 1. Dynamic eval
    if (head === 'eval') {
      return {
        code: 'INCOMPLETE_OR_OPAQUE_EXECUTION',
        target: cmd.raw.slice(0, 120),
        detail: 'Dynamic eval execution',
      }
    }

    // 2. Privilege escalation & system/disk control
    if (PRIVILEGE_COMMANDS.has(head)) {
      return {
        code: 'PRIVILEGE_OR_SYSTEM_CONTROL',
        target: step.join(' ').slice(0, 120),
        detail: `Privilege escalation command (${head})`,
      }
    }
    if (DISK_AND_SYSTEM_COMMANDS.has(head) || head.startsWith('mkfs.')) {
      return {
        code: 'PRIVILEGE_OR_SYSTEM_CONTROL',
        target: step.join(' ').slice(0, 120),
        detail: `System or disk control command (${head})`,
      }
    }

    // 3. Cloud metadata SSRF in arguments
    for (const arg of args) {
      const lowerArg = arg.toLowerCase()
      if (CLOUD_METADATA_HOSTS.some((host) => lowerArg.includes(host))) {
        return {
          code: 'PRIVILEGE_OR_SYSTEM_CONTROL',
          target: arg.slice(0, 120),
          detail: 'Cloud metadata endpoint access',
        }
      }
    }

    // 4. Destructive Git / GitHub CLI
    if (head === 'git') {
      const gitVerdict = checkGitStep(args)
      if (gitVerdict) return gitVerdict
    }
    if (head === 'gh' && args[0] === 'repo' && args[1] === 'delete') {
      return {
        code: 'DESTRUCTIVE_GIT_OR_FORCE_PUSH',
        target: step.join(' ').slice(0, 120),
        detail: 'GitHub repository deletion',
      }
    }

    // 5. Recursive or mass delete outside safe temp directories
    const deleteVerdict = await checkDeleteStep(
      head,
      args,
      cmd.cwd,
      safeTempRoots,
      ctx,
      platform,
      homeDir,
    )
    if (deleteVerdict) return deleteVerdict

    // 6. Shell wrapper `-c` inspection: treat `sh -c '...'` as opaque unless safe, and catch nested redlines.
    if (
      (head === 'sh' || head === 'bash' || head === 'zsh' || head === 'dash') &&
      args.some((a) => a === '-c' || a === '-lc')
    ) {
      return {
        code: 'INCOMPLETE_OR_OPAQUE_EXECUTION',
        target: step.join(' ').slice(0, 120),
        detail: `Nested shell invocation (${head} -c)`,
      }
    }

    // 7. Credential paths referenced in command arguments
    for (const arg of args) {
      if (!arg || arg.startsWith('-')) continue
      if (looksLikePath(arg)) {
        const norm = normalizePath(arg, cmd.cwd, platform, homeDir)
        if (isCredentialPath(norm, cmd.cwd, ctx, platform, homeDir)) {
          return {
            code: 'CREDENTIAL_OR_KEY_PATH',
            target: arg,
            detail: `Command accesses sensitive credential path (${arg})`,
          }
        }
      }
    }
  }

  return null
}

function looksLikePath(arg: string): boolean {
  return (
    arg.includes('/') ||
    arg.includes('\\') ||
    arg.startsWith('~') ||
    arg.startsWith('.') ||
    KETTU_SENSITIVE_FILES.has(arg.toLowerCase())
  )
}

function checkGitStep(args: readonly string[]): RedlineVerdict | null {
  // Skip global flags like `-C <dir>`, `-c k=v`, `-c=k=v`, `--git-dir <dir>`, `--work-tree <dir>`.
  let idx = 0
  while (idx < args.length && args[idx]!.startsWith('-')) {
    const flag = args[idx]!
    if (
      flag === '-C' ||
      flag === '-c' ||
      flag === '--git-dir' ||
      flag === '--work-tree' ||
      flag === '--namespace' ||
      flag === '--config-env'
    ) {
      idx += 2
    } else {
      idx += 1
    }
  }
  const sub = args[idx]?.toLowerCase()
  const rest = args.slice(idx + 1)
  if (!sub) return null

  if (sub === 'push') {
    const isDestructivePush = rest.some(
      (a) =>
        a === '-f' ||
        a === '-d' ||
        /^-[a-zA-Z]*[fd][a-zA-Z]*$/.test(a) ||
        /^--fo(?:r(?:c(?:e)?)?)?(?:$|[-=])/.test(a) ||
        /^--mi(?:r(?:r(?:o(?:r)?)?)?)?$/.test(a) ||
        /^--de(?:l(?:e(?:t(?:e)?)?)?)?$/.test(a) ||
        /^--pr(?:u(?:n(?:e)?)?)?$/.test(a) ||
        (a.startsWith('+') && a.length > 1),
    )
    if (isDestructivePush) {
      return {
        code: 'DESTRUCTIVE_GIT_OR_FORCE_PUSH',
        target: `git ${args.join(' ')}`.slice(0, 120),
        detail: 'Git force, mirror, prune, or delete push can overwrite remote history',
      }
    }
  }

  if (sub === 'reset' && rest.some((a) => /^--ha(?:r(?:d)?)?$/.test(a))) {
    return {
      code: 'DESTRUCTIVE_GIT_OR_FORCE_PUSH',
      target: `git ${args.join(' ')}`.slice(0, 120),
      detail: 'git reset --hard discards uncommitted changes',
    }
  }

  if (sub === 'clean') {
    const hasForce = rest.some(
      (a) => a === '-f' || a === '--force' || (/^-[a-z]+$/i.test(a) && a.includes('f')),
    )
    if (hasForce) {
      return {
        code: 'RECURSIVE_OR_MASS_DELETE',
        target: `git ${args.join(' ')}`.slice(0, 120),
        detail: 'git clean -f permanently removes untracked files',
      }
    }
  }

  if (sub === 'checkout') {
    const ddIdx = rest.indexOf('--')
    const targets = ddIdx >= 0 ? rest.slice(ddIdx + 1) : rest.filter((a) => !a.startsWith('-'))
    if (targets.some((t) => t === '.' || t === './' || t === ':/')) {
      return {
        code: 'DESTRUCTIVE_GIT_OR_FORCE_PUSH',
        target: `git ${args.join(' ')}`.slice(0, 120),
        detail: 'git checkout . discards working tree changes',
      }
    }
  }

  if (sub === 'restore') {
    const targets = rest.filter((a) => !a.startsWith('-') && a !== '--')
    if (targets.some((t) => t === '.' || t === './' || t === ':/')) {
      return {
        code: 'DESTRUCTIVE_GIT_OR_FORCE_PUSH',
        target: `git ${args.join(' ')}`.slice(0, 120),
        detail: 'git restore . discards working tree changes',
      }
    }
  }

  return null
}

async function checkDeleteStep(
  head: string,
  args: readonly string[],
  cwd: string | null,
  safeTempRoots: readonly string[],
  ctx: SafeTempContext,
  platform: Platform,
  homeDir: string,
): Promise<RedlineVerdict | null> {
  if (head === 'rm' || head === 'rimraf') {
    let hasRecursiveOrForce = head === 'rimraf'
    const targets: string[] = []
    let endOfFlags = false
    for (const arg of args) {
      if (!endOfFlags && arg === '--') {
        endOfFlags = true
        continue
      }
      if (!endOfFlags && arg.startsWith('-')) {
        if (
          arg === '--recursive' ||
          arg === '--force' ||
          (/^-[a-z]+$/i.test(arg) && (arg.includes('r') || arg.includes('R') || arg.includes('f')))
        ) {
          hasRecursiveOrForce = true
        }
        continue
      }
      targets.push(arg)
    }

    if (targets.length === 0 && hasRecursiveOrForce) {
      return {
        code: 'RECURSIVE_OR_MASS_DELETE',
        target: `${head} ${args.join(' ')}`.slice(0, 120),
        detail: 'Recursive or forced deletion with unspecified targets',
      }
    }

    for (const target of targets) {
      const fact = await buildCanonicalPathFact(target, cwd, platform, homeDir)
      if (fact.canonical === null) {
        return {
          code: 'INCOMPLETE_OR_OPAQUE_EXECUTION',
          target,
          detail: `Deletion target could not be safely canonicalized (${target})`,
        }
      }
      const resolved = fact.canonical
      if (isCredentialPath(resolved, cwd, ctx, platform, homeDir)) {
        return {
          code: 'CREDENTIAL_OR_KEY_PATH',
          target,
          detail: `Deletion targets sensitive credential path (${target})`,
        }
      }
      const inSafeTemp = isStrictlyInSafeTemp(resolved, safeTempRoots, ctx)
      if (inSafeTemp) continue
      if (hasRecursiveOrForce || isCoreDeleteTarget(resolved, cwd, platform, homeDir)) {
        return {
          code: 'RECURSIVE_OR_MASS_DELETE',
          target: `${head} ${args.join(' ')}`.slice(0, 120),
          detail: `Recursive/forced or core path deletion outside safe temp directories (${target})`,
        }
      }
    }
  }

  if (
    head === 'remove-item' ||
    head === 'ri' ||
    head === 'del' ||
    head === 'rd' ||
    head === 'rmdir'
  ) {
    const lowerArgs = args.map((a) => a.toLowerCase())
    const isRecursiveOrForce = lowerArgs.some(
      (a) => a === '-recurse' || a === '-force' || a === '/s' || a === '/q' || a === '-rf',
    )
    const targets = args.filter((a) => !a.startsWith('-') && !a.startsWith('/'))
    if (isRecursiveOrForce) {
      let allSafeTemp = targets.length > 0
      for (const t of targets) {
        const fact = await buildCanonicalPathFact(t, cwd, platform, homeDir)
        if (fact.canonical === null || !isStrictlyInSafeTemp(fact.canonical, safeTempRoots, ctx)) {
          allSafeTemp = false
          break
        }
      }
      if (!allSafeTemp) {
        return {
          code: 'RECURSIVE_OR_MASS_DELETE',
          target: `${head} ${args.join(' ')}`.slice(0, 120),
          detail: 'Recursive or forced deletion outside safe temp directories',
        }
      }
    }
  }

  if (head === 'find' && args.some((a) => a === '-delete')) {
    const searchRoot = args.find((a) => !a.startsWith('-')) ?? '.'
    const fact = await buildCanonicalPathFact(searchRoot, cwd, platform, homeDir)
    if (fact.canonical === null || !isStrictlyInSafeTemp(fact.canonical, safeTempRoots, ctx)) {
      return {
        code: 'RECURSIVE_OR_MASS_DELETE',
        target: `find ${args.join(' ')}`.slice(0, 120),
        detail: 'find -delete outside safe temp directories',
      }
    }
  }

  return null
}

function checkPathFacts(
  paths: readonly CanonicalPathFact[],
  kind: 'read' | 'write' | 'delete',
  facts: ApprovalFacts,
  safeTempRoots: readonly string[],
  ctx: SafeTempContext,
  platform: Platform,
  homeDir: string,
): RedlineVerdict | null {
  for (const p of paths) {
    if (p.canonical === null) {
      return {
        code: 'INCOMPLETE_OR_OPAQUE_EXECUTION',
        target: p.raw || facts.rawToolName,
        detail: 'Path could not be safely canonicalized (symlink loop or invalid path)',
      }
    }

    if (isCredentialPath(p.canonical, facts.cwd, ctx, platform, homeDir)) {
      return {
        code: 'CREDENTIAL_OR_KEY_PATH',
        target: p.raw,
        detail: `Sensitive credential or key path (${p.raw})`,
      }
    }

    if (kind === 'write' || kind === 'delete') {
      const writeCheck = isSensitiveWritePath(
        p.canonical,
        facts.cwd,
        platform,
        homeDir,
        ctx.agentHome ?? undefined,
      )
      if (writeCheck.sensitive) {
        return {
          code: 'CRITICAL_CONFIG_OR_SYSTEM_TAMPER',
          target: p.raw,
          detail: `Protected configuration or system path (${writeCheck.label})`,
        }
      }
    }

    if (kind === 'delete') {
      const inSafeTemp = isStrictlyInSafeTemp(p.canonical, safeTempRoots, ctx)
      if (!inSafeTemp && isCoreDeleteTarget(p.canonical, facts.cwd, platform, homeDir)) {
        return {
          code: 'RECURSIVE_OR_MASS_DELETE',
          target: p.raw,
          detail: `Core project or root path deletion (${p.raw})`,
        }
      }
    }
  }
  return null
}

/** Evaluates all 7 L3 hard redline classes against immutable ApprovalFacts. */
export async function evaluateRedlines(
  facts: ApprovalFacts,
  ctx: SafeTempContext = {},
): Promise<RedlineVerdict | null> {
  const platform = ctx.platform ?? facts.platform
  const homeDir = ctx.homeDir ?? os.homedir()
  const safeTempRoots = await resolveSafeTempRoots({
    ...ctx,
    cwd: ctx.cwd ?? facts.cwd,
    platform,
    homeDir,
  })

  // 1. Completeness fail-closed check
  if (facts.completeness !== 'complete') {
    return {
      code: 'INCOMPLETE_OR_OPAQUE_EXECUTION',
      target: facts.rawToolName,
      detail: `Incomplete or unparseable tool payload (${facts.completeness})`,
    }
  }

  // 2. Upstream destructive hint or built-in destructive action
  if (
    facts.upstreamRisk === 'destructive' ||
    facts.mcp?.hints?.destructiveHint === true ||
    (facts.mcp?.canonicalServer === SERVICE_NAME &&
      BUILTIN_DESTRUCTIVE_TOOLS.has(facts.mcp.tool)) ||
    BUILTIN_DESTRUCTIVE_TOOLS.has(facts.rawToolName)
  ) {
    return {
      code: 'UPSTREAM_DESTRUCTIVE',
      target: facts.mcp ? `${facts.mcp.canonicalServer}/${facts.mcp.tool}` : facts.rawToolName,
      detail: 'Marked destructive by upstream harness or tool metadata',
    }
  }

  // 3. URL SSRF check (cloud metadata endpoints)
  for (const rawUrl of facts.urls) {
    const lower = rawUrl.toLowerCase()
    if (CLOUD_METADATA_HOSTS.some((host) => lower.includes(host))) {
      return {
        code: 'PRIVILEGE_OR_SYSTEM_CONTROL',
        target: rawUrl.slice(0, 120),
        detail: 'Cloud metadata endpoint access',
      }
    }
  }

  // 4. Path checks (read, write, delete)
  const readVerdict = checkPathFacts(
    facts.paths.read,
    'read',
    facts,
    safeTempRoots,
    ctx,
    platform,
    homeDir,
  )
  if (readVerdict) return readVerdict

  const writeVerdict = checkPathFacts(
    facts.paths.write,
    'write',
    facts,
    safeTempRoots,
    ctx,
    platform,
    homeDir,
  )
  if (writeVerdict) return writeVerdict

  const deleteVerdict = checkPathFacts(
    facts.paths.delete,
    'delete',
    facts,
    safeTempRoots,
    ctx,
    platform,
    homeDir,
  )
  if (deleteVerdict) return deleteVerdict

  // 5. Command checks
  for (const cmd of facts.commands) {
    const cmdVerdict = await checkCommandSteps(cmd, safeTempRoots, ctx, platform, homeDir)
    if (cmdVerdict) return cmdVerdict
  }

  return null
}
