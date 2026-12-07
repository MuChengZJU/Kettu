import { describe, expect, it } from 'vitest'
import { formatApprovalExplanation } from './explainer'

describe('formatApprovalExplanation', () => {
  it('generates clear Chinese default redline explanations', () => {
    const text = formatApprovalExplanation({
      kind: 'redline',
      redlineCode: 'RECURSIVE_OR_MASS_DELETE',
      target: 'rm -rf /srv/data',
    })
    expect(text).toContain('【红线拦截 · 仅限单次确认】')
    expect(text).toContain('rm -rf /srv/data')
  })

  it('supports safe placeholder substitution and enforces length limit', () => {
    const rendered = formatApprovalExplanation({
      kind: 'default_ask',
      action: 'bash',
      target: 'npm publish',
      cwd: '/repo',
      rule: 'default:ask',
      template: '动作={action} 目标={target} 目录={cwd} 规则={rule}',
    })
    expect(rendered).toBe('动作=bash 目标=npm publish 目录=/repo 规则=default:ask')

    const longText = formatApprovalExplanation({
      kind: 'default_ask',
      target: 'a'.repeat(400),
    })
    expect(longText.length).toBeLessThanOrEqual(240)
  })
})
