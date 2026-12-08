// An agent's settings tools reach the settings through whoever keeps the file, the desktop app's
// main or the daemon: a read, or a change that goes through the same checks as the Settings page.

import {
  applyPersistentApprovalGrantDetailed,
  type PersistentApprovalGrant,
} from '@shared/approval'
import type { SettingFacts, SettingsCallAnswer } from '@shared/host-control'
import type { SettingsStore } from './settings'

export interface SettingsOwner {
  settings: Pick<SettingsStore, 'get' | 'update'> & { flush?: () => Promise<void> }
  /** The desktop app, whose window's and computer's rows apply. */
  desktop: boolean
  /** What the owner reads beyond the file; never a secret's value. */
  facts(): SettingFacts
  /** A change was applied, for the action records. */
  changed?(patch: unknown): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePersistentGrant(raw: unknown): PersistentApprovalGrant | null {
  if (!isRecord(raw)) return null
  if (
    raw.kind === 'mcp_server' &&
    typeof raw.server === 'string' &&
    typeof raw.label === 'string'
  ) {
    return { kind: 'mcp_server', server: raw.server, label: raw.label }
  }
  if (
    raw.kind === 'command_prefix' &&
    typeof raw.prefix === 'string' &&
    typeof raw.label === 'string'
  ) {
    return { kind: 'command_prefix', prefix: raw.prefix, label: raw.label }
  }
  return null
}

export function answerSettingsCall(
  call: unknown,
  owner: SettingsOwner,
): SettingsCallAnswer | Promise<SettingsCallAnswer> {
  if (
    !isRecord(call) ||
    (call.kind !== 'read' && call.kind !== 'change' && call.kind !== 'append_approval_grant')
  ) {
    return { error: 'Not a settings call.' }
  }
  if (call.kind === 'append_approval_grant') {
    const grant = parsePersistentGrant(call.grant)
    if (!grant) return { error: 'Invalid approval grant.' }
    const current = owner.settings.get().approval
    const applied = applyPersistentApprovalGrantDetailed(current, grant)
    if (applied.full) {
      return { error: 'Approval allowlist has reached its maximum capacity.' }
    }
    if (!applied.added && !applied.alreadyPresent) {
      return { error: 'Invalid approval grant value.' }
    }
    const field = grant.kind === 'mcp_server' ? 'trustedMcpServers' : 'allowedCommandPrefixes'
    const patch = { approval: { [field]: applied.settings[field] } }
    if (applied.added) {
      try {
        owner.settings.update(patch)
      } catch (error) {
        return { error: (error as Error).message }
      }
      owner.changed?.(patch)
    }
    const finalize = (): SettingsCallAnswer => {
      let facts: SettingFacts = {}
      try {
        facts = owner.facts()
      } catch {
        // The rows the facts name read as not read here.
      }
      return { result: { file: owner.settings.get(), desktop: owner.desktop, facts } }
    }
    if (owner.settings.flush) {
      return owner.settings.flush().then(
        () => finalize(),
        (error) => {
          if (applied.added) {
            try {
              owner.settings.update({ approval: { [field]: current[field] } })
            } catch {
              // Best-effort rollback on flush failure.
            }
          }
          return { error: (error as Error).message }
        },
      )
    }
    return finalize()
  }
  if (call.kind === 'change') {
    if (isRecord(call.patch) && 'approval' in call.patch)
      return { error: 'Only the host administrator can change approval policy.' }
    try {
      owner.settings.update(call.patch, { plugins: call.plugins === true })
    } catch (error) {
      return { error: (error as Error).message }
    }
    owner.changed?.(call.patch)
  }
  let facts: SettingFacts = {}
  try {
    facts = owner.facts()
  } catch {
    // The rows the facts name read as not read here.
  }
  return { result: { file: owner.settings.get(), desktop: owner.desktop, facts } }
}
