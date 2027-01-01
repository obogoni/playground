import { describe, expect, it } from 'vitest'
import { KnownWorktrees } from './known-worktrees'

const ACME = 'D:\\work\\acme'
const APP = 'D:\\work\\acme\\app'
const FIX = 'D:\\work\\acme\\.wt-app-4821-fix-login'
const FIX_FILE = 'D:\\work\\acme\\.wt-app-4821-fix-login\\src\\login.ts'
const BETA = 'D:\\work\\beta'
const BETA_APP = 'D:\\work\\beta\\app'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface Harness {
  known: KnownWorktrees
  rereads: string[]
  errors: unknown[]
}

function setup(
  reread: (workspacePath: string, repoFailed: (err: unknown) => void) => Promise<string[]>,
  workspaces?: () => string[]
): Harness {
  const rereads: string[] = []
  const errors: unknown[] = []
  const known = new KnownWorktrees({
    reread: (workspacePath, repoFailed) => {
      rereads.push(workspacePath)
      return reread(workspacePath, repoFailed)
    },
    logError: (err) => {
      errors.push(err)
    },
    ...(workspaces ? { workspaces } : {})
  })
  return { known, rereads, errors }
}

/** Lets every pending promise callback run before the next line. */
function flush(): Promise<void> {
  return new Promise((done) => setImmediate(done))
}

describe('KnownWorktrees', () => {
  it('resolves an edit in a known worktree from the cache, without a re-read', async () => {
    const h = setup(() => Promise.resolve([]))
    h.known.replace({ workspaces: [ACME], worktrees: [APP, FIX] })
    expect(h.known.match(FIX_FILE)).toBe(FIX)
    expect(await h.known.resolve(FIX_FILE)).toBe(FIX)
    expect(h.rereads).toEqual([])
  })

  it('re-reads the workspace once on a miss inside it and matches the new worktree (SFWT-12)', async () => {
    const h = setup(() => Promise.resolve([APP, FIX]))
    h.known.replace({ workspaces: [ACME], worktrees: [APP] })
    expect(await h.known.resolve(FIX_FILE)).toBe(FIX)
    expect(h.rereads).toEqual([ACME])
    // Merged into the cache: the next edit there needs no re-read.
    expect(h.known.match(FIX_FILE)).toBe(FIX)
  })

  it('answers null when the re-read does not list the path either', async () => {
    const h = setup(() => Promise.resolve([APP]))
    h.known.replace({ workspaces: [ACME], worktrees: [APP] })
    expect(await h.known.resolve(FIX_FILE)).toBeNull()
    expect(h.rereads).toEqual([ACME])
  })

  it('lets two concurrent misses share one re-read (SFWT-13)', async () => {
    const read = deferred<string[]>()
    const h = setup(() => read.promise)
    h.known.replace({ workspaces: [ACME], worktrees: [APP] })
    const first = h.known.resolve(FIX_FILE)
    const second = h.known.resolve('D:\\work\\acme\\.wt-app-4821-fix-login\\README.md')
    read.resolve([APP, FIX])
    expect(await first).toBe(FIX)
    expect(await second).toBe(FIX)
    expect(h.rereads).toEqual([ACME])
  })

  it('starts no second re-read while one is in flight, even for another workspace (SFWT-13)', async () => {
    const read = deferred<string[]>()
    const h = setup(() => read.promise)
    h.known.replace({ workspaces: [ACME, BETA], worktrees: [APP] })
    const first = h.known.resolve(FIX_FILE)
    const second = h.known.resolve('D:\\work\\beta\\app\\README.md')
    read.resolve([APP, FIX])
    expect(await first).toBe(FIX)
    expect(await second).toBeNull()
    expect(h.rereads).toEqual([ACME])
  })

  it('never re-reads for an edit outside every registered workspace (SFWT-13)', async () => {
    const h = setup(() => Promise.resolve([APP, FIX]))
    h.known.replace({ workspaces: [ACME], worktrees: [APP] })
    expect(await h.known.resolve('E:\\scratch\\notes.md')).toBeNull()
    expect(h.rereads).toEqual([])
  })

  it('answers null and logs the error when the re-read fails (SFWT-14)', async () => {
    const failure = new Error('git worktree list failed')
    const h = setup(() => Promise.reject(failure))
    h.known.replace({ workspaces: [ACME], worktrees: [APP] })
    expect(await h.known.resolve(FIX_FILE)).toBeNull()
    expect(h.errors).toEqual([failure])
  })

  it('drops the paths a newer snapshot no longer lists', () => {
    const h = setup(() => Promise.resolve([]))
    h.known.replace({ workspaces: [ACME, BETA], worktrees: [APP, FIX, BETA_APP] })
    h.known.replace({ workspaces: [ACME], worktrees: [APP] })
    expect(h.known.match(FIX_FILE)).toBeNull()
    expect(h.known.match('D:\\work\\beta\\app\\README.md')).toBeNull()
    expect(h.known.match('D:\\work\\acme\\app\\README.md')).toBe(APP)
  })
})

describe('KnownWorktrees.resolveFresh', () => {
  const APP_README = 'D:\\work\\acme\\app\\README.md'
  const NESTED = 'D:\\work\\acme\\app\\.claude\\worktrees\\x'
  const NESTED_FILE = 'D:\\work\\acme\\app\\.claude\\worktrees\\x\\src\\a.ts'
  const NESTED_GIT = 'D:/work/acme/app/.claude/worktrees/x'
  const OLD = 'D:\\work\\acme\\app\\.claude\\worktrees\\old'
  const OLD_FILE = 'D:\\work\\acme\\app\\.claude\\worktrees\\old\\src\\a.ts'
  const BETA_APP_FILE = 'D:\\work\\beta\\app\\README.md'
  const BETA_OTHER_FILE = 'D:\\work\\beta\\other\\z.ts'
  const OUTSIDE_FILE = 'D:\\outside\\x\\src'
  const OTHER_FILE = 'D:\\work\\acme\\outra\\y.ts'
  const failure = new Error('git worktree list failed')

  it('answers the worktree created a moment ago inside another, not the outer one (SCTX-20)', async () => {
    const h = setup(
      () => Promise.resolve([APP, NESTED_GIT]),
      () => [ACME]
    )
    h.known.replace({ workspaces: [ACME], worktrees: [APP] })
    expect(await h.known.resolveFresh(NESTED_FILE, APP)).toEqual({
      kind: 'found',
      path: NESTED_GIT
    })
    expect(h.rereads).toEqual([ACME])
  })

  it('finds a path outside every workspace when a repo of the launch workspace lists it (SCTX-20)', async () => {
    const h = setup(
      () => Promise.resolve([APP, 'D:\\outside\\x']),
      () => [ACME]
    )
    expect(await h.known.resolveFresh(OUTSIDE_FILE, APP)).toEqual({
      kind: 'found',
      path: 'D:\\outside\\x'
    })
    expect(h.rereads).toEqual([ACME])
  })

  it('lists the workspace of the path and the one of the launch folder, once each (SCTX-20)', async () => {
    const h = setup(
      (ws) => Promise.resolve(ws === ACME ? [APP] : [BETA_APP]),
      () => [ACME, BETA]
    )
    expect(await h.known.resolveFresh(BETA_APP_FILE, APP)).toEqual({
      kind: 'found',
      path: BETA_APP
    })
    expect([...h.rereads].sort()).toEqual([ACME, BETA].sort())
  })

  it('does not answer a worktree the listing no longer has, but the outer one that holds it (SCTX-20)', async () => {
    const h = setup(
      () => Promise.resolve([APP]),
      () => [ACME]
    )
    h.known.replace({ workspaces: [ACME], worktrees: [APP, OLD] })
    expect(await h.known.resolveFresh(OLD_FILE, APP)).toEqual({ kind: 'found', path: APP })
  })

  it('waits for a re-read in flight, then lists again (SCTX-20)', async () => {
    const first = deferred<string[]>()
    let calls = 0
    const h = setup(
      () => {
        calls += 1
        return calls === 1 ? first.promise : Promise.resolve([APP, NESTED])
      },
      () => [ACME]
    )
    h.known.replace({ workspaces: [ACME], worktrees: [] })
    const running = h.known.resolve(OTHER_FILE)
    const fresh = h.known.resolveFresh(NESTED_FILE, APP)
    await flush()
    expect(h.rereads).toEqual([ACME])
    first.resolve([APP])
    await running
    expect(await fresh).toEqual({ kind: 'found', path: NESTED })
    expect(h.rereads).toEqual([ACME, ACME])
  })

  it('makes one listing per call and never two at once (SCTX-20)', async () => {
    let active = 0
    let peak = 0
    const h = setup(
      async () => {
        active += 1
        peak = Math.max(peak, active)
        await flush()
        active -= 1
        return [APP, NESTED]
      },
      () => [ACME]
    )
    h.known.replace({ workspaces: [ACME], worktrees: [] })
    const settled = await Promise.all([
      h.known.resolve(NESTED_FILE),
      h.known.resolveFresh(NESTED_FILE, APP),
      h.known.resolveFresh(NESTED_FILE, APP),
      h.known.resolveFresh(NESTED_FILE, APP)
    ])
    expect(h.rereads.length).toBe(4)
    expect(peak).toBe(1)
    expect(settled[1]).toEqual({ kind: 'found', path: NESTED })
  })

  it('lists two workspaces of one query one after the other (SCTX-20)', async () => {
    let active = 0
    let peak = 0
    const h = setup(
      async (ws) => {
        active += 1
        peak = Math.max(peak, active)
        await flush()
        active -= 1
        return ws === ACME ? [APP] : [BETA_APP]
      },
      () => [ACME, BETA]
    )
    expect(await h.known.resolveFresh(BETA_APP_FILE, APP)).toEqual({
      kind: 'found',
      path: BETA_APP
    })
    expect(h.rereads.length).toBe(2)
    expect(peak).toBe(1)
  })

  it('makes a resolve that misses wait for a listing in flight, without listing itself (SCTX-20)', async () => {
    const read = deferred<string[]>()
    const h = setup(
      () => read.promise,
      () => [ACME]
    )
    h.known.replace({ workspaces: [ACME], worktrees: [] })
    const fresh = h.known.resolveFresh(FIX_FILE, APP)
    await flush()
    const miss = h.known.resolve(OTHER_FILE)
    read.resolve([APP])
    expect(await fresh).toEqual({ kind: 'unknown' })
    expect(await miss).toBeNull()
    expect(h.rereads).toEqual([ACME])
  })

  it('uses the registered workspaces before any tree was read (SCTX-29)', async () => {
    const h = setup(
      () => Promise.resolve([APP]),
      () => [ACME]
    )
    expect(await h.known.resolveFresh(APP_README, APP)).toEqual({ kind: 'found', path: APP })
    expect(h.rereads).toEqual([ACME])
  })

  it('falls back to the workspaces of the last tree build without a registry (SCTX-20)', async () => {
    const h = setup(() => Promise.resolve([APP]))
    h.known.replace({ workspaces: [ACME], worktrees: [] })
    expect(await h.known.resolveFresh(APP_README, APP)).toEqual({ kind: 'found', path: APP })
    expect(h.rereads).toEqual([ACME])
  })

  it('answers unknown, and logs nothing, when no listed worktree holds the path (SCTX-13)', async () => {
    const h = setup(
      () => Promise.resolve([APP]),
      () => [ACME]
    )
    expect(await h.known.resolveFresh(FIX_FILE, APP)).toEqual({ kind: 'unknown' })
    expect(h.errors).toEqual([])
  })

  it('answers unknown without listing when no workspace holds both (SCTX-13)', async () => {
    const h = setup(
      () => Promise.resolve([APP]),
      () => [BETA]
    )
    expect(await h.known.resolveFresh(FIX_FILE, APP)).toEqual({ kind: 'unknown' })
    expect(h.rereads).toEqual([])
  })

  it('answers failed and logs the error when the re-read rejects (SCTX-13)', async () => {
    const h = setup(
      () => Promise.reject(failure),
      () => [ACME]
    )
    expect(await h.known.resolveFresh(FIX_FILE, APP)).toEqual({ kind: 'failed' })
    expect(h.errors).toEqual([failure])
  })

  it('answers failed when a repo failed and the path is not listed (SCTX-13)', async () => {
    const h = setup(
      (_workspace, repoFailed) => {
        repoFailed(failure)
        return Promise.resolve([APP])
      },
      () => [ACME]
    )
    expect(await h.known.resolveFresh(FIX_FILE, APP)).toEqual({ kind: 'failed' })
    expect(h.errors).toEqual([failure])
  })

  it('answers found when a repo failed but another repo lists the path (SCTX-13)', async () => {
    const h = setup(
      (_workspace, repoFailed) => {
        repoFailed(failure)
        return Promise.resolve([APP, FIX])
      },
      () => [ACME]
    )
    expect(await h.known.resolveFresh(FIX_FILE, APP)).toEqual({ kind: 'found', path: FIX })
    expect(h.errors).toEqual([failure])
  })

  it('answers found from the workspace that works, and failed when neither lists it (SCTX-13)', async () => {
    const h = setup(
      (ws) => (ws === ACME ? Promise.reject(failure) : Promise.resolve([BETA_APP])),
      () => [ACME, BETA]
    )
    expect(await h.known.resolveFresh(BETA_APP_FILE, APP)).toEqual({
      kind: 'found',
      path: BETA_APP
    })
    expect(await h.known.resolveFresh(BETA_OTHER_FILE, APP)).toEqual({ kind: 'failed' })
    expect(h.errors).toEqual([failure, failure])
  })

  it('lets match find what resolveFresh listed, and not before (SCTX-20)', async () => {
    const h = setup(
      () => Promise.resolve([APP, NESTED]),
      () => [ACME]
    )
    h.known.replace({ workspaces: [ACME], worktrees: [] })
    expect(h.known.match(NESTED_FILE)).toBeNull()
    await h.known.resolveFresh(NESTED_FILE, APP)
    expect(h.known.match(NESTED_FILE)).toBe(NESTED)
  })

  it('lets resolve use only the workspaces of the last replace, never the registry (SCTX-20)', async () => {
    const h = setup(
      () => Promise.resolve([APP]),
      () => [ACME]
    )
    expect(await h.known.resolve(APP_README)).toBeNull()
    expect(h.rereads).toEqual([])
  })

  it('lets resolve find the worktree of a good repo when another repo failed (SCTX-13)', async () => {
    const h = setup((_workspace, repoFailed) => {
      repoFailed(failure)
      return Promise.resolve([APP, FIX])
    })
    h.known.replace({ workspaces: [ACME], worktrees: [] })
    expect(await h.known.resolve(FIX_FILE)).toBe(FIX)
    expect(h.errors).toEqual([failure])
  })
})

describe('KnownWorktrees.resolveAnywhere', () => {
  const OUT_LIST = 'D:\\outside\\x'
  const OUT_FILE = 'D:\\outside\\x\\src\\a.ts'
  const failure = new Error('git worktree list failed')

  it('lists every registered workspace and finds a path outside all of them (SCTX-20, SCTX-29)', async () => {
    const h = setup(
      (ws) => Promise.resolve(ws === BETA ? [OUT_LIST] : []),
      () => [ACME, BETA]
    )
    expect(await h.known.resolveAnywhere(OUT_FILE)).toEqual({ kind: 'found', path: OUT_LIST })
    expect(h.rereads).toEqual([ACME, BETA])
    // The listing joins the cache, so match finds it from now on.
    expect(h.known.match(OUT_FILE)).toBe(OUT_LIST)
  })

  it('answers unknown, and logs nothing, when no workspace lists the path (SCTX-13)', async () => {
    const h = setup(
      () => Promise.resolve([]),
      () => [ACME, BETA]
    )
    expect(await h.known.resolveAnywhere(OUT_FILE)).toEqual({ kind: 'unknown' })
    expect(h.rereads).toEqual([ACME, BETA])
    expect(h.errors).toEqual([])
  })

  it('answers failed and logs the error when a re-read rejects and no workspace lists the path (SCTX-13)', async () => {
    const h = setup(
      (ws) => (ws === ACME ? Promise.reject(failure) : Promise.resolve([])),
      () => [ACME, BETA]
    )
    expect(await h.known.resolveAnywhere(OUT_FILE)).toEqual({ kind: 'failed' })
    expect(h.errors).toEqual([failure])
  })

  it('answers unknown without listing when no workspace is registered (SCTX-13)', async () => {
    const h = setup(
      () => Promise.resolve([OUT_LIST]),
      () => []
    )
    expect(await h.known.resolveAnywhere(OUT_FILE)).toEqual({ kind: 'unknown' })
    expect(h.rereads).toEqual([])
  })

  it('waits for a re-read in flight, then lists again (SCTX-20)', async () => {
    const first = deferred<string[]>()
    let calls = 0
    const h = setup(
      () => {
        calls += 1
        return calls === 1 ? first.promise : Promise.resolve([OUT_LIST])
      },
      () => [ACME]
    )
    h.known.replace({ workspaces: [ACME], worktrees: [] })
    // A miss inside ACME starts its re-read, which the next call must wait for.
    const running = h.known.resolve('D:\\work\\acme\\outra\\y.ts')
    const fresh = h.known.resolveAnywhere(OUT_FILE)
    await flush()
    expect(h.rereads).toEqual([ACME])
    first.resolve([])
    await running
    expect(await fresh).toEqual({ kind: 'found', path: OUT_LIST })
    expect(h.rereads).toEqual([ACME, ACME])
  })
})
