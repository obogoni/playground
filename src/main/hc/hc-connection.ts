import { StringDecoder } from 'node:string_decoder'
import {
  creditPayload,
  encodeFrame,
  FRAME,
  FrameDecoder,
  resizePayload,
  type Frame
} from './hc-frames'

/** The byte pipe to a core: `hc connect`'s stdio in production, a fake in tests. */
export interface HcTransport {
  write(bytes: Uint8Array): void
  onData(cb: (chunk: Buffer) => void): void
  /** The pipe is gone: hc's message when it left one, else ''. Fires once. */
  onClose(cb: (message: string) => void): void
  close(): void
}

/** One JSON-RPC error from hc, with its stable `kind` (`not_found`, `unavailable`, ...). */
export class HcError extends Error {
  constructor(
    message: string,
    readonly kind: string
  ) {
    super(message)
    this.name = 'HcError'
  }
}

/** The connection went away under a call. */
export const CLOSED_KIND = 'closed'

export interface HcHello {
  version: string
  generation: number
}

/** Why a stream ended: hc's CLOSE payload (`exited`, `killed`, `holder_lost`, ...). */
export interface StreamEnd {
  reason: string
  exitCode: number | null
  signal: number | null
}

export interface HcStream {
  write(data: string): void
  resize(cols: number, rows: number): void
  /** Detach: the terminal keeps running. Nothing is delivered afterwards. */
  close(): void
}

export interface StreamListener {
  onData(data: string): void
  onEnd(end: StreamEnd): void
}

interface Pending {
  resolve(result: unknown): void
  reject(err: Error): void
  /** Runs before any later frame is handled, so a stream never loses its first bytes. */
  settle?(result: unknown): void
}

interface Channel {
  decoder: StringDecoder
  listener: StreamListener
}

/**
 * One framed connection to a core: JSON-RPC calls on channel 0 and terminal
 * streams beside it. Every stream byte is credited back as soon as its listener
 * has it, because the listener only appends to a bounded buffer.
 */
export class HcConnection {
  readonly #transport: HcTransport
  readonly #decoder = new FrameDecoder()
  readonly #pending = new Map<number, Pending>()
  readonly #channels = new Map<number, Channel>()
  #nextId = 1
  #framed = false
  #closed = false
  #closeListener: ((message: string) => void) | null = null

  private constructor(transport: HcTransport) {
    this.#transport = transport
    transport.onData((chunk) => this.#onData(chunk))
    transport.onClose((message) => this.#onClose(message))
  }

  /** Handshake; rejects when nothing answers `hello` within `timeoutMs` (HCS-26). */
  static async open(
    transport: HcTransport,
    timeoutMs: number
  ): Promise<{ connection: HcConnection; hello: HcHello }> {
    const connection = new HcConnection(transport)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const hello = await Promise.race([
        connection.call<HcHello>('hello', { framed: true }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new HcError(`no answer within ${timeoutMs / 1000} s`, 'timeout')),
            timeoutMs
          )
        })
      ])
      return { connection, hello }
    } catch (err) {
      connection.close()
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  get closed(): boolean {
    return this.#closed
  }

  /** The connection ended and `close()` did not do it. */
  onClose(cb: (message: string) => void): void {
    this.#closeListener = cb
  }

  call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.#call(method, params) as Promise<T>
  }

  /** A raw stream on a live terminal, starting with its history and screen. */
  attach(
    terminal: string,
    size: { cols: number; rows: number },
    listener: StreamListener
  ): Promise<HcStream> {
    let stream: HcStream | null = null
    return this.#call(
      'terminal.attach',
      { terminal, cols: size.cols, rows: size.rows, history: ATTACH_HISTORY_LINES },
      (result) => {
        const { channel } = result as { channel: number }
        this.#channels.set(channel, { decoder: new StringDecoder('utf8'), listener })
        stream = {
          write: (data) => this.#send(channel, FRAME.DATA, Buffer.from(data, 'utf8')),
          resize: (cols, rows) => this.#send(channel, FRAME.RESIZE, resizePayload(cols, rows)),
          close: () => {
            if (this.#channels.delete(channel)) this.#send(channel, FRAME.CLOSE, NOTHING)
          }
        }
      }
    ).then(() => stream!)
  }

  close(): void {
    if (this.#closed) return
    this.#closeListener = null
    this.#onClose('')
    this.#transport.close()
  }

  #call(
    method: string,
    params: Record<string, unknown>,
    settle?: (result: unknown) => void
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.#closed) {
        reject(new HcError('the connection to herdr-core is closed', CLOSED_KIND))
        return
      }
      const id = this.#nextId++
      this.#pending.set(id, { resolve, reject, settle })
      const message = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method, params }), 'utf8')
      if (this.#framed) this.#send(0, FRAME.DATA, message)
      else this.#transport.write(Buffer.concat([message, NEWLINE]))
    })
  }

  #send(channel: number, kind: number, payload: Uint8Array): void {
    if (!this.#closed) this.#transport.write(encodeFrame(channel, kind, payload))
  }

  #onData(chunk: Buffer): void {
    if (this.#closed) return
    let items: (string | Frame)[]
    try {
      items = this.#decoder.push(chunk)
    } catch (err) {
      this.#onClose(err instanceof Error ? err.message : String(err))
      this.#transport.close()
      return
    }
    for (const item of items) {
      if (typeof item === 'string') {
        this.#framed = true
        this.#onMessage(item)
      } else if (item.channel === 0) {
        if (item.kind === FRAME.DATA) this.#onMessage(item.payload.toString('utf8'))
      } else {
        this.#onStream(item)
      }
    }
  }

  #onMessage(text: string): void {
    const message = JSON.parse(text) as {
      id?: number
      result?: unknown
      error?: { message: string; data?: { kind?: string } }
    }
    const pending = message.id === undefined ? undefined : this.#pending.get(message.id)
    if (!pending) return
    this.#pending.delete(message.id!)
    if (message.error) {
      pending.reject(new HcError(message.error.message, message.error.data?.kind ?? 'error'))
      return
    }
    pending.settle?.(message.result)
    pending.resolve(message.result)
  }

  #onStream({ channel, kind, payload }: Frame): void {
    const open = this.#channels.get(channel)
    // Frames in flight when we detached.
    if (!open) return
    if (kind === FRAME.DATA) {
      this.#send(channel, FRAME.CREDIT, creditPayload(payload.length))
      const text = open.decoder.write(payload)
      if (text !== '') open.listener.onData(text)
    } else if (kind === FRAME.CLOSE) {
      this.#channels.delete(channel)
      open.listener.onEnd(streamEnd(payload))
    }
  }

  #onClose(message: string): void {
    if (this.#closed) return
    this.#closed = true
    this.#channels.clear()
    const pending = [...this.#pending.values()]
    this.#pending.clear()
    for (const p of pending) {
      p.reject(new HcError(message || 'the connection to herdr-core closed', CLOSED_KIND))
    }
    this.#closeListener?.(message)
  }
}

/** Every line hc still has; its own history cap (5 MB per terminal) is what bounds it. */
export const ATTACH_HISTORY_LINES = 1_000_000

const NOTHING = new Uint8Array(0)
const NEWLINE = Buffer.from('\n')

/** An empty CLOSE is hc's answer to a detach, or a core going away. */
function streamEnd(payload: Buffer): StreamEnd {
  try {
    const end = JSON.parse(payload.toString('utf8')) as {
      reason?: string
      exit_code?: number | null
      signal?: number | null
    }
    return {
      reason: end.reason ?? 'closed',
      exitCode: end.exit_code ?? null,
      signal: end.signal ?? null
    }
  } catch {
    return { reason: 'closed', exitCode: null, signal: null }
  }
}
