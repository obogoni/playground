import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtyExit, PtyHandle } from '../pty-port'
import { encodeRecord, type TerminalRecord } from '../terminal-record'
import { FakeCore, settle } from './fake-core.test-helper'
import { HcPort, programEnv, RECORD_LABEL, type HcShell } from './hc-port'

const PLAN = { file: '/bin/sh', args: ['-c', 'claude'], cwd: '/work', autoCommand: 'claude' }
const RECORD: TerminalRecord = {
  session: { id: 's1', agent: 'Claude', cwd: '/work', title: 'First' },
  token: 'tok',
  hookPort: 4000
}

interface Harness {
  core: FakeCore
  shell: HcShell & {
    switched: string[]
    swept: (string | undefined)[]
    opens: number
    refuse?: string
  }
  logged: string[]
  gone: string[]
  start(shipped?: string): Promise<HcPort>
}

function harness(): Harness {
  const core = new FakeCore()
  const shell: Harness['shell'] = {
    switched: [],
    swept: [],
    opens: 0,
    size: { cols: 80, rows: 24 },
    open: async () => {
      shell.opens++
      if (shell.refuse) throw new Error(shell.refuse)
      return core.connect()
    },
    switchFrom: async (running) => {
      shell.switched.push(running)
      core.version = '0.1.23'
    },
    sweep: async (terminal) => {
      shell.swept.push(terminal)
    }
  }
  const logged: string[] = []
  const gone: string[] = []
  return {
    core,
    shell,
    logged,
    gone,
    start: (shipped = '0.1.23') =>
      HcPort.start({
        shell,
        shipped,
        log: (line, err) => logged.push(err instanceof Error ? `${line}: ${err.message}` : line),
        onUnavailable: (reason) => gone.push(reason)
      })
  }
}

function watch(handle: PtyHandle): { text: () => string; resets: number; exits: PtyExit[] } {
  let text = ''
  const seen = { text: () => text, resets: 0, exits: [] as PtyExit[] }
  handle.onData((data, reset) => {
    if (reset) {
      seen.resets++
      text = ''
    }
    text += data
  })
  handle.onExit((e) => seen.exits.push(e))
  return seen
}

afterEach(() => vi.useRealTimers())

describe('HcPort.spawn (HCS-01)', () => {
  it('runs the plan as a terminal that carries its record', async () => {
    const h = harness()
    const port = await h.start()
    const handle = await port.spawn(PLAN, { PLAYGROUND_ACTIVITY_TOKEN: 'tok' }, RECORD)
    const [terminal] = [...h.core.terminals.values()]
    expect(terminal.argv).toEqual(['/bin/sh', '-c', 'claude'])
    expect(terminal.cwd).toBe('/work')
    expect(terminal.env.PLAYGROUND_ACTIVITY_TOKEN).toBe('tok')
    expect(terminal.labels).toEqual({ [RECORD_LABEL]: encodeRecord(RECORD) })
    const seen = watch(handle)
    h.core.print(terminal.address, 'hi')
    handle.write('keys')
    await settle()
    expect(seen.text()).toBe('hi')
    expect(terminal.typed).toBe('keys')
  })

  it("rejects with hc's message when the program cannot start", async () => {
    const h = harness()
    const port = await h.start()
    h.core.failing.set('terminal.run', 'cannot start "/bin/sh": No such file or directory')
    await expect(port.spawn(PLAN)).rejects.toThrow('No such file or directory')
  })

  it('leaves no terminal running that it could not show (N2)', async () => {
    const h = harness()
    const port = await h.start()
    h.core.failing.set('terminal.attach', 'no')
    await expect(port.spawn(PLAN)).rejects.toThrow('no')
    await settle()
    expect(h.core.methods()).toContain('terminal.kill')
  })

  it('reports the exit code and drops the finished terminal', async () => {
    const h = harness()
    const port = await h.start()
    const seen = watch(await port.spawn(PLAN))
    const [address] = h.core.terminals.keys()
    h.core.print(address, 'bye')
    h.core.end(address, 'exited', 7)
    await settle()
    expect(seen.text()).toBe('bye')
    expect(seen.exits).toEqual([{ exitCode: 7 }])
    expect(h.core.terminals.size).toBe(0)
  })

  it('says when hc lost the terminal (HCS-31)', async () => {
    const h = harness()
    const port = await h.start()
    const seen = watch(await port.spawn(PLAN))
    h.core.end([...h.core.terminals.keys()][0], 'holder_lost', null)
    await settle()
    expect(seen.exits).toEqual([{ exitCode: -1, lost: true }])
  })

  it('rewrites the record on its terminal', async () => {
    const h = harness()
    const handle = await (await h.start()).spawn(PLAN, {}, RECORD)
    const renamed = { ...RECORD, session: { ...RECORD.session, title: 'Renamed' } }
    handle.setRecord!(renamed)
    await settle()
    const [terminal] = [...h.core.terminals.values()]
    expect(terminal.labels[RECORD_LABEL]).toBe(encodeRecord(renamed))
  })
})

describe('HcPort stop (HCS-19)', () => {
  it('kills once, ends what left the terminal, then tells the exit', async () => {
    const h = harness()
    const port = await h.start()
    const handle = await port.spawn(PLAN)
    const [address] = h.core.terminals.keys()
    let sweptWhenTold: number | null = null
    handle.onExit(() => (sweptWhenTold = h.shell.swept.length))
    handle.kill()
    handle.kill()
    await settle()
    expect(h.core.methods().filter((m) => m === 'terminal.kill')).toHaveLength(1)
    expect(h.shell.swept).toEqual([address])
    expect(sweptWhenTold).toBe(1)
  })
})

describe('HcPort.recover (HCS-03, HCS-06, HCS-18)', () => {
  it('takes back the live terminals with their records and history', async () => {
    const h = harness()
    h.core.add({ labels: { [RECORD_LABEL]: encodeRecord(RECORD) }, history: 'before\r\n' })
    h.core.add({ labels: { [RECORD_LABEL]: 'not json' }, cwd: '/other' })
    const recovered = await (await h.start()).recover()
    expect(recovered.map((r) => [r.record?.session.id, r.cwd])).toEqual([
      ['s1', '/work'],
      [undefined, '/other']
    ])
    expect(recovered[1].record).toBeNull()
    const seen = watch(recovered[0].handle)
    await settle()
    expect(seen.text()).toBe('before\r\n')
    expect(h.core.methods()).not.toContain('terminal.run')
  })

  it('drops the ones that ended while the app was closed', async () => {
    const h = harness()
    h.core.add({ state: 'exited', reason: 'exited', exit_code: 0 })
    expect(await (await h.start()).recover()).toEqual([])
    await settle()
    expect(h.core.terminals.size).toBe(0)
  })

  it('leaves out one that ended between the list and the attach', async () => {
    const h = harness()
    h.core.add()
    h.core.failing.set('terminal.attach', 'not live')
    expect(await (await h.start()).recover()).toEqual([])
  })

  it('paints again at the size of the pane, replacing what it delivered (HCS-04)', async () => {
    const h = harness()
    const terminal = h.core.add({ history: 'line\r\n' })
    const [{ handle }] = await (await h.start()).recover()
    const seen = watch(handle)
    await settle()
    handle.resize(120, 40)
    handle.resize(121, 40)
    await settle()
    expect(terminal.attached).toEqual([
      { cols: 80, rows: 24 },
      { cols: 120, rows: 40 }
    ])
    expect(terminal.resized.at(-1)).toEqual({ cols: 121, rows: 40 })
    expect(seen.resets).toBe(1)
    expect(seen.text()).toBe('line\r\n')
    h.core.print(terminal.address, 'more')
    await settle()
    expect(seen.text()).toBe('line\r\nmore')
  })

  it('keeps the size of the pane for when no app shows a terminal, and for new ones (D15)', async () => {
    const h = harness()
    const port = await h.start()
    ;(await port.spawn(PLAN)).resize(137, 38)
    expect(h.shell.size).toEqual({ cols: 137, rows: 38 })
    const next = await port.spawn(PLAN)
    next.resize(137, 38)
    await settle()
    const terminal = [...h.core.terminals.values()][1]
    expect(terminal.attached).toEqual([{ cols: 137, rows: 38 }])
    expect(terminal.resized).toEqual([])
  })

  it('does not paint again for a pane of the same size', async () => {
    const h = harness()
    const terminal = h.core.add()
    const [{ handle }] = await (await h.start()).recover()
    handle.resize(80, 24)
    handle.resize(100, 24)
    await settle()
    expect(terminal.attached).toHaveLength(1)
    expect(terminal.resized).toEqual([{ cols: 100, rows: 24 }])
  })
})

describe('HcPort when the core goes away (HCS-30)', () => {
  it('starts it again and goes on, with the keys typed meanwhile', async () => {
    const h = harness()
    const port = await h.start()
    const handle = await port.spawn(PLAN)
    const seen = watch(handle)
    const [terminal] = [...h.core.terminals.values()]
    h.core.print(terminal.address, 'one ')
    await settle()
    h.core.drop('gone')
    handle.write('typed away')
    h.core.print(terminal.address, 'two ')
    await settle(30)
    h.core.print(terminal.address, 'three')
    await settle()
    expect(h.shell.opens).toBe(2)
    expect(seen.resets).toBe(1)
    expect(seen.text()).toBe('one two three')
    expect(terminal.typed).toBe('typed away')
    expect(seen.exits).toEqual([])
    expect(h.gone).toEqual([])
  })

  it('reports what ended or vanished meanwhile', async () => {
    const h = harness()
    const port = await h.start()
    const ended = watch(await port.spawn(PLAN))
    const vanished = watch(await port.spawn(PLAN))
    const [first, second] = h.core.terminals.keys()
    h.core.drop()
    h.core.end(first, 'exited', 3)
    h.core.terminals.delete(second)
    await settle(30)
    expect(ended.exits).toEqual([{ exitCode: 3 }])
    expect(vanished.exits).toEqual([{ exitCode: -1, lost: true }])
  })

  it('gives up after 10 s, ending every session as lost', async () => {
    const h = harness()
    const port = await h.start()
    const seen = watch(await port.spawn(PLAN))
    vi.useFakeTimers()
    h.shell.refuse = 'binary blocked'
    h.core.drop()
    await vi.advanceTimersByTimeAsync(9_000)
    expect(seen.exits).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(seen.exits).toEqual([{ exitCode: -1, lost: true }])
    expect(h.gone).toEqual(['binary blocked'])
  })
})

describe('HcPort.start switches an older core (HCS-23, HCS-24)', () => {
  it('switches to the shipped build and goes on in it', async () => {
    const h = harness()
    h.core.version = '0.1.22'
    h.core.add()
    const port = await h.start('0.1.23')
    expect(h.shell.switched).toEqual(['0.1.22'])
    expect(await port.recover()).toHaveLength(1)
  })

  it.each(['0.1.23', '0.2.0'])('leaves %s alone', async (version) => {
    const h = harness()
    h.core.version = version
    await h.start('0.1.23')
    expect(h.shell.switched).toEqual([])
  })

  it('keeps the running core when the switch fails, and logs why', async () => {
    const h = harness()
    h.core.version = '0.1.22'
    h.core.add()
    h.shell.switchFrom = () => Promise.reject(new Error('handoff refused'))
    const port = await h.start('0.1.23')
    expect(await port.recover()).toHaveLength(1)
    expect(h.logged[0]).toBe('[hc] could not switch from 0.1.22 to 0.1.23: handoff refused')
  })
})

describe('HcPort at the end of the app', () => {
  it('Quit stops the core, then sweeps the whole session (HCS-17)', async () => {
    const h = harness()
    const port = await h.start()
    await port.spawn(PLAN)
    await port.shutdown(1000)
    expect(h.core.methods()).toContain('server.stop')
    expect(h.shell.swept).toEqual([undefined])
    expect(port.alive).toBe(false)
    await settle(300)
    expect(h.shell.opens).toBe(1)
  })

  it('sweeps at the deadline when the core does not answer', async () => {
    const h = harness()
    const port = await h.start()
    h.core.silent.add('server.stop')
    h.core.failing.set('server.stop', 'stuck')
    await port.shutdown(20)
    expect(h.shell.swept).toEqual([undefined])
  })

  it('leaving touches no terminal (HCS-22, HCS-34)', async () => {
    const h = harness()
    const port = await h.start()
    const seen = watch(await port.spawn(PLAN))
    const before = h.core.methods().length
    port.detach()
    await settle(300)
    expect(h.core.methods()).toHaveLength(before)
    expect([...h.core.terminals.values()][0].state).toBe('live')
    expect(seen.exits).toEqual([])
    expect(h.shell.opens).toBe(1)
  })
})

describe('programEnv', () => {
  it("passes the app's environment on, without hc's marks, and hides hc's TERM_PROGRAM", () => {
    const env = programEnv({
      PATH: '/bin',
      HC_SESSION: 'outer',
      hc_terminal_id: 'x',
      NONE: undefined
    })
    expect(env.PATH).toBe('/bin')
    expect(env).not.toHaveProperty('HC_SESSION')
    expect(env).not.toHaveProperty('hc_terminal_id')
    expect(env).not.toHaveProperty('NONE')
    expect(env.TERM_PROGRAM ?? '').toBe('')
    // The core has settings of the app's own (D15), which programs must not read.
    expect(env.XDG_CONFIG_HOME).toBe('')
    expect(programEnv({ XDG_CONFIG_HOME: '/c' }).XDG_CONFIG_HOME).toBe('/c')
  })
})
