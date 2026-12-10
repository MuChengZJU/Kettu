import path from 'node:path'
import {
  parseApprovalRule,
  validateRuleSets,
  type ApprovalRule,
  type ApprovalRuleSets,
  type RuleAction,
} from '@shared/approval-rules'
import { commandSteps, unsafeArgvPrefix, unsafeCommand } from '../command-safety'
import { realpathWithMissingTail, type ApprovalFacts } from './facts'
import type { Platform } from '@shared/platform'

type CompiledRule = ApprovalRule & { words?: string[]; canonicalPattern?: string | null }

export function compileRules(
  sets: ApprovalRuleSets,
  platform: string = process.platform,
): Record<RuleAction, CompiledRule[]> {
  const error = validateRuleSets(sets)
  if (error) throw Error(error)
  function compile(action: RuleAction): CompiledRule[] {
    return sets[action].map((line) => {
      const rule = parseApprovalRule(action, line)
      if (rule.target === 'command') {
        // Preserve rule wildcards through the upstream shell lexer, which rejects shell globs.
        let code = 0xe000
        while (rule.pattern.includes(String.fromCharCode(code))) code++
        const marker = String.fromCharCode(code)
        const pattern = action === 'allow' ? rule.pattern : rule.pattern.replaceAll('*', marker)
        const steps = commandSteps(pattern, platform === 'win32' ? 'powershell' : 'posix')
        if (steps?.length !== 1) throw Error('Invalid command rule')
        const words = steps[0]!.map((word, i) =>
          commandWord(word.replaceAll(marker, '*'), i, platform),
        )
        if (action === 'allow' && unsafeArgvPrefix(words)) throw Error('Unsafe command prefix')
        return { ...rule, words }
      }
      return rule
    })
  }
  return { deny: compile('deny'), ask: compile('ask'), allow: compile('allow') }
}

function glob(pattern: string, value: string, directories = false): boolean {
  // Only stars have special meaning. Bound the work by the pattern and input lengths.
  let previous = new Uint8Array(value.length + 1)
  previous[0] = 1
  for (let index = 0; index < pattern.length; index++) {
    const token = pattern[index]
    const star = token === '*'
    const recursive = star && pattern[index + 1] === '*'
    if (recursive) index++
    const next = new Uint8Array(value.length + 1)
    if (star) next[0] = previous[0]!
    for (let i = 1; i <= value.length; i++) {
      next[i] = star
        ? previous[i]! || (recursive || !directories || value[i - 1] !== '/' ? next[i - 1]! : 0)
        : token === value[i - 1]
          ? previous[i - 1]!
          : 0
    }
    previous = next
  }
  return previous[value.length] === 1
}

function commandWord(word: string, index: number, platform: string): string {
  if (platform !== 'win32') return word
  return index === 0 ? word.toLowerCase().replace(/\.exe$/, '') : word.toLowerCase()
}

export async function resolveRulePaths(
  rules: readonly CompiledRule[],
  cwd: string | null,
  platform: Platform,
) {
  const api = platform === 'win32' ? path.win32 : path.posix
  return Promise.all(
    rules.map(async (rule) => {
      if (!['read', 'write', 'delete', 'path'].includes(rule.target)) return rule
      if (!api.isAbsolute(rule.pattern) && !cwd) return rule
      const pattern = api.resolve(cwd ?? '', rule.pattern)
      const star = pattern.indexOf('*')
      const cut = star < 0 ? pattern.length : pattern.lastIndexOf(api.sep, star) + 1
      const base = await realpathWithMissingTail(pattern.slice(0, cut), platform)
      return { ...rule, pattern, canonicalPattern: base && api.join(base, pattern.slice(cut)) }
    }),
  )
}

function matchesPath(
  pattern: string | null | undefined,
  fact: ApprovalFacts,
  filename: string | null,
  descendants = false,
): boolean {
  if (!pattern || !filename) return false
  const key = (s: string) => (fact.platform === 'win32' ? s.replace(/\\/g, '/').toLowerCase() : s)
  const target = key(filename)
  const root = key(pattern)
  return (
    glob(root, target, true) ||
    (descendants && !root.includes('*') && target.startsWith(root.replace(/\/$/, '') + '/'))
  )
}

function matchesMcp(rule: ApprovalRule, facts: ApprovalFacts): boolean {
  const m = facts.mcp
  return (
    !!m &&
    [m.canonicalServer, m.canonicalServer + '/' + m.tool, m.rawName].some((v) =>
      glob(rule.pattern.toLowerCase(), v.toLowerCase()),
    )
  )
}

export function matchesRestriction(rule: CompiledRule, facts: ApprovalFacts): boolean {
  if (rule.target === 'tool')
    return glob(rule.pattern.toLowerCase(), facts.rawToolName.toLowerCase())
  if (rule.target === 'mcp') return matchesMcp(rule, facts)
  if (rule.target === 'command') {
    const api = facts.platform === 'win32' ? path.win32 : path.posix
    return facts.commands.some((cmd) =>
      (cmd.steps ?? (cmd.argv ? [cmd.argv] : [])).some((step) =>
        rule.words?.every((word, i) => {
          if (step[i] === undefined) return false
          const actual = commandWord(step[i], i, facts.platform)
          return glob(word, actual) || (i === 0 && glob(word, api.basename(actual)))
        }),
      ),
    )
  }
  return (['read', 'write', 'delete'] as const).some(
    (kind) =>
      (rule.target === kind || rule.target === 'path') &&
      facts.paths[kind].some(
        (p) =>
          matchesPath(rule.canonicalPattern, facts, p.canonical, true) ||
          matchesPath(rule.pattern, facts, p.lexical, true),
      ),
  )
}

export function coversEffects(
  rules: readonly CompiledRule[],
  facts: ApprovalFacts,
  within: (p: string) => boolean,
  trusted: (p: string) => boolean,
): boolean {
  if (!rules.length || facts.urls.length || facts.completeness !== 'complete') return false
  if (facts.mcp && !rules.some((rule) => rule.target === 'mcp' && matchesMcp(rule, facts)))
    return false
  if (facts.mcp && !facts.mcp.unwrappedEffect && facts.mcp.hints?.readOnlyHint !== true)
    return false
  if (
    (facts.effectKind === 'execute' || facts.mcp?.unwrappedEffect === 'execute') &&
    !facts.commands.length
  )
    return false
  if (
    (facts.effectKind === 'write' || facts.mcp?.unwrappedEffect === 'write') &&
    !facts.paths.write.length
  )
    return false
  if (facts.effectKind === 'delete' && !facts.paths.delete.length) return false
  let count = 0
  for (const kind of ['read', 'write', 'delete'] as const) {
    for (const p of facts.paths[kind]) {
      count++
      if (
        !p.canonical ||
        (kind !== 'read' && !within(p.canonical)) ||
        !rules.some(
          (rule) =>
            (rule.target === kind || rule.target === 'path') &&
            matchesPath(rule.canonicalPattern, facts, p.canonical),
        )
      )
        return false
    }
  }
  for (const cmd of facts.commands) {
    const steps = cmd.steps ?? (cmd.argv ? [cmd.argv] : [])
    if (
      !steps.length ||
      !['clean', 'compound_clean'].includes(cmd.parseState) ||
      unsafeCommand(cmd.raw, cmd.shell)
    )
      return false
    for (const step of steps) {
      count++
      if (
        !step[0] ||
        !trusted(step[0]) ||
        !rules.some((rule) => {
          if (rule.target !== 'command') return false
          const words = rule.words!
          return (
            words.every(
              (word, i) =>
                step[i] !== undefined && commandWord(step[i], i, facts.platform) === word,
            ) &&
            (step.length === words.length ||
              (rule.prefix &&
                step
                  .slice(words.length)
                  .every((arg) => /^[\w./-]+$/.test(arg) && !arg.startsWith('-'))))
          )
        })
      )
        return false
    }
  }
  if (count) return true
  if (facts.mcp)
    return facts.mcp.unwrappedEffect === 'read' || facts.mcp.hints?.readOnlyHint === true
  return (
    !facts.mcp &&
    (facts.effectKind === 'read' || facts.effectKind === 'search') &&
    rules.some((rule) => rule.target === 'tool' && rule.pattern === facts.rawToolName)
  )
}
