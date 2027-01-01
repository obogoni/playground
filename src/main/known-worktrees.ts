import { deepestContaining } from '../shared/worktree-match'

export interface KnownWorktreesDeps {
  /**
   * Every worktree path of the workspace's repos, read fresh (production: `listWorktrees`).
   * `repoFailed` is called for each repo git could not list; the others still count.
   */
  reread: (workspacePath: string, repoFailed: (err: unknown) => void) => Promise<string[]>
  logError: (err: unknown) => void
  /**
   * The folders of the registered workspaces. Only `resolveFresh` and `resolveAnywhere` read
   * them, because they can run before the first tree build (SCTX-29).
   */
  workspaces?: () => string[]
}

/** The answer of `resolveFresh`: the worktree as git wrote it, or why none was found. */
export type FreshWorktree =
  | { kind: 'found'; path: string }
  | { kind: 'unknown' }
  | { kind: 'failed' }

/** What one listing of a workspace read, and whether any repo of it failed. */
interface Listing {
  worktrees: string[]
  failed: boolean
}

/**
 * The worktrees the app can show, kept from every tree build, so an edited
 * path resolves to one in memory (SFWT-03). A miss inside a registered
 * workspace re-reads that workspace once, because the agent edits a worktree it
 * just created before the tree is ever refreshed (SFWT-12). At most one re-read
 * runs at a time: a miss while one is in flight awaits it (SFWT-13). A failed
 * re-read is logged and resolves to null (SFWT-14).
 * `resolveFresh` and `resolveAnywhere` always list again, never trust a listing that began
 * before them, and answer from that listing alone (SCTX-13, SCTX-20, SCTX-21, SCTX-29).
 */
export class KnownWorktrees {
  #workspaces: string[] = []
  #worktrees: string[] = []
  #inflight: Promise<unknown> | null = null

  constructor(private readonly deps: KnownWorktreesDeps) {}

  /** Adopt a tree build's workspaces and worktrees, dropping whatever it no longer lists. */
  replace(snapshot: { workspaces: string[]; worktrees: string[] }): void {
    this.#workspaces = [...snapshot.workspaces]
    this.#worktrees = [...snapshot.worktrees]
  }

  /** The known worktree containing `path`, from the cache only; returned as the tree gave it. */
  match(path: string): string | null {
    return deepestContaining(this.#worktrees, path)
  }

  /** `match`, then one re-read of the containing workspace on a miss inside one. */
  async resolve(path: string): Promise<string | null> {
    const hit = this.match(path)
    if (hit !== null) return hit
    if (this.#inflight === null) {
      const workspace = deepestContaining(this.#workspaces, path)
      if (workspace === null) return null
      this.#inflight = this.#reread(workspace).finally(() => {
        this.#inflight = null
      })
    }
    await this.#inflight
    return this.match(path)
  }

  /**
   * Lists again the workspaces that hold `path` or the session's launch folder, then
   * answers from that listing. It never trusts a listing that began before it: a
   * listing in flight is awaited first, and this call checks again when it wakes.
   */
  resolveFresh(path: string, launchFolder: string): Promise<FreshWorktree> {
    return this.#listAndFind(path, (registered) =>
      [path, launchFolder].flatMap((target) => deepestContaining(registered, target) ?? [])
    )
  }

  /**
   * Lists again every registered workspace, then answers from that listing. Serves a worktree
   * that git keeps outside all of them, when the launch folder is outside too, so nothing
   * says which workspace lists it (SCTX-20, SCTX-21).
   */
  resolveAnywhere(path: string): Promise<FreshWorktree> {
    return this.#listAndFind(path, (registered) => registered)
  }

  /** The listing behind both answers: `pick` chooses which registered workspaces to list. */
  async #listAndFind(
    path: string,
    pick: (registered: string[]) => string[]
  ): Promise<FreshWorktree> {
    // Another call may have started its own listing while this one waited, so check again on waking.
    while (this.#inflight !== null) await this.#inflight
    // No await between the loop and the assignment below: the check and the claim are one step.
    const registered = [...(this.deps.workspaces?.() ?? []), ...this.#workspaces]
    const workspaces = new Set(pick(registered))
    if (workspaces.size === 0) return { kind: 'unknown' }
    const listing = this.#rereadEach([...workspaces]).finally(() => {
      this.#inflight = null
    })
    this.#inflight = listing
    const { worktrees, failed } = await listing
    // Only this listing answers, never the memory: a worktree it no longer lists is gone.
    const found = deepestContaining(worktrees, path)
    if (found !== null) return { kind: 'found', path: found }
    return { kind: failed ? 'failed' : 'unknown' }
  }

  /** Re-reads each workspace in turn, never two at once, and joins what they list. */
  async #rereadEach(workspaces: string[]): Promise<Listing> {
    const worktrees: string[] = []
    let failed = false
    for (const workspace of workspaces) {
      const listing = await this.#reread(workspace)
      worktrees.push(...listing.worktrees)
      if (listing.failed) failed = true
    }
    return { worktrees, failed }
  }

  /** Never rejects: a failure is logged and reported in the listing. */
  async #reread(workspace: string): Promise<Listing> {
    let failed = false
    let worktrees: string[] = []
    const fail = (err: unknown): void => {
      failed = true
      this.deps.logError(err)
    }
    try {
      worktrees = await this.deps.reread(workspace, fail)
      const known = new Set(this.#worktrees)
      this.#worktrees = [...this.#worktrees, ...worktrees.filter((p) => !known.has(p))]
    } catch (err) {
      fail(err)
    }
    return { worktrees, failed }
  }
}
