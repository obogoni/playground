import type { PtyExit, PtyHandle, PtyPort, RecoveredTerminal } from '../pty-port'
import type { SpawnPlan } from '../spawn-plan'
import { buildPtyEnv } from '../terminal-env'
import { decodeRecord, encodeRecord, type TerminalRecord } from '../terminal-record'
import {
  HcConnection,
  type HcHello,
  type HcStream,
  type HcTransport,
  type StreamEnd
} from './hc-connection'
import { isOlder } from './hc-version'

/** How long hc has to answer `hello`, and to come back after it went away (HCS-26, HCS-30). */
export const HC_ANSWER_MS = 10_000
/** Pause between two attempts to reach a core that went away. */
export const HC_RETRY_MS = 250
/** Keys typed while the core is away, kept for when it is back. */
const MAX_BACKLOG_CHARS = 64 * 1024
/** node-pty's default size, which every session has until its pane is laid out. */

/** The label that carries a terminal's record (design D2). */
export const RECORD_LABEL = 'playground'

/** Everything the port asks of the operating system (`hc-process.ts` in production). */
export interface HcShell {
  /** The size terminals have while no app shows them, which outlives the app (D15). */
  size: TerminalSize
  /** Start the core if none runs and open a pipe to it. Rejects with hc's own message. */
  open(): Promise<HcTransport>
  /** Switch the running core, of version `running`, to the shipped build (HCS-23). */
  switchFrom(running: string): Promise<void>
  /** End the processes that left a terminal, or, without one, the whole hc session (D6). */
  sweep(terminal?: string): Promise<void>
}

export interface HcPortDeps {
  shell: HcShell
  /** The version of the hc build the app ships. */
  shipped: string
  log: (line: string, err?: unknown) => void
  /** hc went away and could not be brought back; every terminal was reported lost. */
  onUnavailable: (reason: string) => void
}

export interface TerminalSize {
  cols: number
  rows: number
}

interface HcTerminal {
  address: string
  cwd: string
  cols: number
  rows: number
  state: string
  reason: string | null
  exit_code: number | null
  signal: number | null
  labels: Record<string, string>
}

type Queued = { kind: 'data'; data: string; reset?: true } | { kind: 'exit'; e: PtyExit }

interface Term {
  address: string
  stream: HcStream | null
  /** Bumped by every attach, so a stream that was replaced delivers nothing more. */
  attached: number
  size: { cols: number; rows: number }
  /** Painted at a size the pane has not confirmed yet (D3). */
  provisional: boolean
  backlog: string
  /** `kill()` was asked, so what left the terminal is swept before its exit is told. */
  killed: boolean
  ended: boolean
  queue: Queued[]
  dataCb?: (data: string, reset?: true) => void
  exitCb?: (e: PtyExit) => void
}

/** CLOSE reasons that mean the program is over; anything else is the core going away. */
const ENDED = ['exited', 'signaled', 'killed', 'server_stop', 'host_shutdown']
/** The program did not end by itself: hc lost it (HCS-31). */
const LOST = ['holder_lost', 'stopped_by_restart']

const isFinal = ({ reason }: StreamEnd): boolean => ENDED.includes(reason) || LOST.includes(reason)

/**
 * `PtyPort` over herdr-core (AD-072): every session is a terminal of the
 * profile's own core, which outlives the app. Keeps one stream per terminal
 * and brings connection, streams and pending keys back when the core restarts.
 */
export class HcPort implements PtyPort {
  readonly #deps: HcPortDeps
  #connection: HcConnection
  readonly #terms = new Map<string, Term>()
  /** Told to stop or to let go; nothing is started or reconnected any more. */
  #closing = false
  /** hc went away and did not come back. */
  #gone = false

  private constructor(deps: HcPortDeps, connection: HcConnection) {
    this.#deps = deps
    this.#connection = connection
    this.#watch(connection)
  }

  /**
   * Reach the profile's core, starting it if needed, and bring it to the
   * shipped build (HCS-23). Rejects when hc cannot run here (HCS-26).
   */
  static async start(deps: HcPortDeps): Promise<HcPort> {
    let { connection, hello } = await openConnection(deps.shell)
    if (isOlder(hello.version, deps.shipped)) {
      connection.close()
      try {
        await deps.shell.switchFrom(hello.version)
      } catch (err) {
        // Its sessions go on in the core that runs; the next start tries again (HCS-24).
        deps.log(`[hc] could not switch from ${hello.version} to ${deps.shipped}`, err)
      }
      ;({ connection, hello } = await openConnection(deps.shell))
      deps.log(`[hc] running ${hello.version}`)
    }
    return new HcPort(deps, connection)
  }

  /** False once it was told to stop or to let go. */
  get alive(): boolean {
    return !this.#closing
  }

  /** The terminals earlier runs of the app left running, each with a live handle. */
  async recover(): Promise<RecoveredTerminal[]> {
    const { terminals } = await this.#connection.call<{ terminals: HcTerminal[] }>(
      'terminal.list',
      { all: true }
    )
    const recovered: RecoveredTerminal[] = []
    for (const terminal of terminals) {
      if (terminal.state !== 'live') {
        this.#forget(terminal.address)
        continue
      }
      const size = { cols: terminal.cols, rows: terminal.rows }
      const term = this.#track(terminal.address, size)
      term.provisional = true
      try {
        await this.#attach(term)
      } catch (err) {
        // It ended between the list and the attach.
        this.#terms.delete(terminal.address)
        this.#deps.log(`[hc] could not attach ${terminal.address}`, err)
        continue
      }
      recovered.push({
        handle: this.#handle(term),
        record: decodeRecord(terminal.labels[RECORD_LABEL]),
        cwd: terminal.cwd
      })
    }
    return recovered
  }

  async spawn(
    plan: SpawnPlan,
    env?: NodeJS.ProcessEnv,
    record?: TerminalRecord
  ): Promise<PtyHandle> {
    // The pane's size when it is known, so what the program prints first is not
    // written again at another one.
    const size = this.#deps.shell.size
    const { address } = await this.#connection.call<HcTerminal>('terminal.run', {
      argv: [plan.file, ...plan.args],
      cwd: plan.cwd,
      env: programEnv({ ...process.env, ...env }),
      size,
      no_parent: true,
      no_notify: true,
      labels: record ? { [RECORD_LABEL]: encodeRecord(record) } : {}
    })
    const term = this.#track(address, size)
    try {
      await this.#attach(term)
    } catch (err) {
      // Nothing may run that the app cannot show (N2).
      this.#terms.delete(address)
      this.#connection.call('terminal.kill', { terminal: address }).catch(() => {})
      throw err
    }
    return this.#handle(term)
  }

  /**
   * Quit: end every terminal and the core, and whatever left them (HCS-17).
   * The core is asked first; at the deadline the sweep ends it too.
   */
  async shutdown(timeoutMs: number): Promise<void> {
    if (this.#closing) return
    this.#closing = true
    const connection = this.#connection
    let timer: ReturnType<typeof setTimeout> | undefined
    const gone = new Promise<void>((resolve) => connection.onClose(() => resolve()))
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
    // The core closes the connection when its process exits.
    const stopped = connection
      .call('server.stop')
      .then(() => gone)
      .catch((err) => this.#deps.log('[hc] server.stop failed', err))
    if (!this.#gone) await Promise.race([stopped, deadline])
    clearTimeout(timer)
    connection.close()
    await this.#deps.shell
      .sweep()
      .catch((err) => this.#deps.log('[hc] ending leftover processes failed', err))
  }

  /** Leave every terminal running and let go of them (HCS-22, HCS-34). */
  detach(): void {
    this.#closing = true
    this.#connection.close()
  }

  #track(address: string, size: { cols: number; rows: number }): Term {
    const term: Term = {
      address,
      stream: null,
      attached: 0,
      size,
      provisional: false,
      backlog: '',
      killed: false,
      ended: false,
      queue: []
    }
    this.#terms.set(address, term)
    return term
  }

  /** Open a stream at the term's size. With `reset` its first bytes replace what was delivered. */
  async #attach(term: Term, reset = false): Promise<void> {
    const attach = ++term.attached
    const previous = term.stream
    const { cols, rows } = term.size
    let first = reset
    let stream: HcStream
    try {
      stream = await this.#connection.attach(
        term.address,
        { cols, rows },
        {
          onData: (data) => {
            if (attach !== term.attached) return
            deliver(term, first ? { kind: 'data', data, reset: true } : { kind: 'data', data })
            first = false
          },
          onEnd: (end) => {
            // The program's end counts whichever stream tells it first.
            if (attach === term.attached || isFinal(end)) this.#onStreamEnd(term, end)
          }
        }
      )
    } catch (err) {
      // The stream it was to replace, if any, goes on.
      if (attach === term.attached) term.attached--
      throw err
    }
    if (attach !== term.attached || term.ended) {
      stream.close()
      return
    }
    previous?.close()
    term.stream = stream
    if (term.size.cols !== cols || term.size.rows !== rows) {
      stream.resize(term.size.cols, term.size.rows)
    }
    if (term.backlog !== '') {
      stream.write(term.backlog)
      term.backlog = ''
    }
  }

  #handle(term: Term): PtyHandle {
    return {
      onData: (cb) => {
        term.dataCb = cb
        flush(term)
      },
      onExit: (cb) => {
        term.exitCb = cb
        flush(term)
      },
      write: (data) => {
        if (term.ended) return
        if (term.stream) term.stream.write(data)
        else if (term.backlog.length + data.length <= MAX_BACKLOG_CHARS) term.backlog += data
      },
      resize: (cols, rows) => this.#resize(term, cols, rows),
      kill: () => this.#kill(term),
      setRecord: (record) => {
        if (term.ended || this.#closing) return
        this.#connection
          .call('terminal.label', {
            terminal: term.address,
            labels: { [RECORD_LABEL]: encodeRecord(record) }
          })
          .catch((err) => this.#deps.log(`[hc] could not label ${term.address}`, err))
      }
    }
  }

  #resize(term: Term, cols: number, rows: number): void {
    if (term.ended) return
    const same = term.size.cols === cols && term.size.rows === rows
    const provisional = term.provisional
    term.provisional = false
    this.#deps.shell.size = { cols, rows }
    if (same) return
    term.size = { cols, rows }
    if (provisional && term.stream) {
      // The lines on screen were wrapped for another width: paint them again (D3).
      this.#attach(term, true).catch((err) =>
        this.#deps.log(`[hc] could not repaint ${term.address}`, err)
      )
      return
    }
    term.stream?.resize(cols, rows)
  }

  #kill(term: Term): void {
    if (term.ended || term.killed) return
    term.killed = true
    this.#connection
      .call('terminal.kill', { terminal: term.address })
      .catch((err) => this.#deps.log(`[hc] could not kill ${term.address}`, err))
  }

  #onStreamEnd(term: Term, end: StreamEnd): void {
    if (isFinal(end)) {
      this.#finish(term, end)
      return
    }
    // The core let the stream go without the program ending: it is restarting,
    // and the connection's own end is what brings the stream back. If the
    // connection stays, ask what became of the terminal.
    term.stream = null
    void this.#recheck(term)
  }

  async #recheck(term: Term): Promise<void> {
    const connection = this.#connection
    try {
      const now = await connection.call<HcTerminal>('terminal.get', { terminal: term.address })
      if (now.state === 'live') await this.#attach(term, true)
      else this.#finish(term, endOf(now))
    } catch (err) {
      if (!connection.closed) this.#deps.log(`[hc] lost the stream of ${term.address}`, err)
    }
  }

  #finish(term: Term, end: StreamEnd): void {
    if (term.ended) return
    term.ended = true
    term.stream = null
    this.#terms.delete(term.address)
    const e: PtyExit = {
      exitCode: end.exitCode ?? (end.signal === null ? -1 : 128 + end.signal),
      ...(LOST.includes(end.reason) ? { lost: true as const } : {})
    }
    const tell = (): void => deliver(term, { kind: 'exit', e })
    if (term.killed && !this.#closing) {
      // Stop means everything the terminal started is gone (HCS-19).
      this.#deps.shell
        .sweep(term.address)
        .catch((err) => this.#deps.log(`[hc] ending what ${term.address} left failed`, err))
        .then(tell)
    } else {
      tell()
    }
    this.#forget(term.address)
  }

  /** Drop a finished terminal's record from the core (D4). */
  #forget(address: string): void {
    if (this.#closing || this.#gone) return
    this.#connection.call('terminal.rm', { terminal: address }).catch(() => {})
  }

  #watch(connection: HcConnection): void {
    connection.onClose((message) => {
      if (this.#closing) return
      for (const term of this.#terms.values()) term.stream = null
      this.#deps.log(`[hc] connection lost${message ? `: ${message}` : ''}; reconnecting`)
      void this.#reconnect()
    })
  }

  /** The core stopped under us: start it again and take every terminal back (HCS-30). */
  async #reconnect(): Promise<void> {
    const deadline = Date.now() + HC_ANSWER_MS
    let failure: unknown
    while (!this.#closing && Date.now() < deadline) {
      try {
        const { connection } = await openConnection(this.#deps.shell, deadline - Date.now())
        if (this.#closing) {
          connection.close()
          return
        }
        this.#connection = connection
        await this.#takeBack(connection)
        this.#watch(connection)
        // It may have gone again before anyone watched.
        if (!connection.closed) return
      } catch (err) {
        failure = err
        this.#connection.close()
      }
      await new Promise((resolve) => setTimeout(resolve, HC_RETRY_MS))
    }
    if (this.#closing) return
    this.#gone = true
    const reason = failure instanceof Error ? failure.message : 'no answer'
    this.#deps.log(`[hc] herdr-core did not come back: ${reason}`)
    for (const term of [...this.#terms.values()]) {
      this.#finish(term, { reason: 'holder_lost', exitCode: null, signal: null })
    }
    this.#deps.onUnavailable(reason)
  }

  async #takeBack(connection: HcConnection): Promise<void> {
    const { terminals } = await connection.call<{ terminals: HcTerminal[] }>('terminal.list', {
      all: true
    })
    const byAddress = new Map(terminals.map((t) => [t.address, t]))
    for (const term of [...this.#terms.values()]) {
      const now = byAddress.get(term.address)
      if (now?.state === 'live') {
        await this.#attach(term, true)
        if (term.killed) {
          term.killed = false
          this.#kill(term)
        }
      } else {
        this.#finish(
          term,
          now ? endOf(now) : { reason: 'holder_lost', exitCode: null, signal: null }
        )
      }
    }
  }
}

async function openConnection(
  shell: HcShell,
  timeoutMs = HC_ANSWER_MS
): Promise<{ connection: HcConnection; hello: HcHello }> {
  return HcConnection.open(await shell.open(), timeoutMs)
}

function endOf(terminal: HcTerminal): StreamEnd {
  return {
    reason: terminal.reason ?? 'exited',
    exitCode: terminal.exit_code,
    signal: terminal.signal
  }
}

/**
 * The environment an agent had in the PTY host (PTYH-09), minus the variables
 * of an hc terminal the app itself was started from. hc fills in a
 * `TERM_PROGRAM` of its own unless one is given, and Claude Code changes its key
 * handling on it (see `terminal-env.ts`), so it is given blank. So is
 * `XDG_CONFIG_HOME`, which means unset, or programs would read the core's (D15).
 */
export function programEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const own = Object.fromEntries(
    Object.entries(env).filter(([key, value]) => value !== undefined && !/^HC_/i.test(key))
  )
  return buildPtyEnv({
    TERM_PROGRAM: '',
    TERM_PROGRAM_VERSION: '',
    XDG_CONFIG_HOME: '',
    ...own
  })
}

function deliver(term: Term, event: Queued): void {
  term.queue.push(event)
  flush(term)
}

/** Deliver queued events in arrival order, stopping at the first one with no listener yet. */
function flush(term: Term): void {
  while (term.queue.length > 0) {
    const head = term.queue[0]
    if (head.kind === 'data') {
      if (!term.dataCb) return
      term.queue.shift()
      term.dataCb(head.data, head.reset)
    } else {
      if (!term.exitCb) return
      term.queue.shift()
      term.exitCb(head.e)
    }
  }
}
