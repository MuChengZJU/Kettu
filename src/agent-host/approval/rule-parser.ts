import path from 'node:path'
import {
  parseApprovalRule,
  validateRuleSets,
  type ApprovalRule,
  type ApprovalRuleSets,
  type RuleAction,
} from '@shared/approval-rules'
import { unsafeArgvPrefix, unsafeCommand } from '../command-safety'
import type { ApprovalFacts } from './facts'

export function compileRules(sets: ApprovalRuleSets): Record<RuleAction, ApprovalRule[]> {
  const error = validateRuleSets(sets)
  if (error) throw Error(error)
  function compile(action: RuleAction): ApprovalRule[] {
    return sets[action].map((line) => {
      const rule = parseApprovalRule(action, line)
      if (
        action === 'allow' &&
        rule.target === 'command' &&
        unsafeArgvPrefix(rule.pattern.split(/ +/))
      )
        throw Error('Unsafe command prefix')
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

function matchesPath(rule: ApprovalRule, fact: ApprovalFacts, filename: string): boolean {
  const win = fact.platform === 'win32'
  const api = win ? path.win32 : path.posix
  if (!api.isAbsolute(rule.pattern) && !fact.cwd) return false
  const pattern = api.resolve(fact.cwd ?? '', rule.pattern)
  const key = (s: string): string => (win ? s.replace(/\\/g, '/').toLowerCase() : s)
  return glob(key(pattern), key(filename), true)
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

export function matchesRestriction(rule: ApprovalRule, facts: ApprovalFacts): boolean {
  if (rule.target === 'tool')
    return glob(rule.pattern.toLowerCase(), facts.rawToolName.toLowerCase())
  if (rule.target === 'mcp') return matchesMcp(rule, facts)
  if (rule.target === 'command') {
    const key = (s: string) => (facts.platform === 'win32' ? s.toLowerCase() : s)
    const pattern = key(rule.pattern)
    const matches = (s: string) => glob(pattern, key(s)) || key(s).startsWith(pattern + ' ')
    return facts.commands.some(
      (cmd) =>
        matches(cmd.raw) ||
        (cmd.steps ?? (cmd.argv ? [cmd.argv] : [])).some((step) => {
          const executable = (facts.platform === 'win32' ? path.win32 : path.posix).basename(
            step[0] ?? '',
          )
          const head = facts.platform === 'win32' ? executable.replace(/\.exe$/i, '') : executable
          return matches(step.join(' ')) || matches([head, ...step.slice(1)].join(' '))
        }),
    )
  }
  return (['read', 'write', 'delete'] as const).some(
    (kind) =>
      (rule.target === kind || rule.target === 'path') &&
      facts.paths[kind].some((p) => matchesPath(rule, facts, p.canonical ?? p.lexical ?? p.raw)),
  )
}

export function coversEffects(
  rules: readonly ApprovalRule[],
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
            matchesPath(rule, facts, p.canonical!),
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
          const words = rule.pattern.split(/ +/)
          return (
            words.every((word, i) => step[i] === word) &&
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
