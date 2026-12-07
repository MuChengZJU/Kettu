// Inline controls for Settings > Agents > Unified approval interceptor.

import { useState, type KeyboardEvent, type ReactNode } from 'react'
import type { HarnessId } from '@shared/agents'
import { DEFAULT_APPROVAL_SETTINGS, MANAGED_APPROVAL_HARNESSES } from '@shared/approval'
import { useHostScope } from '@renderer/stores/host-scope'
import { ControlError, SetButton, SetInput, SettingSwitch } from './controls'
import { BlockLine } from './rows'
import { useApply } from './use-apply'

const HARNESS_LABELS: Record<string, string> = {
  pi: 'Pi',
  antigravity: 'Antigravity',
  deepseek: 'DeepSeek Harness',
}

const isComposing = (event: KeyboardEvent<HTMLInputElement>): boolean =>
  event.nativeEvent.isComposing || event.keyCode === 229

function parseCommaList(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of text.split(/[,\n]/)) {
    const trimmed = part.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

export function ApprovalEnabledSwitch({ label, disabled }: { label: string; disabled: boolean }) {
  const { useSettingsStore } = useHostScope()
  const checked = useSettingsStore(
    (s) => s.settings.approval?.enabled ?? DEFAULT_APPROVAL_SETTINGS.enabled,
  )
  const [apply, error] = useApply()
  return (
    <>
      <ControlError error={error} />
      <SettingSwitch
        label={label}
        checked={checked}
        disabled={disabled}
        onChange={(next) => apply({ approval: { enabled: next } })}
      />
    </>
  )
}

export function ApprovalForceManualSwitch({
  label,
  disabled,
}: {
  label: string
  disabled: boolean
}) {
  const { useSettingsStore } = useHostScope()
  const checked = useSettingsStore(
    (s) => s.settings.approval?.forceManualAll ?? DEFAULT_APPROVAL_SETTINGS.forceManualAll,
  )
  const [apply, error] = useApply()
  return (
    <>
      <ControlError error={error} />
      <SettingSwitch
        label={label}
        checked={checked}
        disabled={disabled}
        onChange={(next) => apply({ approval: { forceManualAll: next } })}
      />
    </>
  )
}

export function ApprovalHarnessesRow({ text, disabled }: { text: ReactNode; disabled: boolean }) {
  const { useSettingsStore } = useHostScope()
  const selected = useSettingsStore(
    (s) => s.settings.approval?.managedHarnesses ?? DEFAULT_APPROVAL_SETTINGS.managedHarnesses,
  )
  const [apply, error] = useApply()

  const toggle = (harness: HarnessId): void => {
    const next = selected.includes(harness)
      ? selected.filter((h) => h !== harness)
      : [...selected, harness]
    void apply({ approval: { managedHarnesses: next } })
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <BlockLine text={text}>
        <div className="flex min-w-0 flex-wrap gap-1.5">
          {MANAGED_APPROVAL_HARNESSES.map((harness) => {
            const active = selected.includes(harness)
            return (
              <SetButton
                key={harness}
                size="sm"
                variant={active ? 'primary' : 'secondary'}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => toggle(harness)}
              >
                {HARNESS_LABELS[harness] ?? harness}
              </SetButton>
            )
          })}
        </div>
      </BlockLine>
      <ControlError error={error} />
    </div>
  )
}

export function ApprovalListField({
  text,
  field,
  placeholder,
  disabled,
}: {
  text: ReactNode
  field: 'trustedMcpServers' | 'allowedCommandPrefixes' | 'forceAskPatterns'
  placeholder: string
  disabled: boolean
}) {
  const { useSettingsStore } = useHostScope()
  const list = useSettingsStore(
    (s) => s.settings.approval?.[field] ?? DEFAULT_APPROVAL_SETTINGS[field],
  )
  const [draft, setDraft] = useState<string | null>(null)
  const [apply, error] = useApply()
  const shown = list.join(', ')

  const commit = (): void => {
    if (draft === null) return
    const next = parseCommaList(draft)
    setDraft(null)
    if (next.join(', ') === shown) return
    void apply({ approval: { [field]: next } })
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <BlockLine text={text} />
      <SetInput
        className="k-input--full"
        value={draft ?? shown}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !isComposing(e)) {
            e.preventDefault()
            commit()
          }
        }}
      />
      <ControlError error={error} />
    </div>
  )
}

export function ApprovalTemplateField({
  text,
  placeholder,
  disabled,
}: {
  text: ReactNode
  placeholder: string
  disabled: boolean
}) {
  const { useSettingsStore } = useHostScope()
  const value = useSettingsStore(
    (s) =>
      s.settings.approval?.explanationTemplate ?? DEFAULT_APPROVAL_SETTINGS.explanationTemplate,
  )
  const [draft, setDraft] = useState<string | null>(null)
  const [apply, error] = useApply()

  const commit = (): void => {
    if (draft === null) return
    const next = draft.trim()
    setDraft(null)
    if (next === value) return
    void apply({ approval: { explanationTemplate: next } })
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <BlockLine text={text} />
      <SetInput
        className="k-input--full"
        value={draft ?? value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !isComposing(e)) {
            e.preventDefault()
            commit()
          }
        }}
      />
      <ControlError error={error} />
    </div>
  )
}
