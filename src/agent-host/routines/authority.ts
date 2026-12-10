import { createHash } from 'node:crypto'
import type {
  Routine,
  RoutineAttribution,
  RoutineDraft,
  RoutineLevel,
  RoutinePrincipalId,
} from '@shared/routines'

const levels: RoutineLevel[] = ['manual', 'read', 'write', 'commands', 'full']

export function stricter(a: RoutineLevel, b: RoutineLevel): RoutineLevel {
  if (!levels.includes(a) || !levels.includes(b)) return 'manual'
  return levels.indexOf(a) <= levels.indexOf(b) ? a : b
}

export function principal(
  botId: string | null,
  projectPath: string | null,
  fallback: string,
): RoutinePrincipalId {
  const key = JSON.stringify([botId, projectPath, botId === null ? fallback : null])
  return `routine-principal:${createHash('sha256').update(key).digest('hex')}`
}

export function requestedLevel(
  draft: Pick<RoutineDraft, 'permissionMode' | 'scope'>,
): RoutineLevel {
  switch (draft.permissionMode) {
    case 'full-access':
      return 'full'
    case 'auto':
      return 'commands'
    case 'accept-edits':
      return 'write'
    case 'ask':
      return 'manual'
    default:
      return draft.scope.level === 'edit' ? 'write' : draft.scope.level
  }
}

export type SourceGrant = Pick<
  RoutineAttribution,
  'principalId' | 'actor' | 'grant' | 'botId' | 'projectPath'
>
export type ConfirmedWriter = (draft: RoutineDraft, revision: number) => SourceGrant
export type LookupGrant = (botId: string, projectPath: string) => RoutineLevel

export function currentLevel(routine: Routine, lookup?: LookupGrant): RoutineLevel {
  let limit = requestedLevel(routine)
  const history = routine.authorization
  if (routine.authorizationNeedsReview || !history?.length) return 'manual'
  const start = history.findLastIndex((row) => row.actor === 'user' && row.resets)
  for (const row of history.slice(Math.max(0, start))) {
    limit = stricter(limit, row.effective)
    if (row.projectPath !== routine.projectPath) return 'manual'
    if (row.actor === 'user') {
      if (row.botId !== (routine.botId ?? null)) return 'manual'
      continue
    }
    if (
      !row.botId ||
      !row.projectPath ||
      row.principalId !== principal(row.botId, row.projectPath, '') ||
      !lookup
    )
      return 'manual'
    limit = stricter(limit, lookup(row.botId, row.projectPath))
  }
  if (routine.botId && routine.projectPath)
    limit = stricter(limit, lookup?.(routine.botId, routine.projectPath) ?? 'manual')
  return limit
}

export function clampDraft(
  draft: Pick<RoutineDraft, 'scope' | 'permissionMode' | 'readRoots'>,
  level: RoutineLevel,
): void {
  if (level === 'full') return
  const scope = level === 'commands' ? 'commands' : level === 'write' ? 'edit' : 'read'
  draft.scope = { level: scope, web: false }
  draft.permissionMode = level === 'manual' ? 'ask' : null
  draft.readRoots = []
}
