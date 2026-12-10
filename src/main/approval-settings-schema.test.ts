import { expect, it } from 'vitest'
import { mergeSettings, parseSettingsFile, validateSettingsPatch } from './settings-schema'

it('round-trips a version 1 approval patch and keeps explicit managed harnesses', () => {
  const old = parseSettingsFile({ version: 1 })
  expect(old.problems).toEqual([])
  const patch = validateSettingsPatch({
    approval: { managedHarnesses: ['pi'], forceManualAll: true },
  })
  const next = mergeSettings(old.settings, patch)
  const loaded = parseSettingsFile(JSON.parse(JSON.stringify(next)))
  expect(loaded.problems).toEqual([])
  expect(loaded.settings.version).toBe(1)
  expect(loaded.settings.approval).toEqual({
    ...old.settings.approval,
    managedHarnesses: ['pi'],
    forceManualAll: true,
  })
})

it('rejects client-supplied observation timestamps and falls back to manual on corrupt policy', () => {
  expect(() => validateSettingsPatch({ approval: { shadowStartedAt: 1 } })).toThrow()
  expect(
    parseSettingsFile({ version: 1, approval: 'broken' }).settings.approval.forceManualAll,
  ).toBe(true)
})
