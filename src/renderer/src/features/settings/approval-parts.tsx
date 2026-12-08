// Shared pieces of the approval settings' editors: a panel and a save bar.

import type { ReactNode } from 'react'
import { Alert02Icon, CheckmarkCircle02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { cn } from '@renderer/lib/utils'
import { SetButton } from './controls'

/** The warning mark that leads an error line. */
export function AlertMark({ size = 13 }: { size?: number }) {
  return (
    <span className="mt-px flex shrink-0">
      <Icon icon={Alert02Icon} size={size} />
    </span>
  )
}

/** A gray inset on a settings card that groups one editor: a title, a badge and what it holds. */
export function Panel({
  title,
  description,
  badge,
  action,
  children,
  className,
}: {
  title?: ReactNode
  description?: ReactNode
  badge?: ReactNode
  action?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <section
      className={cn(
        '@container grid min-w-0 gap-3 rounded-[10px] bg-(--frame) p-3 shadow-[inset_0_0_0_0.5px_var(--line)]',
        className,
      )}
    >
      <header className="flex min-w-0 items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          {(title || badge) && (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {title && <h3 className="text-[13px] leading-5 font-medium text-(--ink)">{title}</h3>}
              {badge}
            </div>
          )}
          {description && (
            <p className="text-[12px] leading-4 text-(--muted) [overflow-wrap:anywhere]">
              {description}
            </p>
          )}
        </div>
        {action && <div className="flex shrink-0 items-center pt-0.5">{action}</div>}
      </header>
      {children}
    </section>
  )
}

/** An editor's footer: what is unsaved or just saved at the start, Reset and Save at the end. */
export function SaveBar({
  dirty,
  saved,
  busy,
  canSave = true,
  onSave,
  onReset,
}: {
  dirty: boolean
  saved: boolean
  busy: boolean
  canSave?: boolean
  onSave: () => void
  onReset: () => void
}) {
  const { t } = useTranslation('settings')
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <span
        role="status"
        aria-live="polite"
        className="inline-flex min-h-7 min-w-0 items-center gap-1.5 text-[12px] leading-4 text-(--muted)"
      >
        {dirty ? (
          <>
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
            {t('agents.approval.v3.unsaved')}
          </>
        ) : saved ? (
          <span className="inline-flex items-center gap-1 text-success animate-in fade-in animation-duration-(--duration-fast) motion-reduce:animate-none">
            <Icon icon={CheckmarkCircle02Icon} size={14} />
            {t('agents.approval.v3.saved')}
          </span>
        ) : null}
      </span>
      <span className="flex flex-wrap items-center gap-2">
        {dirty && (
          <SetButton variant="ghost" disabled={busy} onClick={onReset}>
            {t('agents.approval.v3.reset')}
          </SetButton>
        )}
        <SetButton variant="primary" disabled={busy || !dirty || !canSave} onClick={onSave}>
          {t('agents.approval.v3.save')}
        </SetButton>
      </span>
    </div>
  )
}
