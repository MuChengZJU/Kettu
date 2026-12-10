import { it, expect } from 'vitest'
import { isThreadEntry } from '@shared/thread'
it('preserves backward-compatible isThreadEntry validation for manualOnce and policy permissionResult', () => {
  const toolEntry = {
    kind: 'tool',
    id: 't:1',
    title: 'Bash',
    toolKind: 'execute',
    status: 'pending',
    content: [],
    locations: [],
    permission: {
      requestId: 'r1',
      options: [{ id: 'allow-once', name: 'Allow', kind: 'allow_once' }],
      risk: 'destructive',
      reason: '【红线拦截 · 仅限单次确认】检测到高危删除',
      manualOnce: true,
      ruleId: 'redline:RECURSIVE_OR_MASS_DELETE',
      policyVersion: 2,
    },
    permissionResult: {
      optionId: 'allow-once',
      kind: 'allow_once',
      by: 'policy',
      policyNote: '信任 MCP',
      ruleId: 'l1:trusted_mcp:agy-fast',
    },
  }
  const botReqEntry = {
    kind: 'bot_work_request',
    id: 'bw:1',
    workSessionId: 'ws-1',
    workSessionTitle: 'Work',
    workAgentId: 'pi',
    workHostId: null,
    workHostName: 'Local',
    toolTitle: 'Bash',
    toolKind: 'execute',
    locations: [],
    reason: 'risky',
    after: null,
    permission: toolEntry.permission,
    permissionResult: null,
  }
  expect(isThreadEntry(toolEntry)).toBe(true)
  expect(isThreadEntry(botReqEntry)).toBe(true)
})
