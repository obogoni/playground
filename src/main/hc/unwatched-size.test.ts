import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hcConfigHome, UnwatchedSize } from './unwatched-size'

let dataDir: string
const file = (): string => join(hcConfigHome(dataDir), 'herdr-core', 'config.toml')
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'unwatched-'))
})
afterEach(() => rmSync(dataDir, { recursive: true, force: true }))

describe('UnwatchedSize (HCS-04, design D15)', () => {
  it('names a size in the settings of hc before any pane has one', () => {
    expect(new UnwatchedSize(dataDir).get()).toEqual({ cols: 80, rows: 24 })
    expect(readFileSync(file(), 'utf8')).toBe('headless = "80x24"\n')
  })

  it('keeps the last size of a pane for the next run of the app', () => {
    new UnwatchedSize(dataDir).set({ cols: 137, rows: 38 })
    expect(readFileSync(file(), 'utf8')).toBe('headless = "137x38"\n')
    expect(readdirSync(join(hcConfigHome(dataDir), 'herdr-core'))).toEqual(['config.toml'])
    expect(new UnwatchedSize(dataDir).get()).toEqual({ cols: 137, rows: 38 })
  })

  it('starts over from a file it cannot read', () => {
    new UnwatchedSize(dataDir)
    writeFileSync(file(), 'headless = nonsense')
    expect(new UnwatchedSize(dataDir).get()).toEqual({ cols: 80, rows: 24 })
  })
})
