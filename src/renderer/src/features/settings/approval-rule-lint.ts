import { parseApprovalRule, type RuleAction } from '@shared/approval-rules'

/** The most rules one list holds; `validateRuleSets` rejects a longer list. */
export const MAX_RULES = 200

export type RuleIssueReason =
  'pattern' | 'tool' | 'readOnlyTool' | 'mcp' | 'command' | 'path' | 'unknown'

export interface RuleIssue {
  /** The 1-based line in the text box, blank lines included. */
  line: number
  rule: string
  reason: RuleIssueReason
}

const REASONS: Record<string, RuleIssueReason> = {
  'Invalid approval pattern': 'pattern',
  'Invalid tool name': 'tool',
  'Expected a known read-only tool': 'readOnlyTool',
  'Expected an MCP server or tool': 'mcp',
  'Unsafe command pattern': 'command',
  'Expected a bounded path': 'path',
}

/** The rules a text box holds: one per line, trimmed, blank lines dropped. */
export function splitRuleLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

/** Each line the engine would refuse, found with the engine's own parser. */
export function lintRuleLines(action: RuleAction, text: string): RuleIssue[] {
  const issues: RuleIssue[] = []
  text.split('\n').forEach((raw, index) => {
    const rule = raw.trim()
    if (!rule) return
    try {
      parseApprovalRule(action, rule)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      issues.push({ line: index + 1, rule, reason: REASONS[message] ?? 'unknown' })
    }
  })
  return issues
}
