import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckmarkCircle02Icon } from '@hugeicons/core-free-icons'
import {
  DEFAULT_SMART,
  PROVIDER_PROTOCOLS,
  type CredentialMeta,
  type TierConfig,
  type TierId,
} from '@shared/approval-provider'
import { DEFAULT_APPROVAL_SETTINGS } from '@shared/approval'
import type { RuleAction } from '@shared/approval-rules'
import { Icon } from '@renderer/components/affect/app-shell'
import { cn } from '@renderer/lib/utils'
import { useNow } from '@renderer/lib/use-now'
import { useHostScope } from '@renderer/stores/host-scope'
import {
  ControlError,
  FIELD_LABEL,
  LoadingDots,
  Pill,
  SetButton,
  SetInput,
  SettingSelect,
  SettingSwitch,
} from './controls'
import { AlertMark, Panel, SaveBar } from './approval-parts'
import { useFlash } from './use-flash'
import {
  MAX_RULES,
  lintRuleLines,
  splitRuleLines,
  type RuleIssue,
  type RuleIssueReason,
} from './approval-rule-lint'
import { useApply } from './use-apply'

const isComposing = (event: KeyboardEvent<HTMLElement>): boolean =>
  event.nativeEvent.isComposing || event.keyCode === 229

const RULE_ACTIONS = ['deny', 'ask', 'allow'] as const

const ACTION_TONE: Record<RuleAction, { dot: string; badge: string }> = {
  deny: { dot: 'bg-danger', badge: 'bg-danger-tint text-danger' },
  ask: { dot: 'bg-warning', badge: 'bg-warning-tint text-warning' },
  allow: { dot: 'bg-success', badge: 'bg-success-tint text-success' },
}

/** A long rule shortened for the line that names it. */
const brief = (rule: string): string => (rule.length > 40 ? `${rule.slice(0, 40)}…` : rule)

function RuleColumn({
  action,
  value,
  saved,
  dirty,
  issues,
  showIssues,
  busy,
  inputRef,
  onChange,
  onBlur,
}: {
  action: RuleAction
  value: string
  saved: boolean
  dirty: boolean
  issues: RuleIssue[]
  showIssues: boolean
  busy: boolean
  inputRef: (el: HTMLTextAreaElement | null) => void
  onChange: (value: string) => void
  onBlur: () => void
}) {
  const { t } = useTranslation('settings')
  const id = useId()
  const count = splitRuleLines(value).length
  const lineCount = value.split('\n').length
  const tone = ACTION_TONE[action]
  const hint = {
    deny: t('agents.approval.v3.ruleHintDeny'),
    ask: t('agents.approval.v3.ruleHintAsk'),
    allow: t('agents.approval.v3.ruleHintAllow'),
  }[action]
  const placeholder = {
    deny: t('agents.approval.v3.rulePlaceholderDeny'),
    ask: t('agents.approval.v3.rulePlaceholderAsk'),
    allow: t('agents.approval.v3.rulePlaceholderAllow'),
  }[action]
  const reasons: Record<RuleIssueReason, string> = {
    pattern: t('agents.approval.v3.reasonPattern'),
    tool: t('agents.approval.v3.reasonTool'),
    readOnlyTool: t('agents.approval.v3.reasonReadOnlyTool'),
    mcp: t('agents.approval.v3.reasonMcp'),
    command: t('agents.approval.v3.reasonCommand'),
    path: t('agents.approval.v3.reasonPath'),
    unknown: t('agents.approval.v3.reasonUnknown'),
  }
  const tooMany = count > MAX_RULES
  const invalid = showIssues && (issues.length > 0 || tooMany)
  const shown = issues.slice(0, 3)
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tone.dot)} />
        <label
          htmlFor={id}
          className="min-w-0 truncate text-[13px] leading-5 font-medium text-(--ink)"
        >
          {t(`agents.approval.v3.${action}`)}
        </label>
        <span
          className={cn(
            'inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1.5 text-[11px] leading-none font-medium tabular-nums',
            tone.badge,
          )}
          title={t('agents.approval.v3.ruleCount', { count })}
        >
          {count}
        </span>
        {dirty && (
          <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11.5px] leading-4 text-(--muted)">
            <span aria-hidden className="size-1.5 rounded-full bg-warning" />
            {t('agents.approval.v3.edited')}
          </span>
        )}
        {!dirty && saved && (
          <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11.5px] leading-4 text-success animate-in fade-in animation-duration-(--duration-fast) motion-reduce:animate-none">
            <Icon icon={CheckmarkCircle02Icon} size={13} />
            {t('agents.approval.v3.saved')}
          </span>
        )}
      </div>
      <p className="text-[12px] leading-4 text-(--muted)">{hint}</p>
      <textarea
        id={id}
        ref={inputRef}
        className="ui-sg-input k-input k-input--full k-mono h-auto! resize-y! py-2! leading-5"
        rows={Math.min(8, Math.max(2, lineCount))}
        wrap="off"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        disabled={busy}
        placeholder={placeholder}
        value={value}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-issues` : undefined}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
      {invalid && (
        <ul id={`${id}-issues`} role="alert" className="grid min-w-0 gap-1">
          {shown.map((issue) => (
            <li
              key={`${issue.line}:${issue.rule}`}
              className="flex min-w-0 items-start gap-1.5 text-[12px] leading-4 text-danger"
            >
              <AlertMark />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <b className="font-medium">
                  {t('agents.approval.v3.ruleErrorLine', { line: issue.line })}
                </b>{' '}
                <code className="rounded-sm bg-danger-tint px-1 font-mono text-[11.5px]">
                  {brief(issue.rule)}
                </code>{' '}
                {reasons[issue.reason]}
              </span>
            </li>
          ))}
          {issues.length > shown.length && (
            <li className="pl-5 text-[12px] leading-4 text-danger">
              {t('agents.approval.v3.ruleErrorMore', { count: issues.length - shown.length })}
            </li>
          )}
          {tooMany && (
            <li className="flex items-start gap-1.5 text-[12px] leading-4 text-danger">
              <AlertMark />
              <span>{t('agents.approval.v3.ruleErrorTooMany', { max: MAX_RULES })}</span>
            </li>
          )}
        </ul>
      )}
    </div>
  )
}

export function ApprovalRulesEditor() {
  const { t } = useTranslation('settings')
  const scope = useHostScope()
  const saved = scope.useSettingsStore(
    (s) => s.settings.approval?.rules ?? DEFAULT_APPROVAL_SETTINGS.rules,
  )
  const [draft, setDraft] = useState<Partial<Record<RuleAction, string>>>({})
  const [shown, setShown] = useState<Partial<Record<RuleAction, true>>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, flash] = useFlash()
  const [justSaved, setJustSaved] = useState<RuleAction[]>([])
  const fields = useRef<Partial<Record<RuleAction, HTMLTextAreaElement | null>>>({})
  const valueOf = (action: RuleAction): string => draft[action] ?? saved[action].join('\n')
  const dirtyActions = RULE_ACTIONS.filter(
    (action) =>
      draft[action] !== undefined &&
      splitRuleLines(draft[action]).join('\n') !== saved[action].join('\n'),
  )
  const issues = {
    deny: lintRuleLines('deny', valueOf('deny')),
    ask: lintRuleLines('ask', valueOf('ask')),
    allow: lintRuleLines('allow', valueOf('allow')),
  }
  const problems = (action: RuleAction): number =>
    issues[action].length + (splitRuleLines(valueOf(action)).length > MAX_RULES ? 1 : 0)
  const bad = dirtyActions.filter((action) => problems(action) > 0)
  const dirty = dirtyActions.length > 0
  const badTotal = bad.reduce((sum, action) => sum + problems(action), 0)

  function reset() {
    setDraft({})
    setShown({})
    setError(null)
  }
  async function save() {
    if (bad.length > 0) {
      setShown({ deny: true, ask: true, allow: true })
      fields.current[bad[0]!]?.focus()
      return
    }
    setBusy(true)
    try {
      const rules = Object.fromEntries(
        dirtyActions.map((action) => [action, splitRuleLines(draft[action] ?? '')]),
      )
      await scope.useSettingsStore.getState().update({ approval: { rules } })
      setJustSaved(dirtyActions)
      setDraft({})
      setShown({})
      setError(null)
      flash()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel description={t('agents.approval.v3.ruleSyntax')}>
      <div className="grid min-w-0 gap-4">
        {RULE_ACTIONS.map((action) => (
          <RuleColumn
            key={action}
            action={action}
            value={valueOf(action)}
            saved={done && justSaved.includes(action)}
            dirty={dirtyActions.includes(action)}
            issues={issues[action]}
            showIssues={shown[action] === true}
            busy={busy}
            inputRef={(el) => {
              fields.current[action] = el
            }}
            onChange={(value) => setDraft((d) => ({ ...d, [action]: value }))}
            onBlur={() =>
              setShown((s) => (draft[action] === undefined ? s : { ...s, [action]: true }))
            }
          />
        ))}
      </div>
      {bad.length > 0 && Object.keys(shown).length > 0 && (
        <p
          role="status"
          className="flex items-start gap-1.5 text-[12px] leading-4 text-danger [overflow-wrap:anywhere]"
        >
          <AlertMark />
          {t('agents.approval.v3.ruleFix', { count: badTotal })}
        </p>
      )}
      <ControlError error={error} wrap />
      <SaveBar dirty={dirty} saved={done} busy={busy} onSave={() => void save()} onReset={reset} />
    </Panel>
  )
}

const protocols = {
  jev_decisions: 'JEV Decisions',
  openai_chat: 'OpenAI Chat',
  anthropic_messages: 'Anthropic Messages',
}

const NUMBER_FIELDS = [
  'timeoutMs',
  'allowConfidenceThreshold',
  'denyConfidenceThreshold',
  'injectionThreshold',
] as const
type NumberField = (typeof NUMBER_FIELDS)[number]

/** The range the main process accepts for each number, as `smartConfig` checks it. */
function rangeOf(field: NumberField, id: TierId): [number, number] {
  if (field === 'timeoutMs') return id === 'tier1' ? [300, 15000] : [500, 30000]
  return field === 'injectionThreshold' ? [0.05, 0.95] : [0.5, 0.99]
}

const outOfRange = (field: NumberField, id: TierId, value: number): boolean => {
  const [min, max] = rangeOf(field, id)
  return (
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (field === 'timeoutMs' && !Number.isInteger(value))
  )
}

const isWebUrl = (text: string): boolean =>
  URL.canParse(text) && /^https?:$/.test(new URL(text).protocol)

type TestState =
  { state: 'idle' } | { state: 'testing' } | { state: 'ok'; ms: number | null } | { state: 'fail' }

function TierEditor({ id, saved }: { id: TierId; saved: TierConfig }) {
  const scope = useHostScope()
  const { t } = useTranslation('settings')
  type TextKey =
    keyof import('i18next').CustomTypeOptions['resources']['settings']['agents']['approval']['v3']
  const label = (name: TextKey) => t(`agents.approval.v3.${name}`)
  const [draft, setDraft] = useState<Partial<TierConfig>>({})
  const [numbers, setNumbers] = useState<Partial<Record<NumberField, string>>>({})
  const [touched, setTouched] = useState<{ model?: true; endpoint?: true }>({})
  const value = { ...saved, ...draft }
  const [credentials, setCredentials] = useState<CredentialMeta[]>([])
  const [adding, setAdding] = useState(false)
  const [key, setKey] = useState('')
  const [keyLabel, setKeyLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [test, setTest] = useState<TestState>({ state: 'idle' })
  const [error, setError] = useState<string | null>(null)
  const [done, flash] = useFlash()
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
    setTest({ state: 'idle' })
  }
  async function act(fn: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  async function runTest() {
    setError(null)
    setTest({ state: 'testing' })
    try {
      const r = await scope.request('approval.testProvider', { configId: id })
      setTest(r.ok ? { state: 'ok', ms: r.latencyMs } : { state: 'fail' })
    } catch (e) {
      setTest({ state: 'fail' })
      setError(String(e))
    }
  }
  function submitKey() {
    if (!key || !keyLabel) return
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
  const keyEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || isComposing(e)) return
    e.preventDefault()
    submitKey()
  }
  const dirty = Object.keys(draft).length > 0
  const endpoint = URL.canParse(value.endpoint) ? new URL(value.endpoint).href : null
  const bound = credentials.filter((c) => c.endpoint === endpoint && c.protocol === value.protocol)
  const open = value.enabled || id === 'tier1'
  const endpointInvalid = value.endpoint ? !isWebUrl(value.endpoint) : value.enabled
  const endpointShown = value.endpoint !== '' || touched.endpoint === true
  const modelInvalid = value.enabled && !value.model.trim()
  const numberInvalid = NUMBER_FIELDS.filter((field) => outOfRange(field, id, value[field]))
  const hasInvalid = endpointInvalid || modelInvalid || numberInvalid.length > 0
  const help =
    id === 'tier1' ? label('tier1Help') : value.enabled ? label('tier2Help') : label('tier2Off')
  return (
    <Panel
      title={label(id)}
      description={help}
      action={
        <SettingSwitch
          label={`${label(id)} · ${label('enabled')}`}
          checked={value.enabled}
          disabled={busy}
          onChange={(v) => update('enabled', v)}
        />
      }
    >
      {open && (
        <fieldset
          className="grid min-w-0 gap-3 border-0 p-0 animate-in fade-in animation-duration-(--duration-fast) motion-reduce:animate-none"
          disabled={busy}
        >
          <legend className="sr-only">{label(id)}</legend>
          <div className="grid min-w-0 gap-3 @md:grid-cols-2">
            <div className={FIELD_LABEL}>
              <span>{label('protocol')}</span>
              <SettingSelect
                fullWidth
                label={label('protocol')}
                value={value.protocol}
                options={PROVIDER_PROTOCOLS.filter(
                  (p) => id === 'tier1' || p !== 'jev_decisions',
                ).map((p) => ({ value: p, label: protocols[p] }))}
                onChange={(protocol) => {
                  setDraft({ ...draft, protocol, credentialRef: null })
                  setTest({ state: 'idle' })
                }}
              />
            </div>
            <label className={FIELD_LABEL}>
              {label('model')}
              <SetInput
                className="k-input--full"
                value={value.model}
                aria-invalid={(modelInvalid && touched.model) || undefined}
                onBlur={() => setTouched((t) => ({ ...t, model: true }))}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => update('model', e.target.value)}
              />
              {modelInvalid && (
                <FieldNote quiet={!touched.model}>{label('modelRequired')}</FieldNote>
              )}
            </label>
            <label className={cn(FIELD_LABEL, '@md:col-span-2')}>
              {label('endpoint')}
              <SetInput
                className="k-input--full k-mono"
                type="url"
                inputMode="url"
                value={value.endpoint}
                aria-invalid={(endpointInvalid && endpointShown) || undefined}
                onBlur={() => setTouched((t) => ({ ...t, endpoint: true }))}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => {
                  setDraft({ ...draft, endpoint: e.target.value, credentialRef: null })
                  setTest({ state: 'idle' })
                }}
              />
              {endpointInvalid && (
                <FieldNote quiet={!endpointShown}>{label('endpointInvalid')}</FieldNote>
              )}
            </label>
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-3 @lg:grid-cols-4">
            {NUMBER_FIELDS.map((field) => {
              const [min, max] = rangeOf(field, id)
              const invalid = numberInvalid.includes(field)
              return (
                <label key={field} className={FIELD_LABEL}>
                  {label(field)}
                  <SetInput
                    className="k-input--full tabular-nums"
                    type="number"
                    inputMode="decimal"
                    min={min}
                    max={max}
                    step={field === 'timeoutMs' ? 100 : 0.01}
                    value={numbers[field] ?? String(value[field])}
                    aria-invalid={invalid || undefined}
                    onChange={(e) => {
                      const text = e.target.value
                      setNumbers((n) => ({ ...n, [field]: text }))
                      update(field, text.trim() === '' ? Number.NaN : Number(text))
                    }}
                  />
                  {invalid && (
                    <FieldNote>{t('agents.approval.v3.rangeInvalid', { min, max })}</FieldNote>
                  )}
                </label>
              )
            })}
          </div>
          <div className="grid min-w-0 gap-2">
            <div className={FIELD_LABEL}>
              <span>{label('credential')}</span>
              <SettingSelect
                fullWidth
                label={label('credential')}
                value={value.credentialRef ?? ''}
                options={[
                  { value: '', label: label('keyless') },
                  ...bound.map((c) => ({ value: c.id, label: `${c.label} ${c.keyHint}` })),
                ]}
                onChange={(v) => update('credentialRef', v || null)}
              />
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <SetButton
                onClick={() => {
                  setAdding(!adding)
                  setKey('')
                  setKeyLabel('')
                }}
              >
                {label(adding ? 'cancel' : 'addKey')}
              </SetButton>
              {value.credentialRef && (
                <SetButton
                  variant="ghost"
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
            {adding ? (
              <div
                role="group"
                aria-label={label('addKey')}
                className="grid min-w-0 gap-2 rounded-lg bg-(--card) p-3 shadow-[inset_0_0_0_0.5px_var(--line)] animate-in fade-in animation-duration-(--duration-fast) motion-reduce:animate-none"
              >
                <p className="text-[12px] leading-4 text-(--muted)">{label('credentialHint')}</p>
                <div className="grid min-w-0 gap-2 @md:grid-cols-2">
                  <SetInput
                    className="k-input--full"
                    aria-label={label('keyLabel')}
                    placeholder={label('keyLabel')}
                    autoComplete="off"
                    autoFocus
                    value={keyLabel}
                    onChange={(e) => setKeyLabel(e.target.value)}
                    onKeyDown={keyEnter}
                  />
                  <SetInput
                    className="k-input--full"
                    aria-label={label('key')}
                    placeholder={label('key')}
                    type="password"
                    autoComplete="new-password"
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                    onKeyDown={keyEnter}
                  />
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  <SetButton variant="primary" disabled={!key || !keyLabel} onClick={submitKey}>
                    {label('saveKey')}
                  </SetButton>
                </div>
              </div>
            ) : (
              <p className="text-[12px] leading-4 text-(--muted)">
                {bound.length === 0 ? label('noCredential') : label('credentialHint')}
              </p>
            )}
          </div>
        </fieldset>
      )}
      {open && (
        <div className="grid min-w-0 gap-3 border-t border-(--line) pt-3">
          {(saved.enabled || id === 'tier1') && (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
              <SetButton
                disabled={dirty || test.state === 'testing' || !saved.model || !saved.endpoint}
                onClick={() => void runTest()}
              >
                {label('test')}
              </SetButton>
              <TestResult state={test} dirty={dirty} />
            </div>
          )}
          <ControlError error={error} wrap />
          <SaveBar
            dirty={dirty}
            saved={done}
            busy={busy}
            canSave={!hasInvalid}
            onReset={() => {
              setDraft({})
              setNumbers({})
              setTouched({})
              setTest({ state: 'idle' })
              setError(null)
            }}
            onSave={() =>
              void act(async () => {
                await scope.useSettingsStore
                  .getState()
                  .update({ approval: { smart: { [id]: draft } } })
                setDraft({})
                setNumbers({})
                flash()
              })
            }
          />
        </div>
      )}
      {!open && <ControlError error={error} wrap />}
    </Panel>
  )
}

function FieldNote({ children, quiet }: { children: string; quiet?: boolean }) {
  return (
    <span
      role={quiet ? undefined : 'alert'}
      className={cn(
        'text-[12px] leading-4 font-normal [overflow-wrap:anywhere]',
        quiet ? 'text-(--muted)' : 'text-danger',
      )}
    >
      {children}
    </span>
  )
}

function TestResult({ state, dirty }: { state: TestState; dirty: boolean }) {
  const { t } = useTranslation('settings')
  const fade = 'animate-in fade-in animation-duration-(--duration-fast) motion-reduce:animate-none'
  if (state.state === 'testing') {
    return (
      <span
        role="status"
        className="inline-flex items-center gap-1.5 text-[12px] leading-4 text-(--muted)"
      >
        <LoadingDots decorative className="size-3" />
        {t('agents.approval.v3.testing')}
      </span>
    )
  }
  if (state.state === 'ok') {
    return (
      <span
        role="status"
        className={cn(
          'inline-flex items-center gap-1 rounded-full bg-success-tint px-2 py-0.5 text-[12px] leading-4 text-success',
          fade,
        )}
      >
        <Icon icon={CheckmarkCircle02Icon} size={14} />
        {state.ms === null
          ? t('agents.approval.v3.testConnected')
          : t('agents.approval.v3.testOk', { ms: state.ms })}
      </span>
    )
  }
  if (state.state === 'fail') {
    return (
      <span
        role="alert"
        className={cn(
          'flex min-w-0 items-start gap-1.5 rounded-lg bg-danger-tint px-2 py-1 text-[12px] leading-4 text-danger [overflow-wrap:anywhere]',
          fade,
        )}
      >
        <AlertMark size={14} />
        {t('agents.approval.v3.testFailed')}
      </span>
    )
  }
  return dirty ? (
    <span className="text-[12px] leading-4 text-(--muted)">
      {t('agents.approval.v3.testNeedsSave')}
    </span>
  ) : null
}

const DAY = 86_400_000

/** The 24 hours a Tier 1 reviewer observes before it may decide on its own, and where it stands. */
function ShadowPanel({
  config,
  startedAt,
}: {
  config: ReturnType<typeof useSmart>
  startedAt?: number
}) {
  const { t } = useTranslation('settings')
  const [apply, error] = useApply()
  const now = useNow()
  const tier1On = config.tier1.enabled
  const ready = startedAt !== undefined && now - startedAt >= DAY
  const hours = Math.min(24, Math.max(1, Math.ceil((DAY - (now - (startedAt ?? now))) / 3_600_000)))
  const locked = config.shadowMode && tier1On && !ready
  const status = !tier1On
    ? ({
        tone: 'neutral',
        text: t('agents.approval.v3.shadowStateIdle'),
        hint: t('agents.approval.v3.shadowHintIdle'),
      } as const)
    : !config.shadowMode
      ? ({
          tone: 'primary',
          text: t('agents.approval.v3.shadowStateActive'),
          hint: t('agents.approval.v3.shadowHintActive'),
        } as const)
      : ready
        ? ({
            tone: 'success',
            text: t('agents.approval.v3.shadowStateReady'),
            hint: t('agents.approval.v3.shadowHintReady'),
          } as const)
        : ({
            tone: 'warning',
            text: t('agents.approval.v3.shadowStateWatching', { hours }),
            hint: t('agents.approval.v3.shadowHintWatching'),
          } as const)
  return (
    <Panel
      title={t('agents.approval.v3.shadow')}
      badge={<Pill tone={status.tone}>{status.text}</Pill>}
      description={status.hint}
      action={
        <SettingSwitch
          label={t('agents.approval.v3.shadow')}
          checked={config.shadowMode}
          disabled={locked}
          onChange={(shadowMode) => apply({ approval: { smart: { shadowMode } } })}
        />
      }
    >
      <ControlError error={error} wrap />
    </Panel>
  )
}

function useSmart() {
  const scope = useHostScope()
  return scope.useSettingsStore((s) => s.settings.approval?.smart ?? DEFAULT_SMART)
}

export function SmartApprovalEditor() {
  const scope = useHostScope()
  const config = useSmart()
  const startedAt = scope.useSettingsStore((s) => s.settings.approval?.shadowStartedAt)
  return (
    <div className="grid min-w-0 gap-3">
      <ShadowPanel config={config} startedAt={startedAt} />
      <TierEditor key={(scope.hostId ?? '') + 'tier1'} id="tier1" saved={config.tier1} />
      <TierEditor key={(scope.hostId ?? '') + 'tier2'} id="tier2" saved={config.tier2} />
    </div>
  )
}
