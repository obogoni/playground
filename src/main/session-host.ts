import type { HostStatus } from '../shared/session-host'
import type { PtyHandle, PtyPort, RecoveredTerminal } from './pty-port'
import type { SpawnPlan } from './spawn-plan'
import type { TerminalRecord } from './terminal-record'

/** herdr-core, as the host needs it (`HcPort`). */
export interface OutlivingPort extends PtyPort {
  readonly alive: boolean
  recover(): Promise<RecoveredTerminal[]>
  shutdown(timeoutMs: number): Promise<void>
  detach(): void
}

/** The PTY host process, as the host needs it (`PtyHostClient`). */
export interface FallbackPort extends PtyPort {
  readonly alive: boolean
  start(): void
  shutdown(timeoutMs: number): Promise<void>
}

export interface SessionHostDeps {
  /** Reach herdr-core. `onUnavailable` is called if it later goes away for good. */
  startHc: (onUnavailable: (reason: string) => void) => Promise<OutlivingPort>
  fallback: FallbackPort
  /** End what an earlier run left in herdr-core when herdr-core itself cannot be reached (N1). */
  endLeftovers: () => Promise<void>
  log: (line: string) => void
  onStatus: (status: HostStatus) => void
}

/**
 * Where sessions run (AD-072): herdr-core, whose terminals outlive the app,
 * or, when it cannot run here, the PTY host process, whose terminals end with
 * the app (HCS-26). The choice is made once, at start; losing herdr-core for good
 * later moves new sessions to the PTY host.
 */
export class SessionHost implements PtyPort {
  readonly #deps: SessionHostDeps
  #hc: OutlivingPort | null = null
  #status: HostStatus = { kind: 'starting' }
  #ended = false
  /** Resolves once the choice is made, with the terminals herdr-core still runs. */
  readonly ready: Promise<RecoveredTerminal[]>

  constructor(deps: SessionHostDeps) {
    this.#deps = deps
    this.ready = this.#start()
  }

  get status(): HostStatus {
    return this.#status
  }

  /** True while a process that owns terminals is up, so quit has something to wait for. */
  get alive(): boolean {
    return (this.#hc?.alive ?? false) || this.#deps.fallback.alive
  }

  async spawn(
    plan: SpawnPlan,
    env?: NodeJS.ProcessEnv,
    record?: TerminalRecord
  ): Promise<PtyHandle> {
    await this.ready
    return this.#status.kind === 'herdr'
      ? this.#hc!.spawn(plan, env, record)
      : this.#deps.fallback.spawn(plan, env)
  }

  /** Stop every session and the processes that own them (HCS-17, PTYH-18). */
  async shutdown(timeoutMs: number): Promise<void> {
    this.#ended = true
    const outliving = this.#hc
      ? this.#hc.shutdown(timeoutMs)
      : this.#deps.endLeftovers().catch(() => {})
    await Promise.all([outliving, this.#deps.fallback.shutdown(timeoutMs)])
  }

  /** End the app without ending the sessions herdr-core runs (HCS-22, HCS-34). */
  async leave(timeoutMs: number): Promise<void> {
    this.#ended = true
    this.#hc?.detach()
    await this.#deps.fallback.shutdown(timeoutMs)
  }

  async #start(): Promise<RecoveredTerminal[]> {
    try {
      const hc = await this.#deps.startHc((reason) => this.#fallBack(reason))
      if (this.#ended) {
        // The app is already on its way out: leave the core as it was found.
        hc.detach()
        return []
      }
      this.#hc = hc
      const recovered = await hc.recover()
      this.#setStatus({ kind: 'herdr' })
      return recovered
    } catch (err) {
      this.#hc?.detach()
      this.#hc = null
      this.#fallBack(err instanceof Error ? err.message : String(err))
      return []
    }
  }

  #fallBack(reason: string): void {
    if (this.#ended) return
    this.#deps.log(
      `[session-host] herdr-core is unavailable, sessions run in the PTY host: ${reason}`
    )
    this.#deps.fallback.start()
    this.#setStatus({ kind: 'fallback', reason })
  }

  #setStatus(status: HostStatus): void {
    this.#status = status
    this.#deps.onStatus(status)
  }
}
