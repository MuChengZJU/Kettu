import { expect, it } from 'vitest'
import { lintRuleLines, splitRuleLines } from './approval-rule-lint'

it('retains editor line numbers when blank lines and valid rules precede an unsafe allow', () => {
  const draft = '\n  read_artifact  \n\nCommand(rm -rf)\n'
  expect(splitRuleLines(draft)).toEqual(['read_artifact', 'Command(rm -rf)'])
  expect(lintRuleLines('allow', draft)).toEqual([
    { line: 4, rule: 'Command(rm -rf)', reason: 'command' },
  ])
})
