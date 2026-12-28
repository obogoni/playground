import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readAbsoluteForView, readForView } from './file-reader'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'panel-read-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('readAbsoluteForView: panel:read (file-panel door 1)', () => {
  it('C9 reads an absolute path into the same FileContent kinds as the Files direction', async () => {
    const file = join(dir, 'plan.md')
    writeFileSync(file, '# Plan\n')
    expect(await readAbsoluteForView(file)).toEqual({ kind: 'text', text: '# Plan\n', size: 7 })

    // Grown past 1 MB between the click and the read.
    writeFileSync(file, Buffer.alloc(1024 * 1024 + 1, 0x61))
    expect(await readAbsoluteForView(file)).toEqual({ kind: 'too-large', size: 1024 * 1024 + 1 })

    // Became binary.
    writeFileSync(file, Buffer.from([0x61, 0x00, 0x62]))
    expect(await readAbsoluteForView(file)).toEqual({ kind: 'binary', size: 3 })

    // Deleted.
    unlinkSync(file)
    expect(await readAbsoluteForView(file)).toEqual({ kind: 'missing' })

    // A folder is not a file to show.
    mkdirSync(join(dir, 'sub'))
    expect(await readAbsoluteForView(join(dir, 'sub'))).toEqual({ kind: 'missing' })

    // And the Files direction gives the same answer for the same bytes.
    writeFileSync(join(dir, 'same.md'), 'x')
    expect(await readAbsoluteForView(join(dir, 'same.md'))).toEqual(
      await readForView(dir, 'same.md')
    )
  })

  it('C9 refuses a relative path with an error', async () => {
    const content = await readAbsoluteForView('docs/x.md')
    expect(content.kind).toBe('error')
  })
})

describe('readForView: files:read is unchanged (file-panel AC 10)', () => {
  it('C10 files:read still refuses a path outside the worktree', async () => {
    const worktree = join(dir, 'wt')
    mkdirSync(worktree)
    writeFileSync(join(dir, 'outside.md'), 'x')
    expect(await readForView(worktree, '../outside.md')).toEqual({
      kind: 'error',
      message: '../outside.md is outside the worktree'
    })
    expect(await readForView(worktree, join(dir, 'outside.md'))).toEqual({
      kind: 'error',
      message: `${join(dir, 'outside.md')} is outside the worktree`
    })
  })
})
