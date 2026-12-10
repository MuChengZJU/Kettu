import path from 'node:path'
import type { SessionSummary } from '@shared/agent-host'
import type { StopReason } from '@shared/thread'
import { DEFAULT_APPROVAL_SETTINGS } from '@shared/approval'
import type { SessionTarget } from '../connection'
import type { AgentManager } from '../agents'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager, type SessionEvents, type SessionManagerDeps } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import { ApprovalAuditLog } from './audit'
import type { DecisionCoordinator } from './decision-coordinator'
import { ApprovalEngine } from './engine'

export function createSessionGate(
  tmpDir: string,
  coordinator?: DecisionCoordinator,
  hooks: Pick<
    SessionManagerDeps,
    'botWorkRequestAnswered' | 'routineAuthority' | 'routineHeadless'
  > = {},
) {
  let target: SessionTarget | null = null
  const summaries: SessionSummary[] = []
  let endTurn!: () => void
  const turnHeld = new Promise<void>((resolve) => {
    endTurn = resolve
  })
  const audit = new ApprovalAuditLog({ dirPath: path.join(tmpDir, 'approval-audit') })
  const engine = new ApprovalEngine({ settings: DEFAULT_APPROVAL_SETTINGS, audit, coordinator })
  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    register: (_acpId: string, t: SessionTarget) => {
      target = t
    },
    unregister: () => {},
    newSession: async () => ({ sessionId: 'pi-sess-1', config: [], commands: [] }),
    loadSession: async () => ({ config: [], commands: [] }),
    prompt: async () => {
      await turnHeld
      return { stopReason: 'end_turn' as StopReason, tokens: null, models: [] }
    },
    cancel: async () => {},
    closeSession: async () => {},
  }
  const runtime = {
    agentId: 'pi' as const,
    init: {
      capabilities: {
        loadSession: true,
        closeSession: true,
        prompt: { image: false, audio: false, embeddedContext: false },
      },
    },
    connection,
  }
  const sessions = new SessionManager({
    ...hooks,
    platform: 'linux',
    userDataPath: tmpDir,
    approvalEngine: engine,
    approvalAudit: audit,
    agents: {
      has: () => true,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({ capabilities: runtime.init.capabilities, limits: [] }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      name: () => 'Pi',
      signedIn: () => {},
      authRequired: () => {},
      hasContext: () => false,
      refreshLimits: async () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(tmpDir, () => {}),
    returned: returnedFile(tmpDir, () => {}),
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(tmpDir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, {
      get: (_target, name) =>
        name === 'summary' ? (summary: SessionSummary) => summaries.push(summary) : () => {},
    }),
    settings: () => ({ startModes: {}, approval: engine.getSettings() }) as never,
  })
  return { sessions, audit, engine, getTarget: () => target, endTurn, summaries }
}
