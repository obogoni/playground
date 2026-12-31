import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SEEDED_AGENTS } from '../shared/agents'
import type { PersistedSession } from '../shared/config'
import type { SessionTask } from '../shared/tasks'
import { deepestContaining } from '../shared/worktree-match'
import type { ActivityChange } from './activity-notification'
import { ConfigStore } from './config-store'
import { installDiagnostics, NOOP_DIAGNOSTICS } from './diagnostics'
import { KnownWorktrees, type FreshWorktree } from './known-worktrees'
import type { PtyHandle, PtyPort } from './pty-port'
import type { HostShell, SpawnPlan } from './spawn-plan'
import type { TerminalRecord } from './terminal-record'
import { ACTIVITY_TOKEN_ENV, TASK_URL_ENV } from './claude-hook-settings'
import {
  SessionManager,
  SESSION_EXIT_WAIT_MS,
  type ActivityHooks,
  type EmitFn,
  type SessionManagerDeps,
  type SessionNames
} from './session-manager'

/** What these need exists only on Windows: its shells, junctions, file locks or paths. */
const WINDOWS = process.platform === 'win32'

interface FakeHandle extends PtyHandle {
  plan: SpawnPlan
  killed: boolean
  writes: string[]
  resizes: Array<[number, number]>
  emitData(data: string): void
  emitExit(exitCode: number, hostExited?: true): void
}

function makeFakeHandle(plan: SpawnPlan): FakeHandle {
  let dataCb: ((d: string) => void) | undefined
  let exitCb: ((e: { exitCode: number; hostExited?: true }) => void) | undefined
  const h: FakeHandle = {
    plan,
    killed: false,
    writes: [],
    resizes: [],
    onData: (cb) => {
      dataCb = cb
    },
    onExit: (cb) => {
      exitCb = cb
    },
    write: (d) => {
      h.writes.push(d)
    },
    resize: (c, r) => {
      h.resizes.push([c, r])
    },
    kill: () => {
      h.killed = true
    },
    emitData: (d) => dataCb?.(d),
    emitExit: (code, hostExited) =>
      exitCb?.(hostExited ? { exitCode: code, hostExited } : { exitCode: code })
  }
  return h
}

function fakePort(): PtyPort & { handles: FakeHandle[]; envs: (NodeJS.ProcessEnv | undefined)[] } {
  const handles: FakeHandle[] = []
  const envs: (NodeJS.ProcessEnv | undefined)[] = []
  return {
    handles,
    envs,
    spawn(plan: SpawnPlan, env?: NodeJS.ProcessEnv): Promise<PtyHandle> {
      const h = makeFakeHandle(plan)
      handles.push(h)
      envs.push(env)
      return Promise.resolve(h)
    }
  }
}

interface FakeHooks extends ActivityHooks {
  registered: { token: string; sessionId: string }[]
  revoked: string[]
}

const TASK_URL = 'http://127.0.0.1:4000/task'

function fakeHooks(settingsPath: string | null = 'C:\\app\\hooks.json'): FakeHooks {
  const hooks: FakeHooks = {
    settingsPath,
    mcpConfigPath: settingsPath === null ? null : 'C:\\app\\mcp.json',
    // The server publishes both at the same instant, so one never exists without the other.
    taskUrl: settingsPath === null ? null : TASK_URL,
    port: settingsPath === null ? null : 4000,
    registered: [],
    revoked: [],
    register: (token, sessionId) => {
      hooks.registered.push({ token, sessionId })
    },
    revoke: (token) => {
      hooks.revoked.push(token)
    }
  }
  return hooks
}

interface FakeNames extends SessionNames {
  watched: { id: string; claudeSessionId: string }[]
  nudged: string[]
  unwatched: string[]
}

function fakeNames(): FakeNames {
  const names: FakeNames = {
    watched: [],
    nudged: [],
    unwatched: [],
    watch: (id, claudeSessionId) => {
      names.watched.push({ id, claudeSessionId })
    },
    nudge: (id) => {
      names.nudged.push(id)
    },
    unwatch: (id) => {
      names.unwatched.push(id)
    }
  }
  return names
}

interface EmittedEvent {
  channel: string
  payload: unknown
}

function recordingEmit(): EmitFnRecorder {
  const events: EmittedEvent[] = []
  const fn = ((channel: string, payload: unknown) => {
    events.push({ channel, payload })
  }) as EmitFnRecorder
  fn.events = events
  return fn
}
type EmitFnRecorder = ((channel: string, payload: unknown) => void) & { events: EmittedEvent[] }

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

// Only the stop-wait tests below install fake timers; restoring here keeps every
// other test on the real clock.
afterEach(() => {
  vi.useRealTimers()
})

function makeManager(
  opts: {
    fsExists?: (p: string) => boolean
    seed?: PersistedSession[]
    hooks?: FakeHooks
    onActivityChange?: (change: ActivityChange) => void
    /** `null` builds a manager without the names dep (pre-feature wiring). */
    names?: FakeNames | null
    /** The host shell; defaults to the one the other tests use. */
    shell?: () => HostShell
  } = {}
): {
  manager: SessionManager
  config: ConfigStore
  port: PtyPort & { handles: FakeHandle[]; envs: (NodeJS.ProcessEnv | undefined)[] }
  emit: EmitFnRecorder
  hooks: FakeHooks
  names: FakeNames
} {
  const dir = mkdtempSync(join(tmpdir(), 'sm-'))
  dirs.push(dir)
  const config = new ConfigStore(dir)
  if (opts.seed) config.patch({ sessions: opts.seed })
  const port = fakePort()
  const emit = recordingEmit()
  const hooks = opts.hooks ?? fakeHooks()
  const names = opts.names ?? fakeNames()
  const manager = new SessionManager({
    port,
    config,
    // the recorder is intentionally loosely typed; cast to the manager's EmitFn
    emit: emit as unknown as EmitFn,
    fsExists: opts.fsExists ?? (() => true),
    hooks,
    onActivityChange: opts.onActivityChange,
    ...(opts.names === null ? {} : { names }),
    ...(opts.shell ? { shell: opts.shell } : {})
  })
  return { manager, config, port, emit, hooks, names }
}

const CWD = 'C:\\work\\repo-feature'

describe('SessionManager', () => {
  it('spawn resolves the agent, persists, and returns a running view', async () => {
    const { manager, config } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    expect(view.agent).toBe('Claude')
    expect(view.cwd).toBe(CWD)
    expect(view.status).toBe('running')
    expect(view.title).toContain('Claude')
    expect(config.get().sessions).toHaveLength(1)
    expect(config.get().sessions[0].id).toBe(view.id)
  })

  it('rejects an unknown agent', async () => {
    const { manager } = makeManager()
    await expect(manager.spawn('Nope', CWD)).rejects.toThrow(/Unknown agent/)
  })

  it('spawns two independent sessions with distinct ids', async () => {
    const { manager, port } = makeManager()
    const a = await manager.spawn('Claude', CWD)
    const b = await manager.spawn('Codex', 'C:\\work\\other')
    expect(a.id).not.toBe(b.id)
    expect(port.handles).toHaveLength(2)
    expect(
      manager
        .list()
        .map((s) => s.id)
        .sort()
    ).toEqual([a.id, b.id].sort())
  })

  it('stop kills the PTY, drops it to stopped, and persists', async () => {
    const { manager, config, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.stop(view.id)
    expect(port.handles[0].killed).toBe(true)
    expect(manager.list()[0].status).toBe('stopped')
    expect(config.get().sessions[0].status).toBe('stopped')
  })

  it('emits session:exit on the real onExit even after an explicit stop()', async () => {
    const { manager, port, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.stop(view.id) // drops the Map entry synchronously; exit code unknown yet
    expect(emit.events.some((e) => e.channel === 'session:exit')).toBe(false)
    port.handles[0].emitExit(0) // node-pty fires onExit asynchronously after kill()
    const exits = emit.events.filter((e) => e.channel === 'session:exit')
    expect(exits.at(-1)).toEqual({ channel: 'session:exit', payload: { id: view.id, exitCode: 0 } })
  })

  it('killAll persists every session as stopped (status survives restart)', async () => {
    const { manager, config } = makeManager()
    await manager.spawn('Claude', CWD)
    await manager.spawn('Codex', 'C:\\work\\other')
    manager.killAll()
    expect(config.get().sessions.every((s) => s.status === 'stopped')).toBe(true)
  })

  it('onExit transitions to stopped and emits session:status + session:exit', async () => {
    const { manager, port, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    port.handles[0].emitExit(0)
    expect(manager.list()[0].status).toBe('stopped')
    const statuses = emit.events.filter((e) => e.channel === 'session:status')
    expect(statuses.at(-1)).toEqual({
      channel: 'session:status',
      payload: { id: view.id, status: 'stopped', pathMissing: false }
    })
    expect(emit.events.some((e) => e.channel === 'session:exit')).toBe(true)
  })

  it('respawn reuses the same id, agent, and cwd', async () => {
    const { manager, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.stop(view.id)
    const again = await manager.respawn(view.id)
    expect(again.id).toBe(view.id)
    expect(again.agent).toBe('Claude')
    expect(again.cwd).toBe(CWD)
    expect(again.status).toBe('running')
    expect(port.handles).toHaveLength(2) // a fresh PTY
  })

  it('remove is rejected while running and allowed once stopped', async () => {
    const { manager, config } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    expect(() => manager.remove(view.id)).toThrow(/running/)
    manager.stop(view.id)
    manager.remove(view.id)
    expect(config.get().sessions).toHaveLength(0)
  })

  it('restore normalizes a persisted running status to stopped', () => {
    const seed: PersistedSession[] = [
      { id: 's1', agent: 'Claude', cwd: CWD, title: 'Claude · repo', status: 'running' }
    ]
    const { manager, config } = makeManager({ seed })
    expect(manager.list()[0].status).toBe('stopped')
    expect(config.get().sessions[0].status).toBe('stopped')
  })

  it('list flags pathMissing when the cwd no longer exists', async () => {
    const { manager } = makeManager({ fsExists: () => false })
    await manager.spawn('Claude', CWD)
    expect(manager.list()[0].pathMissing).toBe(true)
  })

  it('attach replays the buffered snapshot then streams live deltas', async () => {
    const { manager, port, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    port.handles[0].emitData('past output\n') // buffered while detached (no active id)
    expect(emit.events.some((e) => e.channel === 'session:data')).toBe(false)
    manager.attach(view.id)
    const first = emit.events.find((e) => e.channel === 'session:data')
    expect(first?.payload).toEqual({ id: view.id, data: 'past output\n' })
    port.handles[0].emitData('live') // now active → streams live
    const live = emit.events.filter((e) => e.channel === 'session:data')
    expect(live.at(-1)?.payload).toEqual({ id: view.id, data: 'live' })
  })

  it('detach stops live streaming but the PTY keeps buffering', async () => {
    const { manager, port, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.attach(view.id)
    manager.detach(view.id)
    const before = emit.events.filter((e) => e.channel === 'session:data').length
    port.handles[0].emitData('while detached')
    const after = emit.events.filter((e) => e.channel === 'session:data').length
    expect(after).toBe(before) // no new data emitted
  })

  it('routes input and resize to the addressed session only', async () => {
    const { manager, port } = makeManager()
    const a = await manager.spawn('Claude', CWD)
    const b = await manager.spawn('Codex', 'C:\\work\\other')
    manager.input(a.id, 'ls\r')
    manager.resize(b.id, 120, 40)
    expect(port.handles[0].writes).toEqual(['ls\r'])
    expect(port.handles[1].resizes).toEqual([[120, 40]])
    expect(port.handles[0].resizes).toEqual([])
  })

  it('drops a resize with a zero or negative dimension before it reaches the PTY', async () => {
    const { manager, port } = makeManager()
    const a = await manager.spawn('Claude', CWD)
    manager.resize(a.id, 0, 30)
    manager.resize(a.id, 100, -1)
    manager.resize(a.id, 100, 30)
    expect(port.handles[0].resizes).toEqual([[100, 30]])
  })

  it('killAll kills every running PTY and empties the running set', async () => {
    const { manager, port } = makeManager()
    await manager.spawn('Claude', CWD)
    await manager.spawn('Codex', 'C:\\work\\other')
    manager.killAll()
    expect(port.handles.every((h) => h.killed)).toBe(true)
    // every session is now stopped (no live PTY)
    expect(manager.list().every((s) => s.status === 'stopped')).toBe(true)
  })

  // --- AM3: registry from config, default shell, ad-hoc, rename, duplicate, preview ---

  it('resolves agents from config.agents, not an injected constant', async () => {
    const { manager, config } = makeManager()
    config.patch({ agents: [...SEEDED_AGENTS, { name: 'Custom', command: 'mytool', args: [] }] })
    const view = await manager.spawn('Custom', CWD)
    expect(view.agent).toBe('Custom')
  })

  it('throws once an agent is removed from config.agents', async () => {
    const { manager, config } = makeManager()
    config.patch({ agents: SEEDED_AGENTS.filter((a) => a.name !== 'Codex') })
    await expect(manager.spawn('Codex', CWD)).rejects.toThrow(/Unknown agent/)
  })

  it('builds the spawn plan with config.ui.defaultShell', async () => {
    const { manager, config, port } = makeManager()
    config.patch({ ui: { defaultShell: 'cmd' } })
    await manager.spawn('Claude', CWD)
    expect(port.handles[0].plan.file).toBe('cmd.exe')
  })

  it('ad-hoc spawn persists the command and runs it verbatim', async () => {
    const { manager, config, port } = makeManager()
    const view = await manager.spawn('Ad-hoc', CWD, 'npm run dev')
    expect(view.agent).toBe('Ad-hoc')
    expect(view.command).toBe('npm run dev')
    expect(config.get().sessions[0].command).toBe('npm run dev')
    expect(port.handles[0].plan.autoCommand).toBe('npm run dev')
  })

  it('ad-hoc respawn re-runs the stored command', async () => {
    const { manager, port } = makeManager()
    const view = await manager.spawn('Ad-hoc', CWD, 'npm run dev')
    manager.stop(view.id)
    await manager.respawn(view.id)
    expect(port.handles[1].plan.autoCommand).toBe('npm run dev')
  })

  it('rename trims the new title and persists it', async () => {
    const { manager, config } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    const renamed = manager.rename(view.id, '  My session  ')
    expect(renamed.title).toBe('My session')
    expect(config.get().sessions[0].title).toBe('My session')
  })

  it('rename with empty/whitespace input is a no-op (keeps prior title)', async () => {
    const { manager } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    const before = view.title
    const renamed = manager.rename(view.id, '   ')
    expect(renamed.title).toBe(before)
  })

  it('duplicate clones agent + cwd into a new independent running session', async () => {
    const { manager, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    const clone = await manager.duplicate(view.id)
    expect(clone.id).not.toBe(view.id)
    expect(clone.agent).toBe('Claude')
    expect(clone.cwd).toBe(CWD)
    expect(clone.status).toBe('running')
    expect(port.handles).toHaveLength(2)
    expect(manager.list()).toHaveLength(2)
  })

  it('exposes lastOutput (tail) once a session is stopped', async () => {
    const { manager, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    port.handles[0].emitData('alpha\nbravo')
    manager.stop(view.id)
    expect(manager.list()[0].lastOutput).toBe('alpha\nbravo')
  })

  it('clears lastOutput on respawn and has none after restore', async () => {
    const { manager, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    port.handles[0].emitData('alpha\nbravo')
    manager.stop(view.id)
    await manager.respawn(view.id)
    expect(manager.list()[0].lastOutput).toBeUndefined()

    // A session restored from disk (new manager, no retained buffer) has no preview.
    const seed: PersistedSession[] = [
      { id: 's9', agent: 'Claude', cwd: CWD, title: 'Claude · repo', status: 'stopped' }
    ]
    const restored = makeManager({ seed })
    expect(restored.manager.list()[0].lastOutput).toBeUndefined()
  })

  // --- WRFT-05: stop resolves on the PTY's real exit ---

  it('stop finalizes at once but resolves only after the PTY has really exited', async () => {
    vi.useFakeTimers()
    const { manager, config, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    let settled = false
    const stopped = manager.stop(view.id).then(() => {
      settled = true
    })

    // The status flip stays synchronous — every existing caller keeps working.
    expect(port.handles[0].killed).toBe(true)
    expect(manager.list()[0].status).toBe('stopped')
    expect(config.get().sessions[0].status).toBe('stopped')

    await vi.advanceTimersByTimeAsync(2999)
    expect(settled).toBe(false) // the kill alone is not "really gone"

    port.handles[0].emitExit(0)
    await stopped
    expect(settled).toBe(true)
  })

  it('stop resolves anyway once the 3000 ms wait elapses for a PTY that never exits', async () => {
    vi.useFakeTimers()
    expect(SESSION_EXIT_WAIT_MS).toBe(3000) // pin the literal, not the constant
    const { manager, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    let settled = false
    const stopped = manager.stop(view.id).then(() => {
      settled = true
    })

    await vi.advanceTimersByTimeAsync(2999)
    expect(settled).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await stopped
    expect(settled).toBe(true)
    expect(port.handles[0].killed).toBe(true) // proceeded without an exit event
  })

  it('killAll stays synchronous so quit never stalls on a PTY that never exits', async () => {
    vi.useFakeTimers()
    const { manager, config, port } = makeManager()
    await manager.spawn('Claude', CWD)
    await manager.spawn('Codex', 'C:\\work\\other')

    // void, not a promise: awaiting it would add up to 3 s per session to quit.
    expect(manager.killAll()).toBeUndefined()

    expect(port.handles.every((h) => h.killed)).toBe(true)
    expect(manager.list().every((s) => s.status === 'stopped')).toBe(true)
    expect(config.get().sessions.every((s) => s.status === 'stopped')).toBe(true)

    // Drain the two pending waits so nothing outlives the test.
    await vi.advanceTimersByTimeAsync(SESSION_EXIT_WAIT_MS)
  })
})

describe('SessionManager rejected spawn (PTYH-14)', () => {
  const HOST_ERROR = 'Cannot create process, error code: 267'
  const rejectSpawns = (port: ReturnType<typeof fakePort>): void => {
    port.spawn = () => Promise.reject(new Error(HOST_ERROR))
  }

  it('a rejected spawn rejects with the host error and persists nothing', async () => {
    const { manager, config, port } = makeManager()
    rejectSpawns(port)

    await expect(manager.spawn('Claude', CWD)).rejects.toThrow(HOST_ERROR)

    expect(config.get().sessions).toEqual([])
    expect(manager.list()).toEqual([])
  })

  it('a rejected duplicate persists no copy', async () => {
    const { manager, config, port } = makeManager()
    const src = await manager.spawn('Claude', CWD)
    rejectSpawns(port)

    await expect(manager.duplicate(src.id)).rejects.toThrow(HOST_ERROR)

    expect(config.get().sessions.map((s) => s.id)).toEqual([src.id])
  })

  it('a rejected respawn leaves the session stopped', async () => {
    const { manager, config, port, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    port.handles[0].emitExit(0)
    rejectSpawns(port)
    emit.events.length = 0

    await expect(manager.respawn(view.id)).rejects.toThrow(HOST_ERROR)

    expect(manager.list()[0].status).toBe('stopped')
    expect(config.get().sessions[0].status).toBe('stopped')
    expect(emit.events.filter((e) => e.channel === 'session:status')).toEqual([])
  })
})

describe('SessionManager async spawn window', () => {
  /** Holds each spawn open until the test resolves it, like a host still creating the ConPTY. */
  function deferSpawns(port: ReturnType<typeof fakePort>): {
    calls: number
    resolveNext(): FakeHandle
  } {
    const waiting: Array<{ plan: SpawnPlan; resolve: (h: PtyHandle) => void }> = []
    const state = {
      calls: 0,
      resolveNext: (): FakeHandle => {
        const next = waiting.shift()!
        const h = makeFakeHandle(next.plan)
        port.handles.push(h)
        next.resolve(h)
        return h
      }
    }
    port.spawn = (plan) => {
      state.calls++
      return new Promise<PtyHandle>((resolve) => waiting.push({ plan, resolve }))
    }
    return state
  }

  it('revokes the registered activity token when the spawn rejects (PTYH-16)', async () => {
    const { manager, port, hooks } = makeManager()
    port.spawn = () => Promise.reject(new Error('Cannot create process, error code: 267'))

    await expect(manager.spawn('Claude', CWD)).rejects.toThrow('Cannot create process')

    expect(hooks.registered).toHaveLength(1)
    expect(hooks.revoked).toEqual([hooks.registered[0].token])
  })

  it('forwards input to a running session while another spawn is pending (PTYH-03)', async () => {
    const { manager, port } = makeManager()
    const running = await manager.spawn('Claude', CWD)
    const deferred = deferSpawns(port)

    const pending = manager.spawn('Claude', CWD)
    manager.input(running.id, 'typed while starting')

    expect(port.handles[0].writes).toEqual(['typed while starting'])
    expect(deferred.calls).toBe(1)
    deferred.resolveNext()
    await pending
  })

  it('streams the attached session on session:data while another spawn is pending (PTYH-04)', async () => {
    const { manager, port, emit } = makeManager()
    const running = await manager.spawn('Claude', CWD)
    manager.attach(running.id)
    const deferred = deferSpawns(port)

    const pending = manager.spawn('Claude', CWD)
    port.handles[0].emitData('output while starting')

    const data = emit.events.filter((e) => e.channel === 'session:data')
    expect(data.at(-1)?.payload).toEqual({ id: running.id, data: 'output while starting' })
    deferred.resolveNext()
    await pending
  })

  // herdr-core starts the agent before the app has its terminal, so on a slow
  // machine the first hooks come before `spawn` does.
  it('keeps the hooks of an agent that is ahead of its own spawn (HCS-10)', async () => {
    const { manager, port, hooks, emit } = makeManager()
    const deferred = deferSpawns(port)
    const pending = manager.spawn('Claude', CWD, undefined, undefined, 'do it')
    const { sessionId } = hooks.registered[0]
    const said = { session_id: 'c1', transcript_path: '/t' }
    manager.handleHookEvent(sessionId, { hook_event_name: 'SessionStart', ...said })
    manager.handleHookEvent(sessionId, { hook_event_name: 'UserPromptSubmit', ...said })
    const records: TerminalRecord[] = []
    deferred.resolveNext().setRecord = (record) => records.push(record)
    const view = await pending

    expect(records.at(-1)).toMatchObject({ claudeSessionId: 'c1', transcriptPath: '/t' })
    expect(view).toMatchObject({ activity: { state: 'working' }, forkable: true })
    expect(emit.events.map((e) => e.channel)).toContain('session:activity')
  })

  it('drops the hooks of a spawn that failed', async () => {
    const { manager, port, hooks } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    port.handles[0].emitExit(0)
    const spawn = port.spawn
    port.spawn = () => Promise.reject(new Error('no'))
    const failed = manager.respawn(view.id)
    manager.handleHookEvent(hooks.registered[1].sessionId, { hook_event_name: 'UserPromptSubmit' })
    await expect(failed).rejects.toThrow('no')
    port.spawn = spawn

    expect(await manager.respawn(view.id)).not.toHaveProperty('activity')
  })

  it('a second respawn while the first is still starting creates no second PTY (PTYH-28)', async () => {
    const { manager, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    port.handles[0].emitExit(0)
    const deferred = deferSpawns(port)

    const first = manager.respawn(view.id)
    const second = manager.respawn(view.id)
    deferred.resolveNext()
    await Promise.all([first, second])

    expect(deferred.calls).toBe(1)
    expect(port.handles).toHaveLength(2) // the original run + exactly one respawn
    expect(manager.list()[0].status).toBe('running')
  })

  it('kills a PTY whose spawn resolves after killAll and adds no running session (PTYH-19)', async () => {
    const { manager, config, port } = makeManager()
    const deferred = deferSpawns(port)

    const pending = manager.spawn('Claude', CWD)
    manager.killAll()
    const late = deferred.resolveNext()

    await expect(pending).rejects.toThrow()
    expect(late.killed).toBe(true)
    expect(manager.list()).toEqual([])
    expect(config.get().sessions).toEqual([])
  })

  it('a respawn that resolves after killAll is killed and the session stays stopped (PTYH-19)', async () => {
    const { manager, config, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    port.handles[0].emitExit(0)
    const deferred = deferSpawns(port)

    const pending = manager.respawn(view.id)
    manager.killAll()
    const late = deferred.resolveNext()

    await expect(pending).rejects.toThrow()
    expect(late.killed).toBe(true)
    expect(manager.list()[0].status).toBe('stopped')
    expect(config.get().sessions[0].status).toBe('stopped')
  })
})

describe('SessionManager PTY host exit (PTYH-22, PTYH-23)', () => {
  const exits = (emit: EmitFnRecorder): unknown[] =>
    emit.events.filter((e) => e.channel === 'session:exit').map((e) => e.payload)

  it('a host exit stops the session and flags session:exit with hostExited', async () => {
    const { manager, config, port, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    port.handles[0].emitExit(-1, true)

    expect(manager.list()[0].status).toBe('stopped')
    expect(config.get().sessions[0].status).toBe('stopped')
    expect(exits(emit)).toEqual([{ id: view.id, exitCode: -1, hostExited: true }])
  })

  it('a normal exit emits session:exit without hostExited', async () => {
    const { manager, port, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    port.handles[0].emitExit(0)

    expect(exits(emit)).toEqual([{ id: view.id, exitCode: 0 }])
    expect(exits(emit)[0]).not.toHaveProperty('hostExited')
  })
})

describe('SessionManager lifecycle observer', () => {
  function withObserver<P extends PtyPort>(
    port: P
  ): {
    manager: SessionManager
    calls: string[]
    port: P
  } {
    const dir = mkdtempSync(join(tmpdir(), 'sm-life-'))
    dirs.push(dir)
    const calls: string[] = []
    const manager = new SessionManager({
      port,
      config: new ConfigStore(dir),
      emit: recordingEmit() as unknown as EmitFn,
      fsExists: () => true,
      lifecycle: {
        started: (meta) => calls.push(`started:${meta.id}:${meta.agent}:${meta.cwd}`),
        ended: (id) => calls.push(`ended:${id}`),
        taskChanged: (id, task) => calls.push(`taskChanged:${id}:${task?.id ?? null}`),
        followedChanged: (id, path) => calls.push(`followedChanged:${id}:${path}`)
      }
    })
    return { manager, calls, port }
  }

  it('calls started once on spawn with the session meta (TIME-01)', async () => {
    const { manager, calls } = withObserver(fakePort())
    const view = await manager.spawn('Claude', CWD)
    expect(calls).toEqual([`started:${view.id}:Claude:${CWD}`])
  })

  it('calls started once on duplicate, for the new session (TIME-01)', async () => {
    const { manager, calls } = withObserver(fakePort())
    const src = await manager.spawn('Claude', CWD)
    calls.length = 0
    const copy = await manager.duplicate(src.id)
    expect(calls).toEqual([`started:${copy.id}:Claude:${CWD}`])
  })

  it('calls started once on respawn (TIME-01)', async () => {
    const { manager, calls, port } = withObserver(fakePort())
    const view = await manager.spawn('Claude', CWD)
    const stopping = manager.stop(view.id)
    port.handles[0].emitExit(0)
    await stopping
    calls.length = 0
    await manager.respawn(view.id)
    expect(calls).toEqual([`started:${view.id}:Claude:${CWD}`])
  })

  it('calls ended once on stop, and not again when the PTY really exits (TIME-02)', async () => {
    const { manager, calls, port } = withObserver(fakePort())
    const view = await manager.spawn('Claude', CWD)
    const stopping = manager.stop(view.id)
    port.handles[0].emitExit(0)
    await stopping
    expect(calls.slice(1)).toEqual([`ended:${view.id}`])
  })

  it('calls ended once when the PTY exits on its own (TIME-02)', async () => {
    const { manager, calls, port } = withObserver(fakePort())
    const view = await manager.spawn('Claude', CWD)
    port.handles[0].emitExit(1)
    expect(calls.slice(1)).toEqual([`ended:${view.id}`])
  })

  it('calls nothing when the spawn throws', async () => {
    const failing: PtyPort = {
      spawn: () => Promise.reject(new Error('shell not found'))
    }
    const { manager, calls } = withObserver(failing)
    await expect(manager.spawn('Claude', CWD)).rejects.toThrow(/shell not found/)
    expect(calls).toEqual([])
  })
})

describe('SessionManager task link', () => {
  const LINK: SessionTask = { id: 12345, title: 'Fix login redirect' }

  /** A manager over `dir` (a fresh temp dir when absent) recording every lifecycle call. */
  function linked(dir?: string): {
    manager: SessionManager
    config: ConfigStore
    port: ReturnType<typeof fakePort>
    started: PersistedSession[]
    changed: Array<[string, SessionTask | null]>
    emit: EmitFnRecorder
    dir: string
  } {
    const root = dir ?? mkdtempSync(join(tmpdir(), 'sm-task-'))
    if (!dir) dirs.push(root)
    const config = new ConfigStore(root)
    const port = fakePort()
    const started: PersistedSession[] = []
    const changed: Array<[string, SessionTask | null]> = []
    const emit = recordingEmit()
    const manager = new SessionManager({
      port,
      config,
      emit: emit as unknown as EmitFn,
      fsExists: () => true,
      lifecycle: {
        started: (meta) => started.push(meta),
        ended: () => {},
        taskChanged: (id, task) => changed.push([id, task]),
        followedChanged: () => {}
      }
    })
    return { manager, config, port, started, changed, emit, dir: root }
  }

  const persisted = (config: ConfigStore, id: string): PersistedSession | undefined =>
    config.get().sessions.find((s) => s.id === id)

  it('spawn with a task persists it and hands it to the tracker (HTSK-09, HTSK-17)', async () => {
    const { manager, config, started } = linked()

    const view = await manager.spawn('Claude', CWD, undefined, LINK)

    expect(persisted(config, view.id)?.task).toEqual(LINK)
    expect(view.task).toEqual(LINK)
    expect(started.map((m) => m.task)).toEqual([LINK])
  })

  it('an ad-hoc spawn with a task persists it and hands it to the tracker (HTSK-09, HTSK-17)', async () => {
    const { manager, config, started } = linked()

    const view = await manager.spawn('Ad-hoc', CWD, 'pwsh -NoLogo -NoProfile', LINK)

    expect(persisted(config, view.id)?.task).toEqual(LINK)
    expect(started.map((m) => m.task)).toEqual([LINK])
  })

  it('setTask persists the link, returns it on the view and tells the tracker (HTSK-12)', async () => {
    const { manager, config, changed } = linked()
    const view = await manager.spawn('Claude', CWD)

    const updated = manager.setTask(view.id, LINK)

    expect(persisted(config, view.id)?.task).toEqual(LINK)
    expect(updated.task).toEqual(LINK)
    expect(updated.status).toBe('running')
    expect(changed).toEqual([[view.id, LINK]])
  })

  it('setTask(id, null) removes the task key and tells the tracker (HTSK-13)', async () => {
    const { manager, config, changed } = linked()
    const view = await manager.spawn('Claude', CWD, undefined, LINK)

    const updated = manager.setTask(view.id, null)

    expect(persisted(config, view.id)).not.toHaveProperty('task')
    expect(updated).not.toHaveProperty('task')
    expect(changed).toEqual([[view.id, null]])
  })

  it('setTask on a stopped session persists the link and starts nothing (HTSK-16)', async () => {
    const { manager, config, port, started } = linked()
    const view = await manager.spawn('Claude', CWD)
    const stopping = manager.stop(view.id)
    port.handles[0].emitExit(0)
    await stopping
    started.length = 0

    const updated = manager.setTask(view.id, LINK)

    expect(persisted(config, view.id)?.task).toEqual(LINK)
    expect(updated.status).toBe('stopped')
    expect(port.handles).toHaveLength(1)
    expect(started).toEqual([])
  })

  it('setTask announces the new link so the renderer shows it unasked (ATSK-06)', async () => {
    const { manager, emit } = linked()
    const view = await manager.spawn('Claude', CWD)

    manager.setTask(view.id, LINK)

    expect(emit.events.filter((e) => e.channel === 'session:task').map((e) => e.payload)).toEqual([
      { id: view.id, task: LINK }
    ])
  })

  it('setTask on an unknown id throws', () => {
    const { manager } = linked()
    expect(() => manager.setTask('nope', LINK)).toThrow('Unknown session: nope')
  })

  it('a restarted manager lists the link and respawn hands it to the tracker (HTSK-16, HTSK-17)', async () => {
    const first = linked()
    const view = await first.manager.spawn('Claude', CWD)
    first.manager.setTask(view.id, LINK)

    const second = linked(first.dir)

    expect(second.manager.list().find((s) => s.id === view.id)?.task).toEqual(LINK)
    await second.manager.respawn(view.id)
    expect(second.started.map((m) => [m.id, m.task])).toEqual([[view.id, LINK]])
  })

  it('duplicate of a linked session persists the copy with the same link (HTSK-22)', async () => {
    const { manager, config, started } = linked()
    const src = await manager.spawn('Claude', CWD, undefined, LINK)
    started.length = 0

    const copy = await manager.duplicate(src.id)

    expect(copy.id).not.toBe(src.id)
    expect(persisted(config, copy.id)?.task).toEqual(LINK)
    expect(started.map((m) => [m.id, m.task])).toEqual([[copy.id, LINK]])
  })
})

/** Payload shapes from the Claude Code hooks reference. */
function hookEvent(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { session_id: 'claude-side-id', hook_event_name: name, ...extra }
}

const activityEvents = (emit: EmitFnRecorder): unknown[] =>
  emit.events.filter((e) => e.channel === 'session:activity').map((e) => e.payload)

const nameEvents = (emit: EmitFnRecorder): unknown[] =>
  emit.events.filter((e) => e.channel === 'session:name').map((e) => e.payload)

describe('SessionManager activity hooks', () => {
  it('launches Claude with the hook settings and the session token (ACTV-01)', async () => {
    const { manager, port, hooks } = makeManager()

    const view = await manager.spawn('Claude', CWD)

    expect(port.handles[0].plan.autoCommand).toBe(
      'claude --mcp-config C:\\app\\mcp.json --settings C:\\app\\hooks.json'
    )
    const token = port.envs[0]?.[ACTIVITY_TOKEN_ENV]
    expect(token).toBeTruthy()
    expect(hooks.registered).toEqual([{ token, sessionId: view.id }])
  })

  it('leaves an ad-hoc session untouched (ACTV-02)', async () => {
    const { manager, port, hooks } = makeManager()

    await manager.spawn('Ad-hoc', CWD, 'claude --resume')

    expect(port.handles[0].plan.autoCommand).toBe('claude --resume')
    expect(port.envs[0]).toBeUndefined()
    expect(hooks.registered).toEqual([])
  })

  it('leaves an agent that is not Claude Code untouched (ACTV-02)', async () => {
    const { manager, port, hooks } = makeManager()

    await manager.spawn('Codex', CWD)

    expect(port.handles[0].plan.autoCommand).not.toContain('--settings')
    expect(port.envs[0]).toBeUndefined()
    expect(hooks.registered).toEqual([])
  })

  it('still resolves Claude behind a full path and a .exe suffix (ACTV-01)', async () => {
    const { manager, config, port } = makeManager()
    config.patch({
      agents: [{ name: 'Claude', command: 'C:\\Users\\dev\\bin\\CLAUDE.EXE', args: [] }]
    })

    await manager.spawn('Claude', CWD)

    expect(port.handles[0].plan.autoCommand).toContain('--settings')
  })

  it('injects nothing when the hook server never started (ACTV-29)', async () => {
    const { manager, port, hooks } = makeManager({ hooks: fakeHooks(null) })

    await manager.spawn('Claude', CWD)

    expect(port.handles[0].plan.autoCommand).not.toContain('--settings')
    expect(port.envs[0]).toBeUndefined()
    expect(hooks.registered).toEqual([])
  })

  it('injects nothing when the agent already carries its own --settings', async () => {
    const { manager, config, port, hooks } = makeManager()
    config.patch({
      agents: [{ name: 'Claude', command: 'claude', args: ['--settings', 'C:\\mine.json'] }]
    })

    await manager.spawn('Claude', CWD)

    expect(port.handles[0].plan.autoCommand).toBe('claude --settings C:\\mine.json')
    expect(hooks.registered).toEqual([])
  })

  it('folds an event into the session view and pushes it once (ACTV-03, ACTV-05)', async () => {
    const { manager, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    manager.handleHookEvent(view.id, hookEvent('SessionStart', { source: 'startup' }))

    expect(manager.list()[0].activity).toEqual({ state: 'waiting', subagents: 0 })
    expect(activityEvents(emit)).toEqual([
      { id: view.id, activity: { state: 'waiting', subagents: 0 } }
    ])
  })

  it('pushes nothing when an event repeats the state the session holds (ACTV-06)', async () => {
    const { manager, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    manager.handleHookEvent(view.id, hookEvent('Stop'))
    manager.handleHookEvent(view.id, hookEvent('Stop'))
    manager.handleHookEvent(
      view.id,
      hookEvent('Notification', { notification_type: 'idle_prompt' })
    )

    expect(activityEvents(emit)).toHaveLength(1)
  })

  it('ignores an event for a session that is not running (ACTV-31, ACTV-32)', async () => {
    const { manager, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    void manager.stop(view.id)
    emit.events.length = 0

    manager.handleHookEvent(view.id, hookEvent('Stop'))
    manager.handleHookEvent('no-such-session', hookEvent('Stop'))

    expect(activityEvents(emit)).toEqual([])
    expect(manager.list()[0].activity).toBeUndefined()
  })

  it('revokes the token and drops the activity when the session stops (ACTV-08)', async () => {
    const { manager, port, hooks } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    const token = port.envs[0]?.[ACTIVITY_TOKEN_ENV]
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))

    await manager.stop(view.id)

    expect(hooks.revoked).toEqual([token])
    expect(manager.list()[0]).toMatchObject({ status: 'stopped' })
    expect(manager.list()[0].activity).toBeUndefined()
  })

  it('issues a fresh token on respawn and starts with no activity (ACTV-13)', async () => {
    const { manager, port, hooks } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('Stop'))
    await manager.stop(view.id)

    await manager.respawn(view.id)

    const tokens = hooks.registered.map((r) => r.token)
    expect(tokens).toHaveLength(2)
    expect(tokens[0]).not.toBe(tokens[1])
    expect(port.envs[1]?.[ACTIVITY_TOKEN_ENV]).toBe(tokens[1])
    expect(manager.list()[0].activity).toBeUndefined()
  })

  it('hands the task link url to a session that gets a token (ATSK-01)', async () => {
    const { manager, port } = makeManager()

    await manager.spawn('Claude', CWD)

    // Literal names: they are the published contract (README), not an internal constant.
    expect(port.envs[0]).toEqual({
      PLAYGROUND_ACTIVITY_TOKEN: expect.any(String),
      PLAYGROUND_TASK_URL: TASK_URL
    })
  })

  it('hands the task link url again to a respawned run (ATSK-01)', async () => {
    const { manager, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    await manager.stop(view.id)

    await manager.respawn(view.id)

    expect(port.envs[1]).toEqual({
      PLAYGROUND_ACTIVITY_TOKEN: expect.any(String),
      PLAYGROUND_TASK_URL: TASK_URL
    })
  })

  it('keeps a running session on the launch it started with when the registry changes (ACTV-30)', async () => {
    const { manager, config, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    config.patch({ agents: [{ name: 'Claude', command: 'other-cli', args: [] }] })
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))

    expect(port.handles[0].plan.autoCommand).toContain('--settings')
    expect(manager.list()[0].activity).toEqual({ state: 'working', subagents: 0 })
  })

  it('treats the keystroke that answers a permission dialog as work resuming (ACTV-12)', async () => {
    const { manager, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('PermissionRequest', { tool_name: 'Bash' }))

    manager.input(view.id, '1')

    expect(manager.list()[0].activity).toEqual({ state: 'working', subagents: 0 })
    expect(port.handles[0].writes).toEqual(['1'])
  })

  it('does not let a mouse report answer for the user (ACTV-33)', async () => {
    const { manager, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('PermissionRequest', { tool_name: 'Bash' }))

    manager.input(view.id, '\x1b[<0;10;20M')

    expect(manager.list()[0].activity).toMatchObject({ state: 'needs-approval' })
    expect(port.handles[0].writes).toEqual(['\x1b[<0;10;20M'])
  })

  it('never writes activity to the config (ACTV-09)', async () => {
    const { manager, config } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    manager.handleHookEvent(view.id, hookEvent('PreToolUse', { tool_name: 'Bash' }))
    manager.handleHookEvent(view.id, hookEvent('SubagentStart', { agent_id: 'a1' }))

    expect(manager.list()[0].activity).toEqual({
      state: 'working',
      tool: 'Bash',
      subagents: 1,
      liveSubagents: [{ id: 'a1', startedAt: expect.any(Number) }]
    })
    for (const session of config.get().sessions) {
      expect(session).not.toHaveProperty('activity')
    }
  })
})

describe('SessionManager set_context launch (SCTX-06)', () => {
  const MCP = '--mcp-config C:\\app\\mcp.json'
  const SETTINGS = '--settings C:\\app\\hooks.json'

  it('launches Claude with --mcp-config right before --settings and never --strict-mcp-config (SCTX-06)', async () => {
    const { manager, port } = makeManager()

    await manager.spawn('Claude', CWD)

    expect(port.handles[0].plan.autoCommand).toBe(`claude ${MCP} ${SETTINGS}`)
    expect(port.handles[0].plan.autoCommand).not.toContain('--strict-mcp-config')
  })

  it('keeps the agent own --mcp-config, placed first (SCTX-06)', async () => {
    const { manager, config, port } = makeManager()
    config.patch({
      agents: [{ name: 'Claude', command: 'claude', args: ['--mcp-config', 'mine.json'] }]
    })

    await manager.spawn('Claude', CWD)

    expect(port.handles[0].plan.autoCommand).toBe(
      `claude --mcp-config mine.json ${MCP} ${SETTINGS}`
    )
  })

  it('carries the tool into a fork (SCTX-06)', async () => {
    const { manager, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('SessionStart'))

    await manager.fork(view.id)

    expect(port.handles[1].plan.autoCommand).toContain(`${MCP} ${SETTINGS} --resume`)
  })

  it('carries the tool into a launch with a prompt, before -- (SCTX-06)', async () => {
    const { manager, port } = makeManager()

    await manager.spawn('Claude', CWD, undefined, undefined, 'review it')

    expect(port.handles[0].plan.autoCommand).toContain(`claude ${MCP} ${SETTINGS} -- `)
  })

  it('carries the tool into a respawn (SCTX-06)', async () => {
    const { manager, port } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    port.handles[0].emitExit(0)

    await manager.respawn(view.id)

    expect(port.handles[1].plan.autoCommand).toBe(`claude ${MCP} ${SETTINGS}`)
  })

  it.each([
    ['Codex', 'codex --full-auto'],
    ['Copilot', 'gh copilot']
  ])('leaves %s as it is today, with no tool (SCTX-06)', async (name, line) => {
    const { manager, port, hooks } = makeManager()

    await manager.spawn(name, CWD)

    expect(port.handles[0].plan.autoCommand).toBe(line)
    expect(port.envs[0]).toBeUndefined()
    expect(hooks.registered).toEqual([])
  })

  it('leaves an ad-hoc claude as it is today, with no tool (SCTX-06)', async () => {
    const { manager, port } = makeManager()

    await manager.spawn('Ad-hoc', CWD, 'claude')

    expect(port.handles[0].plan.autoCommand).toBe('claude')
    expect(port.envs[0]).toBeUndefined()
  })

  it('leaves a Claude with its own --settings as it is today, with no tool (SCTX-06)', async () => {
    const { manager, config, port } = makeManager()
    config.patch({
      agents: [{ name: 'Claude', command: 'claude', args: ['--settings', 'mine.json'] }]
    })

    await manager.spawn('Claude', CWD)

    expect(port.handles[0].plan.autoCommand).toBe('claude --settings mine.json')
    expect(port.envs[0]).toBeUndefined()
  })

  it('launches plain claude when the hook server never started (SCTX-06)', async () => {
    const { manager, port } = makeManager({ hooks: fakeHooks(null) })

    await manager.spawn('Claude', CWD)

    expect(port.handles[0].plan.autoCommand).toBe('claude')
  })

  it('launches plain claude with no token when the MCP config is not published (SCTX-06)', async () => {
    const hooks = fakeHooks()
    hooks.mcpConfigPath = null
    const { manager, port } = makeManager({ hooks })

    await manager.spawn('Claude', CWD)

    expect(port.handles[0].plan.autoCommand).toBe('claude')
    expect(port.envs[0]).toBeUndefined()
    expect(hooks.registered).toEqual([])
  })

  it.each<[string, HostShell, string]>([
    ['cmd', 'cmd', `claude --mcp-config "/a b/m.json" --settings /h/s.json`],
    ['pwsh', 'pwsh', `claude --mcp-config '/a b/m.json' --settings /h/s.json`],
    [
      'posix',
      { kind: 'posix', path: '/bin/bash' },
      `claude --mcp-config '/a b/m.json' --settings /h/s.json`
    ],
    [
      'fish',
      { kind: 'fish', path: '/usr/bin/fish' },
      `claude --mcp-config '/a b/m.json' --settings /h/s.json`
    ]
  ])('keeps a path with a space one argument under %s (SCTX-06)', async (_label, shell, line) => {
    const hooks = fakeHooks()
    hooks.settingsPath = '/h/s.json'
    hooks.mcpConfigPath = '/a b/m.json'
    const { manager, port } = makeManager({ hooks, shell: () => shell })

    await manager.spawn('Claude', CWD)

    expect(port.handles[0].plan.autoCommand).toBe(line)
  })

  it('starts no event for a Claude session that never calls the tool (SCTX-08)', async () => {
    const { manager, port, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    expect(Object.keys(port.envs[0] ?? {}).sort()).toEqual(
      [ACTIVITY_TOKEN_ENV, TASK_URL_ENV].sort()
    )
    const before = emit.events.length

    manager.handleHookEvent(view.id, hookEvent('Stop'))

    const channels = emit.events.slice(before).map((e) => e.channel)
    expect(channels).not.toContain('session:task')
    expect(channels).not.toContain('session:followed')
    expect(channels).not.toContain('session:pr-reported')
  })
})

describe('SessionManager activity transitions', () => {
  function recording(): {
    changes: ActivityChange[]
    onActivityChange: (change: ActivityChange) => void
  } {
    const changes: ActivityChange[] = []
    return { changes, onActivityChange: (change) => changes.push(change) }
  }

  it('reports the first state with no previous one', async () => {
    const { changes, onActivityChange } = recording()
    const { manager } = makeManager({ onActivityChange })
    const view = await manager.spawn('Claude', CWD)

    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))

    expect(changes).toEqual([
      {
        id: view.id,
        agent: 'Claude',
        title: view.title,
        cwd: CWD,
        before: null,
        after: { state: 'working', subagents: 0 },
        attached: false,
        task: null
      }
    ])
  })

  it('reports the previous view as before on the next transition', async () => {
    const { changes, onActivityChange } = recording()
    const { manager } = makeManager({ onActivityChange })
    const view = await manager.spawn('Claude', CWD)

    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.handleHookEvent(view.id, hookEvent('PermissionRequest', { tool_name: 'Bash' }))

    expect(changes[1]).toMatchObject({
      before: { state: 'working', subagents: 0 },
      after: { state: 'needs-approval', tool: 'Bash', subagents: 0 }
    })
  })

  it('reports whether the session is the attached one', async () => {
    const { changes, onActivityChange } = recording()
    const { manager } = makeManager({ onActivityChange })
    const view = await manager.spawn('Claude', CWD)

    manager.attach(view.id)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.detach(view.id)
    manager.handleHookEvent(view.id, hookEvent('Stop'))

    expect(changes.map((c) => c.attached)).toEqual([true, false])
  })

  it('reports the current title of a renamed session (NOTF-12)', async () => {
    const { changes, onActivityChange } = recording()
    const { manager } = makeManager({ onActivityChange })
    const view = await manager.spawn('Claude', CWD)

    manager.rename(view.id, 'Fix login redirect')
    manager.handleHookEvent(view.id, hookEvent('Stop'))

    expect(changes[0].title).toBe('Fix login redirect')
  })

  it('reports nothing when the view does not change (NOTF-22)', async () => {
    const { changes, onActivityChange } = recording()
    const { manager } = makeManager({ onActivityChange })
    const view = await manager.spawn('Claude', CWD)

    manager.handleHookEvent(view.id, hookEvent('Stop'))
    manager.handleHookEvent(view.id, hookEvent('Stop'))

    expect(changes).toHaveLength(1)
  })

  it('reports nothing when the PTY stops while the session is blocked (NOTF-26)', async () => {
    const { changes, onActivityChange } = recording()
    const { manager, port } = makeManager({ onActivityChange })
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.handleHookEvent(view.id, hookEvent('PermissionRequest', { tool_name: 'Bash' }))

    port.handles[0].emitExit(0)
    void manager.stop(view.id)

    expect(changes.map((c) => c.after?.state)).toEqual(['working', 'needs-approval'])
  })

  it('still pushes the activity when the listener throws', async () => {
    const { manager, emit } = makeManager({
      onActivityChange: () => {
        throw new Error('notifier bug')
      }
    })
    const view = await manager.spawn('Claude', CWD)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    manager.handleHookEvent(view.id, hookEvent('Stop'))

    expect(activityEvents(emit)).toEqual([
      { id: view.id, activity: { state: 'waiting', subagents: 0 } }
    ])
    expect(manager.list()[0].activity).toEqual({ state: 'waiting', subagents: 0 })
    error.mockRestore()
  })
})

describe('SessionManager — session names (AD-040)', () => {
  const CLAUDE_ID = 'claude-side-id'

  it('records the session_id of the first hook event and watches it (SNAME-08, SNAME-09)', async () => {
    const { manager, names } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))

    expect(names.watched).toEqual([{ id: view.id, claudeSessionId: CLAUDE_ID }])
    expect(names.nudged).toEqual([])
  })

  it('nudges, without re-watching, while a known session is still unnamed (SNAME-09)', async () => {
    const { manager, names } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))

    manager.handleHookEvent(view.id, hookEvent('PreToolUse', { tool_name: 'Bash' }))

    expect(names.watched).toHaveLength(1)
    expect(names.nudged).toEqual([view.id])
  })

  it('re-watches with the new session_id after /clear or /resume (edge case)', async () => {
    const { manager, names } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))

    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit', { session_id: 'claude-new' }))

    expect(names.watched).toEqual([
      { id: view.id, claudeSessionId: CLAUDE_ID },
      { id: view.id, claudeSessionId: 'claude-new' }
    ])
    expect(names.nudged).toEqual([])
  })

  it('neither watches nor nudges once the session has its name', async () => {
    const { manager, names } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    manager.handleHookEvent(view.id, hookEvent('Stop'))

    expect(names.watched).toHaveLength(1)
    expect(names.nudged).toEqual([])
  })

  it.each([
    ['missing', { session_id: undefined }],
    ['not a string', { session_id: 42 }],
    ['empty', { session_id: '' }]
  ])('ignores a payload whose session_id is %s (SNAME-08)', async (_, extra) => {
    const { manager, names } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit', extra))
    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    expect(names.watched).toEqual([])
    expect(names.nudged).toEqual([])
    expect(manager.list()[0].name).toBeUndefined()
  })

  it('sets the name from the listing, pushes it once, and lists it (SNAME-01, SNAME-11)', async () => {
    const { manager, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))

    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    expect(manager.list()[0].name).toBe('alpha')
    expect(nameEvents(emit)).toEqual([{ id: view.id, name: 'alpha' }])
  })

  it('pushes nothing when a listing repeats the name the session holds (SNAME-11)', async () => {
    const { manager, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    expect(nameEvents(emit)).toHaveLength(1)
  })

  it('updates the name in place when a later listing renames the session (SNAME-02)', async () => {
    const { manager, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.applyNames(new Map([[CLAUDE_ID, 'repos-a2']]))

    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    expect(manager.list()[0].name).toBe('alpha')
    expect(nameEvents(emit)).toEqual([
      { id: view.id, name: 'repos-a2' },
      { id: view.id, name: 'alpha' }
    ])
  })

  it('clears the name when a successful listing no longer carries the id (SNAME-11)', async () => {
    const { manager, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    manager.applyNames(new Map([['someone-else', 'beta']]))

    expect(manager.list()[0].name).toBeUndefined()
    expect(nameEvents(emit)).toEqual([
      { id: view.id, name: 'alpha' },
      { id: view.id, name: null }
    ])
  })

  it('names both app sessions that share one session_id (edge case)', async () => {
    const { manager } = makeManager()
    const first = await manager.spawn('Claude', CWD)
    const second = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(first.id, hookEvent('UserPromptSubmit'))
    manager.handleHookEvent(second.id, hookEvent('UserPromptSubmit'))

    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    expect(manager.list().map((s) => s.name)).toEqual(['alpha', 'alpha'])
  })

  it('skips a running session that has reported no session_id yet (SNAME-03, SNAME-11)', async () => {
    const { manager, emit } = makeManager()
    await manager.spawn('Claude', CWD)

    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    expect(manager.list()[0].name).toBeUndefined()
    expect(nameEvents(emit)).toEqual([])
  })

  it('drops the name and unwatches when the session stops (SNAME-04)', async () => {
    const { manager, emit, names } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))
    emit.events.length = 0

    await manager.stop(view.id)

    expect(names.unwatched).toEqual([view.id])
    expect(manager.list()[0]).toMatchObject({ status: 'stopped' })
    expect(manager.list()[0].name).toBeUndefined()
    expect(nameEvents(emit)).toEqual([])
  })

  it('drops the name and unwatches when the PTY exits on its own (SNAME-04)', async () => {
    const { manager, port, names } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    port.handles[0].emitExit(0)

    expect(names.unwatched).toEqual([view.id])
    expect(manager.list()[0].name).toBeUndefined()
  })

  it('starts a respawned session unnamed until its own hooks report an id (SNAME-03)', async () => {
    const { manager, names } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))
    await manager.stop(view.id)

    await manager.respawn(view.id)
    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    expect(manager.list()[0].name).toBeUndefined()
    expect(names.watched).toHaveLength(1)
  })

  it('never writes the name to the config, and a restored session has none (SNAME-15)', async () => {
    const { manager, config } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    for (const session of config.get().sessions) {
      expect(session).not.toHaveProperty('name')
    }
    const restored = makeManager({ seed: config.get().sessions })
    expect(restored.manager.list()[0].name).toBeUndefined()
  })

  it('works without a names collaborator, as before the feature', async () => {
    const { manager, emit } = makeManager({ names: null })
    const view = await manager.spawn('Claude', CWD)

    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.handleHookEvent(view.id, hookEvent('Stop'))
    manager.applyNames(new Map([[CLAUDE_ID, 'alpha']]))

    expect(manager.list()[0].name).toBe('alpha')
    expect(nameEvents(emit)).toEqual([{ id: view.id, name: 'alpha' }])
  })
})

describe('SessionManager activity transitions of a linked session', () => {
  it('reports the task set by setTask on the next transition (HTSK-21)', async () => {
    const changes: ActivityChange[] = []
    const { manager } = makeManager({ onActivityChange: (change) => changes.push(change) })
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))

    manager.setTask(view.id, { id: 4821, title: 'Diagnose login loop' })
    manager.handleHookEvent(view.id, hookEvent('Stop'))

    expect(changes.map((c) => c.task)).toEqual([null, { id: 4821, title: 'Diagnose login loop' }])
  })
})

describe('SessionManager reports each append to diagnostics (PDIAG-20, PDIAG-21, PDIAG-22)', () => {
  afterEach(() => installDiagnostics(null))

  const snapshotOf = (manager: SessionManager, emit: EmitFnRecorder, id: string): unknown => {
    manager.attach(id)
    return emit.events.filter((e) => e.channel === 'session:data').at(-1)?.payload
  }

  it("hands one chunk to diagnostics once, with the session's id, and the scrollback ends with it", async () => {
    const appends: { sessionId: string; chunk: string }[] = []
    installDiagnostics({
      ...NOOP_DIAGNOSTICS,
      enabled: true,
      measureAppend: (sessionId, chunk, append) => {
        appends.push({ sessionId, chunk })
        append()
      }
    })
    const { manager, port, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    port.handles[0].emitData('é\n')
    expect(appends).toEqual([{ sessionId: view.id, chunk: 'é\n' }])
    const snapshot = snapshotOf(manager, emit, view.id) as { id: string; data: string }
    expect(snapshot.id).toBe(view.id)
    expect(snapshot.data.endsWith('é\n')).toBe(true)
  })

  it('with the no-op installed, appends a chunk once and still forwards it to an attached session', async () => {
    const { manager, port, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.attach(view.id)
    port.handles[0].emitData('only-once\n')
    expect(emit.events.filter((e) => e.channel === 'session:data').at(-1)?.payload).toEqual({
      id: view.id,
      data: 'only-once\n'
    })
    const snapshot = snapshotOf(manager, emit, view.id) as { data: string }
    expect(snapshot.data.split('only-once').length - 1).toBe(1)
  })
})

describe('SessionManager spawn with a prompt', () => {
  const MOVE_PROMPT = '$p = $env:PLAYGROUND_PROMPT; Remove-Item Env:PLAYGROUND_PROMPT; '
  const PROMPT = '- review {{x}} it\'s $HOME & "done"\nline 2 ação'

  it('hosts the prompted launch in pwsh even when the default shell is cmd (APR-36)', async () => {
    const { manager, config, port } = makeManager({ hooks: fakeHooks(null) })
    config.patch({ ui: { defaultShell: 'cmd' } })

    await manager.spawn('Codex', CWD, undefined, undefined, PROMPT)

    expect(port.handles[0].plan).toEqual({
      file: 'pwsh.exe',
      args: ['-NoExit', '-Command', MOVE_PROMPT + '& codex --full-auto -- $p'],
      cwd: CWD,
      autoCommand: MOVE_PROMPT + '& codex --full-auto -- $p'
    })
    expect(port.envs[0]).toEqual({ PLAYGROUND_PROMPT: PROMPT })
  })

  it('puts the hook --settings before -- and keeps the session token env (APR-30, APR-31)', async () => {
    const { manager, port, hooks } = makeManager()

    const view = await manager.spawn('Claude', CWD, undefined, undefined, PROMPT)

    expect(port.handles[0].plan.autoCommand).toBe(
      MOVE_PROMPT + '& claude --mcp-config C:\\app\\mcp.json --settings C:\\app\\hooks.json -- $p'
    )
    const token = port.envs[0]?.[ACTIVITY_TOKEN_ENV]
    expect(token).toBeTruthy()
    expect(port.envs[0]).toEqual({
      [ACTIVITY_TOKEN_ENV]: token,
      [TASK_URL_ENV]: TASK_URL,
      PLAYGROUND_PROMPT: PROMPT
    })
    expect(hooks.registered).toEqual([{ token, sessionId: view.id }])
  })

  it('accepts a prompt of exactly 8000 characters (APR-26)', async () => {
    const { manager, port, config } = makeManager()
    const prompt = 'x'.repeat(8000)

    await manager.spawn('Claude', CWD, undefined, undefined, prompt)

    expect(port.envs[0]?.PLAYGROUND_PROMPT).toBe(prompt)
    expect(config.get().sessions).toHaveLength(1)
  })

  it.each([
    ['an ad-hoc command', 'npm run dev', PROMPT],
    ['a blank prompt', undefined, ' \n\t '],
    ['a prompt over 8000 characters', undefined, 'x'.repeat(8001)]
  ])('rejects %s before spawning or persisting anything', async (_, adhoc, prompt) => {
    const { manager, config, port, hooks } = makeManager()

    await expect(
      manager.spawn(adhoc ? 'Ad-hoc' : 'Claude', CWD, adhoc, undefined, prompt)
    ).rejects.toThrow()

    expect(port.handles).toEqual([])
    expect(hooks.registered).toEqual([])
    expect(config.get().sessions).toEqual([])
    expect(manager.list()).toEqual([])
  })

  it('respawns a prompted session with no prompt and the default-shell plan (APR-33)', async () => {
    const { manager, config, port } = makeManager()
    config.patch({ ui: { defaultShell: 'cmd' } })
    const view = await manager.spawn('Claude', CWD, undefined, undefined, PROMPT)
    port.handles[0].emitExit(0)

    await manager.respawn(view.id)

    expect(port.handles[1].plan.file).toBe('cmd.exe')
    expect(port.handles[1].plan.autoCommand).toBe(
      'claude --mcp-config C:\\app\\mcp.json --settings C:\\app\\hooks.json'
    )
    expect(port.envs[1]).not.toHaveProperty('PLAYGROUND_PROMPT')
  })

  it('duplicates a prompted session with no prompt and the default-shell plan (APR-33)', async () => {
    const { manager, config, port } = makeManager({ hooks: fakeHooks(null) })
    config.patch({ ui: { defaultShell: 'cmd' } })
    const view = await manager.spawn('Codex', CWD, undefined, undefined, PROMPT)

    await manager.duplicate(view.id)

    expect(port.handles[1].plan.file).toBe('cmd.exe')
    expect(port.handles[1].plan.autoCommand).toBe('codex --full-auto')
    expect(port.envs[1]).toBeUndefined()
  })

  it.skipIf(!WINDOWS)(
    'persists the session exactly as one spawned without a prompt (APR-34)',
    async () => {
      const { manager, config } = makeManager()
      const view = await manager.spawn('Claude', CWD, undefined, undefined, PROMPT)

      expect(config.get().sessions).toEqual([
        {
          id: view.id,
          agent: 'Claude',
          cwd: CWD,
          title: 'Claude · repo-feature',
          status: 'running'
        }
      ])
      expect(JSON.stringify(config.get())).not.toContain('line 2 ação')
    }
  )
})

describe('SessionManager follows the worktree the agent edits (SFWT)', () => {
  const ROOT = 'D:\\work\\acme'
  const FIX = 'D:\\work\\acme\\.wt-app-4821-fix-login'
  const FIX_FILE = 'D:\\work\\acme\\.wt-app-4821-fix-login\\src\\login.ts'
  const API = 'D:\\work\\acme\\.wt-api-4822-rate-limit'
  const API_FILE = 'D:\\work\\acme\\.wt-api-4822-rate-limit\\src\\limit.ts'
  const LINK: SessionTask = { id: 4821, title: 'Fix login' }

  /**
   * `match`/`resolve` over a fixed list; a worktree in `slow` answers once its promise settles.
   * `resolveFresh` lists again: the `unlisted` paths exist on disk and appear only then.
   */
  interface FakeWorktrees {
    paths: string[]
    slow: Map<string, Promise<void>>
    /** Exist on disk, but only a fresh listing finds them. */
    unlisted: string[]
    /** Makes `resolveFresh` fail its listing for a path it does not find. */
    failing: boolean
    /** The arguments of each `resolveFresh` call. */
    asked: Array<[string, string]>
    match(path: string): string | null
    resolve(path: string): Promise<string | null>
    resolveFresh(path: string, launchFolder: string): Promise<FreshWorktree>
    resolveAnywhere(path: string): Promise<FreshWorktree>
  }

  function fakeWorktrees(paths: string[]): FakeWorktrees {
    const fake: FakeWorktrees = {
      paths,
      slow: new Map(),
      unlisted: [],
      failing: false,
      asked: [],
      match: (path) => deepestContaining(fake.paths, path),
      resolve: async (path) => {
        const hit = deepestContaining(fake.paths, path)
        const gate = hit === null ? undefined : fake.slow.get(hit)
        if (gate) await gate
        return hit
      },
      resolveFresh: async (path, launchFolder) => {
        fake.asked.push([path, launchFolder])
        fake.paths = [...fake.paths, ...fake.unlisted]
        fake.unlisted = []
        const hit = deepestContaining(fake.paths, path)
        const gate = hit === null ? undefined : fake.slow.get(hit)
        if (gate) await gate
        if (hit !== null) return { kind: 'found', path: hit }
        return { kind: fake.failing ? 'failed' : 'unknown' }
      },
      resolveAnywhere: async () => ({ kind: 'unknown' })
    }
    return fake
  }

  function following(
    opts: {
      seed?: PersistedSession[]
      fsExists?: (path: string) => boolean
      /** `null` builds a manager without the worktrees dep (feature off). */
      worktrees?: NonNullable<SessionManagerDeps['worktrees']> | null
      onActivityChange?: (change: ActivityChange) => void
    } = {}
  ): {
    manager: SessionManager
    config: ConfigStore
    port: ReturnType<typeof fakePort>
    emit: EmitFnRecorder
    started: PersistedSession[]
    followed: Array<[string, string | null]>
    taskChanges: Array<[string, SessionTask | null]>
  } {
    const dir = mkdtempSync(join(tmpdir(), 'sm-follow-'))
    dirs.push(dir)
    const config = new ConfigStore(dir)
    if (opts.seed) config.patch({ sessions: opts.seed })
    const port = fakePort()
    const emit = recordingEmit()
    const started: PersistedSession[] = []
    const followed: Array<[string, string | null]> = []
    const taskChanges: Array<[string, SessionTask | null]> = []
    const worktrees =
      opts.worktrees === undefined ? fakeWorktrees([ROOT, FIX, API]) : opts.worktrees
    const manager = new SessionManager({
      port,
      config,
      emit: emit as unknown as EmitFn,
      fsExists: opts.fsExists ?? (() => true),
      hooks: fakeHooks(),
      onActivityChange: opts.onActivityChange,
      lifecycle: {
        started: (meta) => started.push(meta),
        ended: () => {},
        taskChanged: (id, task) => taskChanges.push([id, task]),
        followedChanged: (id, path) => followed.push([id, path])
      },
      ...(worktrees === null ? {} : { worktrees })
    })
    return { manager, config, port, emit, started, followed, taskChanges }
  }

  const edit = (tool: string, filePath: string): Record<string, unknown> =>
    hookEvent('PostToolUse', { tool_name: tool, tool_input: { file_path: filePath } })

  /** Lets every pending follow decision settle. */
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  const followedEvents = (emit: EmitFnRecorder): unknown[] =>
    emit.events.filter((e) => e.channel === 'session:followed').map((e) => e.payload)

  const persisted = (config: ConfigStore, id: string): PersistedSession | undefined =>
    config.get().sessions.find((s) => s.id === id)

  it('moves a session to the worktree its agent edits: persisted, announced and timed (SFWT-01, SFWT-07)', async () => {
    const h = following()
    const view = await h.manager.spawn('Claude', ROOT)

    h.manager.handleHookEvent(view.id, edit('Write', FIX_FILE))
    await settle()

    expect(persisted(h.config, view.id)?.followedPath).toBe(FIX)
    expect(persisted(h.config, view.id)?.cwd).toBe(ROOT)
    expect(h.manager.list().find((s) => s.id === view.id)?.followedPath).toBe(FIX)
    expect(followedEvents(h.emit)).toEqual([{ id: view.id, followedPath: FIX }])
    expect(h.followed).toEqual([[view.id, FIX]])
  })

  it.each([
    ['in the launch worktree (SFWT-04)', 'Edit', 'D:\\work\\acme\\README.md'],
    ['outside every known worktree (SFWT-03)', 'Edit', 'E:\\scratch\\notes.md'],
    ['with a tool that does not edit (SFWT-02)', 'Read', FIX_FILE]
  ])('changes nothing for an event %s', async (_label, tool, filePath) => {
    const h = following()
    const view = await h.manager.spawn('Claude', ROOT)
    const sessionsBefore = h.config.get().sessions

    h.manager.handleHookEvent(view.id, edit(tool, filePath))
    await settle()

    expect(h.config.get().sessions).toEqual(sessionsBefore)
    expect(persisted(h.config, view.id)).not.toHaveProperty('followedPath')
    expect(followedEvents(h.emit)).toEqual([])
    expect(h.followed).toEqual([])
  })

  it('changes nothing and emits nothing for another edit in the worktree it already follows (SFWT-05)', async () => {
    const h = following()
    const view = await h.manager.spawn('Claude', ROOT)
    h.manager.handleHookEvent(view.id, edit('Write', FIX_FILE))
    await settle()

    h.manager.handleHookEvent(
      view.id,
      edit('Edit', 'D:\\work\\acme\\.wt-app-4821-fix-login\\README.md')
    )
    await settle()

    expect(persisted(h.config, view.id)?.followedPath).toBe(FIX)
    expect(followedEvents(h.emit)).toEqual([{ id: view.id, followedPath: FIX }])
    expect(h.followed).toEqual([[view.id, FIX]])
  })

  it('never moves back on its own when the agent then edits in the launch worktree (SFWT-04)', async () => {
    const h = following()
    const view = await h.manager.spawn('Claude', ROOT)
    h.manager.handleHookEvent(view.id, edit('Write', FIX_FILE))
    await settle()

    h.manager.handleHookEvent(view.id, edit('Edit', 'D:\\work\\acme\\README.md'))
    await settle()

    expect(persisted(h.config, view.id)?.followedPath).toBe(FIX)
    expect(h.followed).toEqual([[view.id, FIX]])
  })

  it('moves again when the agent edits in a second worktree (SFWT-06)', async () => {
    const h = following()
    const view = await h.manager.spawn('Claude', ROOT)
    h.manager.handleHookEvent(view.id, edit('Write', FIX_FILE))
    await settle()

    h.manager.handleHookEvent(view.id, edit('MultiEdit', API_FILE))
    await settle()

    expect(persisted(h.config, view.id)?.followedPath).toBe(API)
    expect(followedEvents(h.emit)).toEqual([
      { id: view.id, followedPath: FIX },
      { id: view.id, followedPath: API }
    ])
    expect(h.followed).toEqual([
      [view.id, FIX],
      [view.id, API]
    ])
  })

  it('applies edits in arrival order: a slow answer never undoes a later move (SFWT-13)', async () => {
    const worktrees = fakeWorktrees([ROOT, FIX, API])
    let release!: () => void
    worktrees.slow.set(
      FIX,
      new Promise((resolve) => {
        release = resolve
      })
    )
    const h = following({ worktrees })
    const view = await h.manager.spawn('Claude', ROOT)

    h.manager.handleHookEvent(view.id, edit('Write', FIX_FILE))
    h.manager.handleHookEvent(view.id, edit('Write', API_FILE))
    await settle()
    release()
    await settle()

    expect(persisted(h.config, view.id)?.followedPath).toBe(API)
    expect(h.followed).toEqual([
      [view.id, FIX],
      [view.id, API]
    ])
  })

  it('drops an answer that arrives after the session stopped', async () => {
    const worktrees = fakeWorktrees([ROOT, FIX, API])
    let release!: () => void
    worktrees.slow.set(
      FIX,
      new Promise((resolve) => {
        release = resolve
      })
    )
    const h = following({ worktrees })
    const view = await h.manager.spawn('Claude', ROOT)

    h.manager.handleHookEvent(view.id, edit('Write', FIX_FILE))
    const stopping = h.manager.stop(view.id)
    h.port.handles[0].emitExit(0)
    await stopping
    release()
    await settle()

    expect(persisted(h.config, view.id)).not.toHaveProperty('followedPath')
    expect(followedEvents(h.emit)).toEqual([])
    expect(h.followed).toEqual([])
  })

  it('clearFollowed returns only the sessions following that worktree to their launch folder, without stopping them (SFWT-15)', async () => {
    const h = following()
    const onFix = await h.manager.spawn('Claude', ROOT)
    const onApi = await h.manager.spawn('Claude', ROOT)
    const unmoved = await h.manager.spawn('Claude', ROOT)
    h.manager.handleHookEvent(onFix.id, edit('Write', FIX_FILE))
    h.manager.handleHookEvent(onApi.id, edit('Write', API_FILE))
    await settle()
    h.followed.length = 0
    h.emit.events.length = 0

    h.manager.clearFollowed(FIX)

    expect(persisted(h.config, onFix.id)).not.toHaveProperty('followedPath')
    expect(persisted(h.config, onApi.id)?.followedPath).toBe(API)
    expect(persisted(h.config, unmoved.id)).not.toHaveProperty('followedPath')
    expect(followedEvents(h.emit)).toEqual([{ id: onFix.id, followedPath: null }])
    expect(h.followed).toEqual([[onFix.id, null]])
    expect(h.manager.list().map((s) => s.status)).toEqual(['running', 'running', 'running'])
    expect(h.port.handles.map((handle) => handle.killed)).toEqual([false, false, false])
  })

  it('drops a persisted followed path that no longer exists on load (SFWT-15)', () => {
    const gone = 'D:\\work\\acme\\.wt-app-4700-old'
    const h = following({
      seed: [
        {
          id: 'a',
          agent: 'Claude',
          cwd: ROOT,
          title: 'Claude · acme',
          status: 'stopped',
          followedPath: gone
        },
        {
          id: 'b',
          agent: 'Claude',
          cwd: ROOT,
          title: 'Claude · acme',
          status: 'stopped',
          followedPath: FIX
        }
      ],
      fsExists: (path) => path !== gone
    })

    expect(persisted(h.config, 'a')).not.toHaveProperty('followedPath')
    expect(persisted(h.config, 'b')?.followedPath).toBe(FIX)
  })

  it('respawns in the launch folder and keeps the followed path for the tracker (SFWT-16, SFWT-10)', async () => {
    const h = following()
    const view = await h.manager.spawn('Claude', ROOT)
    h.manager.handleHookEvent(view.id, edit('Write', FIX_FILE))
    await settle()
    const stopping = h.manager.stop(view.id)
    h.port.handles[0].emitExit(0)
    await stopping
    h.started.length = 0

    await h.manager.respawn(view.id)

    expect(h.port.handles[1].plan.cwd).toBe(ROOT)
    expect(persisted(h.config, view.id)?.followedPath).toBe(FIX)
    expect(h.started.map((m) => [m.id, m.cwd, m.followedPath])).toEqual([[view.id, ROOT, FIX]])
  })

  it('duplicates into the launch folder with no followed path (SFWT-16)', async () => {
    const h = following()
    const src = await h.manager.spawn('Claude', ROOT)
    h.manager.handleHookEvent(src.id, edit('Write', FIX_FILE))
    await settle()
    h.started.length = 0

    const copy = await h.manager.duplicate(src.id)

    expect(h.port.handles[1].plan.cwd).toBe(ROOT)
    expect(persisted(h.config, copy.id)?.cwd).toBe(ROOT)
    expect(persisted(h.config, copy.id)).not.toHaveProperty('followedPath')
    expect(h.started).toHaveLength(1)
    expect(h.started[0]).not.toHaveProperty('followedPath')
  })

  it('leaves the hand-set task unchanged when the session moves (SFWT-16)', async () => {
    const h = following()
    const view = await h.manager.spawn('Claude', ROOT, undefined, LINK)

    h.manager.handleHookEvent(view.id, edit('Write', FIX_FILE))
    await settle()

    expect(persisted(h.config, view.id)?.task).toEqual(LINK)
    expect(persisted(h.config, view.id)?.followedPath).toBe(FIX)
    expect(h.taskChanges).toEqual([])
  })

  it('reports the followed worktree as the folder of later activity changes', async () => {
    const changes: ActivityChange[] = []
    const h = following({ onActivityChange: (change) => changes.push(change) })
    const view = await h.manager.spawn('Claude', ROOT)
    h.manager.handleHookEvent(view.id, edit('Write', FIX_FILE))
    await settle()

    h.manager.handleHookEvent(view.id, hookEvent('Stop'))

    expect(changes.at(-1)?.cwd).toBe(FIX)
  })

  it('follows nothing without the worktrees dependency', async () => {
    const h = following({ worktrees: null })
    const view = await h.manager.spawn('Claude', ROOT)

    h.manager.handleHookEvent(view.id, edit('Write', FIX_FILE))
    await settle()

    expect(persisted(h.config, view.id)).not.toHaveProperty('followedPath')
    expect(followedEvents(h.emit)).toEqual([])
    expect(h.followed).toEqual([])
  })

  describe('when the agent reports a worktree (SCTX)', () => {
    const SUB = `${FIX}\\src`
    const MISSING = 'D:\\nowhere\\x'
    const OUTSIDE = 'D:\\other\\x'
    const NOT_RUNNING = 'Playground is not running this session. Nothing was changed.'

    /** Reports `API` while its listing is held, stops the session, and maybe respawns it. */
    async function listingThatStops(
      args: Record<string, unknown>,
      respawn: boolean
    ): Promise<{
      h: ReturnType<typeof following>
      id: string
      answer: { text: string; isError: boolean }
    }> {
      const worktrees = fakeWorktrees([ROOT, FIX, API])
      let release!: () => void
      worktrees.slow.set(
        API,
        new Promise<void>((resolve) => {
          release = resolve
        })
      )
      const h = following({ worktrees })
      const view = await h.manager.spawn('Claude', ROOT)
      const answer = h.manager.reportContext(view.id, args)
      await settle()
      expect(worktrees.asked).toEqual([[API, ROOT]])
      const stopping = h.manager.stop(view.id)
      h.port.handles[0].emitExit(0)
      await stopping
      if (respawn) await h.manager.respawn(view.id)
      release()
      return { h, id: view.id, answer: await answer }
    }

    it('moves the session to the reported worktree before any edit, and answers with its path (SCTX-20)', async () => {
      const worktrees = fakeWorktrees([ROOT])
      worktrees.unlisted = [FIX]
      const h = following({ worktrees })
      const view = await h.manager.spawn('Claude', ROOT)

      const answer = await h.manager.reportContext(view.id, { worktree: SUB, taskId: 12345 })

      expect(answer).toEqual({
        text: `Playground updated: task #12345, worktree ${FIX}.`,
        isError: false
      })
      expect(persisted(h.config, view.id)?.followedPath).toBe(FIX)
      expect(persisted(h.config, view.id)?.task).toEqual({ id: 12345, title: null })
      expect(followedEvents(h.emit)).toEqual([{ id: view.id, followedPath: FIX }])
      expect(h.followed).toEqual([[view.id, FIX]])
    })

    it('lists the worktrees again on every report, asking with the launch folder (SCTX-20)', async () => {
      const worktrees = fakeWorktrees([ROOT, FIX, API])
      const h = following({ worktrees })
      const view = await h.manager.spawn('Claude', ROOT)

      await h.manager.reportContext(view.id, { worktree: FIX })
      await h.manager.reportContext(view.id, { worktree: API })

      expect(worktrees.asked).toEqual([
        [FIX, ROOT],
        [API, ROOT]
      ])
    })

    it('takes a path with .. to the worktree it leads to (SCTX-20)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', ROOT)

      const answer = await h.manager.reportContext(view.id, {
        worktree: 'D:/work/acme/.wt-app-4821-fix-login/../.wt-api-4822-rate-limit'
      })

      expect(answer).toEqual({ text: `Playground updated: worktree ${API}.`, isError: false })
      expect(persisted(h.config, view.id)?.followedPath).toBe(API)
      expect(h.followed).toEqual([[view.id, API]])
    })

    it.each([
      ['no worktree', { taskId: 1 }],
      ['a worktree that is not absolute', { worktree: 'repo' }],
      ['a worktree missing from disk', { worktree: MISSING }]
    ])('lists nothing for a report with %s (SCTX-20)', async (_label, args) => {
      const worktrees = fakeWorktrees([ROOT, FIX, API])
      const h = following({ worktrees, fsExists: (path) => path !== MISSING })
      const view = await h.manager.spawn('Claude', ROOT)

      await h.manager.reportContext(view.id, args)

      expect(worktrees.asked).toEqual([])
      expect(h.followed).toEqual([])
      expect(persisted(h.config, view.id)).not.toHaveProperty('followedPath')
    })

    it('moves the session back to its launch folder when the agent reports it (SCTX-21)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', ROOT)
      await h.manager.reportContext(view.id, { worktree: FIX })

      const answer = await h.manager.reportContext(view.id, { worktree: ROOT })

      expect(answer).toEqual({ text: `Playground updated: worktree ${ROOT}.`, isError: false })
      expect(persisted(h.config, view.id)).not.toHaveProperty('followedPath')
      expect(followedEvents(h.emit)).toEqual([
        { id: view.id, followedPath: FIX },
        { id: view.id, followedPath: null }
      ])
      expect(h.followed).toEqual([
        [view.id, FIX],
        [view.id, null]
      ])
    })

    it('does not move back when the agent only edits in the launch worktree (SCTX-21)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', ROOT)
      await h.manager.reportContext(view.id, { worktree: FIX })

      h.manager.handleHookEvent(view.id, edit('Edit', 'D:\\work\\acme\\README.md'))
      await settle()

      expect(persisted(h.config, view.id)?.followedPath).toBe(FIX)
      expect(h.followed).toEqual([[view.id, FIX]])
    })

    it('moves a session to a third worktree the agent edits after a report moved it (SCTX-21)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', ROOT)
      await h.manager.reportContext(view.id, { worktree: FIX })

      h.manager.handleHookEvent(view.id, edit('Edit', API_FILE))
      await settle()

      expect(persisted(h.config, view.id)?.followedPath).toBe(API)
      expect(h.followed).toEqual([
        [view.id, FIX],
        [view.id, API]
      ])
    })

    it('answers the same and changes nothing for the worktree already followed (SCTX-22)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', ROOT)
      await h.manager.reportContext(view.id, { worktree: FIX })
      const patch = vi.spyOn(h.config, 'patch')

      const answer = await h.manager.reportContext(view.id, { worktree: FIX })

      expect(answer).toEqual({ text: `Playground updated: worktree ${FIX}.`, isError: false })
      expect(followedEvents(h.emit)).toEqual([{ id: view.id, followedPath: FIX }])
      expect(h.followed).toEqual([[view.id, FIX]])
      expect(patch).not.toHaveBeenCalled()
    })

    it('answers the same and changes nothing for the launch folder the session is in (SCTX-22)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', ROOT)
      const patch = vi.spyOn(h.config, 'patch')

      const answer = await h.manager.reportContext(view.id, { worktree: ROOT })

      expect(answer).toEqual({ text: `Playground updated: worktree ${ROOT}.`, isError: false })
      expect(followedEvents(h.emit)).toEqual([])
      expect(h.followed).toEqual([])
      expect(patch).not.toHaveBeenCalled()
    })

    it('decides the launch folder from a listing made for the report, not an empty memory (SCTX-29)', async () => {
      const worktrees = fakeWorktrees([])
      worktrees.unlisted = [ROOT, FIX]
      const h = following({ worktrees })
      const view = await h.manager.spawn('Claude', ROOT)

      const home = await h.manager.reportContext(view.id, { worktree: ROOT })

      expect(home).toEqual({ text: `Playground updated: worktree ${ROOT}.`, isError: false })
      expect(h.followed).toEqual([])
      await h.manager.reportContext(view.id, { worktree: FIX })
      expect(h.followed).toEqual([[view.id, FIX]])
    })

    it('refuses a path missing from disk, and changes nothing (SCTX-13)', async () => {
      const h = following({ fsExists: (path) => path !== MISSING })
      const view = await h.manager.spawn('Claude', ROOT)

      const answer = await h.manager.reportContext(view.id, { worktree: MISSING })

      expect(answer).toEqual({
        text: `worktree: ${MISSING} does not exist. Nothing was changed.`,
        isError: true
      })
      expect(h.followed).toEqual([])
      expect(followedEvents(h.emit)).toEqual([])
    })

    it('refuses a path in no known worktree, and changes nothing (SCTX-13)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', ROOT)

      const answer = await h.manager.reportContext(view.id, { worktree: OUTSIDE })

      expect(answer).toEqual({
        text: `worktree: ${OUTSIDE} is not in a worktree Playground knows. Send the path as "git worktree list" prints it. Nothing was changed.`,
        isError: true
      })
      expect(h.followed).toEqual([])
    })

    it('refuses a path when the listing failed, and changes nothing (SCTX-13)', async () => {
      const worktrees = fakeWorktrees([ROOT, FIX, API])
      worktrees.failing = true
      const h = following({ worktrees })
      const view = await h.manager.spawn('Claude', ROOT)

      const answer = await h.manager.reportContext(view.id, { worktree: OUTSIDE })

      expect(answer).toEqual({
        text: 'worktree: Playground could not list the worktrees. Nothing was changed.',
        isError: true
      })
      expect(h.followed).toEqual([])
    })

    it('refuses a path when the manager has no worktrees, and changes nothing (SCTX-13)', async () => {
      const h = following({ worktrees: null })
      const view = await h.manager.spawn('Claude', ROOT)

      const answer = await h.manager.reportContext(view.id, { worktree: OUTSIDE })

      expect(answer).toEqual({
        text: 'worktree: Playground could not list the worktrees. Nothing was changed.',
        isError: true
      })
      expect(h.followed).toEqual([])
    })

    it('names a refused path with .. as the agent sent it (SCTX-13)', async () => {
      const sent = 'D:/other/../elsewhere'
      const missing = normalize('D:/elsewhere')
      const gone = following({ fsExists: (path) => path !== missing })
      const goneView = await gone.manager.spawn('Claude', ROOT)
      expect(await gone.manager.reportContext(goneView.id, { worktree: sent })).toEqual({
        text: `worktree: ${sent} does not exist. Nothing was changed.`,
        isError: true
      })

      const unknown = following()
      const unknownView = await unknown.manager.spawn('Claude', ROOT)
      expect(await unknown.manager.reportContext(unknownView.id, { worktree: sent })).toEqual({
        text: `worktree: ${sent} is not in a worktree Playground knows. Send the path as "git worktree list" prints it. Nothing was changed.`,
        isError: true
      })
    })

    it('refuses the whole call, the task included, when the reported worktree is missing (SCTX-14)', async () => {
      const h = following({ fsExists: (path) => path !== MISSING })
      const view = await h.manager.spawn('Claude', ROOT, undefined, LINK)

      const answer = await h.manager.reportContext(view.id, {
        taskId: 12345,
        worktree: MISSING,
        pr: 0
      })

      expect(answer).toEqual({
        text: `worktree: ${MISSING} does not exist. pr: must be a positive whole number. Nothing was changed.`,
        isError: true
      })
      expect(persisted(h.config, view.id)?.task).toEqual(LINK)
      expect(persisted(h.config, view.id)).not.toHaveProperty('followedPath')
      expect(h.taskChanges).toEqual([])
      expect(h.followed).toEqual([])
    })

    it('refuses a reachable worktree with a bad pr, and moves nothing or links no task (SCTX-14)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', ROOT)

      const answer = await h.manager.reportContext(view.id, {
        taskId: 12345,
        worktree: FIX,
        pr: 0
      })

      expect(answer).toEqual({
        text: 'pr: must be a positive whole number. Nothing was changed.',
        isError: true
      })
      expect(persisted(h.config, view.id)?.task).toBeUndefined()
      expect(persisted(h.config, view.id)).not.toHaveProperty('followedPath')
      expect(h.taskChanges).toEqual([])
      expect(h.followed).toEqual([])
    })

    it.each([
      ['stops', { worktree: API, taskId: 9 }, false],
      ['stops and is respawned', { worktree: API, taskId: 9 }, true],
      ['stops, with a bad pr in the call', { worktree: API, taskId: 9, pr: 0 }, false]
    ])(
      'answers that the session is not running when it %s while listing, and changes nothing (SCTX-15)',
      async (_label, args, respawn) => {
        const { h, id, answer } = await listingThatStops(args, respawn)

        expect(answer).toEqual({ text: NOT_RUNNING, isError: true })
        expect(persisted(h.config, id)?.task).toBeUndefined()
        expect(persisted(h.config, id)).not.toHaveProperty('followedPath')
        expect(followedEvents(h.emit)).toEqual([])
        expect(h.followed).toEqual([])
        expect(h.taskChanges).toEqual([])
      }
    )

    it('applies a report and an edit in arrival order, even when the report is slow (SCTX-17)', async () => {
      const worktrees = fakeWorktrees([ROOT, FIX, API])
      let release!: () => void
      worktrees.slow.set(
        FIX,
        new Promise<void>((resolve) => {
          release = resolve
        })
      )
      const h = following({ worktrees })
      const view = await h.manager.spawn('Claude', ROOT)

      const answer = h.manager.reportContext(view.id, { worktree: FIX })
      h.manager.handleHookEvent(view.id, edit('Write', API_FILE))
      await settle()
      release()
      await answer
      await settle()

      expect(h.followed).toEqual([
        [view.id, FIX],
        [view.id, API]
      ])
    })

    // A worktree git keeps outside every workspace: the real KnownWorktrees lists it, with no replace.
    describe('with a worktree outside every workspace', () => {
      const OUT = 'E:\\outside\\z'
      const OTHER_OUT = 'E:\\outside\\w'

      /** The real cache; `reread` lists every worktree at once, as git does for a repo. */
      function outsideWorktrees(reread?: () => Promise<string[]>): KnownWorktrees {
        return new KnownWorktrees({
          workspaces: () => ['D:\\work'],
          logError: () => {},
          reread: reread ?? (async () => [ROOT, FIX, OUT, OTHER_OUT])
        })
      }

      it('moves back to the launch folder when the agent reports the worktree it was born in (SCTX-21)', async () => {
        const h = following({ worktrees: outsideWorktrees() })
        const view = await h.manager.spawn('Claude', OUT)

        const toRoot = await h.manager.reportContext(view.id, { worktree: ROOT })
        expect(toRoot).toEqual({ text: `Playground updated: worktree ${ROOT}.`, isError: false })
        expect(persisted(h.config, view.id)?.followedPath).toBe(ROOT)

        const back = await h.manager.reportContext(view.id, { worktree: OUT })
        expect(back).toEqual({ text: `Playground updated: worktree ${OUT}.`, isError: false })
        expect(persisted(h.config, view.id)).not.toHaveProperty('followedPath')
        expect(h.followed).toEqual([
          [view.id, ROOT],
          [view.id, null]
        ])
      })

      it('answers the launch worktree without writing or announcing when the cache is empty (SCTX-22, SCTX-29)', async () => {
        const h = following({ worktrees: outsideWorktrees() })
        const view = await h.manager.spawn('Claude', OUT)
        const patch = vi.spyOn(h.config, 'patch')

        const answer = await h.manager.reportContext(view.id, { worktree: OUT })

        expect(answer).toEqual({ text: `Playground updated: worktree ${OUT}.`, isError: false })
        expect(h.followed).toEqual([])
        expect(followedEvents(h.emit)).toEqual([])
        expect(patch).not.toHaveBeenCalled()
      })

      it('moves the session to another worktree outside every workspace (SCTX-20)', async () => {
        const h = following({ worktrees: outsideWorktrees() })
        const view = await h.manager.spawn('Claude', OUT)

        const answer = await h.manager.reportContext(view.id, { worktree: OTHER_OUT })

        expect(answer).toEqual({
          text: `Playground updated: worktree ${OTHER_OUT}.`,
          isError: false
        })
        expect(persisted(h.config, view.id)?.followedPath).toBe(OTHER_OUT)
        expect(h.followed).toEqual([[view.id, OTHER_OUT]])
      })

      it('refuses a path no listing holds, with the full unknown-worktree text, and moves nothing (SCTX-13)', async () => {
        const h = following({ worktrees: outsideWorktrees() })
        const view = await h.manager.spawn('Claude', OUT)

        const answer = await h.manager.reportContext(view.id, { worktree: 'E:\\elsewhere\\x' })

        expect(answer).toEqual({
          text: 'worktree: E:\\elsewhere\\x is not in a worktree Playground knows. Send the path as "git worktree list" prints it. Nothing was changed.',
          isError: true
        })
        expect(h.followed).toEqual([])
      })

      it('answers that the session is not running when it stops during the listing, and changes nothing (SCTX-15)', async () => {
        let started = 0
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        const h = following({
          worktrees: outsideWorktrees(async () => {
            started += 1
            await gate
            return [ROOT, FIX, OUT]
          })
        })
        const view = await h.manager.spawn('Claude', OUT)

        const answer = h.manager.reportContext(view.id, { worktree: OUT, taskId: 9 })
        await settle()
        expect(started).toBe(1)
        const stopping = h.manager.stop(view.id)
        h.port.handles[0].emitExit(0)
        await stopping
        release()

        expect(await answer).toEqual({ text: NOT_RUNNING, isError: true })
        expect(persisted(h.config, view.id)?.task).toBeUndefined()
        expect(persisted(h.config, view.id)).not.toHaveProperty('followedPath')
        expect(h.followed).toEqual([])
        expect(h.taskChanges).toEqual([])
      })
    })
  })

  describe('when the agent reports a pull request (SCTX)', () => {
    const LAUNCH = `${ROOT}\\src`
    const MISSING = 'D:\\nowhere\\x'
    const NOT_RUNNING = 'Playground is not running this session. Nothing was changed.'

    /** The contents of each `session:pr-reported`, in the order they went out. */
    const prNotices = (emit: EmitFnRecorder): unknown[] =>
      emit.events.filter((e) => e.channel === 'session:pr-reported').map((e) => e.payload)

    it('answers at once and names the launch worktree when nothing else says where (SCTX-23)', async () => {
      const worktrees = fakeWorktrees([ROOT, FIX])
      const h = following({ worktrees })
      const view = await h.manager.spawn('Claude', LAUNCH)

      const answer = await h.manager.reportContext(view.id, { pr: 42 })

      expect(answer).toEqual({
        text: 'Playground updated: looking up pull request 42.',
        isError: false
      })
      expect(prNotices(h.emit)).toEqual([{ id: view.id, worktreePath: ROOT, taskId: null, pr: 42 }])
      expect(worktrees.asked).toEqual([])
    })

    it('names the worktree the session follows (SCTX-23)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', LAUNCH)
      await h.manager.reportContext(view.id, { worktree: FIX })

      await h.manager.reportContext(view.id, { pr: 43 })

      expect(prNotices(h.emit)).toEqual([{ id: view.id, worktreePath: FIX, taskId: null, pr: 43 }])
    })

    it('names the launch worktree from a listing made now, before the memory holds it (SCTX-23)', async () => {
      const worktrees = fakeWorktrees([])
      worktrees.unlisted = [ROOT]
      const h = following({ worktrees })
      const view = await h.manager.spawn('Claude', LAUNCH)

      await h.manager.reportContext(view.id, { pr: 42 })

      expect(prNotices(h.emit)).toEqual([{ id: view.id, worktreePath: ROOT, taskId: null, pr: 42 }])
      expect(worktrees.asked).toEqual([[LAUNCH, LAUNCH]])
    })

    it.each([
      [
        'a folder in no known worktree',
        'D:\\other\\x',
        (): FakeWorktrees => fakeWorktrees([ROOT, FIX])
      ],
      [
        'a folder whose listing fails',
        LAUNCH,
        (): FakeWorktrees => {
          const failing = fakeWorktrees([])
          failing.failing = true
          return failing
        }
      ],
      ['a manager without worktrees', LAUNCH, (): FakeWorktrees | null => null]
    ])('names the folder itself for %s (SCTX-23)', async (_label, launch, make) => {
      const h = following({ worktrees: make() })
      const view = await h.manager.spawn('Claude', launch)

      await h.manager.reportContext(view.id, { pr: 42 })

      expect(prNotices(h.emit)).toEqual([
        { id: view.id, worktreePath: launch, taskId: null, pr: 42 }
      ])
    })

    it('names the linked task when the session follows no worktree (SCTX-23)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', ROOT, undefined, LINK)

      await h.manager.reportContext(view.id, { pr: 42 })
      await h.manager.reportContext(view.id, { taskId: 12345, pr: 43 })

      expect(prNotices(h.emit)).toEqual([
        { id: view.id, worktreePath: ROOT, taskId: 4821, pr: 42 },
        { id: view.id, worktreePath: ROOT, taskId: 12345, pr: 43 }
      ])
    })

    it('names the reported worktree with no task, and the launch worktree with the linked task (SCTX-23, SCTX-26)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', LAUNCH, undefined, LINK)

      await h.manager.reportContext(view.id, { worktree: FIX, pr: 42 })
      await h.manager.reportContext(view.id, { worktree: ROOT, pr: 43 })

      expect(prNotices(h.emit)).toEqual([
        { id: view.id, worktreePath: FIX, taskId: null, pr: 42 },
        { id: view.id, worktreePath: ROOT, taskId: 4821, pr: 43 }
      ])
    })

    it('sends the worktree and the notice in that order, when one call carries both (SCTX-26)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', LAUNCH)

      await h.manager.reportContext(view.id, { pr: 42, worktree: FIX })

      expect(prNotices(h.emit)).toEqual([{ id: view.id, worktreePath: FIX, taskId: null, pr: 42 }])
      const order = h.emit.events
        .map((e) => e.channel)
        .filter((c) => c === 'session:followed' || c === 'session:pr-reported')
      expect(order).toEqual(['session:followed', 'session:pr-reported'])
    })

    it.each([
      ['a task that is not a number above zero', { pr: 42, taskId: 0 }],
      ['a worktree missing from disk', { pr: 42, worktree: MISSING }]
    ])('takes no notice for a refused call with %s (SCTX-14)', async (_label, args) => {
      const h = following({ fsExists: (path) => path !== MISSING })
      const view = await h.manager.spawn('Claude', LAUNCH)

      const answer = await h.manager.reportContext(view.id, args)

      expect(answer.isError).toBe(true)
      expect(prNotices(h.emit)).toEqual([])
    })

    it('takes no notice for a task alone (SCTX-23)', async () => {
      const h = following()
      const view = await h.manager.spawn('Claude', LAUNCH)

      await h.manager.reportContext(view.id, { taskId: 12345 })

      expect(prNotices(h.emit)).toEqual([])
    })

    it('takes no notice when the session stops while the launch folder is listed (SCTX-15)', async () => {
      const worktrees = fakeWorktrees([])
      worktrees.unlisted = [ROOT]
      let release!: () => void
      worktrees.slow.set(
        ROOT,
        new Promise<void>((resolve) => {
          release = resolve
        })
      )
      const h = following({ worktrees })
      const view = await h.manager.spawn('Claude', LAUNCH)
      const answer = h.manager.reportContext(view.id, { pr: 42, taskId: 9 })
      await settle()
      expect(worktrees.asked).toEqual([[LAUNCH, LAUNCH]])
      const stopping = h.manager.stop(view.id)
      h.port.handles[0].emitExit(0)
      await stopping
      release()

      expect(await answer).toEqual({ text: NOT_RUNNING, isError: true })
      expect(prNotices(h.emit)).toEqual([])
      expect(persisted(h.config, view.id)?.task).toBeUndefined()
    })
  })
})

describe('SessionManager fork eligibility (FORK-09, FORK-10, FORK-11)', () => {
  const forkableEvents = (emit: EmitFnRecorder): unknown[] =>
    emit.events.filter((e) => e.channel === 'session:forkable').map((e) => e.payload)

  it('a running Claude session with no session_id yet is not forkable (FORK-10)', async () => {
    const { manager } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    expect(view).not.toHaveProperty('forkable')
    expect(manager.list()[0]).not.toHaveProperty('forkable')
  })

  it('a running session becomes forkable once a hook reports its session_id (FORK-09)', async () => {
    const { manager } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    manager.handleHookEvent(view.id, hookEvent('SessionStart'))

    expect(manager.list()[0].forkable).toBe(true)
  })

  it('a stopped session is not forkable (FORK-10)', async () => {
    const { manager } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('SessionStart'))

    await manager.stop(view.id)

    expect(manager.list()[0]).not.toHaveProperty('forkable')
  })

  it('an ad-hoc session is not forkable (FORK-10)', async () => {
    const { manager } = makeManager()

    const view = await manager.spawn('Ad-hoc', CWD, 'claude')

    expect(view).not.toHaveProperty('forkable')
    expect(manager.list()[0]).not.toHaveProperty('forkable')
  })

  it('pushes session:forkable once, on the first session_id only (FORK-11)', async () => {
    const { manager, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)

    manager.handleHookEvent(view.id, hookEvent('SessionStart'))
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit'))
    manager.handleHookEvent(view.id, hookEvent('UserPromptSubmit', { session_id: 'claude-new' }))

    expect(forkableEvents(emit)).toEqual([{ id: view.id }])
  })

  it('pushes session:forkable again for a respawned run (FORK-11)', async () => {
    const { manager, emit } = makeManager()
    const view = await manager.spawn('Claude', CWD)
    manager.handleHookEvent(view.id, hookEvent('SessionStart'))
    await manager.stop(view.id)
    await manager.respawn(view.id)

    manager.handleHookEvent(view.id, hookEvent('SessionStart'))

    expect(forkableEvents(emit)).toEqual([{ id: view.id }, { id: view.id }])
    expect(manager.list()[0].forkable).toBe(true)
  })
})

describe('SessionManager fork (FORK)', () => {
  const CLAUDE_ID = 'claude-side-id'
  const HOOKED = 'claude --mcp-config C:\\app\\mcp.json --settings C:\\app\\hooks.json'
  const LINK: SessionTask = { id: 4821, title: 'Fix login' }
  const persisted = (config: ConfigStore, id: string): PersistedSession | undefined =>
    config.get().sessions.find((s) => s.id === id)

  /** A running Claude session whose hooks already reported `CLAUDE_ID`. */
  async function forkableSession(
    h: ReturnType<typeof makeManager>,
    task?: SessionTask
  ): Promise<string> {
    const view = await h.manager.spawn('Claude', CWD, undefined, task)
    h.manager.handleHookEvent(view.id, hookEvent('SessionStart'))
    return view.id
  }

  it('launches the fork with the source agent resuming its Claude id as a new session (FORK-01)', async () => {
    const h = makeManager()
    const src = await forkableSession(h)

    await h.manager.fork(src)

    expect(h.port.handles[1].plan.autoCommand).toBe(
      `${HOOKED} --resume ${CLAUDE_ID} --fork-session`
    )
  })

  it('keeps the agent definition args before the resume flags (FORK-01)', async () => {
    const h = makeManager()
    h.config.patch({
      agents: [{ name: 'Claude', command: 'claude', args: ['--model', 'opus'] }]
    })
    const src = await forkableSession(h)

    await h.manager.fork(src)

    expect(h.port.handles[1].plan.autoCommand).toBe(
      `claude --model opus --mcp-config C:\\app\\mcp.json --settings C:\\app\\hooks.json --resume ${CLAUDE_ID} --fork-session`
    )
  })

  it('launches the fork in the launch cwd even when the source follows another worktree (FORK-02)', async () => {
    const FOLLOWED = 'C:\\work\\repo-other'
    const seed: PersistedSession = {
      id: 'src',
      agent: 'Claude',
      cwd: CWD,
      title: 'Claude · repo-feature',
      status: 'stopped',
      followedPath: FOLLOWED
    }
    const h = makeManager({ seed: [seed] })
    await h.manager.respawn('src')
    h.manager.handleHookEvent('src', hookEvent('SessionStart'))

    const fork = await h.manager.fork('src')

    expect(h.port.handles[1].plan.cwd).toBe(CWD)
    expect(fork.cwd).toBe(CWD)
    // The fork starts in its launch folder; it follows a worktree only once its own agent edits one (FORK-03).
    expect(fork).not.toHaveProperty('followedPath')
    expect(h.config.get().sessions.find((s) => s.id === fork.id)).not.toHaveProperty('followedPath')
  })

  it('gives the fork a new id, the source agent and task, and the "(fork)" title (FORK-03)', async () => {
    const h = makeManager()
    const src = await forkableSession(h, LINK)
    h.manager.rename(src, 'Login work')

    const fork = await h.manager.fork(src)

    expect(fork.id).not.toBe(src)
    expect(fork.agent).toBe('Claude')
    expect(fork.task).toEqual(LINK)
    expect(fork.title).toBe('Login work (fork)')
    expect(fork.status).toBe('running')
    expect(persisted(h.config, fork.id)).toMatchObject({
      agent: 'Claude',
      cwd: CWD,
      title: 'Login work (fork)',
      task: LINK
    })
  })

  it('leaves the source running on its own PTY and Claude id (FORK-04)', async () => {
    const h = makeManager()
    const src = await forkableSession(h)

    await h.manager.fork(src)
    await h.manager.fork(src)

    expect(h.port.handles[0].killed).toBe(false)
    expect(h.manager.list().find((s) => s.id === src)).toMatchObject({
      status: 'running',
      forkable: true
    })
    // The second fork still resumes the source's own id: forking never rebinds it.
    expect(h.port.handles[2].plan.autoCommand).toBe(
      `${HOOKED} --resume ${CLAUDE_ID} --fork-session`
    )
  })

  it('persists the fork without the resume flags, so Respawn and Duplicate start fresh (FORK-05)', async () => {
    const h = makeManager()
    const src = await forkableSession(h)
    const fork = await h.manager.fork(src)
    await h.manager.stop(fork.id)

    await h.manager.respawn(fork.id)
    await h.manager.duplicate(fork.id)

    expect(persisted(h.config, fork.id)).not.toHaveProperty('command')
    expect(h.port.handles[2].plan.autoCommand).toBe(HOOKED)
    expect(h.port.handles[3].plan.autoCommand).toBe(HOOKED)
  })

  it('the fork starts unforkable until its own hooks report an id, then it can fork (edge case)', async () => {
    const h = makeManager()
    const src = await forkableSession(h)
    const fork = await h.manager.fork(src)
    expect(fork).not.toHaveProperty('forkable')

    h.manager.handleHookEvent(fork.id, hookEvent('SessionStart', { session_id: 'claude-forked' }))
    await h.manager.fork(fork.id)

    expect(h.port.handles[2].plan.autoCommand).toBe(
      `${HOOKED} --resume claude-forked --fork-session`
    )
  })

  it.each([
    ['unknown', async (): Promise<string> => 'nope'],
    [
      'stopped',
      async (h: ReturnType<typeof makeManager>): Promise<string> => {
        const id = await forkableSession(h)
        await h.manager.stop(id)
        return id
      }
    ],
    [
      'without a Claude id yet',
      async (h: ReturnType<typeof makeManager>): Promise<string> =>
        (await h.manager.spawn('Claude', CWD)).id
    ],
    [
      'ad-hoc',
      async (h: ReturnType<typeof makeManager>): Promise<string> =>
        (await h.manager.spawn('Ad-hoc', CWD, 'claude')).id
    ]
  ])('rejects forking a session that is %s and starts no PTY (FORK-07)', async (_, setup) => {
    const h = makeManager()
    const id = await setup(h)
    const spawned = h.port.handles.length
    const sessions = h.config.get().sessions.length

    await expect(h.manager.fork(id)).rejects.toThrow()

    expect(h.port.handles).toHaveLength(spawned)
    expect(h.config.get().sessions).toHaveLength(sessions)
  })

  it('a rejected fork spawn persists nothing (edge case, PTYH-14)', async () => {
    const h = makeManager()
    const src = await forkableSession(h)
    h.port.spawn = () => Promise.reject(new Error('Cannot create process'))

    await expect(h.manager.fork(src)).rejects.toThrow('Cannot create process')

    expect(h.config.get().sessions.map((s) => s.id)).toEqual([src])
  })
})

describe('SessionManager applies what the agent reports (SCTX)', () => {
  const ROOT = 'D:\\work\\acme'
  const FIX = 'D:\\work\\acme\\.wt-app-4821-fix-login'
  const FIX_FILE = 'D:\\work\\acme\\.wt-app-4821-fix-login\\src\\login.ts'
  const OTHER: SessionTask = { id: 1, title: 'Other task' }
  const STOPPED = {
    text: 'Playground is not running this session. Nothing was changed.',
    isError: true
  }

  interface ReportOpts {
    /** What the listener for a reported task does; `null` builds a manager without one. */
    reported?: ((task: SessionTask) => unknown) | null
    /** Called after each `taskChanged` is recorded; may throw. */
    taskChanged?: () => void
    /** The worktree lookup an edit waits on. */
    resolve?: (path: string) => Promise<string | null>
  }

  interface Reporting {
    manager: SessionManager
    config: ConfigStore
    port: ReturnType<typeof fakePort>
    emit: EmitFnRecorder
    id: string
    tasks: SessionTask[]
    changed: Array<[string, SessionTask | null]>
  }

  /** A running Claude session in a fresh config, with every observer recorded. */
  async function reporting(opts: ReportOpts = {}): Promise<Reporting> {
    const dir = mkdtempSync(join(tmpdir(), 'sm-report-'))
    dirs.push(dir)
    const config = new ConfigStore(dir)
    const port = fakePort()
    const emit = recordingEmit()
    const tasks: SessionTask[] = []
    const changed: Array<[string, SessionTask | null]> = []
    const manager = new SessionManager({
      port,
      config,
      emit: emit as unknown as EmitFn,
      fsExists: () => true,
      hooks: fakeHooks(),
      lifecycle: {
        started: () => {},
        ended: () => {},
        taskChanged: (id, task) => {
          changed.push([id, task])
          opts.taskChanged?.()
        },
        followedChanged: () => {}
      },
      worktrees: {
        match: () => ROOT,
        resolve: opts.resolve ?? (async () => FIX),
        resolveFresh: async () => ({ kind: 'found', path: FIX }),
        resolveAnywhere: async () => ({ kind: 'unknown' })
      },
      ...(opts.reported === null
        ? {}
        : {
            onTaskReported: (task: SessionTask) => {
              tasks.push(task)
              return opts.reported?.(task)
            }
          })
    })
    const view = await manager.spawn('Claude', ROOT)
    return { manager, config, port, emit, id: view.id, tasks, changed }
  }

  /** A resolve for edits that answers only once the returned `release` is called. */
  function held(): { resolve: (path: string) => Promise<string | null>; release: () => void } {
    let release = (): void => {}
    const gate = new Promise<void>((open) => {
      release = () => open()
    })
    return {
      resolve: async () => {
        await gate
        return FIX
      },
      release
    }
  }

  const edit = (): Record<string, unknown> =>
    hookEvent('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: FIX_FILE } })

  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  const persistedTask = (h: Reporting): SessionTask | undefined =>
    h.config.get().sessions.find((s) => s.id === h.id)?.task

  const taskEvents = (emit: EmitFnRecorder): unknown[] =>
    emit.events.filter((e) => e.channel === 'session:task').map((e) => e.payload)

  const followedEvents = (emit: EmitFnRecorder): unknown[] =>
    emit.events.filter((e) => e.channel === 'session:followed').map((e) => e.payload)

  /** The order the session's task links and followed moves were announced in. */
  const order = (emit: EmitFnRecorder): Array<string | number> =>
    emit.events.flatMap<string | number>((e) => {
      if (e.channel === 'session:followed') return ['followed']
      if (e.channel === 'session:task') return [(e.payload as { task: SessionTask }).task.id]
      return []
    })

  /** Stops the session's PTY and waits for its exit, as the app does. */
  async function stop(h: Reporting): Promise<void> {
    const stopping = h.manager.stop(h.id)
    h.port.handles[0].emitExit(0)
    await stopping
  }

  /** Forget what the setup of a case announced, so the case counts only its own events. */
  function clearRecords(h: Reporting): void {
    h.emit.events.length = 0
    h.changed.length = 0
    h.tasks.length = 0
  }

  it('links the task an agent reports, the way the picker does, and tells the listener (SCTX-18)', async () => {
    const h = await reporting()

    const answer = await h.manager.reportContext(h.id, { taskId: 12345 })

    expect(answer).toEqual({ text: 'Playground updated: task #12345.', isError: false })
    expect(persistedTask(h)).toEqual({ id: 12345, title: null })
    expect(taskEvents(h.emit)).toEqual([{ id: h.id, task: { id: 12345, title: null } }])
    expect(h.changed).toEqual([[h.id, { id: 12345, title: null }]])
    expect(h.tasks).toEqual([{ id: 12345, title: null }])
  })

  it('answers without waiting for the listener of a reported task (SCTX-18)', async () => {
    const h = await reporting({ reported: () => new Promise<void>(() => {}) })

    await expect(h.manager.reportContext(h.id, { taskId: 12345 })).resolves.toEqual({
      text: 'Playground updated: task #12345.',
      isError: false
    })
    expect(persistedTask(h)).toEqual({ id: 12345, title: null })
  })

  it('keeps the link and the success answer when the listener of a reported task throws (SCTX-18)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const h = await reporting({
        reported: () => {
          throw new Error('Azure DevOps is down')
        }
      })

      expect(await h.manager.reportContext(h.id, { taskId: 12345 })).toEqual({
        text: 'Playground updated: task #12345.',
        isError: false
      })
      expect(persistedTask(h)).toEqual({ id: 12345, title: null })
      expect(error).toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })

  it('links a reported task when no listener is wired (SCTX-18)', async () => {
    const h = await reporting({ reported: null })

    expect(await h.manager.reportContext(h.id, { taskId: 12345 })).toEqual({
      text: 'Playground updated: task #12345.',
      isError: false
    })
    expect(persistedTask(h)).toEqual({ id: 12345, title: null })
  })

  it('answers the same as before, and changes nothing, for the task the session already has (SCTX-19)', async () => {
    const h = await reporting()
    h.manager.setTask(h.id, { id: 12345, title: 'Fix login' })
    clearRecords(h)

    expect(await h.manager.reportContext(h.id, { taskId: 12345 })).toEqual({
      text: 'Playground updated: task #12345.',
      isError: false
    })
    expect(persistedTask(h)).toEqual({ id: 12345, title: 'Fix login' })
    expect(taskEvents(h.emit)).toEqual([])
    expect(h.changed).toEqual([])
    expect(h.tasks).toEqual([])
  })

  it.each([
    [
      'a number that is not a positive whole one',
      { taskId: 12345, pr: 0 },
      'pr: must be a positive whole number. Nothing was changed.'
    ],
    [
      'a worktree that is not an absolute path',
      { taskId: 12345, worktree: 'repo' },
      'worktree: must be an absolute path. Nothing was changed.'
    ],
    [
      'a field set_context does not have',
      { taskId: 12345, branch: 'x' },
      'branch: is not a field of set_context. Nothing was changed.'
    ]
  ])(
    'refuses a report with %s as an error and changes nothing (SCTX-14)',
    async (_label, args, text) => {
      const h = await reporting()
      h.manager.setTask(h.id, OTHER)
      clearRecords(h)

      expect(await h.manager.reportContext(h.id, args)).toEqual({ text, isError: true })
      expect(persistedTask(h)).toEqual(OTHER)
      expect(taskEvents(h.emit)).toEqual([])
      expect(h.changed).toEqual([])
      expect(h.tasks).toEqual([])
    }
  )

  it('answers that Playground is not running for an unknown session (SCTX-15)', async () => {
    const h = await reporting()

    expect(await h.manager.reportContext('no-such-session', { taskId: 1 })).toEqual(STOPPED)
    expect(persistedTask(h)).toBeUndefined()
  })

  it('refuses a report to a stopped session before any other refusal (SCTX-15)', async () => {
    const h = await reporting()
    await stop(h)

    expect(await h.manager.reportContext(h.id, { pr: 0 })).toEqual(STOPPED)
    expect(persistedTask(h)).toBeUndefined()
  })

  it('drops a queued report when the session stops before it applies (SCTX-15)', async () => {
    const gate = held()
    const h = await reporting({ resolve: gate.resolve })
    h.manager.handleHookEvent(h.id, edit())
    const answer = h.manager.reportContext(h.id, { taskId: 12345 })

    await stop(h)
    gate.release()

    expect(await answer).toEqual(STOPPED)
    expect(persistedTask(h)).toBeUndefined()
    expect(taskEvents(h.emit)).toEqual([])
    expect(h.tasks).toEqual([])
  })

  it('does not apply a queued report to the run that replaced the stopped one (SCTX-15)', async () => {
    const gate = held()
    const h = await reporting({ resolve: gate.resolve })
    h.manager.handleHookEvent(h.id, edit())
    const answer = h.manager.reportContext(h.id, { taskId: 12345 })

    await stop(h)
    await h.manager.respawn(h.id)
    gate.release()

    expect(await answer).toEqual(STOPPED)
    expect(h.port.handles).toHaveLength(2)
    expect(persistedTask(h)).toBeUndefined()
    expect(taskEvents(h.emit)).toEqual([])
    expect(h.tasks).toEqual([])
  })

  it('applies an edit and the reports that come with it in arrival order (SCTX-17)', async () => {
    const gate = held()
    const h = await reporting({ resolve: gate.resolve })
    h.manager.handleHookEvent(h.id, edit())
    const first = h.manager.reportContext(h.id, { taskId: 1 })
    const second = h.manager.reportContext(h.id, { taskId: 2 })

    await settle()
    expect(order(h.emit)).toEqual([])

    gate.release()
    await Promise.all([first, second])

    expect(order(h.emit)).toEqual(['followed', 1, 2])
    expect(persistedTask(h)).toEqual({ id: 2, title: null })
  })

  it('links a report before an edit that comes after it (SCTX-17)', async () => {
    const h = await reporting()
    const answer = h.manager.reportContext(h.id, { taskId: 1 })
    h.manager.handleHookEvent(h.id, edit())

    await answer
    await settle()

    expect(order(h.emit)).toEqual([1, 'followed'])
  })

  it('lets the report after one whose link fails apply (SCTX-17)', async () => {
    let calls = 0
    const h = await reporting({
      taskChanged: () => {
        calls += 1
        if (calls === 1) throw new Error('tracker down')
      }
    })
    const first = h.manager.reportContext(h.id, { taskId: 1 })
    const second = h.manager.reportContext(h.id, { taskId: 2 })

    await expect(first).rejects.toThrow('tracker down')
    expect(await second).toEqual({ text: 'Playground updated: task #2.', isError: false })
    expect(persistedTask(h)).toEqual({ id: 2, title: null })
  })

  it('applies a valid report that comes after a refused one (SCTX-17)', async () => {
    const h = await reporting()
    const refused = h.manager.reportContext(h.id, { pr: 0 })
    const valid = h.manager.reportContext(h.id, { taskId: 3 })

    expect(await refused).toEqual({
      text: 'pr: must be a positive whole number. Nothing was changed.',
      isError: true
    })
    expect(await valid).toEqual({ text: 'Playground updated: task #3.', isError: false })
    expect(persistedTask(h)).toEqual({ id: 3, title: null })
  })

  it('lets a report through after an edit whose worktree lookup fails (SCTX-17)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const h = await reporting({
        resolve: async () => {
          throw new Error('disk gone')
        }
      })
      h.manager.handleHookEvent(h.id, edit())

      expect(await h.manager.reportContext(h.id, { taskId: 4 })).toEqual({
        text: 'Playground updated: task #4.',
        isError: false
      })
      expect(persistedTask(h)).toEqual({ id: 4, title: null })
      expect(followedEvents(h.emit)).toEqual([])
      expect(error).toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })
})
