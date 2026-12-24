import { stat } from 'node:fs/promises'
import type { PanelChanged } from '../shared/panel'
import { BATCH_MS, type Scheduler } from './file-watcher'

/** How often the file on screen is looked at. */
export const POLL_MS = 500

export interface PanelWatcherDeps {
  schedule: Scheduler
  /** What tells one version of the file at the path from another; null when no file is there. */
  look: (path: string) => Promise<string | null>
  emit: (event: PanelChanged) => void
}

/**
 * Follows the one file the panel shows (file-panel-watch AC 1..3, 7, 8).
 *
 * The file is looked at on a timer rather than watched (AD-075): on Windows a
 * watch holds the file's folder open, and no folder above it can be renamed
 * while it does. A new version counts once two looks `BATCH_MS` apart agree on
 * it, so a burst of writes is read once, after the last (AC 2), and a file
 * replaced in two steps is never taken for a deleted one.
 */
export class PanelWatcher {
  private readonly deps: PanelWatcherDeps
  private cancel: (() => void) | null = null
  /** Bumped on every selection, so an answer that outlives it is dropped. */
  private generation = 0

  constructor(deps: PanelWatcherDeps) {
    this.deps = deps
  }

  /**
   * Follows this file and nothing else; `null` stops. The last request wins.
   * Resolves once the file was looked at: what is written later is noticed.
   */
  async select(path: string | null): Promise<void> {
    const generation = ++this.generation
    this.cancel?.()
    this.cancel = null
    if (path === null) return
    const first = await this.look(path)
    if (generation === this.generation) this.lookIn(POLL_MS, path, first, first)
  }

  /** `told` is the version the panel knows about; `last` is what the last look saw. */
  private lookIn(ms: number, path: string, told: string | null, last: string | null): void {
    const generation = this.generation
    this.cancel = this.deps.schedule.after(ms, () => {
      this.cancel = null
      void this.look(path).then((now) => {
        if (generation !== this.generation) return
        if (now !== last) {
          this.lookIn(BATCH_MS, path, told, now)
          return
        }
        if (now !== told) this.deps.emit({ path, exists: now !== null })
        this.lookIn(POLL_MS, path, now, now)
      })
    })
  }

  private look(path: string): Promise<string | null> {
    return this.deps.look(path).catch(() => null)
  }
}

/** The real `look`: a file that is written or replaced gets another time, size or id. */
export async function fileVersion(path: string): Promise<string | null> {
  const info = await stat(path, { bigint: true })
  return info.isFile() ? `${info.mtimeNs} ${info.size} ${info.ino}` : null
}
