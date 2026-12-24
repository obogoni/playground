import { describe, expect, it } from 'vitest'
import { panelTargetOf, type PanelTargetDeps } from './panel-target'

interface FakeFile {
  size?: number
  /** Byte offset of a NUL in the file, if any. */
  nulAt?: number
}

/** A fake disk: `files` by path, `dirs`, and the real path each spelling resolves to. */
function fakeDeps(opts: {
  files?: Record<string, FakeFile>
  dirs?: string[]
  real?: Record<string, string>
  statThrows?: boolean
}): PanelTargetDeps & { reads: string[] } {
  const files = opts.files ?? {}
  const reads: string[] = []
  return {
    reads,
    homedir: () => 'C:\\Users\\dev',
    stat: async (p) => {
      if (opts.statThrows) throw new Error('EACCES')
      if (opts.dirs?.includes(p)) return { isDirectory: () => true, size: 0 }
      const file = files[p]
      if (!file) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return { isDirectory: () => false, size: file.size ?? 10 }
    },
    realpath: async (p) => opts.real?.[p] ?? p,
    readHead: async (p, bytes) => {
      reads.push(p)
      const file = files[p]
      const length = Math.min(bytes, file?.size ?? 10)
      const head = new Uint8Array(length).fill(0x61)
      if (file?.nulAt !== undefined && file.nulAt < length) head[file.nulAt] = 0
      return head
    }
  }
}

describe('panelTargetOf: where a Ctrl+click goes (file-panel S1)', () => {
  it('C1 targets a printed path, an outside path, a home path and a file URL as text', async () => {
    const deps = fakeDeps({
      files: {
        'C:\\Repo\\src\\a.ts': {},
        'C:\\Users\\dev\\.claude\\plans\\x.md': {},
        'C:\\Users\\dev\\notes.md': {}
      }
    })
    expect(await panelTargetOf(deps, { cwd: 'C:\\Repo', pathText: 'src\\a.ts' })).toEqual({
      kind: 'text',
      path: 'C:\\Repo\\src\\a.ts',
      line: null,
      col: null
    })
    expect(
      await panelTargetOf(deps, {
        cwd: 'C:\\Repo',
        pathText: 'C:\\Users\\dev\\.claude\\plans\\x.md'
      })
    ).toEqual({ kind: 'text', path: 'C:\\Users\\dev\\.claude\\plans\\x.md', line: null, col: null })
    expect(await panelTargetOf(deps, { cwd: 'C:\\Repo', pathText: '~\\notes.md' })).toEqual({
      kind: 'text',
      path: 'C:\\Users\\dev\\notes.md',
      line: null,
      col: null
    })
    expect(await panelTargetOf(deps, { fileUrl: 'file:///C:/Repo/src/a.ts' })).toEqual({
      kind: 'text',
      path: 'C:\\Repo\\src\\a.ts',
      line: null,
      col: null
    })
  })

  it('targets the same on Linux, where a path starts at / and case counts (AD-073)', async () => {
    const deps = {
      ...fakeDeps({ files: { '/home/dev/repo/docs/a b.md': {}, '/home/dev/notes.md': {} } }),
      platform: 'linux' as const,
      homedir: () => '/home/dev'
    }
    const text = (path: string, line: number | null = null): object => ({
      kind: 'text',
      path,
      line,
      col: null
    })
    const cwd = '/home/dev/repo'
    const doc = '/home/dev/repo/docs/a b.md'
    expect(await panelTargetOf(deps, { cwd, pathText: 'docs/a b.md' })).toEqual(text(doc))
    expect(await panelTargetOf(deps, { cwd, pathText: doc })).toEqual(text(doc))
    expect(await panelTargetOf(deps, { cwd, pathText: '~/notes.md' })).toEqual(
      text('/home/dev/notes.md')
    )
    expect(
      await panelTargetOf(deps, { fileUrl: 'file:///home/dev/repo/docs/a%20b.md#L7' })
    ).toEqual(text(doc, 7))
    expect(await panelTargetOf(deps, { cwd, pathText: 'Docs/a b.md' })).toEqual({ kind: 'missing' })
  })

  it('C1 answers external for a non-local file URL and another scheme', async () => {
    const deps = fakeDeps({ files: { 'C:\\Repo\\a.ts': {} } })
    expect(await panelTargetOf(deps, { fileUrl: 'file://server/share/a.ts' })).toEqual({
      kind: 'external'
    })
    expect(await panelTargetOf(deps, { fileUrl: 'https://example.com/a.ts' })).toEqual({
      kind: 'external'
    })
    expect(await panelTargetOf(deps, { fileUrl: 'vscode://file/C:/Repo/a.ts' })).toEqual({
      kind: 'external'
    })
    expect(deps.reads).toEqual([])
  })

  it('C2 counts a file as text only under 1 MB, with no NUL in 8000 bytes and no image or pdf extension', async () => {
    const cases: Array<[string, FakeFile, 'text' | 'external']> = [
      ['C:\\r\\exact.ts', { size: 1_048_576 }, 'text'],
      ['C:\\r\\over.ts', { size: 1_048_577 }, 'external'],
      ['C:\\r\\diagram.SVG', { size: 100 }, 'external'],
      ['C:\\r\\notes', { size: 100 }, 'text'],
      ['C:\\r\\nul-7999.ts', { size: 9000, nulAt: 7999 }, 'external'],
      ['C:\\r\\nul-8000.ts', { size: 9000, nulAt: 8000 }, 'text'],
      ...['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg', '.pdf'].map(
        (ext): [string, FakeFile, 'external'] => [`C:\\r\\file${ext}`, { size: 100 }, 'external']
      )
    ]
    expect(cases).toHaveLength(15)
    const deps = fakeDeps({ files: Object.fromEntries(cases.map(([p, f]) => [p, f])) })
    for (const [p, , kind] of cases) {
      const target = await panelTargetOf(deps, { cwd: 'C:\\r', pathText: p })
      expect([p, target.kind]).toEqual([p, kind])
    }
  })

  it('C3 answers external for a folder and never reads it', async () => {
    const deps = fakeDeps({ dirs: ['C:\\Repo\\src'] })
    expect(await panelTargetOf(deps, { cwd: 'C:\\Repo', pathText: 'src' })).toEqual({
      kind: 'external'
    })
    expect(deps.reads).toEqual([])
  })

  it('C4 answers missing for a path that does not exist and for a stat failure', async () => {
    expect(await panelTargetOf(fakeDeps({}), { cwd: 'C:\\Repo', pathText: 'gone.md' })).toEqual({
      kind: 'missing'
    })
    expect(
      await panelTargetOf(fakeDeps({ statThrows: true }), { cwd: 'C:\\Repo', pathText: 'a.md' })
    ).toEqual({ kind: 'missing' })
    expect(await panelTargetOf(fakeDeps({}), { fileUrl: 'file:///C:/gone.md' })).toEqual({
      kind: 'missing'
    })
  })

  it('C7 reads a line and column from a file URL suffix or fragment', async () => {
    const deps = fakeDeps({ files: { 'C:\\Repo\\a.ts': {} } })
    expect(await panelTargetOf(deps, { fileUrl: 'file:///C:/Repo/a.ts:42:7' })).toEqual({
      kind: 'text',
      path: 'C:\\Repo\\a.ts',
      line: 42,
      col: 7
    })
    expect(await panelTargetOf(deps, { fileUrl: 'file:///C:/Repo/a.ts#L42C7' })).toEqual({
      kind: 'text',
      path: 'C:\\Repo\\a.ts',
      line: 42,
      col: 7
    })
    expect(await panelTargetOf(deps, { fileUrl: 'file:///C:/Repo/a.ts:42' })).toEqual({
      kind: 'text',
      path: 'C:\\Repo\\a.ts',
      line: 42,
      col: null
    })
    expect(
      await panelTargetOf(deps, { cwd: 'C:\\Repo', pathText: 'a.ts', line: 42, col: 7 })
    ).toEqual({ kind: 'text', path: 'C:\\Repo\\a.ts', line: 42, col: 7 })
  })

  it('C12 answers the long real path for a short name and the same path for a printed path and a file URL', async () => {
    const long = 'C:\\Users\\mauropaiva\\x.md'
    const short = 'C:\\Users\\MAUROP~1\\x.md'
    const deps = fakeDeps({ files: { [long]: {}, [short]: {} }, real: { [short]: long } })
    const fromShort = await panelTargetOf(deps, { cwd: 'C:\\', pathText: short })
    const fromLong = await panelTargetOf(deps, { cwd: 'C:\\', pathText: long })
    const fromUrl = await panelTargetOf(deps, { fileUrl: 'file:///C:/Users/MAUROP~1/x.md' })
    expect(fromShort).toEqual({ kind: 'text', path: long, line: null, col: null })
    expect(fromLong).toEqual(fromShort)
    expect(fromUrl).toEqual(fromShort)
  })
})
