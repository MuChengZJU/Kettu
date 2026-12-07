import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  DEFAULT_SMART,
  PROVIDER_PROTOCOLS,
  type CredentialMeta,
  type TierConfig,
  type TierId,
} from '@shared/approval-provider'
import { DEFAULT_APPROVAL_SETTINGS } from '@shared/approval'
import type { RuleAction } from '@shared/approval-rules'
import { useHostScope } from '@renderer/stores/host-scope'
import { ControlError, SetButton, SetInput, SettingSelect, SettingSwitch } from './controls'
import { useApply } from './use-apply'

export function ApprovalRulesEditor() {
  const { t } = useTranslation('settings')
  const scope = useHostScope()
  const saved = scope.useSettingsStore(
    (s) => s.settings.approval?.rules ?? DEFAULT_APPROVAL_SETTINGS.rules,
  )
  const [draft, setDraft] = useState<Partial<Record<RuleAction, string>>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try {
      const rules = Object.fromEntries(
        Object.entries(draft).map(([action, value]) => [
          action,
          value
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
        ]),
      )
      await scope.useSettingsStore.getState().update({ approval: { rules } })
      setDraft({})
      setError(null)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="grid gap-3">
      {(['deny', 'ask', 'allow'] as const).map((action) => (
        <label key={action} className="grid gap-1">
          {t(`agents.approval.v3.${action}`)}
          <textarea
            className="w-full rounded-md border bg-transparent px-2 py-1 font-mono text-sm"
            rows={2}
            disabled={busy}
            placeholder={action === 'allow' ? 'Write(src/**)' : 'Bash(git push *)'}
            value={draft[action] ?? saved[action].join('\n')}
            onChange={(e) => setDraft({ ...draft, [action]: e.target.value })}
          />
        </label>
      ))}
      <SetButton disabled={busy || !Object.keys(draft).length} onClick={() => void save()}>
        {t('agents.approval.v3.save')}
      </SetButton>
      <ControlError error={error} />
    </div>
  )
}

const protocols = {
  jev_decisions: 'JEV Decisions',
  openai_chat: 'OpenAI Chat',
  anthropic_messages: 'Anthropic Messages',
}
function TierEditor({ id, saved }: { id: TierId; saved: TierConfig }) {
  const scope = useHostScope()
  const { t } = useTranslation('settings')
  type TextKey =
    keyof import('i18next').CustomTypeOptions['resources']['settings']['agents']['approval']['v3']
  const label = (name: TextKey) => t(`agents.approval.v3.${name}`)
  const [draft, setDraft] = useState<Partial<TierConfig>>({})
  const value = { ...saved, ...draft }
  const [credentials, setCredentials] = useState<CredentialMeta[]>([])
  const [adding, setAdding] = useState(false)
  const [key, setKey] = useState('')
  const [keyLabel, setKeyLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void scope.api.approvalSecrets
      .list()
      .then((rows) => {
        if (alive) setCredentials(rows)
      })
      .catch((e: unknown) => {
        if (alive) setError(String(e))
      })
    return () => {
      alive = false
    }
  }, [scope.api.approvalSecrets])
  const update = <K extends keyof TierConfig>(field: K, v: TierConfig[K]) => {
    setDraft((d) => ({ ...d, [field]: v }))
    setMessage('')
  }
  async function act(fn: () => Promise<void>) {
    setBusy(true)
    setError(null)
    setMessage('')
    try {
      await fn()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const dirty = Object.keys(draft).length > 0
  const endpoint = URL.canParse(value.endpoint) ? new URL(value.endpoint).href : null
  const bound = credentials.filter((c) => c.endpoint === endpoint && c.protocol === value.protocol)
  return (
    <fieldset className="grid min-w-0 gap-3" disabled={busy}>
      <legend className="mb-2 font-medium">{label(id)}</legend>
      <div className="flex items-center justify-between">
        {label('enabled')}
        <SettingSwitch
          label={label(id)}
          checked={value.enabled}
          onChange={(v) => update('enabled', v)}
        />
      </div>
      {(value.enabled || id === 'tier1') && (
        <>
          <SettingSelect
            label={label('protocol')}
            value={value.protocol}
            options={PROVIDER_PROTOCOLS.filter((p) => id === 'tier1' || p !== 'jev_decisions').map(
              (p) => ({ value: p, label: protocols[p] }),
            )}
            onChange={(protocol) => setDraft({ ...draft, protocol, credentialRef: null })}
          />
          <label className="grid gap-1">
            {label('endpoint')}
            <SetInput
              value={value.endpoint}
              onChange={(e) =>
                setDraft({ ...draft, endpoint: e.target.value, credentialRef: null })
              }
            />
          </label>
          <label className="grid gap-1">
            {label('model')}
            <SetInput value={value.model} onChange={(e) => update('model', e.target.value)} />
          </label>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                'timeoutMs',
                'allowConfidenceThreshold',
                'denyConfidenceThreshold',
                'injectionThreshold',
              ] as const
            ).map((field) => (
              <label key={field} className="grid gap-1">
                {label(field)}
                <SetInput
                  type="number"
                  step={field === 'timeoutMs' ? 100 : 0.01}
                  value={value[field]}
                  onChange={(e) => update(field, Number(e.target.value))}
                />
              </label>
            ))}
          </div>
          <SettingSelect
            label={label('credential')}
            value={value.credentialRef ?? ''}
            options={[
              { value: '', label: label('keyless') },
              ...bound.map((c) => ({ value: c.id, label: c.label + ' ' + c.keyHint })),
            ]}
            onChange={(v) => update('credentialRef', v || null)}
          />
          <div className="flex flex-wrap gap-2">
            <SetButton
              onClick={() => {
                setAdding(!adding)
                setKey('')
              }}
            >
              {label(adding ? 'cancel' : 'addKey')}
            </SetButton>
            {value.credentialRef && (
              <SetButton
                onClick={() =>
                  void act(async () => {
                    setCredentials(await scope.api.approvalSecrets.delete(value.credentialRef!))
                    update('credentialRef', null)
                  })
                }
              >
                {label('deleteKey')}
              </SetButton>
            )}
          </div>
          {adding && (
            <div className="grid gap-2">
              <SetInput
                aria-label={label('keyLabel')}
                placeholder={label('keyLabel')}
                value={keyLabel}
                onChange={(e) => setKeyLabel(e.target.value)}
              />
              <SetInput
                aria-label={label('key')}
                placeholder={label('key')}
                type="password"
                autoComplete="new-password"
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
              <SetButton
                disabled={!key || !keyLabel}
                onClick={() =>
                  void act(async () => {
                    const input = {
                      label: keyLabel,
                      key,
                      protocol: value.protocol,
                      endpoint: value.endpoint,
                    }
                    setKey('')
                    const rows = await scope.api.approvalSecrets.upsert(input)
                    setCredentials(rows)
                    update('credentialRef', rows.at(-1)!.id)
                    setAdding(false)
                  })
                }
              >
                {label('saveKey')}
              </SetButton>
            </div>
          )}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <SetButton
          disabled={!dirty}
          onClick={() =>
            void act(async () => {
              await scope.useSettingsStore
                .getState()
                .update({ approval: { smart: { [id]: draft } } })
              setDraft({})
            })
          }
        >
          {label('save')}
        </SetButton>
        {(saved.enabled || id === 'tier1') && (
          <SetButton
            disabled={dirty || !saved.model || !saved.endpoint}
            onClick={() =>
              void act(async () => {
                const r = await scope.request('approval.testProvider', { configId: id })
                setMessage(
                  r.ok ? t('agents.approval.v3.testOk', { ms: r.latencyMs }) : label('testFailed'),
                )
              })
            }
          >
            {label('test')}
          </SetButton>
        )}
      </div>
      <ControlError error={error} />
      {message && <span role="status">{message}</span>}
    </fieldset>
  )
}

export function SmartApprovalEditor() {
  const { t } = useTranslation('settings')
  const scope = useHostScope()
  const config = scope.useSettingsStore((s) => s.settings.approval?.smart ?? DEFAULT_SMART)
  const [apply, error] = useApply()
  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between">
        {t('agents.approval.v3.shadow')}
        <SettingSwitch
          label={t('agents.approval.v3.shadow')}
          checked={config.shadowMode}
          onChange={(shadowMode) => apply({ approval: { smart: { shadowMode } } })}
        />
      </div>
      <ControlError error={error} />
      <TierEditor key={(scope.hostId ?? '') + 'tier1'} id="tier1" saved={config.tier1} />
      <TierEditor key={(scope.hostId ?? '') + 'tier2'} id="tier2" saved={config.tier2} />
    </div>
  )
}
