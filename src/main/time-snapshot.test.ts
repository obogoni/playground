import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gitSubcommand, installDiagnostics, NOOP_DIAGNOSTICS } from './diagnostics'
import { buildSnapshot, readGitAsync } from './time-snapshot'

/** What these need exists only on Windows: its shells, junctions, file locks or paths. */
const WINDOWS = process.platform === 'win32'

const base = {
  cwd: 'D:\\acme\\app-12345',
  gitCommonDir: 'D:/acme/app/.git',
  branch: 'feature/12345-fix-login-redirect',
  workspacePaths: ['D:\\acme'],
  pinnedTitles: new Map<number, string>()
}

describe('buildSnapshot', () => {
  it.skipIf(!WINDOWS)(
    'attributes a worktree of a registered workspace to its workspace, repo, branch and task (TIME-03)',
    () => {
      expect(buildSnapshot(base)).toEqual({
        workspacePath: 'D:\\acme',
        repoName: 'app',
        branch: 'feature/12345-fix-login-redirect',
        taskId: 12345,
        taskTitle: null
      })
    }
  )

  it('leaves the workspace null when the repo is not in a registered workspace', () => {
    expect(buildSnapshot({ ...base, workspacePaths: ['D:\\contoso'] })).toMatchObject({
      workspacePath: null,
      repoName: 'app',
      taskId: 12345
    })
  })

  it.skipIf(!WINDOWS)('matches the workspace path case-insensitively', () => {
    expect(buildSnapshot({ ...base, workspacePaths: ['d:\\ACME'] }).workspacePath).toBe('d:\\ACME')
  })

  it('records a detached HEAD as null branch and null task', () => {
    expect(buildSnapshot({ ...base, branch: 'HEAD' })).toMatchObject({
      repoName: 'app',
      branch: null,
      taskId: null,
      taskTitle: null
    })
  })

  it('records a branch without an id with a null task', () => {
    expect(buildSnapshot({ ...base, branch: 'main' })).toMatchObject({
      branch: 'main',
      taskId: null,
      taskTitle: null
    })
  })

  it('takes the pinned task title when the task is pinned with cached details (TIME-03)', () => {
    const pinnedTitles = new Map([
      [12345, 'Fix login redirect'],
      [4821, 'Other task']
    ])
    expect(buildSnapshot({ ...base, pinnedTitles }).taskTitle).toBe('Fix login redirect')
  })

  it('records all nulls when git could not be read (TIME-12)', () => {
    expect(buildSnapshot({ ...base, gitCommonDir: null, branch: null })).toEqual({
      workspacePath: null,
      repoName: null,
      branch: null,
      taskId: null,
      taskTitle: null
    })
  })
})

describe('readGitAsync', () => {
  // mkdtemp under the profile's tmpdir holds an `á`; async `rm` cleans it where
  // `rmSync` silently does nothing on this machine.
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rga-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('reads the common git dir and the branch without blocking (PERF-21)', async () => {
    execFileSync('git', ['init', '-q', '-b', 'feature/12345-login'], { cwd: dir })
    // An unborn branch has no HEAD to abbreviate; one commit gives it one.
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'],
      { cwd: dir }
    )
    const read = readGitAsync(dir)
    expect(read).toBeInstanceOf(Promise)
    const { gitCommonDir, branch } = await read
    expect(branch).toBe('feature/12345-login')
    expect(gitCommonDir && resolve(gitCommonDir).toLowerCase()).toBe(
      resolve(realpathSync.native(dir), '.git').toLowerCase()
    )
  })

  it('answers nulls outside a repository (TIME-12)', async () => {
    await expect(readGitAsync(dir)).resolves.toEqual({ gitCommonDir: null, branch: null })
  })
})

describe('readGitAsync through the git runner (PDIAG-14)', () => {
  let dir = ''
  const requests: string[][] = []
  const starts: string[][] = []
  let ends = 0

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rga-'))
    requests.length = 0
    starts.length = 0
    ends = 0
    installDiagnostics({
      ...NOOP_DIAGNOSTICS,
      enabled: true,
      gitRequested: (_cwd, args) => {
        requests.push([...args])
        return () => {
          starts.push([...args])
          return () => {
            ends++
          }
        }
      }
    })
  })
  afterEach(async () => {
    installDiagnostics(null)
    await rm(dir, { recursive: true, force: true })
  })

  it('reports one rev-parse request, start and end outside a repository, and still answers nulls', async () => {
    await expect(readGitAsync(dir)).resolves.toEqual({ gitCommonDir: null, branch: null })
    expect(requests.map(gitSubcommand)).toEqual(['rev-parse'])
    expect(starts.map(gitSubcommand)).toEqual(['rev-parse'])
    expect(ends).toBe(1)
  })

  it('reports one start and one end in a repository, and answers its branch', async () => {
    execFileSync('git', ['init', '-q', '-b', 'feature/12345-login'], { cwd: dir })
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'],
      { cwd: dir }
    )
    const { branch } = await readGitAsync(dir)
    expect(branch).toBe('feature/12345-login')
    expect(starts.map(gitSubcommand)).toEqual(['rev-parse'])
    expect(ends).toBe(1)
  })
})
