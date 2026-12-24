import type { SpawnPlan } from './spawn-plan'
import type { PartialRecord, TerminalRecord } from './terminal-record'

export interface PtyExit {
  exitCode: number
  /** Set when the PTY host process died under the PTY (PTYH-22). */
  hostExited?: true
  /** Set when herdr-core lost the terminal (HCS-31). */
  lost?: true
}

/**
 * Live handle on one running PTY. Deliberately tiny — the surface AM2's
 * SessionManager will depend on (mirrors TaskBoard ← WorkItemSource).
 */
export interface PtyHandle {
  /** `reset`: this data repaints the whole terminal, history included, and
   *  replaces everything delivered before it (herdr-sessions design, D3). */
  onData(cb: (data: string, reset?: true) => void): void
  onExit(cb: (e: PtyExit) => void): void
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
  /** Rewrites the record the terminal carries; absent where terminals die with the app. */
  setRecord?(record: TerminalRecord): void
}

/**
 * The seam `SessionManager` spawns PTYs through. In production `SessionHost`
 * serves it: from herdr-core, whose terminals outlive the app (AD-072), or
 * from the PTY host utility process when herdr-core cannot start (AD-053).
 * Resolves once the PTY exists and rejects with the host's error otherwise.
 */
export interface PtyPort {
  spawn(plan: SpawnPlan, env?: NodeJS.ProcessEnv, record?: TerminalRecord): Promise<PtyHandle>
}

/** A terminal an earlier run of the app started, still running (HCS-03, HCS-18). */
export interface RecoveredTerminal {
  handle: PtyHandle
  /** What the terminal says about itself; null when it carries nothing readable. */
  record: PartialRecord | null
  /** The folder it was started in. */
  cwd: string
}
