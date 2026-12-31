import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedSession } from '../shared/config'
import { ConfigStore } from './config-store'
import type { PtyExit, PtyHandle, RecoveredTerminal } from './pty-port'
import { INTERRUPT_LOOKS_MS, RECOVERED_TITLE, SessionManager, type EmitFn } from './session-manager'
import type { TerminalRecord } from './terminal-record'
import type { TurnState } from './transcript-status'

interface FakeTerminal extends PtyHandle {
  records: TerminalRecord[]
  killed: boolean
  print(data: string, reset?: true): void
  exit(e: PtyExit): void
}

function terminal(): FakeTerminal {
  let onData: (data: string, reset?: true) => void = () => {}
  let onExit: (e: PtyExit) => void = () => {}
  const t: FakeTerminal = {
    records: [],
    killed: false,
    onData: (cb) => (onData = cb),
    onExit: (cb) => (onExit = cb),
    write: () => {},
    resize: () => {},
    kill: () => (t.killed = true),
    setRecord: (record) => t.records.push(record),
    print: (data, reset) => onData(data, reset),
    exit: (e) => onExit(e)
  }
  return t
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Setup {
  manager: SessionManager
  config: ConfigStore
  events: { channel: string; payload: Record<string, unknown> }[]
  log: {
    spawned: number
    registered: string[]
    watched: string[]
    started: string[]
    changes: number
  }
  turns: Record<string, TurnState | null>
}

function setup(
  opts: { seed?: PersistedSession[]; turns?: Record<string, TurnState | null>; port?: number } = {}
): Setup {
  const dir = mkdtempSync(join(tmpdir(), 'sm-recover-'))
  dirs.push(dir)
  const config = new ConfigStore(dir)
  if (opts.seed) config.patch({ sessions: opts.seed })
  const events: { channel: string; payload: Record<string, unknown> }[] = []
  const log = {
    spawned: 0,
    registered: [] as string[],
    watched: [] as string[],
    started: [] as string[],
    changes: 0
  }
  const turns = opts.turns ?? {}
  const manager = new SessionManager({
    port: {
      spawn: async () => {
        log.spawned++
        return terminal()
      }
    },
    config,
    emit: ((channel: string, payload: Record<string, unknown>) =>
      events.push({ channel, payload })) as unknown as EmitFn,
    fsExists: () => true,
    hooks: {
      settingsPath: '/hooks.json',
      mcpConfigPath: '/mcp.json',
      taskUrl: null,
      port: opts.port ?? 4000,
      register: (token, id) => log.registered.push(`${token}:${id}`),
      revoke: () => {}
    },
    names: {
      watch: (id, claudeId) => log.watched.push(`${id}:${claudeId}`),
      nudge: () => {},
      unwatch: () => {}
    },
    lifecycle: {
      started: (meta) => log.started.push(meta.id),
      ended: () => {},
      taskChanged: () => {},
      followedChanged: () => {}
    },
    onActivityChange: () => log.changes++,
    readTurn: async (path) => {
      if (!(path in turns)) throw new Error('ENOENT')
      return turns[path]
    }
  })
  return { manager, config, events, log, turns }
}

const SAVED: PersistedSession = {
  id: 's1',
  agent: 'Claude',
  cwd: '/work',
  title: 'Renamed since',
  status: 'running',
  task: { id: 7, title: 'T' }
}
const RECORD: TerminalRecord = {
  session: { id: 's1', agent: 'Claude', cwd: '/work', title: 'First title' },
  token: 'tok',
  hookPort: 4000,
  claudeSessionId: 'c1',
  transcriptPath: '/t'
}
const live = (
  record: RecoveredTerminal['record'],
  cwd = '/work'
): RecoveredTerminal & { handle: FakeTerminal } => ({
  handle: terminal(),
  record,
  cwd
})

describe('SessionManager.recover', () => {
  it('shows a saved session as stopped until its terminal is back (HCS-06)', () => {
    expect(setup({ seed: [SAVED] }).manager.list()[0].status).toBe('stopped')
  })

  it('takes a session back as config.json has it, starting no agent (HCS-03, HCS-14)', async () => {
    const s = setup({ seed: [SAVED] })
    await s.manager.recover([live(RECORD)])
    expect(s.manager.list()).toHaveLength(1)
    expect(s.manager.list()[0]).toMatchObject({
      id: 's1',
      status: 'running',
      title: 'Renamed since',
      task: { id: 7 }
    })
    expect(s.log).toMatchObject({ spawned: 0, started: ['s1'] })
  })

  it("answers the agent's own token again, and its name and Fork come back (HCS-09, HCS-15)", async () => {
    const s = setup({ seed: [SAVED] })
    await s.manager.recover([live(RECORD)])
    expect(s.log.registered).toEqual(['tok:s1'])
    expect(s.log.watched).toEqual(['s1:c1'])
    expect(s.manager.list()[0].forkable).toBe(true)
    s.manager.handleHookEvent('s1', { hook_event_name: 'PreToolUse', tool_name: 'Bash' })
    expect(s.manager.list()[0].activity?.state).toBe('working')
  })

  it.each([
    ['waiting', 'waiting'],
    ['working', 'working']
  ] as const)(
    'shows %s from the transcript without announcing it (HCS-10, HCS-12)',
    async (turn, state) => {
      const s = setup({ seed: [SAVED], turns: { '/t': turn } })
      await s.manager.recover([live(RECORD)])
      expect(s.manager.list()[0].activity?.state).toBe(state)
      expect(s.log.changes).toBe(0)
    }
  )

  it.each([
    ['unreadable', {}],
    ['silent', { '/t': null }]
  ])('shows no state for an %s transcript (HCS-11)', async (_, turns) => {
    const s = setup({ seed: [SAVED], turns })
    await s.manager.recover([live(RECORD)])
    expect(s.manager.list()[0]).toMatchObject({ status: 'running' })
    expect(s.manager.list()[0].activity ?? null).toBeNull()
  })

  it('makes a row of a terminal config.json does not name (HCS-18)', async () => {
    const s = setup()
    const known = live(RECORD)
    await s.manager.recover([known, live(null, '/elsewhere')])
    expect(s.manager.list()).toMatchObject([
      { id: 's1', title: 'First title', status: 'running' },
      { title: RECOVERED_TITLE, cwd: '/elsewhere', status: 'running' }
    ])
    // Written on the terminal too, so the next run finds the same row.
    expect(s.config.get().sessions).toHaveLength(2)
    expect(known.handle.records).toHaveLength(1)
  })

  it('never gives two terminals one session', async () => {
    const s = setup({ seed: [SAVED] })
    await s.manager.recover([live(RECORD), live(RECORD)])
    const ids = s.manager.list().map((v) => v.id)
    expect(new Set(ids).size).toBe(2)
    expect(s.manager.list().every((v) => v.status === 'running')).toBe(true)
  })

  it('stops a recovered session as any other (HCS-19)', async () => {
    const s = setup()
    const t = live(RECORD)
    await s.manager.recover([t])
    const stopped = s.manager.stop('s1')
    expect(t.handle.killed).toBe(true)
    t.handle.exit({ exitCode: 129 })
    await stopped
    expect(s.manager.list()[0].status).toBe('stopped')
    s.manager.remove('s1')
    expect(s.manager.list()).toEqual([])
  })
})

describe('a repaint (design D3)', () => {
  it('replaces the replay, and clears an open pane first', async () => {
    const s = setup({ seed: [SAVED] })
    const t = live(RECORD)
    await s.manager.recover([t])
    t.handle.print('narrow')
    s.manager.attach('s1')
    t.handle.print('wide', true)
    t.handle.print(' more')
    const sent = s.events.filter((e) => e.channel === 'session:data').map((e) => e.payload.data)
    expect(sent.slice(-2)).toEqual(['\x1bcwide', ' more'])
    s.events.length = 0
    s.manager.attach('s1')
    const replay = s.events.filter((e) => e.channel === 'session:data').map((e) => e.payload.data)
    expect(replay.join('')).toContain('wide more')
    expect(replay.join('')).not.toContain('narrow')
  })
})

describe('what a terminal carries (design D2)', () => {
  it('follows the title, the task and what the hooks say', async () => {
    const s = setup({ seed: [SAVED] })
    const t = live(RECORD)
    await s.manager.recover([t])
    s.manager.rename('s1', 'New name')
    s.manager.setTask('s1', { id: 9, title: 'Other' })
    s.manager.handleHookEvent('s1', {
      hook_event_name: 'SessionStart',
      session_id: 'c2',
      transcript_path: '/t2'
    })
    expect(t.handle.records.at(-1)).toMatchObject({
      session: { id: 's1', title: 'New name', task: { id: 9 } },
      token: 'tok',
      hookPort: 4000,
      claudeSessionId: 'c2',
      transcriptPath: '/t2'
    })
    expect(t.handle.records.at(-1)!.session).not.toHaveProperty('status')
  })

  it('is not rewritten by a hook that brings nothing new', async () => {
    const s = setup({ seed: [SAVED] })
    const t = live(RECORD)
    await s.manager.recover([t])
    s.manager.handleHookEvent('s1', {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      session_id: 'c1',
      transcript_path: '/t'
    })
    expect(t.handle.records).toEqual([])
  })
})

describe('SessionManager.followTranscripts (HCS-32)', () => {
  it('follows only the sessions whose hooks go to another port', async () => {
    const s = setup({ seed: [SAVED], turns: { '/t': 'working' }, port: 5000 })
    await s.manager.recover([live(RECORD)])
    s.turns['/t'] = 'waiting'
    await s.manager.followTranscripts()
    expect(s.manager.list()[0].activity?.state).toBe('waiting')
    expect(s.log.changes).toBe(1)
    await s.manager.followTranscripts()
    expect(s.log.changes).toBe(1)
  })

  it('leaves the ones the hooks still reach alone', async () => {
    const s = setup({ seed: [SAVED], turns: { '/t': 'working' } })
    await s.manager.recover([live(RECORD)])
    s.turns['/t'] = 'waiting'
    await s.manager.followTranscripts()
    expect(s.manager.list()[0].activity?.state).toBe('working')
  })
})

describe('an interrupted turn (ACTV-28)', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const ALL_LOOKS = INTERRUPT_LOOKS_MS.reduce((sum, ms) => sum + ms, 0)
  const hook = (name: string, extra = {}): Record<string, unknown> => ({
    hook_event_name: name,
    session_id: 'c1',
    transcript_path: '/t',
    ...extra
  })
  /** A session in the middle of a tool, with the transcript saying so. */
  async function working(): Promise<Setup> {
    const s = setup({ seed: [SAVED], turns: { '/t': 'working' } })
    await s.manager.recover([live(RECORD)])
    s.manager.handleHookEvent('s1', hook('PreToolUse', { tool_name: 'Bash' }))
    return s
  }
  const state = (s: Setup): string | undefined => s.manager.list()[0].activity?.state

  it('waits for the user once the transcript has the interruption', async () => {
    const s = await working()
    s.manager.input('s1', '\x1b')
    await vi.advanceTimersByTimeAsync(INTERRUPT_LOOKS_MS[0])
    expect(state(s)).toBe('working')
    s.turns['/t'] = 'waiting'
    await vi.advanceTimersByTimeAsync(INTERRUPT_LOOKS_MS[1])
    expect(state(s)).toBe('waiting')
    expect(s.events.at(-1)).toEqual({
      channel: 'session:activity',
      payload: { id: 's1', activity: { state: 'waiting', subagents: 0 } }
    })
  })

  it('stays working when Esc interrupted nothing', async () => {
    const s = await working()
    s.manager.input('s1', '\x1b')
    await vi.advanceTimersByTimeAsync(ALL_LOOKS)
    s.turns['/t'] = 'waiting'
    await vi.advanceTimersByTimeAsync(ALL_LOOKS)
    expect(state(s)).toBe('working')
  })

  it('does not look for it after another key', async () => {
    const s = await working()
    s.turns['/t'] = 'waiting'
    s.manager.input('s1', '\x1b[A')
    await vi.advanceTimersByTimeAsync(ALL_LOOKS)
    expect(state(s)).toBe('working')
  })

  it('leaves the turn of a prompt sent right after it alone', async () => {
    const s = await working()
    s.turns['/t'] = 'waiting'
    s.manager.input('s1', '\x1b')
    s.manager.handleHookEvent('s1', hook('UserPromptSubmit', { prompt: 'go on' }))
    await vi.advanceTimersByTimeAsync(ALL_LOOKS)
    expect(state(s)).toBe('working')
  })
})

describe('a lost terminal (HCS-31)', () => {
  it('stops its session and says so', async () => {
    const s = setup({ seed: [SAVED] })
    const t = live(RECORD)
    await s.manager.recover([t])
    t.handle.exit({ exitCode: -1, lost: true })
    expect(s.manager.list()[0].status).toBe('stopped')
    expect(s.events.find((e) => e.channel === 'session:exit')?.payload).toEqual({
      id: 's1',
      exitCode: -1,
      lost: true
    })
  })
})
