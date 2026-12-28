import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { WorktreeNode } from '../shared/tree'
import type {
  ChangedFile,
  ChangeStatus,
  CreateStep,
  CreateWorktreeResult,
  RemoveWorktreeResult
} from '../shared/worktrees'
import { worktreeNameFor, worktreePathFor } from '../shared/worktrees'
import { removeDirTree, type DirRemovalResult } from './dir-remover'
import { git, gitFailureLine, isTimeout, type GitRunner } from './git'
import { checkCreatePaths, type PathCheckDeps } from './path-limits'

/** Raised when git itself fails for a repo (not installed, not a repo, …); the detail is git's own line (BSLG-16). */
export class GitError extends Error {
  constructor(repoPath: string, cause: unknown) {
    super(`git failed in ${repoPath}: ${gitFailureLine(cause)}`)
    this.name = 'GitError'
  }
}

/** One worktree's change count, or `null` when it could not be counted. */
export type CountChanges = (
  worktreePath: string
) => Promise<{ dirty: boolean; changes: number } | null>

/**
 * Per-repo worktree reads (PRD WorktreeManager, list-only in M1 — create and
 * remove arrive with the M2 lifecycle feature). Hides the `git` subprocess and
 * the `--porcelain` block format. No shell — execFile keeps paths quote-safe.
 * `countChanges` counts each worktree; main passes its recount scheduler
 * (RCNT-17).
 */
export async function listWorktrees(
  repoPath: string,
  countChanges: CountChanges = worktreeStatus
): Promise<WorktreeNode[]> {
  let stdout: string
  try {
    ;({ stdout } = await git(repoPath, ['worktree', 'list', '--porcelain']))
  } catch (err) {
    throw new GitError(repoPath, err)
  }

  const blocks = parsePorcelainBlocks(stdout)
  return Promise.all(
    blocks.map(async (block, index) => {
      // A worktree whose path vanished or whose gitdir is broken: report clean
      // rather than failing the whole repo listing.
      const { dirty, changes } = (await countChanges(block.path)) ?? { dirty: false, changes: 0 }
      return {
        id: block.path,
        branch: block.branch,
        path: block.path,
        // Git guarantees the main working tree is the first entry.
        isDefault: index === 0,
        dirty,
        changes
      }
    })
  )
}

/**
 * `git worktree add` at the PRD flat-sibling path (CRWT-02), with the folder
 * name rendered from the effective worktree template (WTNT-01). With a base:
 * `-b <branch> <base>`; without: checks out the existing branch. When
 * `updateBase` is set and a base is given, the local base is first
 * fast-forwarded to its remote upstream (WBR-01) — a refresh failure blocks the
 * create (WBR-02).
 *
 * On the new-branch-from-base path, a **pre-existing local branch** of the same
 * name is a collision (EXB-01): with no `onExisting` mode the create makes
 * nothing and returns `{ ok: false, conflict: 'branch-exists' }` for the dialog
 * to resolve; `onExisting: 'reuse'` checks the existing branch out as-is
 * (EXB-02, base/updateBase ignored); `onExisting: 'recreate'` force-deletes it
 * and recuts from base (EXB-03), refreshing the base *before* the delete so a
 * refresh failure never destroys the branch (EXB-D8). A branch already checked
 * out in another worktree blocks both (EXB-04). Failures are returned (dialog
 * shows them inline), never thrown.
 *
 * Before any git write, the path check refuses a name that would pass a Windows
 * or git path limit (BSLG-25): no base refresh, no branch delete, no add.
 *
 * The network and checkout steps are bounded (CRTO-01, CRTO-09): the base fetch
 * and the fast-forward each pass `refreshTimeoutMs` to the runner, and every
 * `git worktree add` passes `checkoutTimeoutMs`. The local reads (`rev-parse`,
 * `worktree list`, `branch -D`) run unbounded.
 *
 * `onStep` hears each step as it starts, in run order and each at most once
 * (CRTO-11, CRTO-15): `refreshing-base` when the base refresh starts,
 * `creating-worktree` when `git worktree add` starts. A create that ends early
 * reports nothing after that point (CRTO-14).
 */
export function createWorktreeWith(
  deps: CreateWorktreeDeps
): (
  repoPath: string,
  branch: string,
  baseBranch?: string,
  worktreeTemplate?: string,
  updateBase?: boolean,
  onExisting?: 'reuse' | 'recreate',
  onStep?: (step: CreateStep) => void
) => Promise<CreateWorktreeResult> {
  return (repoPath, branch, baseBranch, worktreeTemplate, updateBase, onExisting, onStep) =>
    create({ deps, onStep }, repoPath, branch, baseBranch, worktreeTemplate, updateBase, onExisting)
}

/** How long the base fetch and the fast-forward may each run (CRTO-01). */
export const REFRESH_TIMEOUT_MS = 60_000

/** How long a `git worktree add` may run (CRTO-09). */
export const CHECKOUT_TIMEOUT_MS = 600_000

/** What a create runs git with, and its limits; tests stand in for each. */
export interface CreateWorktreeDeps {
  run: GitRunner
  refreshTimeoutMs: number
  checkoutTimeoutMs: number
  /** The platform and git the path check reads; absent = the real ones (BSLG-25). */
  pathCheck?: PathCheckDeps
}

/** The real runner and limits. */
export const REAL_CREATE_DEPS: CreateWorktreeDeps = {
  run: git,
  refreshTimeoutMs: REFRESH_TIMEOUT_MS,
  checkoutTimeoutMs: CHECKOUT_TIMEOUT_MS
}

/** The create every caller uses: `createWorktreeWith` over the real deps. */
export const createWorktree = createWorktreeWith(REAL_CREATE_DEPS)

/** What the create path's helpers share. */
interface CreateContext {
  deps: CreateWorktreeDeps
  /** Hears each step as it starts (CRTO-11); absent = nobody listens. */
  onStep?: (step: CreateStep) => void
}

async function create(
  ctx: CreateContext,
  repoPath: string,
  branch: string,
  baseBranch?: string,
  worktreeTemplate?: string,
  updateBase?: boolean,
  onExisting?: 'reuse' | 'recreate'
): Promise<CreateWorktreeResult> {
  if (worktreeNameFor(repoPath, branch, worktreeTemplate) === '') {
    return {
      ok: false,
      error: `The worktree template produced an empty folder name for branch "${branch}"`
    }
  }
  const target = worktreePathFor(repoPath, branch, worktreeTemplate)
  if (existsSync(target)) {
    return { ok: false, error: `Target path already exists: ${target}` }
  }
  const problem = await checkCreatePaths(
    { repoPath, branch, baseBranch, worktreeTemplate, onExisting },
    ctx.deps.pathCheck
  )
  if (problem) return { ok: false, error: problem }
  // Existing-branch handling only applies to the new-branch-from-base path; the
  // empty-base call already means "check out the existing branch" (EXB-D2).
  if (baseBranch && (await branchExists(ctx, repoPath, branch))) {
    const conflict = await resolveExistingBranch(ctx, repoPath, branch, baseBranch, target, {
      updateBase,
      onExisting
    })
    if (conflict) return conflict
  }
  // Refresh the base from its remote before cutting the branch (WBR-01/02). Only
  // meaningful on the new-branch-from-base path; the existing-branch checkout
  // (empty base) has nothing to refresh (WBR-D4).
  if (updateBase && baseBranch) {
    const refreshed = await refreshBaseFromRemote(ctx, repoPath, baseBranch)
    if (!refreshed.ok) return refreshed
  }
  const args = baseBranch
    ? ['worktree', 'add', target, '-b', branch, baseBranch]
    : ['worktree', 'add', target, branch]
  return addWorktree(ctx, repoPath, args, target)
}

/**
 * The existing-branch fork (EXB-01..04). Returns the result that ends the create
 * (a conflict signal, an error, or a completed reuse/recreate), or `null` to let
 * the caller fall through to the normal new-branch-from-base path (only reached
 * when the branch existed but has since been resolved — currently never null on
 * this path, kept as the "not my concern" signal for readability).
 */
async function resolveExistingBranch(
  ctx: CreateContext,
  repoPath: string,
  branch: string,
  baseBranch: string,
  target: string,
  opts: { updateBase?: boolean; onExisting?: 'reuse' | 'recreate' }
): Promise<CreateWorktreeResult | null> {
  // Neither reuse nor recreate can run while the branch is live in another
  // worktree — git refuses the checkout and the delete alike (EXB-04).
  const hosting = await worktreeHosting(ctx, repoPath, branch)
  if (hosting) {
    return { ok: false, error: `Branch "${branch}" is already checked out at ${hosting}.` }
  }
  if (!opts.onExisting) {
    // Make nothing; let the renderer choose reuse vs recreate (EXB-01/EXB-05).
    return { ok: false, conflict: 'branch-exists' }
  }
  if (opts.onExisting === 'reuse') {
    // Check the existing branch out at its current tip; base/updateBase ignored (EXB-02).
    return addWorktree(ctx, repoPath, ['worktree', 'add', target, branch], target)
  }
  // recreate: refresh the base first so a refresh failure can't orphan the
  // branch we are about to delete (EXB-03/EXB-D8), then force-delete and recut.
  if (opts.updateBase) {
    const refreshed = await refreshBaseFromRemote(ctx, repoPath, baseBranch)
    if (!refreshed.ok) return refreshed
  }
  try {
    await ctx.deps.run(repoPath, ['branch', '-D', branch])
  } catch (err) {
    return { ok: false, error: gitFailureLine(err) }
  }
  return addWorktree(ctx, repoPath, ['worktree', 'add', target, '-b', branch, baseBranch], target)
}

/** Whether a local branch of this name exists (`rev-parse --verify` exits 0). */
async function branchExists(
  ctx: CreateContext,
  repoPath: string,
  branch: string
): Promise<boolean> {
  try {
    await ctx.deps.run(repoPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
    return true
  } catch {
    return false
  }
}

/** Run `git worktree add` and shape the result; the one place the add is issued. */
async function addWorktree(
  ctx: CreateContext,
  repoPath: string,
  args: string[],
  target: string
): Promise<CreateWorktreeResult> {
  ctx.onStep?.('creating-worktree')
  try {
    await ctx.deps.run(repoPath, args, { timeoutMs: ctx.deps.checkoutTimeoutMs })
    return { ok: true, path: target }
  } catch (err) {
    if (isTimeout(err)) {
      return { ok: false, error: checkoutTimeoutText(target, ctx.deps.checkoutTimeoutMs) }
    }
    return { ok: false, error: gitFailureLine(err) }
  }
}

/**
 * Fast-forward the local `baseBranch` to its configured remote upstream so a
 * branch cut from it starts current (WBR-01). Fast-forward only: a missing
 * upstream, a fetch failure, a dirty base checkout, or a diverged (non-ff) base
 * all return `{ ok: false }` and block the create (WBR-02) — never a silent
 * stale base. Side-effect-free when the caller doesn't opt in.
 */
async function refreshBaseFromRemote(
  ctx: CreateContext,
  repoPath: string,
  baseBranch: string
): Promise<CreateWorktreeResult> {
  ctx.onStep?.('refreshing-base')
  const noUpstream: CreateWorktreeResult = {
    ok: false,
    error: `Base branch "${baseBranch}" has no remote upstream to refresh from. Uncheck "Update base branch from remote" to skip.`
  }
  // 1. Resolve the base branch's upstream (e.g. "origin/main").
  let upstream: string
  try {
    const { stdout } = await ctx.deps.run(repoPath, [
      'rev-parse',
      '--abbrev-ref',
      `${baseBranch}@{upstream}`
    ])
    upstream = stdout.trim()
  } catch {
    return noUpstream
  }
  // An upstream with no `<remote>/` prefix is a local-ref tracking branch — there
  // is no remote to refresh from, so treat it like the missing-upstream case.
  const slash = upstream.indexOf('/')
  if (slash < 0) {
    return noUpstream
  }
  const remote = upstream.slice(0, slash)
  const remoteBranch = upstream.slice(slash + 1)

  // 2. Update the remote-tracking ref (credential prompts suppressed; failure blocks).
  try {
    await ctx.deps.run(repoPath, ['fetch', remote, remoteBranch], {
      timeoutMs: ctx.deps.refreshTimeoutMs
    })
  } catch (err) {
    if (isTimeout(err)) {
      return { ok: false, error: fetchTimeoutText(upstream, ctx.deps.refreshTimeoutMs) }
    }
    return { ok: false, error: gitFailureLine(err) }
  }

  // 3. Fast-forward the local base to the fetched upstream tip.
  const hosting = await worktreeHosting(ctx, repoPath, baseBranch)
  const bounded = { timeoutMs: ctx.deps.refreshTimeoutMs }
  try {
    if (hosting) {
      // Base is checked out (the normal case): ff-merge in place — aborts if dirty.
      await ctx.deps.run(hosting, ['merge', '--ff-only', upstream], bounded)
    } else {
      // Base not checked out anywhere: fast-forward the ref directly (ff-only by default).
      await ctx.deps.run(repoPath, ['fetch', remote, `${remoteBranch}:${baseBranch}`], bounded)
    }
  } catch (err) {
    if (isTimeout(err)) {
      return {
        ok: false,
        error: fastForwardTimeoutText(baseBranch, upstream, ctx.deps.refreshTimeoutMs)
      }
    }
    return { ok: false, error: ffFailureLine(err, baseBranch, upstream) }
  }
  return { ok: true }
}

/** Path of the worktree that has `branch` checked out, or null if none does. */
async function worktreeHosting(
  ctx: CreateContext,
  repoPath: string,
  branch: string
): Promise<string | null> {
  try {
    const { stdout } = await ctx.deps.run(repoPath, ['worktree', 'list', '--porcelain'])
    const block = parsePorcelainBlocks(stdout).find((b) => b.branch === branch)
    return block ? block.path : null
  } catch {
    return null
  }
}

/**
 * A limit as the timeout texts write it: `10 min` for a whole number of minutes
 * past one, else seconds (`60 s`, `2 s`). The spec's texts read `60 s` for the
 * refresh and `10 min` for the checkout (CRTO-02, CRTO-03, CRTO-10).
 */
// SPEC_DEVIATION: design.md's limitText gives minutes for any whole number of minutes,
// which would print "1 min" for 60000 ms. Reason: the spec's texts, owner-confirmed,
// read "60 s"; minutes start past one minute so both literals hold.
function limitText(ms: number): string {
  return ms > 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} min` : `${ms / 1000} s`
}

/** The base fetch was killed by its limit (CRTO-02). */
function fetchTimeoutText(upstream: string, ms: number): string {
  return `Fetching ${upstream} timed out after ${limitText(ms)}. Retry, or uncheck "Update base branch from remote" to skip.`
}

/** The fast-forward, either form, was killed by its limit (CRTO-03). */
function fastForwardTimeoutText(baseBranch: string, upstream: string, ms: number): string {
  return `Fast-forwarding "${baseBranch}" to ${upstream} timed out after ${limitText(ms)}. Retry, or uncheck "Update base branch from remote" to skip.`
}

/**
 * The checkout was killed by its limit (CRTO-10). Killing `git worktree add` does
 * not kill the checkout it started, so the folder may remain; the text names it.
 */
function checkoutTimeoutText(target: string, ms: number): string {
  return `Creating the worktree timed out after ${limitText(ms)} and git was stopped. Part of it may remain at ${target}; remove it before retrying.`
}

/** A non-fast-forward reads better as "diverged"; anything else keeps git's own line. */
function ffFailureLine(err: unknown, baseBranch: string, upstream: string): string {
  const stderr = (err as { stderr?: string }).stderr ?? ''
  if (/non-fast-forward|not possible to fast-forward|\[rejected\]/i.test(stderr)) {
    return `Local "${baseBranch}" has diverged from ${upstream} — can't fast-forward. Uncheck "Update base branch from remote" to skip.`
  }
  return gitFailureLine(err)
}

/** The deleter, injected with the real implementation as the default. */
export interface WorktreeRemoveDeps {
  removeDirTree(path: string): Promise<DirRemovalResult>
}

const realRemoveDeps: WorktreeRemoveDeps = { removeDirTree }

/**
 * Delete-then-deregister removal (WRFT-01, WRFT-02). **The app deletes the
 * worktree directory itself and only then asks git to drop the bookkeeping** —
 * git is never the deleter. Two defects drove the inversion: `git worktree
 * remove` deletes its admin dir even when its own deletion failed ("no going
 * back from here"), leaving a folder on disk that no longer belongs to any
 * worktree and that `scanRepos` cannot see; and git for Windows recurses into
 * directory junctions, emptying the AD-013 skills targets while reporting
 * success. Under this order a failed deletion leaves the worktree fully
 * registered — visible, and retryable by simply clicking Remove again.
 *
 * The guard order is the contract: primary → registered → locked → dirty →
 * delete → bookkeeping. **Every guard refuses before a single byte is deleted**,
 * because after the reorder nothing downstream can veto the deletion: git's own
 * lock refusal would arrive only after the files were gone, and the registered
 * check is what stops an unvalidated path reaching a recursive delete.
 * `force` keeps its FRWT meaning — skip the dirty check, nothing else.
 *
 * Failures (guards included) are returned, never thrown.
 */
export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  opts: { force?: boolean } = {},
  deps: WorktreeRemoveDeps = realRemoveDeps
): Promise<RemoveWorktreeResult> {
  // 1. Primary checkout (DLWT-01) — message unchanged.
  if (samePath(repoPath, worktreePath)) {
    return { ok: false, error: "This is the repo's primary checkout — it can't be removed here." }
  }
  // 2. Registered worktree of *this* repo. Also the anti-`rm -rf` guard, so a
  //    git failure here refuses rather than guessing: fail closed.
  let blocks: PorcelainBlock[]
  try {
    const { stdout } = await git(repoPath, ['worktree', 'list', '--porcelain'])
    blocks = parsePorcelainBlocks(stdout)
  } catch (err) {
    return { ok: false, error: gitFailureLine(err) }
  }
  const entry = blocks.find((block) => samePath(block.path, worktreePath))
  if (!entry) {
    return { ok: false, error: `${worktreePath} is not a registered worktree of this repo.` }
  }
  // 3. `git worktree lock` (WRFT-01 AC 3). Presence of the line is the lock —
  //    a bare `locked` parses to '', which is still locked.
  if (entry.locked !== undefined) {
    const reason = entry.locked === '' ? '' : `: ${entry.locked}`
    return {
      ok: false,
      error: `This worktree is locked${reason} — unlock it before removing (git worktree unlock).`
    }
  }
  // 4. Dirty (FRWT) — message unchanged; the only check `force` skips.
  if (!opts.force) {
    const { dirty, changes } = await statusOf(worktreePath)
    if (dirty) {
      return {
        ok: false,
        error: `${changes} uncommitted change${changes === 1 ? '' : 's'} — commit or stash before removing.`
      }
    }
  }
  // 5. Delete. On give-up we return *before touching git*, which is what keeps
  //    the worktree registered and the removal retryable (WRFT-02 AC 1).
  const removal = await deps.removeDirTree(worktreePath)
  if (!removal.ok) {
    const { blockedPath, remaining } = removal.leftover ?? {
      blockedPath: worktreePath,
      remaining: 0
    }
    return {
      ok: false,
      error: leftoverMessage(blockedPath, remaining),
      leftover: { blockedPath, remaining }
    }
  }
  // 6. Bookkeeping only — the directory is already gone, so plain `remove`
  //    suffices (`--force` would protect nothing) and a failure self-heals on
  //    retry, since git accepts removing a worktree whose directory is missing.
  try {
    await git(repoPath, ['worktree', 'remove', worktreePath])
    return { ok: true }
  } catch (err) {
    return { ok: false, error: gitFailureLine(err) }
  }
}

/** What the user needs to act on: what blocked it, how much is left, and that retrying works. */
function leftoverMessage(blockedPath: string, remaining: number): string {
  const items = `${remaining} item${remaining === 1 ? '' : 's'}`
  return `Couldn't delete ${blockedPath} — ${items} still on disk. The worktree is still registered, so you can retry the removal once nothing is using it.`
}

/**
 * Paths from the tree snapshot and the registry may differ in case/separators
 * on Windows; elsewhere both are part of the name (HCS-35).
 */
function samePath(a: string, b: string): boolean {
  if (process.platform !== 'win32') return resolve(a) === resolve(b)
  const norm = (p: string): string => p.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
  return norm(a) === norm(b)
}

export interface PorcelainBlock {
  path: string
  branch: string
  /**
   * Git's `git worktree lock` reason, or `''` for a bare `locked` line. Absent
   * (`undefined`) means the worktree is not locked at all — the three cases must
   * stay distinguishable, because `''` is a *locked* worktree (WRFT-01 AC 3).
   */
  locked?: string
}

/**
 * Blocks are separated by blank lines:
 *   worktree <path>
 *   HEAD <sha>
 *   branch refs/heads/<name>   (or `detached`, or `bare`)
 *   locked [reason]            (only when the worktree is locked)
 *
 * Exported for unit tests (same stance as `parseChangedFiles`): the parse is the
 * pure half of the locked guard, testable against real porcelain without a remove.
 */
export function parsePorcelainBlocks(
  stdout: string,
  platform: NodeJS.Platform = process.platform
): PorcelainBlock[] {
  const blocks: PorcelainBlock[] = []
  for (const raw of stdout.split(/\r?\n\r?\n/)) {
    const lines = raw.split(/\r?\n/).filter(Boolean)
    if (lines.length === 0) continue
    const listed = lines.find((l) => l.startsWith('worktree '))?.slice('worktree '.length)
    if (!listed) continue
    // Git lists every path with `/`; Windows spells it with `\`.
    const path = platform === 'win32' ? listed.replaceAll('/', '\\') : listed
    const branchLine = lines.find((l) => l.startsWith('branch '))
    const head = lines.find((l) => l.startsWith('HEAD '))?.slice('HEAD '.length)
    let branch: string
    if (branchLine) {
      branch = branchLine.slice('branch '.length).replace(/^refs\/heads\//, '')
    } else if (lines.includes('bare')) {
      branch = '(bare)'
    } else {
      branch = `(detached ${head ? head.slice(0, 7) : '?'})`
    }
    // `locked` alone and `locked <reason>` are both lock markers; only the
    // absence of the line means unlocked.
    const lockedLine = lines.find((l) => l === 'locked' || l.startsWith('locked '))
    blocks.push({
      path,
      branch,
      ...(lockedLine === undefined ? {} : { locked: lockedLine.slice('locked'.length).trim() })
    })
  }
  return blocks
}

/**
 * `git status --porcelain` without the index refresh plain `status` does on the
 * side (SCRF-11). That refresh rewrites `index`, which is exactly what the
 * git-state watcher reacts to, so a count run the plain way would trigger
 * another count.
 */
const STATUS_ARGS = ['--no-optional-locks', 'status', '--porcelain']

/**
 * One worktree's change count, or `null` when git could not answer — a path
 * that vanished, a broken gitdir — so a recount can keep the last count
 * instead of showing a clean zero (SCRF-06).
 */
export async function worktreeStatus(
  worktreePath: string
): Promise<{ dirty: boolean; changes: number } | null> {
  try {
    const { stdout } = await git(worktreePath, STATUS_ARGS)
    const changes = stdout.split(/\r?\n/).filter(Boolean).length
    return { dirty: changes > 0, changes }
  } catch {
    return null
  }
}

async function statusOf(worktreePath: string): Promise<{ dirty: boolean; changes: number }> {
  // A worktree whose path vanished or whose gitdir is broken: report clean
  // rather than failing the whole repo listing.
  return (await worktreeStatus(worktreePath)) ?? { dirty: false, changes: 0 }
}

/**
 * Live changed-file list for the force-remove confirmation (FRWT-01) — the same
 * `git status --porcelain` `statusOf` counts, parsed into labelled rows. Swallows
 * errors → `[]` (mirrors `statusOf`'s stance); never the authority for the
 * remove (`removeWorktree` rechecks independently), only what the dialog shows.
 */
export async function changedFilesOf(worktreePath: string): Promise<ChangedFile[]> {
  try {
    const { stdout } = await git(worktreePath, STATUS_ARGS)
    return parseChangedFiles(stdout)
  } catch {
    return []
  }
}

/**
 * Pure porcelain → `ChangedFile[]` (one row per non-empty line, so the count
 * matches `statusOf`'s `changes`). The two-char `XY` code maps to a single label
 * by destructive precedence — deleted > added/copied > renamed > modified — with
 * `??` untracked; renames/copies surface the post-`-> ` destination path, with
 * the pre-`-> ` source as `oldPath`. Git's
 * C-style quoting on special-char/non-ASCII paths is stripped back to the raw path.
 */
export function parseChangedFiles(stdout: string): ChangedFile[] {
  const files: ChangedFile[] = []
  for (const line of stdout.split(/\r?\n/)) {
    if (line === '') continue
    const code = line.slice(0, 2)
    let rest = line.slice(3) // "XY " then the path (or "orig -> dest")
    if (code === '??') {
      files.push({ path: unquotePath(rest), status: 'untracked' })
      continue
    }
    // Only rename (R) and copy (C) entries carry the "orig -> dest" arrow; the
    // surviving file is the destination, and the source is kept as `oldPath`
    // (FDSC-24). Restrict the split to those codes — splitting unconditionally
    // would corrupt a plain path that legitimately contains " -> ".
    if (code.includes('R') || code.includes('C')) {
      const arrow = rest.indexOf(' -> ')
      if (arrow >= 0) {
        const oldPath = unquotePath(rest.slice(0, arrow))
        rest = rest.slice(arrow + ' -> '.length)
        files.push({ path: unquotePath(rest), status: statusFromCode(code), oldPath })
        continue
      }
    }
    files.push({ path: unquotePath(rest), status: statusFromCode(code) })
  }
  return files
}

/** Single label from the porcelain `XY` columns, most-destructive-wins. */
function statusFromCode(code: string): ChangeStatus {
  if (code.includes('D')) return 'deleted'
  // Copy (C) produces a new file at the destination — surface it as added.
  if (code.includes('A') || code.includes('C')) return 'added'
  if (code.includes('R')) return 'renamed'
  return 'modified'
}

/**
 * Reverse git's path quoting: when a path has special/non-ASCII bytes git wraps
 * it in double quotes with C-style escapes (incl. octal byte sequences for
 * UTF-8). Strip the quotes and decode the bytes; plain paths pass through.
 */
function unquotePath(raw: string): string {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return raw
  const body = raw.slice(1, -1)
  const bytes: number[] = []
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch !== '\\') {
      bytes.push(ch.charCodeAt(0) & 0xff)
      continue
    }
    const next = body[i + 1]
    if (next >= '0' && next <= '7') {
      let oct = ''
      let j = i + 1
      while (j < body.length && oct.length < 3 && body[j] >= '0' && body[j] <= '7') oct += body[j++]
      bytes.push(parseInt(oct, 8))
      i = j - 1
    } else {
      const simple: Record<string, number> = { '"': 0x22, '\\': 0x5c, t: 0x09, n: 0x0a, r: 0x0d }
      bytes.push(simple[next] ?? next.charCodeAt(0))
      i++
    }
  }
  return Buffer.from(bytes).toString('utf8')
}
