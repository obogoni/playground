import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TerminalSize } from './hc-port'

const DEFAULT_SIZE: TerminalSize = { cols: 80, rows: 24 }

/** What the profile's hc processes get as `XDG_CONFIG_HOME`, so the settings below are theirs alone. */
export const hcConfigHome = (dataDir: string): string => join(dataDir, 'hc-config')

/**
 * The size hc gives a terminal the moment nobody shows it. Its own default is
 * 200x120, and a full-screen agent told of a new size writes its screen again:
 * every end of the app left one more copy of it in the history (D15). hc reads
 * its settings file at that moment, so the file always names the pane's size.
 */
export class UnwatchedSize {
  readonly #dir: string
  #size: TerminalSize

  constructor(dataDir: string) {
    this.#dir = join(hcConfigHome(dataDir), 'herdr-core')
    this.#size = this.#read() ?? DEFAULT_SIZE
    this.#write()
  }

  get(): TerminalSize {
    return this.#size
  }

  set(size: TerminalSize): void {
    if (size.cols === this.#size.cols && size.rows === this.#size.rows) return
    this.#size = size
    this.#write()
  }

  #read(): TerminalSize | null {
    try {
      const text = readFileSync(join(this.#dir, 'config.toml'), 'utf8')
      const [, cols, rows] = /^headless = "(\d+)x(\d+)"$/m.exec(text) ?? []
      return cols && rows ? { cols: Number(cols), rows: Number(rows) } : null
    } catch {
      return null
    }
  }

  /** At once, since the app can be killed any moment, and never half written. */
  #write(): void {
    const { cols, rows } = this.#size
    const file = join(this.#dir, 'config.toml')
    try {
      mkdirSync(this.#dir, { recursive: true })
      writeFileSync(`${file}.tmp`, `headless = "${cols}x${rows}"\n`)
      renameSync(`${file}.tmp`, file)
    } catch {
      // hc is reading it, or the disk is full: the next size tries again.
    }
  }
}
