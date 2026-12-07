import path from 'node:path'
import { redactSecrets } from '../audit'
import type { ApprovalFacts } from '../facts'
import type { EffectiveCeiling } from '../rules'

// Free-form argv can contain source code, environment values or entire file contents.
const KNOWN_WORD =
  /^(?:git|npm|pnpm|yarn|cargo|status|diff|log|show|test|build|lint|typecheck|run|publish|push|pull|fetch|install|check|ls|cat|pwd|--short|--branch|--check|--no-pager|--stat|--oneline|--name-only|--verbose|--quiet|--run|--offline|--locked|--workspace|--all-targets|--no-emit|--noEmit|--|vitest|tsc|eslint|version)$/
export function classifierState(
  facts: ApprovalFacts,
  ceiling: EffectiveCeiling,
): { state: string; complete: boolean } {
  let complete = facts.completeness === 'complete'
  function clean(s: string, max = 200): string {
    const redacted = redactSecrets(
      Array.from(s)
        .filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
        .join(''),
    ).slice(0, max)
    if (s !== redacted) complete = false
    return redacted
  }
  const api = facts.platform === 'win32' ? path.win32 : path.posix
  const paths = Object.fromEntries(
    (['read', 'write', 'delete'] as const).map((kind) => {
      const rows = facts.paths[kind]
      if (rows.length > 10) complete = false
      return [
        kind,
        rows.slice(0, 10).map((p) => {
          if (!p.canonical || !facts.cwd) {
            complete = false
            return '[unknown]'
          }
          const rel = api.relative(facts.cwd, p.canonical)
          if (api.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + api.sep)) {
            complete = false
            return '[outside workspace]'
          }
          return clean(rel)
        }),
      ]
    }),
  )
  if (facts.commands.length > 5 || facts.urls.length > 10) complete = false
  const commands = facts.commands.slice(0, 5).map((command) => {
    const steps = command.steps ?? (command.argv ? [command.argv] : [])
    if (!steps.length || steps.length > 5 || command.cwd !== facts.cwd) complete = false
    return steps.slice(0, 5).map((argv) =>
      clean(
        argv
          .map((word, index) => {
            if (KNOWN_WORD.test(word)) return word
            if (
              index > 0 &&
              facts.cwd &&
              !api.isAbsolute(word) &&
              /^(?:\.\/)?[\w.-]+(?:\/[\w.-]+)*$/.test(word) &&
              !word.startsWith('-') &&
              !word.split('/').includes('..') &&
              (word.includes('/') || /\.[a-z]{1,5}$/i.test(word))
            )
              return '[workspace path]'
            complete = false
            return '[argument withheld]'
          })
          .join(' '),
        240,
      ),
    )
  })
  const urls = facts.urls.slice(0, 10).map((value) => {
    try {
      const u = new URL(value)
      if (u.username || u.password || u.search || u.hash) complete = false
      return clean(u.origin + u.pathname)
    } catch {
      complete = false
      return '[invalid URL]'
    }
  })
  const state = JSON.stringify({
    harness: facts.harness,
    origin: facts.origin,
    isSubagent: facts.isSubagent,
    ceilingMode: ceiling.mode,
    scopeActive: ceiling.scopeActive,
    withinScope: ceiling.withinScope,
    startedModeHold: !!ceiling.startedModeHold,
    tool: clean(facts.rawToolName),
    effect: facts.effectKind,
    mcp: facts.mcp
      ? [clean(facts.mcp.canonicalServer), clean(facts.mcp.tool), facts.mcp.unwrappedEffect]
      : null,
    commands,
    paths,
    urls,
    risk: facts.upstreamRisk,
  })
  return Buffer.byteLength(state) <= 2048
    ? { state, complete }
    : { state: JSON.stringify({ effect: facts.effectKind, truncated: true }), complete: false }
}
