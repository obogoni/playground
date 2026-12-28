import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createHookPortStore,
  HOOK_PORT_WAIT_MS,
  startOnProfilePort,
  type HookPortStore
} from './hook-port'

function memory(saved: number | null): HookPortStore & { saved: number | null } {
  const store = {
    saved,
    read: () => store.saved,
    write: (port: number) => {
      store.saved = port
    }
  }
  return store
}

/** A machine where some ports are taken until a given moment. */
function machine(takenUntil: Record<number, number>): {
  start: (port: number) => Promise<{ port: number }>
  now: () => number
  sleep: (ms: number) => Promise<void>
  tried: number[]
} {
  let now = 0
  const tried: number[] = []
  return {
    tried,
    now: () => now,
    sleep: async (ms) => {
      now += ms
    },
    start: async (port) => {
      tried.push(port)
      if ((takenUntil[port] ?? 0) > now) {
        throw Object.assign(new Error('in use'), { code: 'EADDRINUSE' })
      }
      return { port: port === 0 ? 5555 : port }
    }
  }
}

describe('startOnProfilePort (HCS-08, HCS-32)', () => {
  it('takes a free port the first time and keeps it', async () => {
    const store = memory(null)
    const m = machine({})
    expect(await startOnProfilePort(m.start, { ...m, store, log: () => {} })).toEqual({
      port: 5555
    })
    expect(store.saved).toBe(5555)
  })

  it('goes back to the same port', async () => {
    const m = machine({})
    await startOnProfilePort(m.start, { ...m, store: memory(4000), log: () => {} })
    expect(m.tried).toEqual([4000])
  })

  it('waits for the previous instance to let go of it', async () => {
    const store = memory(4000)
    const m = machine({ 4000: 3000 })
    expect(await startOnProfilePort(m.start, { ...m, store, log: () => {} })).toEqual({
      port: 4000
    })
    expect(store.saved).toBe(4000)
  })

  it('moves to a new port after 10 s, and says so', async () => {
    const store = memory(4000)
    const logged: string[] = []
    const m = machine({ 4000: Infinity })
    const started = await startOnProfilePort(m.start, { ...m, store, log: (l) => logged.push(l) })
    expect(started.port).toBe(5555)
    expect(store.saved).toBe(5555)
    expect(m.now()).toBe(HOOK_PORT_WAIT_MS)
    expect(logged).toHaveLength(1)
  })

  it('does not wait on any other failure', async () => {
    const m = machine({})
    const failing = (): Promise<{ port: number }> => Promise.reject(new Error('no network'))
    await expect(
      startOnProfilePort(failing, { ...m, store: memory(4000), log: () => {} })
    ).rejects.toThrow('no network')
  })
})

describe('createHookPortStore', () => {
  let dir: string
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'hook-port-'))))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps the port, creating the folder', () => {
    const store = createHookPortStore(join(dir, 'agent-hooks'))
    expect(store.read()).toBeNull()
    store.write(4321)
    expect(store.read()).toBe(4321)
  })

  it.each(['nope', '{}', '{"port":"4000"}', '{"port":0}', '{"port":70000}'])(
    'reads %s as no port',
    (text) => {
      writeFileSync(join(dir, 'port.json'), text)
      expect(createHookPortStore(dir).read()).toBeNull()
    }
  )
})
