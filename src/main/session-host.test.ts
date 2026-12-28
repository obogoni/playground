import { describe, expect, it } from 'vitest'
import type { HostStatus } from '../shared/session-host'
import type { PtyHandle, RecoveredTerminal } from './pty-port'
import { SessionHost, type OutlivingPort } from './session-host'

const PLAN = { file: 'sh', args: [], cwd: '/', autoCommand: 'x' }
const HANDLE = {} as PtyHandle
const TERMINAL: RecoveredTerminal = { handle: HANDLE, record: null, cwd: '/' }

interface Harness {
  host: SessionHost
  calls: string[]
  statuses: HostStatus[]
  logged: string[]
  lose(reason: string): void
}

function harness(
  opts: { start?: () => Promise<void>; recover?: () => Promise<RecoveredTerminal[]> } = {}
): Harness {
  const calls: string[] = []
  const statuses: HostStatus[] = []
  const logged: string[] = []
  let lose: (reason: string) => void = () => {}
  let fallbackAlive = false
  const hc: OutlivingPort = {
    alive: true,
    recover: opts.recover ?? (async () => [TERMINAL]),
    spawn: async () => {
      calls.push('hc spawn')
      return HANDLE
    },
    shutdown: async () => void calls.push('hc shutdown'),
    detach: () => void calls.push('hc detach')
  }
  const host = new SessionHost({
    startHc: async (onUnavailable) => {
      lose = onUnavailable
      await opts.start?.()
      return hc
    },
    fallback: {
      get alive() {
        return fallbackAlive
      },
      start: () => {
        fallbackAlive = true
        calls.push('fallback start')
      },
      spawn: async () => {
        calls.push('fallback spawn')
        return HANDLE
      },
      shutdown: async () => {
        fallbackAlive = false
        calls.push('fallback shutdown')
      }
    },
    endLeftovers: async () => void calls.push('end leftovers'),
    log: (line) => logged.push(line),
    onStatus: (status) => statuses.push(status)
  })
  return { host, calls, statuses, logged, lose: (reason) => lose(reason) }
}

describe('SessionHost', () => {
  it('runs sessions in herdr-core and never starts the PTY host (HCS-01)', async () => {
    const h = harness()
    expect(h.host.status).toEqual({ kind: 'starting' })
    expect(await h.host.ready).toEqual([TERMINAL])
    await h.host.spawn(PLAN)
    expect(h.calls).toEqual(['hc spawn'])
    expect(h.statuses).toEqual([{ kind: 'herdr' }])
  })

  it('holds a spawn until the choice is made', async () => {
    let release = (): void => {}
    const h = harness({ start: () => new Promise((resolve) => (release = resolve)) })
    const spawned = h.host.spawn(PLAN)
    expect(h.calls).toEqual([])
    release()
    await spawned
    expect(h.calls).toEqual(['hc spawn'])
  })

  it('falls back to the PTY host with the reason and one log line (HCS-26, HCS-29)', async () => {
    const h = harness({ start: () => Promise.reject(new Error('binary missing')) })
    expect(await h.host.ready).toEqual([])
    await h.host.spawn(PLAN)
    expect(h.calls).toEqual(['fallback start', 'fallback spawn'])
    expect(h.host.status).toEqual({ kind: 'fallback', reason: 'binary missing' })
    expect(h.logged).toHaveLength(1)
    expect(h.logged[0]).toContain('binary missing')
  })

  it('lets go of a core whose sessions it could not list, and falls back', async () => {
    const h = harness({ recover: () => Promise.reject(new Error('broken')) })
    await h.host.ready
    expect(h.calls).toEqual(['hc detach', 'fallback start'])
    expect(h.host.status.kind).toBe('fallback')
  })

  it('moves new sessions to the PTY host when herdr-core goes for good', async () => {
    const h = harness()
    await h.host.ready
    h.lose('no answer')
    await h.host.spawn(PLAN)
    expect(h.calls).toEqual(['fallback start', 'fallback spawn'])
    expect(h.statuses.at(-1)).toEqual({ kind: 'fallback', reason: 'no answer' })
  })

  it('Quit ends both owners of terminals (HCS-17)', async () => {
    const h = harness()
    await h.host.ready
    await h.host.shutdown(100)
    expect(h.calls).toEqual(['hc shutdown', 'fallback shutdown'])
  })

  it('Quit in the fallback also ends what an earlier run left in herdr-core (N1)', async () => {
    const h = harness({ start: () => Promise.reject(new Error('binary missing')) })
    await h.host.ready
    await h.host.shutdown(100)
    expect(h.calls).toEqual(['fallback start', 'end leftovers', 'fallback shutdown'])
  })

  it('leaving ends nothing herdr-core runs (HCS-22, HCS-34)', async () => {
    const h = harness()
    await h.host.ready
    await h.host.leave(100)
    expect(h.calls).toEqual(['hc detach', 'fallback shutdown'])
  })

  it('starts nothing once the app is on its way out', async () => {
    let release = (): void => {}
    const h = harness({ start: () => new Promise((resolve) => (release = resolve)) })
    await h.host.leave(100)
    release()
    expect(await h.host.ready).toEqual([])
    expect(h.calls).toEqual(['fallback shutdown', 'hc detach'])
  })
})
