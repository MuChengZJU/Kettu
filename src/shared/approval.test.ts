import { describe, expect, it } from 'vitest'
import {
  DEFAULT_APPROVAL_SETTINGS,
  mergeApprovalSettings,
  normalizeApprovalSettings,
} from './approval'

describe('approval settings normalization', () => {
  it('returns defaults when input is missing or malformed', () => {
    expect(normalizeApprovalSettings(undefined)).toEqual(DEFAULT_APPROVAL_SETTINGS)
    expect(normalizeApprovalSettings(null)).toEqual(DEFAULT_APPROVAL_SETTINGS)
    expect(normalizeApprovalSettings('bad')).toEqual(DEFAULT_APPROVAL_SETTINGS)
  })

  it('filters unknown harnesses, trims and deduplicates string lists', () => {
    const normalized = normalizeApprovalSettings({
      enabled: false,
      forceManualAll: true,
      managedHarnesses: ['pi', 'unknown-harness', 'pi', 'deepseek'],
      trustedMcpServers: [' agy-fast ', '', 'agy-fast', 'docs-mcp'],
      allowedCommandPrefixes: ['pnpm test', '  ', 'pnpm test'],
      forceAskPatterns: ['git commit', 'mcp:prod-*'],
      explanationTemplate: '{reason} ({target})',
    })
    expect(normalized).toEqual({
      smart: DEFAULT_APPROVAL_SETTINGS.smart,
      rules: { allow: [], deny: [], ask: [] },
      enabled: false,
      forceManualAll: true,
      managedHarnesses: ['pi', 'deepseek'],
      trustedMcpServers: ['agy-fast', 'docs-mcp'],
      allowedCommandPrefixes: ['pnpm test'],
      forceAskPatterns: ['git commit', 'mcp:prod-*'],
      explanationTemplate: '{reason} ({target})',
    })
  })

  it('merges partial patches onto existing settings', () => {
    const merged = mergeApprovalSettings(DEFAULT_APPROVAL_SETTINGS, {
      forceManualAll: true,
      trustedMcpServers: ['agy-fast', 'context7'],
    })
    expect(merged.enabled).toBe(true)
    expect(merged.forceManualAll).toBe(true)
    expect(merged.managedHarnesses).toEqual(['pi', 'antigravity', 'deepseek'])
    expect(merged.trustedMcpServers).toEqual(['agy-fast', 'context7'])
  })
})
