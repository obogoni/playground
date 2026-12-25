import { describe, expect, it } from 'vitest'
import { FakeCore, settle } from './fake-core.test-helper'
import { HcConnection, type HcTransport, type StreamEnd } from './hc-connection'

const SIZE = { cols: 80, rows: 24 }

async function open(core: FakeCore): Promise<HcConnection> {
  return (await HcConnection.open(core.connect(), 1000)).connection
}

function listener(): {
  data: string[]
  ends: StreamEnd[]
  onData(d: string): void
  onEnd(e: StreamEnd): void
} {
  const data: string[] = []
  const ends: StreamEnd[] = []
  return { data, ends, onData: (d) => data.push(d), onEnd: (e) => ends.push(e) }
}

describe('HcConnection', () => {
  it('says hello in framed mode and answers calls after it', async () => {
    const core = new FakeCore()
    const { connection, hello } = await HcConnection.open(core.connect(), 1000)
    expect(hello.version).toBe('0.1.23')
    expect(core.calls[0]).toEqual({ method: 'hello', params: { framed: true } })
    await expect(connection.call('terminal.list', { all: true })).resolves.toEqual({
      terminals: []
    })
  })

  it('gives up on a core that does not answer (HCS-26)', async () => {
    const core = new FakeCore()
    core.silent.add('hello')
    await expect(HcConnection.open(core.connect(), 20)).rejects.toThrow('no answer within 0.02 s')
  })

  it("rejects with hc's own message and kind", async () => {
    const core = new FakeCore()
    const connection = await open(core)
    await expect(connection.call('terminal.get', { terminal: 'x' })).rejects.toMatchObject({
      message: 'no such terminal',
      kind: 'invalid'
    })
  })

  it('streams a terminal from its history on, crediting every byte', async () => {
    const core = new FakeCore()
    const { address } = core.add({ history: 'earlier é' })
    const connection = await open(core)
    const l = listener()
    const stream = await connection.attach(address, SIZE, l)
    core.print(address, ' now')
    stream.write('keys ç')
    stream.resize(100, 30)
    await settle()
    expect(l.data.join('')).toBe('earlier é now')
    expect(core.credited).toBe(Buffer.byteLength('earlier é now'))
    expect(core.terminals.get(address)).toMatchObject({
      typed: 'keys ç',
      resized: [{ cols: 100, rows: 30 }]
    })
  })

  it('tells how a program ended', async () => {
    const core = new FakeCore()
    const { address } = core.add()
    const connection = await open(core)
    const l = listener()
    await connection.attach(address, SIZE, l)
    core.end(address, 'exited', 7)
    await settle()
    expect(l.ends).toEqual([{ reason: 'exited', exitCode: 7, signal: null }])
  })

  it('delivers nothing after a detach, and leaves the terminal running', async () => {
    const core = new FakeCore()
    const { address } = core.add()
    const connection = await open(core)
    const l = listener()
    const stream = await connection.attach(address, SIZE, l)
    stream.close()
    core.print(address, 'later')
    await settle()
    expect(l.data).toEqual([])
    expect(core.terminals.get(address)!.state).toBe('live')
  })

  it('rejects what was waiting when the core goes away, and says so once', async () => {
    const core = new FakeCore()
    const connection = await open(core)
    const closed: string[] = []
    connection.onClose((message) => closed.push(message))
    const waiting = connection.call('terminal.list')
    core.drop('pipe broken')
    await expect(waiting).rejects.toThrow('pipe broken')
    await expect(connection.call('terminal.list')).rejects.toMatchObject({ kind: 'closed' })
    expect(closed).toEqual(['pipe broken'])
    expect(connection.closed).toBe(true)
  })

  it('does not report a close it was asked for', async () => {
    const core = new FakeCore()
    const connection = await open(core)
    const closed: string[] = []
    connection.onClose((message) => closed.push(message))
    connection.close()
    expect(closed).toEqual([])
  })

  it('closes on bytes that are not frames', async () => {
    let feed: (chunk: Buffer) => void = () => {}
    let shut = false
    const transport: HcTransport = {
      write: () => queueMicrotask(() => feed(Buffer.from('{"id":1,"result":{}}\n'))),
      onData: (cb) => (feed = cb),
      onClose: () => {},
      close: () => (shut = true)
    }
    const { connection } = await HcConnection.open(transport, 1000)
    feed(Buffer.alloc(16, 0xff))
    expect(connection.closed).toBe(true)
    expect(shut).toBe(true)
  })
})
