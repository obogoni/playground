import type { HcTransport } from './hc-connection'
import { encodeFrame, FRAME, HEADER_BYTES } from './hc-frames'

export interface FakeTerminal {
  address: string
  argv: string[]
  cwd: string
  env: Record<string, string>
  cols: number
  rows: number
  state: 'live' | 'exited'
  reason: string | null
  exit_code: number | null
  signal: number | null
  labels: Record<string, string>
  /** Everything the program printed; a stream starts with it. */
  history: string
  /** What the viewers typed. */
  typed: string
  /** What `terminal.attach` was asked for, in order. */
  attached: { cols: number; rows: number }[]
  resized: { cols: number; rows: number }[]
}

/**
 * A herdr-core made of memory: it speaks the framed protocol over fake pipes,
 * keeps its terminals when a pipe drops, and answers in a later turn, as hc does.
 */
export class FakeCore {
  version = '0.1.23'
  readonly terminals = new Map<string, FakeTerminal>()
  readonly calls: { method: string; params: Record<string, unknown> }[] = []
  /** Methods that answer an error instead. */
  readonly failing = new Map<string, string>()
  /** Methods that never answer. */
  readonly silent = new Set<string>()
  credited = 0
  #next = 1
  #pipe: Pipe | null = null

  methods = (): string[] => this.calls.map((c) => c.method)

  connect(): HcTransport {
    const pipe = new Pipe(this)
    this.#pipe = pipe
    return pipe
  }

  add(over: Partial<FakeTerminal> = {}): FakeTerminal {
    const terminal: FakeTerminal = {
      address: `t${this.#next++}`,
      argv: [],
      cwd: '/work',
      env: {},
      cols: 80,
      rows: 24,
      state: 'live',
      reason: null,
      exit_code: null,
      signal: null,
      labels: {},
      history: '',
      typed: '',
      attached: [],
      resized: [],
      ...over
    }
    this.terminals.set(terminal.address, terminal)
    return terminal
  }

  /** The program prints. */
  print(address: string, text: string): void {
    this.terminals.get(address)!.history += text
    this.#pipe?.toViewers(address, FRAME.DATA, Buffer.from(text))
  }

  /** The program ends, or hc loses it. */
  end(
    address: string,
    reason: string,
    exitCode: number | null,
    signal: number | null = null
  ): void {
    Object.assign(this.terminals.get(address)!, {
      state: 'exited',
      reason,
      exit_code: exitCode,
      signal
    })
    const payload = Buffer.from(JSON.stringify({ reason, exit_code: exitCode, signal }))
    this.#pipe?.toViewers(address, FRAME.CLOSE, payload)
  }

  /** The core goes away under the app. */
  drop(message = ''): void {
    this.#pipe?.closed(message)
  }

  handle(method: string, params: Record<string, unknown>, pipe: Pipe): unknown {
    this.calls.push({ method, params })
    const failure = this.failing.get(method)
    if (failure !== undefined) throw new Error(failure)
    const at = this.terminals.get(params.terminal as string)
    switch (method) {
      case 'hello':
        return { version: this.version, generation: 1 }
      case 'terminal.run': {
        const size = params.size as { cols: number; rows: number }
        return this.add({
          argv: params.argv as string[],
          cwd: params.cwd as string,
          env: params.env as Record<string, string>,
          labels: params.labels as Record<string, string>,
          ...size
        })
      }
      case 'terminal.list':
        return { terminals: [...this.terminals.values()] }
      case 'terminal.get':
        if (!at) throw new Error('no such terminal')
        return at
      case 'terminal.attach': {
        if (at?.state !== 'live') throw new Error('not live')
        const size = { cols: params.cols as number, rows: params.rows as number }
        at.attached.push(size)
        return { channel: pipe.open(at) }
      }
      case 'terminal.kill':
        this.end(at!.address, 'killed', null, 1)
        return {}
      case 'terminal.rm':
        this.terminals.delete(params.terminal as string)
        return {}
      case 'terminal.label':
        Object.assign(at!.labels, params.labels)
        return at
      case 'server.stop':
        setTimeout(() => this.drop(), 0)
        return {}
    }
    throw new Error(`unknown method ${method}`)
  }
}

/** One connection to the fake core. */
class Pipe implements HcTransport {
  #data: (chunk: Buffer) => void = () => {}
  #close: (message: string) => void = () => {}
  #channels = new Map<number, FakeTerminal>()
  #next = 1
  #open = true

  constructor(private readonly core: FakeCore) {}

  onData(cb: (chunk: Buffer) => void): void {
    this.#data = cb
  }
  onClose(cb: (message: string) => void): void {
    this.#close = cb
  }
  close(): void {
    this.#open = false
  }
  closed(message: string): void {
    if (!this.#open) return
    this.#open = false
    this.#close(message)
  }
  open(terminal: FakeTerminal): number {
    const channel = this.#next++
    this.#channels.set(channel, terminal)
    return channel
  }
  toViewers(address: string, kind: number, payload: Buffer): void {
    for (const [channel, terminal] of [...this.#channels]) {
      if (terminal.address !== address) continue
      if (kind === FRAME.CLOSE) this.#channels.delete(channel)
      this.#send(encodeFrame(channel, kind, payload))
    }
  }

  write(bytes: Uint8Array): void {
    if (!this.#open) return
    const buffer = Buffer.from(bytes)
    if (buffer[0] === 0x7b) {
      this.#request(buffer.toString(), false)
      return
    }
    const channel = buffer.readUInt32LE(0)
    const kind = buffer.readUInt8(4)
    const payload = buffer.subarray(HEADER_BYTES)
    if (channel === 0) {
      this.#request(payload.toString(), true)
      return
    }
    const terminal = this.#channels.get(channel)
    if (!terminal) return
    if (kind === FRAME.DATA) terminal.typed += payload.toString()
    if (kind === FRAME.CREDIT) this.core.credited += payload.readUInt32LE(0)
    if (kind === FRAME.CLOSE) this.#channels.delete(channel)
    if (kind === FRAME.RESIZE) {
      terminal.resized.push({ cols: payload.readUInt16LE(0), rows: payload.readUInt16LE(2) })
    }
  }

  #request(text: string, framed: boolean): void {
    const { id, method, params } = JSON.parse(text) as {
      id: number
      method: string
      params: Record<string, unknown>
    }
    setTimeout(() => {
      if (!this.#open) return
      let answer: Record<string, unknown>
      const before = this.#next
      try {
        answer = { id, result: this.core.handle(method, params, this) }
      } catch (err) {
        answer = { id, error: { message: (err as Error).message, data: { kind: 'invalid' } } }
      }
      if (this.core.silent.has(method)) return
      const message = Buffer.from(JSON.stringify(answer))
      this.#send(framed ? encodeFrame(0, FRAME.DATA, message) : Buffer.concat([message, NEWLINE]))
      // A new stream paints what is there already.
      const opened = this.#next > before ? this.#channels.get(before) : undefined
      if (opened?.history) {
        this.#send(encodeFrame(before, FRAME.DATA, Buffer.from(opened.history)))
      }
    }, 0)
  }

  #send(bytes: Buffer): void {
    if (this.#open) this.#data(bytes)
  }
}

const NEWLINE = Buffer.from('\n')

/** Let every answer already on its way arrive. */
export const settle = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms))
