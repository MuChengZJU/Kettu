import { respondRemoteBotPermission } from '../../main/bot-remote-dispatch'
import { createValidators } from '../validate'
import { createSessionGate } from './session-gate-fixture'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPROVAL_SETTINGS } from '@shared/approval'
import {
  KETTU_ALLOW_FINE_SESSION_OPTION_ID,
  KETTU_ALLOW_PERSIST_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
} from '@shared/permission-modes'
import {
  isThreadEntry,
  type BotWorkRequestEntry,
  type PermissionOption,
  type ToolEntry,
} from '@shared/thread'
import type { PermissionRequest } from '../connection'
import type { SessionManager } from '../sessions'
import { DecisionCoordinator } from './decision-coordinator'
import { buildApprovalFacts } from './facts'

const OPTIONS_WITH_ALWAYS: PermissionOption[] = [
  { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
  { id: 'allow-always', name: 'Allow always', kind: 'allow_always' },
  { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
]

describe('SessionManager unified approval gates', () => {
  let tmpDir: string
  let projectDir: string
  const managers: SessionManager[] = []

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), 'kettu-approval-gate-'))
    projectDir = path.join(tmpDir, 'project')
    await mkdir(projectDir, { recursive: true })
  })

  afterEach(async () => {
    for (const m of managers.splice(0)) {
      m.shutdown()
      await m.flush()
    }
    await rm(tmpDir, { recursive: true, force: true })
  })

  function createHarness(coordinator?: DecisionCoordinator) {
    const harness = createSessionGate(tmpDir, coordinator)
    managers.push(harness.sessions)
    return harness
  }

  function makeToolRequest(
    id: string,
    title: string,
    toolKind: ToolEntry['toolKind'],
  ): PermissionRequest {
    const entry: ToolEntry = {
      kind: 'tool',
      id,
      title,
      toolKind,
      status: 'pending',
      content: [],
      locations: [],
      permission: null,
      permissionResult: null,
    }
    return {
      toolCallId: `call-${id}`,
      toolEntryId: id,
      options: OPTIONS_WITH_ALWAYS,
      output: { patches: [{ op: 'entry.add', entry }], effects: [] },
    }
  }

  it('publishes uncovered for a full-access connection without a reporting gate', async () => {
    const { sessions, getTarget, endTurn } = createHarness()
    await sessions.load()
    const { id } = await sessions.create({
      agentId: 'pi',
      projectPath: projectDir,
      prompt: [{ type: 'text', text: 'inspect' }],
    })
    await vi.waitFor(() => expect(getTarget()).toBeTruthy())
    getTarget()!.apply({
      patches: [
        {
          op: 'session.update',
          changes: {
            config: [
              {
                id: 'mode',
                name: 'Mode',
                category: 'mode',
                type: 'select',
                value: 'full-access',
                choices: [{ value: 'full-access', name: 'Full access' }],
              },
            ],
          },
        },
      ],
      effects: [],
    })
    expect((await sessions.snapshot(id)).session.fullAccessRedlineCoverage).toBe('uncovered')
    endTurn()
  })

  it.each(['relay', 'batch_session_gate'] as const)(
    'settles an engine ask once from %s',
    async (actor) => {
      const work = createHarness()
      await work.sessions.load()
      const opened =
        actor === 'batch_session_gate'
          ? await work.sessions.createStep({
              agentId: 'pi',
              projectPath: projectDir,
              title: 'Batch step',
              worktree: null,
              prepare: false,
              options: {},
              prompt: 'inspect',
              task: { taskId: 'task', stepId: 'step', roundId: 'round' },
            })
          : await work.sessions.create({
              agentId: 'pi',
              projectPath: projectDir,
              prompt: [{ type: 'text', text: 'inspect' }],
            })
      await vi.waitFor(() => expect(work.getTarget()).toBeTruthy())
      let batchTrigger: string | undefined
      if (actor === 'batch_session_gate') {
        work.engine.updateSettings({ ...work.engine.getSettings(), enabled: false })
        const trigger = makeToolRequest('session-gate', 'Read file', 'read')
        void work.getTarget()!.requestPermission(
          {
            ...trigger,
            options: trigger.options.filter((o) => o.kind !== 'allow_always'),
          },
          new AbortController().signal,
        )
        batchTrigger = await vi.waitFor(async () => {
          const card = (await work.sessions.snapshot(opened.id)).entries.find(
            (e) => e.id === 'session-gate',
          )
          if (
            card?.kind !== 'tool' ||
            !card.permission?.options.some((o) => o.id === KETTU_ALLOW_SESSION_OPTION_ID)
          )
            throw new Error('Waiting for a session gate option')
          return card.permission.requestId
        })
        work.engine.updateSettings({ ...work.engine.getSettings(), enabled: true })
      }
      const req = makeToolRequest('pending', 'bash', 'execute')
      const facts = await buildApprovalFacts({
        harness: 'pi',
        agentId: 'pi',
        origin: 'user',
        sessionId: opened.id,
        toolCallId: req.toolCallId,
        rawToolName: 'bash',
        effectKind: 'execute',
        cwd: projectDir,
        commands: ['npm publish'],
      })
      const result = work
        .getTarget()!
        .requestPermission({ ...req, facts }, new AbortController().signal)
      const permission = await vi.waitFor(async () => {
        const entry = (await work.sessions.snapshot(opened.id)).entries.find(
          (e) => e.id === 'pending',
        )
        if (entry?.kind !== 'tool' || !entry.permission) throw new Error('Waiting for engine ask')
        return entry.permission
      })
      const rid = permission.requestId
      if (actor === 'relay') {
        const mainDir = path.join(tmpDir, 'main')
        await mkdir(mainDir)
        const main = createSessionGate(mainDir, undefined, {
          botWorkRequestAnswered: async (_sid, requestId, answer, _device, source) => {
            const response = await respondRemoteBotPermission({
              call: {
                kind: 'respond_permission',
                hostId: 'work',
                sessionId: opened.id,
                requestId,
                answer,
                actor: source,
              },
              callHost: async (_host, method, payload) => {
                expect(method).toBe('sessions.toolRespondPermission')
                const wire = createValidators('linux')['sessions.toolRespondPermission'](payload)
                expect(wire.actor).toBe('relay')
                return {
                  permissionResult: await work.sessions.respondFromBot(
                    wire.sessionId,
                    wire.requestId,
                    { optionId: wire.optionId! },
                    undefined,
                    wire.actor,
                  ),
                }
              },
            })
            if (!response.ok) throw new Error(response.message)
            return (
              response.data as { permissionResult: NonNullable<ToolEntry['permissionResult']> }
            ).permissionResult
          },
        })
        managers.push(main.sessions)
        await main.sessions.load()
        const chat = await main.sessions.create({
          agentId: 'pi',
          projectPath: projectDir,
          prompt: [{ type: 'text', text: 'review' }],
        })
        await main.sessions.addBotWorkRequestEntry(chat.id, {
          kind: 'bot_work_request',
          workSessionId: opened.id,
          workSessionTitle: 'Work',
          workAgentId: 'pi',
          workHostId: 'work',
          workHostName: 'Work',
          toolTitle: 'bash',
          toolKind: 'execute',
          locations: [],
          permission,
          permissionResult: null,
        })
        await main.sessions.relayPermission(chat.id, rid, 'allow-once', {
          pluginId: 'chat', plugin: 'chat', from: 'channel',
        })
        expect(() => main.sessions.respond(chat.id, rid, { optionId: 'allow-once' })).toThrow()
        main.endTurn()
      } else {
        const answer = { optionId: KETTU_ALLOW_SESSION_OPTION_ID }
        await work.sessions.respond(opened.id, batchTrigger!, answer)
        expect(() => work.sessions.respond(opened.id, batchTrigger!, answer)).toThrow()
      }
      await expect(result).resolves.toEqual({ optionId: 'allow-once' })
      expect(() => work.sessions.respond(opened.id, rid, { optionId: 'allow-once' })).toThrow()
      const rows = (await work.audit.readRecent(10)).filter((row) => row.requestId === rid)
      expect(rows.filter((row) => row.stage === 'pending_approval')).toHaveLength(1)
      expect(rows.filter((row) => row.stage === 'manual_approved').map((row) => row.actor)).toEqual(
        [actor],
      )
      work.endTurn()
    },
  )

  it.each(['allow-once', 'reject-once'])(
    'lets a relay settle an ordinary command with %s only',
    async (optionId) => {
      const { sessions, getTarget, endTurn } = createHarness()
      await sessions.load()
      const { id } = await sessions.create({
        agentId: 'pi',
        projectPath: projectDir,
        prompt: [{ type: 'text', text: 'run tests' }],
      })
      await vi.waitFor(() => expect(getTarget()).not.toBeNull())
      const command = 'pnpm test --filter login'
      const request = makeToolRequest('login', command, 'execute')
      const facts = await buildApprovalFacts({
        harness: 'pi',
        agentId: 'pi',
        origin: 'user',
        sessionId: id,
        toolCallId: request.toolCallId,
        rawToolName: 'bash',
        effectKind: 'execute',
        cwd: projectDir,
        commands: [command],
      })
      const settled = getTarget()!.requestPermission(
        { ...request, facts },
        new AbortController().signal,
      )
      const permission = await vi.waitFor(async () => {
        const tool = (await sessions.snapshot(id)).entries.find((e) => e.id === 'login')
        if (tool?.kind !== 'tool' || !tool.permission) throw new Error('Waiting for permission')
        return tool.permission
      })
      const relay = { pluginId: 'chat', plugin: 'chat', from: 'channel' }
      for (const forbidden of [
        'allow-always',
        KETTU_ALLOW_PERSIST_OPTION_ID,
        KETTU_ALLOW_FINE_SESSION_OPTION_ID,
        KETTU_ALLOW_SESSION_OPTION_ID,
      ])
        expect(() => sessions.relayPermission(id, permission.requestId, forbidden, relay)).toThrow()
      sessions.relayPermission(id, permission.requestId, optionId, relay)
      await expect(settled).resolves.toEqual({ optionId })
      endTurn()
    },
  )

  it('seals manualOnce redlines against bot/relay actors and batch session-gate loops', async () => {
    const { sessions, audit, getTarget, endTurn } = createHarness()
    await sessions.load()
    const created = await sessions.create({
      agentId: 'pi',
      projectPath: projectDir,
      prompt: [{ type: 'text', text: 'run checks' }],
    })
    await vi.waitFor(() => expect(getTarget()).not.toBeNull())
    const target = getTarget()!

    const normalFacts = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: created.id,
      origin: 'task',
      toolCallId: 'call-normal',
      rawToolName: 'bash',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['npm publish'],
    })
    const redlineFacts = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: created.id,
      origin: 'task',
      toolCallId: 'call-redline',
      rawToolName: 'bash',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['rm -rf /srv/data'],
    })

    const normalPromise = target.requestPermission(
      { ...makeToolRequest('tool-normal', 'npm publish', 'execute'), facts: normalFacts },
      new AbortController().signal,
    )
    const redlinePromise = target.requestPermission(
      { ...makeToolRequest('tool-redline', 'rm -rf /srv/data', 'execute'), facts: redlineFacts },
      new AbortController().signal,
    )

    await vi.waitFor(async () => {
      const snap = await sessions.snapshot(created.id)
      const normalEntry = snap.entries.find((e) => e.id === 'tool-normal')
      const redlineEntry = snap.entries.find((e) => e.id === 'tool-redline')
      expect(normalEntry?.kind === 'tool' && normalEntry.permission).toBeTruthy()
      expect(redlineEntry?.kind === 'tool' && redlineEntry.permission).toBeTruthy()
    })

    const snap = await sessions.snapshot(created.id)
    const normalEntry = snap.entries.find((e) => e.id === 'tool-normal') as ToolEntry
    const redlineEntry = snap.entries.find((e) => e.id === 'tool-redline') as ToolEntry

    // Redline card is sealed with manualOnce and strips persistent allow options
    expect(redlineEntry.permission?.manualOnce).toBe(true)
    expect(redlineEntry.permission?.risk).toBe('destructive')
    expect(
      redlineEntry.permission?.options.some(
        (o) => o.kind === 'allow_always' || o.id === KETTU_ALLOW_SESSION_OPTION_ID,
      ),
    ).toBe(false)

    // Bot actor and plugin relay cannot approve a manualOnce redline card
    const redlineReqId = redlineEntry.permission!.requestId
    await expect(
      sessions.respondFromBot(
        created.id,
        redlineReqId,
        { optionId: 'allow-once' },
        undefined,
        'bot',
      ),
    ).rejects.toThrow()
    expect(() =>
      sessions.relayPermission(created.id, redlineReqId, 'allow-once', {
        pluginId: 'slack',
        plugin: 'slack',
        from: 'channel-1',
      }),
    ).toThrow()

    // Trigger batch session-gate allow on normal card -> normal settles, redline remains pending!
    const normalReqId = normalEntry.permission!.requestId
    const hasSessionOpt = normalEntry.permission!.options.some(
      (o) => o.id === KETTU_ALLOW_SESSION_OPTION_ID,
    )
    await sessions.respond(created.id, normalReqId, {
      optionId: hasSessionOpt ? KETTU_ALLOW_SESSION_OPTION_ID : 'allow-once',
    })
    await expect(normalPromise).resolves.toEqual({ optionId: 'allow-once' })

    const afterBatch = await sessions.snapshot(created.id)
    const stillPendingRedline = afterBatch.entries.find((e) => e.id === 'tool-redline') as ToolEntry
    expect(stillPendingRedline.permission?.manualOnce).toBe(true)

    // User actor can approve the manualOnce card once
    await sessions.respond(created.id, redlineReqId, { optionId: 'allow-once' })
    await expect(redlinePromise).resolves.toEqual({ optionId: 'allow-once' })

    const events = await audit.readRecent(20)
    expect(events.some((e) => e.stage === 'pending_approval' && e.manualOnce)).toBe(true)
    expect(
      events.some((e) => e.stage === 'manual_approved' && e.manualOnce && e.actor === 'user'),
    ).toBe(true)
    endTurn()
  })

  it.each([true, false])(
    'correlates asynchronous shadow scoring with a manual answer (answer first: %s)',
    async (answerFirst) => {
      let finish!: (result: unknown) => void
      const response = new Promise<unknown>((resolve) => {
        finish = resolve
      })
      const coordinator = new DecisionCoordinator(
        () => ({ byId: {}, version: 1 }),
        () => response,
      )
      const { sessions, audit, getTarget, engine, endTurn } = createHarness(coordinator)
      engine.updateSettings({
        ...DEFAULT_APPROVAL_SETTINGS,
        smart: {
          ...DEFAULT_APPROVAL_SETTINGS.smart,
          tier1: {
            ...DEFAULT_APPROVAL_SETTINGS.smart.tier1,
            enabled: true,
            protocol: 'openai_chat',
          },
        },
      })
      await sessions.load()
      const created = await sessions.create({
        agentId: 'pi',
        projectPath: projectDir,
        prompt: [{ type: 'text', text: 'test' }],
      })
      await vi.waitFor(() => expect(getTarget()).not.toBeNull())
      const facts = await buildApprovalFacts({
        harness: 'pi',
        agentId: 'pi',
        origin: 'user',
        sessionId: 'upstream-id',
        toolCallId: 'shadow-call',
        rawToolName: 'bash',
        effectKind: 'execute',
        cwd: projectDir,
        commands: ['npm publish'],
      })
      const answer = getTarget()!.requestPermission(
        { ...makeToolRequest('shadow-tool', 'npm publish', 'execute'), facts },
        new AbortController().signal,
      )
      const entry = async () =>
        (await sessions.snapshot(created.id)).entries.find((e) => e.id === 'shadow-tool') as
          ToolEntry | undefined
      await vi.waitFor(async () => expect((await entry())?.permission?.requestId).toBeTruthy())
      const requestId = (await entry())!.permission!.requestId
      const respond = () => sessions.respond(created.id, requestId, { optionId: 'reject-once' })
      if (answerFirst) await respond()
      finish({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                decision: 'allow',
                confidence: 0.99,
                injection_risk: 0,
                reason: 'test',
              }),
            },
          },
        ],
      })
      if (!answerFirst) {
        await vi.waitFor(async () =>
          expect((await entry())?.permission?.shadowHint?.verdict).toBe('allow'),
        )
        await respond()
      }
      await expect(answer).resolves.toEqual({ optionId: 'reject-once' })
      await vi.waitFor(async () => {
        const events = (await audit.readRecent(20)).filter(
          (e) => e.sessionId === created.id && e.requestId === requestId,
        )
        expect(events.map((e) => e.stage)).toEqual(
          expect.arrayContaining(['shadow_scored', 'manual_denied']),
        )
        expect(new Set(events.map((e) => e.hostId)).size).toBe(1)
      })
      expect((await entry())?.permission).toBeNull()
      endTurn()
    },
  )

  it('auto-denies L3 redlines immediately in headless AutoFix sessions without hanging', async () => {
    const { sessions, audit, getTarget, engine, endTurn, summaries } = createHarness()
    await sessions.load()
    const run = sessions.runAutoFixTurn({
      agentId: 'pi',
      projectPath: projectDir,
      title: 'AutoFix Redline',
      prompt: 'Fix check',
      timeoutMs: 10_000,
    })
    await vi.waitFor(() => expect(getTarget()).not.toBeNull())
    const target = getTarget()!
    const sessionId = summaries.find((s) => s.title === 'AutoFix Redline')?.id
    expect(sessionId).toBeTruthy()

    const redlineFacts = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      sessionId: sessionId!,
      origin: 'task',
      toolCallId: 'call-autofix-redline',
      rawToolName: 'bash',
      effectKind: 'execute',
      cwd: projectDir,
      commands: ['git push --force origin main'],
    })

    const evaluate = vi.spyOn(engine, 'evaluate')
    const answer = await target.requestPermission(
      { ...makeToolRequest('tool-af', 'git push --force', 'execute'), facts: redlineFacts },
      new AbortController().signal,
    )
    expect(evaluate).toHaveBeenCalledTimes(1)
    expect(answer).toEqual({ optionId: 'reject-once' })
    const events = await audit.readRecent(10)
    expect(
      events.some(
        (e) => e.sessionId === sessionId && e.stage === 'auto_denied' && e.redlineCode === 'DESTRUCTIVE_GIT_OR_FORCE_PUSH',
      ),
    ).toBe(true)
    endTurn()
    await expect(run).resolves.toMatchObject({ ok: true })
  })

  it('rechecks a running Routine for each outside read, project read and revoked headless request', async () => {
    let limit: 'full' | 'read' | 'manual' = 'full'
    const { sessions, getTarget, endTurn } = createSessionGate(tmpDir, undefined, {
      routineAuthority: () => limit,
      routineHeadless: true,
    })
    managers.push(sessions)
    await sessions.load()
    const run = await sessions.createRun({
      agentId: 'pi',
      projectPath: projectDir,
      options: {},
      prompt: 'Inspect files',
      routine: {
        routineId: 'r-000000000001',
        runId: 'test-run',
        trigger: 'schedule',
        scheduledFor: null,
      },
      scope: { level: 'commands', web: true },
      mode: null,
      permissionMode: 'full-access',
    })
    const read = async (id: string, target: string) => {
      const request = makeToolRequest(id, 'Read', 'read')
      const patch = request.output!.patches[0]
      if (patch?.op === 'entry.add' && patch.entry.kind === 'tool')
        patch.entry.locations = [{ path: target }]
      const facts = await buildApprovalFacts({
        harness: 'pi',
        agentId: 'pi',
        origin: 'routine',
        sessionId: run.id,
        toolCallId: request.toolCallId,
        rawToolName: 'read',
        effectKind: 'read',
        cwd: projectDir,
        readPaths: [target],
      })
      return getTarget()!.requestPermission({ ...request, facts }, new AbortController().signal)
    }
    const outside = path.join(tmpDir, 'ordinary.txt')
    expect(await read('full', outside)).toEqual({ optionId: 'allow-once' })
    limit = 'read'
    expect(await read('inside', path.join(projectDir, 'ordinary.txt'))).toEqual({
      optionId: 'allow-once',
    })
    expect(await read('outside', outside)).toEqual({ optionId: 'reject-once' })
    limit = 'manual'
    expect(await read('revoked', path.join(projectDir, 'ordinary.txt'))).toEqual({
      optionId: 'reject-once',
    })
    endTurn()
  })

  it('keeps a full Routine subject inside its ancestor Bot project', async () => {
    const { sessions, getTarget, endTurn } = createSessionGate(tmpDir, undefined, {
      routineAuthority: () => 'full',
      routineHeadless: true,
    })
    managers.push(sessions)
    await sessions.load()
    const run = await sessions.createRun({
      agentId: 'pi',
      projectPath: projectDir,
      options: {},
      prompt: 'Inspect project',
      routine: {
        routineId: 'r-000000000001',
        runId: 'project-bound',
        trigger: 'schedule',
        scheduledFor: null,
        projectGrantFull: true,
      },
      scope: { level: 'commands', web: false },
      mode: null,
    })
    const request = makeToolRequest('outside-project', 'Read', 'read')
    const outside = path.join(tmpDir, 'outside.txt')
    const patch = request.output.patches[0]
    if (patch?.op === 'entry.add' && patch.entry.kind === 'tool')
      patch.entry.locations = [{ path: outside }]
    const facts = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      origin: 'routine',
      sessionId: run.id,
      toolCallId: request.toolCallId,
      rawToolName: 'read',
      effectKind: 'read',
      cwd: projectDir,
      readPaths: [outside],
    })
    expect(
      await getTarget()!.requestPermission({ ...request, facts }, new AbortController().signal),
    ).toEqual({ optionId: 'reject-once' })
    endTurn()
  })

  it('requires a user when a Routine grant cannot be rechecked on a desktop host', async () => {
    const { sessions, getTarget, endTurn } = createSessionGate(tmpDir, undefined, {
      routineAuthority: () => 'manual',
    })
    managers.push(sessions)
    await sessions.load()
    const run = await sessions.createRun({
      agentId: 'pi',
      projectPath: projectDir,
      options: {},
      prompt: 'Read project',
      routine: {
        routineId: 'r-000000000001',
        runId: 'missing-grant',
        trigger: 'manual',
        scheduledFor: null,
      },
      scope: { level: 'read', web: false },
      mode: null,
    })
    const request = makeToolRequest('missing-grant', 'Read file', 'read')
    const facts = await buildApprovalFacts({
      harness: 'pi',
      agentId: 'pi',
      origin: 'routine',
      sessionId: run.id,
      toolCallId: request.toolCallId,
      rawToolName: 'read',
      effectKind: 'read',
      cwd: projectDir,
      readPaths: [path.join(projectDir, 'notes.txt')],
    })
    const answer = getTarget()!.requestPermission(
      { ...request, facts },
      new AbortController().signal,
    )
    const card = await vi.waitFor(async () => {
      const entry = (await sessions.snapshot(run.id)).entries.find((e) => e.id === 'missing-grant')
      if (entry?.kind !== 'tool' || !entry.permission)
        throw new Error('Waiting for manual confirmation')
      return entry.permission
    })
    await sessions.respond(run.id, card.requestId, { optionId: 'reject-once' })
    expect(await answer).toEqual({ optionId: 'reject-once' })
    endTurn()
  })

  it('hard-denies a redline in an explicit full-access Routine at the session gate', async () => {
    const { sessions, getTarget, engine, audit, endTurn } = createHarness()
    await sessions.load()
    const run = await sessions.createRun({
      agentId: 'pi', projectPath: projectDir, options: {}, prompt: 'Check repository',
      routine: { routineId: 'r-000000000001', runId: 'test-run', trigger: 'schedule', scheduledFor: null },
      scope: { level: 'commands', web: true }, mode: null, permissionMode: 'full-access',
    })
    const request = makeToolRequest('routine-command', 'bash', 'execute')
    const facts = await buildApprovalFacts({
      harness: 'pi', agentId: 'pi', origin: 'routine', sessionId: run.id,
      toolCallId: request.toolCallId, rawToolName: 'bash', effectKind: 'execute',
      cwd: projectDir, commands: ['git push --force origin main'],
    })
    const evaluate = vi.spyOn(engine, 'evaluate')
    await expect(getTarget()!.requestPermission({ ...request, facts }, new AbortController().signal))
      .resolves.toEqual({ optionId: 'reject-once' })
    expect(evaluate).toHaveBeenCalledTimes(1)
    expect(await audit.readRecent(10)).toContainEqual(expect.objectContaining({
      sessionId: run.id, stage: 'auto_denied', ruleId: 'routine:full_access_redline',
      redlineCode: 'DESTRUCTIVE_GIT_OR_FORCE_PUSH',
    }))
    endTurn()
  })

  it('preserves backward-compatible isThreadEntry validation for manualOnce and policy permissionResult', () => {
    const toolEntry: ToolEntry = {
      kind: 'tool',
      id: 't:1',
      title: 'Bash',
      toolKind: 'execute',
      status: 'pending',
      content: [],
      locations: [],
      permission: {
        requestId: 'r1',
        options: [{ id: 'allow-once', name: 'Allow', kind: 'allow_once' }],
        risk: 'destructive',
        reason: '【红线拦截 · 仅限单次确认】检测到高危删除',
        manualOnce: true,
        ruleId: 'redline:RECURSIVE_OR_MASS_DELETE',
        policyVersion: 2,
      },
      permissionResult: {
        optionId: 'allow-once',
        kind: 'allow_once',
        by: 'policy',
        policyNote: '信任 MCP',
        ruleId: 'l1:trusted_mcp:agy-fast',
      },
    }
    const botReqEntry: BotWorkRequestEntry = {
      kind: 'bot_work_request',
      id: 'bw:1',
      workSessionId: 'ws-1',
      workSessionTitle: 'Work',
      workAgentId: 'pi',
      workHostId: null,
      workHostName: 'Local',
      toolTitle: 'Bash',
      toolKind: 'execute',
      locations: [],
      reason: 'risky',
      after: null,
      permission: toolEntry.permission,
      permissionResult: null,
    }
    expect(isThreadEntry(toolEntry)).toBe(true)
    expect(isThreadEntry(botReqEntry)).toBe(true)
  })
})
