export type RuleAction = 'allow' | 'deny' | 'ask'
export type ApprovalRuleSets = Record<RuleAction, string[]>
export type RuleTarget = 'command' | 'mcp' | 'read' | 'write' | 'delete' | 'path' | 'tool'
export interface ApprovalRule {
  target: RuleTarget
  pattern: string
  prefix: boolean
}

export const READ_ONLY_TOOLS = new Set([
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

export function parseApprovalRule(action: RuleAction, line: string): ApprovalRule {
  const call = /^(Command|Bash|MCP|Read|Write|Edit|Delete|Path)\(([^()]+)\)$/i.exec(line)
  const shorthand = /^(cmd|mcp):(.+)$/i.exec(line)
  const parts = call ?? shorthand
  const targets: Record<string, RuleTarget> = {
    command: 'command',
    bash: 'command',
    cmd: 'command',
    mcp: 'mcp',
    read: 'read',
    write: 'write',
    edit: 'write',
    delete: 'delete',
    path: 'path',
  }
  const target = parts ? targets[parts[1]!.toLowerCase()]! : 'tool'
  let pattern = (parts?.[2] ?? line).trim()
  const prefix = target === 'command' && /(?: |:)\*$/.test(pattern)
  if (prefix) pattern = pattern.slice(0, -2)
  if (!pattern || line.length > 240 || Array.from(line).some((c) => c.charCodeAt(0) < 32))
    throw Error('Invalid approval pattern')
  if (target === 'tool' && !/^[\w.*-]+$/.test(pattern)) throw Error('Invalid tool name')
  if (action === 'allow') {
    if (target === 'tool' && !READ_ONLY_TOOLS.has(pattern))
      throw Error('Expected a known read-only tool')
    if (target === 'mcp' && !/^[\w.-]+(?:\/(?:[\w.-]+|\*))?$/.test(pattern))
      throw Error('Expected an MCP server or tool')
    if (
      target === 'command' &&
      (!/^[\w./-]+(?: +[\w./-]+)*$/.test(pattern) ||
        /^(?:.*\/)?(?:sh|bash|zsh|pwsh|cmd|powershell|sudo|rm|eval|curl)(?: |$)/i.test(pattern))
    )
      throw Error('Unsafe command pattern')
    if (
      ['read', 'write', 'delete', 'path'].includes(target) &&
      (!/[\w]/.test(pattern) ||
        pattern
          .split(/[\\/]/)
          .some(
            (segment) =>
              segment === '..' || (segment.includes('*') && !/^(?:\*\*|\*[^*]*)$/.test(segment)),
          ))
    )
      throw Error('Expected a bounded path')
  }
  return { target, pattern, prefix }
}

export function validateRuleSets(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return 'Expected approval rule lists'
  for (const [action, list] of Object.entries(value)) {
    if (action !== 'allow' && action !== 'deny' && action !== 'ask') return 'Unknown rule action'
    if (!Array.isArray(list) || list.length > 200) return 'Invalid rule list'
    for (const [index, line] of list.entries()) {
      try {
        if (typeof line !== 'string') throw Error('Expected text')
        parseApprovalRule(action, line)
      } catch (error) {
        return `${action}[${index + 1}]: ${String(error)}`
      }
    }
  }
  return null
}
