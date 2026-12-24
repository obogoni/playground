import type { PanelChanged } from '../shared/panel'
import { BATCH_MS, type Scheduler, type WatchHandle, type WatchPort } from './file-watcher'

export interface PanelWatcherDeps {
  watch: WatchPort
  schedule: Scheduler
  /** Whether a file, not a folder, is at the path now. */
  exists: (path: string) => Promise<boolean>
  emit: (event: PanelChanged) => void
}

/**
 * Watches the one file the panel shows (file-panel-watch AC 1..3, 7, 8).
 *
 * The file's folder is watched, not the file: agents write a temporary file and
 * rename it over the old one, which would orphan a watch on the file itself.
 * Events are filtered by the file's name, case-insensitively, and an event the
 * platform did not name counts, as does one that names the folder itself: it was
 * renamed or deleted, and the file with it (Linux says so, Windows does not).
 * They wait for `BATCH_MS` of quiet, so a burst of
 * writes is read once, after the last (AC 2); then the file is looked at and one
 * event leaves.
 */
export class PanelWatcher {
  private readonly deps: PanelWatcherDeps
  private handle: WatchHandle | null = null
  private cancelBatch: (() => void) | null = null
  /** Bumped on every selection, so an answer that outlives its watch is dropped. */
  private generation = 0

  constructor(deps: PanelWatcherDeps) {
    this.deps = deps
  }

  /** Watches this file and nothing else; `null` stops watching. The last request wins. */
  select(path: string | null): void {
    this.generation++
    this.handle?.close()
    this.handle = null
    this.cancelBatch?.()
    this.cancelBatch = null
    if (path === null) return
    const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1
    // With its separator: `C:` alone would name the drive's current folder.
    const folder = path.slice(0, cut)
    const name = path.slice(cut).toLowerCase()
    const folderName = folder.split(/[\\/]/).at(-2)?.toLowerCase()
    const generation = this.generation
    this.handle = this.deps.watch(folder, { recursive: false }, (changed) => {
      if (generation !== this.generation) return
      const named = changed.toLowerCase()
      if (named !== '' && named !== name && named !== folderName) return
      this.cancelBatch?.()
      this.cancelBatch = this.deps.schedule.after(BATCH_MS, () => {
        this.cancelBatch = null
        void this.settle(path, generation)
      })
    })
  }

  private async settle(path: string, generation: number): Promise<void> {
    const exists = await this.deps.exists(path).catch(() => false)
    if (generation === this.generation) this.deps.emit({ path, exists })
  }
}
