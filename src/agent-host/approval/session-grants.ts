import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { READ_ONLY_TOOLS } from '@shared/approval-rules'
import type { SessionOrigin } from '@shared/approval'
import { unsafeArgvPrefix, unsafeCommand } from '../command-safety'
import { SERVICE_NAME } from '../service-name'
import { realpathWithMissingTail, type ApprovalFacts } from './facts'
import { isStrictlyInsideDir } from './redlines'

export interface GrantSubject {
  hostId: string
  sessionId: string
  ancestors: string[]
  origin: SessionOrigin
  botId: string | null
}
export interface GrantCandidate {
  subject: GrantSubject
  policyVersion: number
  key: string
  label: string
}
export async function deriveGrant(
  facts: ApprovalFacts,
  subject: GrantSubject,
  workspace: string,
  directories: readonly string[],
  policyVersion: number,
): Promise<GrantCandidate | null> {
  if (
    !['user', 'subagent', 'bot_work'].includes(subject.origin) ||
    facts.completeness !== 'complete' ||
    facts.extraCapabilities?.length ||
    facts.upstreamRisk === 'destructive' ||
    facts.urls.length ||
    !facts.cwd
  )
    return null
  const cwd = await realpathWithMissingTail(facts.cwd, facts.platform)
  if (!cwd || !path.isAbsolute(cwd)) return null
  const files = (['read', 'write', 'delete'] as const).flatMap((kind) =>
    facts.paths[kind].map((file) => ({ kind, file })),
  )
  const roots = await Promise.all(
    [workspace, ...directories].map((root) => realpathWithMissingTail(root, facts.platform)),
  )
  if (
    !roots.some((root) => root && (cwd === root || isStrictlyInsideDir(cwd, root, facts.platform)))
  )
    return null
  let scope: string[]
  let label: string
  const command = facts.commands[0]
  if (command) {
    const steps = command.steps ?? (command.argv ? [command.argv] : [])
    const argv = steps[0]
    if (
      files.length ||
      facts.commands.length !== 1 ||
      command.parseState !== 'clean' ||
      steps.length !== 1 ||
      !argv ||
      unsafeArgvPrefix(argv) ||
      unsafeCommand(command.raw, command.shell) ||
      command.cwd !== facts.cwd ||
      !/^[\w-]+(?:\.exe)?$/.test(argv[0] ?? '') ||
      (facts.mcp && facts.mcp.unwrappedEffect !== 'execute')
    )
      return null
    scope = ['command', command.shell, ...argv]
    label = JSON.stringify(argv)
  } else if (files.length === 1) {
    const { kind, file } = files[0]!
    const target = file.canonical
    if (
      !target ||
      !roots.some((root) => root && isStrictlyInsideDir(target, root, facts.platform)) ||
      (facts.mcp && facts.mcp.unwrappedEffect !== kind)
    )
      return null
    try {
      if (!(await stat(target)).isFile()) return null
    } catch (error) {
      if (kind !== 'write' || (error as NodeJS.ErrnoException).code !== 'ENOENT') return null
    }
    scope = ['file', kind, target]
    label = kind + ' ' + target
  } else if (
    !files.length &&
    facts.mcp?.canonicalServer === SERVICE_NAME &&
    READ_ONLY_TOOLS.has(facts.mcp.tool)
  ) {
    scope = ['mcp', facts.mcp.tool]
    label = facts.mcp.tool
  } else return null
  const key = JSON.stringify([
    subject,
    policyVersion,
    cwd,
    facts.harness,
    facts.rawToolName,
    facts.effectKind,
    scope,
  ])
  return { subject, policyVersion, key, label }
}

export class SessionGrants {
  private readonly records = new Map<string, GrantCandidate>()
  private readonly lifetimes = new Map<string, object>()

  /** Captures only the executing session and its ancestors for an in-flight settlement. */
  settlementGuard(chain: readonly string[]): () => boolean {
    const tokens = chain.map((id) => {
      const token = this.lifetimes.get(id) ?? {}
      this.lifetimes.set(id, token)
      return token
    })
    return () => chain.every((id, index) => this.lifetimes.get(id) === tokens[index])
  }
  grant(candidate: GrantCandidate): void {
    if (!this.match(candidate)) this.records.set(randomUUID(), candidate)
  }
  match(candidate: GrantCandidate): boolean {
    return [...this.records.values()].some((record) => record.key === candidate.key)
  }
  list() {
    return [...this.records].map(([id, record]) => ({
      id,
      sessionId: record.subject.sessionId,
      label: record.label,
      policyVersion: record.policyVersion,
    }))
  }
  revoke(id: string): boolean {
    const record = this.records.get(id)
    if (!record) return false
    this.lifetimes.delete(record.subject.sessionId)
    return this.records.delete(id)
  }
  revokeTree(id: string): void {
    this.lifetimes.delete(id)
    for (const [grantId, { subject }] of this.records)
      if (subject.sessionId === id || subject.ancestors.includes(id)) this.records.delete(grantId)
  }
  clear(): void {
    this.lifetimes.clear()
    this.records.clear()
  }
}
