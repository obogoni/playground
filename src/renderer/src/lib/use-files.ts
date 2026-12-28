import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppConfig, FilesState } from '../../../shared/config'
import type {
  BaseOptions,
  ChangedListing,
  ChangedPath,
  CommitDetail,
  CommitPage,
  CommitRow,
  DirListing,
  DiffRequest,
  DiscardResult,
  DiffSides,
  FileContent,
  FileStat,
  FilesChanged,
  FilesMode,
  PrFile,
  PrRef
} from '../../../shared/files'
import type { LaunchResult } from '../../../shared/shortcuts'
import { api } from './api'
import { mergePages } from './commit-view'
import {
  diffRequestFor,
  tabKeyOf,
  tabsWithAllChanges,
  type DiffMode,
  type UnchangedMode
} from './diff-view'
import { afterDiscard } from './discard-view'
import {
  bumpRevisions,
  filesStateFor,
  keepUnchanged,
  launcherTarget,
  pinTab,
  pressUnchanged as recordPress,
  tabsAfterBulkClose,
  tabsAfterClose,
  tabsAffected,
  unpinTab,
  type BulkClose,
  type UnchangedChoice,
  type UnchangedChoices
} from './files-view'
import { createRefreshGate, mergeBatches } from './refresh-gate'
import { useLatestCallback } from './use-latest-callback'
import type { UsePrLookup } from './use-pr-lookup'
import { usePullRequest, type UsePullRequest } from './use-pull-request'

/** One open file (FXPL-18): what was read for it, and when it was last picked. */
export interface FileTab {
  kind: 'file'
  /** Path relative to the worktree root, forward slashes. */
  path: string
  /** What main answered for it; null while the read is in flight. */
  content: FileContent | null
  /** When the user last picked this tab — the recency FXPL-26 compares. */
  at: number
}

/** One open diff (FDIF-08/09), keyed by the mode it was opened in and its path. */
export interface DiffTab {
  kind: 'diff'
  /**
   * The lens this diff was opened in. It never changes: switching the view's
   * mode must not silently change what an open tab compares (FDIF-09).
   */
  mode: DiffMode
  path: string
  /** The listed change the two sides are derived from, rename included (FDIF-05). */
  changed: ChangedPath
  /** What main answered; null while the read is in flight or there is no base. */
  sides: DiffSides | null
  at: number
}

/**
 * One open commit (FCMT-16/20), keyed by its sha. The row it was opened from
 * travels with it, so the title and the not-pushed marker survive a refresh
 * that no longer lists that commit — an amend leaves the old tab intact
 * (spec edge case).
 */
export interface CommitTab {
  kind: 'commit'
  sha: string
  row: CommitRow
  /** What the commit changed; null while the read is in flight. */
  detail: CommitDetail | null
  at: number
}

/** A line of one side of a diff, where opening it lands (FPRA-12). */
export interface DiffSpot {
  line: number
  side: 'original' | 'modified'
}

/**
 * One open PR diff (FPRA-16), keyed by its pull request and its path.
 * Its sides are read from the provider and held by `files.pr`, not here.
 */
export interface PrDiffTab {
  kind: 'pr-diff'
  /** The pull request it was opened from, which the tab key carries; picking another one later leaves it on this one. */
  pr: PrRef
  path: string
  /** The PR's entry for the file: its status, a rename's old path, its change tracking id. */
  file: PrFile
  /** Where to land once the diff is on screen; set when a thread opened it, then cleared. */
  reveal: DiffSpot | null
  at: number
}

/**
 * Everything the tab strip can hold: the open tabs, plus the fixed one. Any
 * open tab can be pinned (FPOL-01); absent means unpinned.
 */
export type ViewTab = (FileTab | DiffTab | CommitTab | PrDiffTab) & { pinned?: boolean }
export type StripTab = ViewTab | { kind: 'all-changes' } | { kind: 'pr-overview' }

/**
 * Everything one worktree shows, kept in memory for as long as the app runs
 * (FXPL-18). Mode and base are not here: those persist in the config (D4).
 */
interface WorktreeFiles {
  tabs: ViewTab[]
  /** The key of the focused tab (`tabKeyOf`), not its path (FDIF-08). */
  activeTab: string | null
  /** Folder paths opened in the full-folder tree (FXPL-05). */
  expanded: string[]
  /**
   * Folder paths folded in the diff modes' trees, one set for the three of
   * them (FDCL-12). It names what is closed, so a folder not in it is open.
   * Kept apart from the listings, so a re-list never reopens one (FDCL-08).
   */
  collapsed: string[]
  /** The folder last clicked in the tree, and when (FXPL-26). */
  lastFolder: { path: string; at: number } | null
  /** Full-folder listings by folder path; `''` is the worktree root. */
  entries: Record<string, DirListing>
  changed: ChangedListing | null
  uncommitted: ChangedPath[]
  bases: BaseOptions | null
  /** Added and removed counts for the current mode's list (FDIF-19/20). */
  stats: FileStat[]
  /** The Commits list as far as it has been paged in (FCMT-02/09); null before it loads. */
  commits: CommitPage | null
  /**
   * Each tab's last Hide unchanged / Show unchanged press, by tab key. Here
   * and not in the tabs' components, which unmount on every tab switch; in
   * memory only, never written to the config (FOLD-19, FOLD-22).
   */
  unchanged: UnchangedChoices
  /**
   * Disk batches that named each listed Uncommitted file, by path (FWIG-25).
   * In memory only.
   */
  revisions: Record<string, number>
}

/** A worktree the user has not opened yet. Constant, so it stays referentially stable. */
const EMPTY: WorktreeFiles = {
  tabs: [],
  activeTab: null,
  expanded: [],
  collapsed: [],
  lastFolder: null,
  entries: {},
  changed: null,
  uncommitted: [],
  bases: null,
  stats: [],
  commits: null,
  unchanged: {},
  revisions: {}
}

export interface UseFilesOptions {
  /** The selected worktree's path; null when nothing is selected (FXPL-03). */
  worktreePath: string | null
  /** The Files direction is showing. The watch follows it (FXPL-23). */
  active: boolean
  /** App's UI config — the per-worktree lens and the diff preferences (FXPL-13, FDIF-11/16). */
  ui: AppConfig['ui']
  /** Hands a changed slice of `ui` back to App, the one writer of the config (D4). */
  onPersist: (patch: Partial<AppConfig['ui']>) => void
  /**
   * Anything whose identity changes when the worktree tree is re-read. The
   * status bar re-reads it after a push, sync, publish or fetch, and that is
   * the only in-app signal those operations give: they move
   * `refs/remotes/<remote>/<branch>`, which F1's watcher does not report, so
   * without this the not-pushed markers keep lying after the app's own push
   * (FCMT-32, design D1).
   */
  treeRevision?: unknown
  /** The pull request lookup App shares with the status bar (F6). */
  prLookup: UsePrLookup
}

export interface UseFiles {
  /** The lens this worktree is in, restored from the config (FXPL-13). */
  mode: FilesMode
  /** The base the diff mode compares against: the picked one, else `origin/HEAD`. */
  base: string | undefined
  /** `merge-base(HEAD, base)`, or null while it is unknown or gone (edge case). */
  mergeBase: string | null
  bases: BaseOptions | null
  entries: Record<string, DirListing>
  expanded: string[]
  /** Folders folded in the diff modes' trees (FDCL-01). */
  collapsed: string[]
  changed: ChangedListing | null
  uncommitted: ChangedPath[]
  /** The current mode's changed files, whichever diff mode it is in. */
  changedFiles: ChangedPath[]
  stats: FileStat[]
  tabs: ViewTab[]
  /** What the strip renders: All changes first in the diff modes, the Overview in Pull request mode (FDIF-17/18, FPRA-09). */
  strip: StripTab[]
  /** The focused tab's key (`tabKeyOf`); null when nothing is open. */
  activeTab: string | null
  /** How every open diff is laid out (FDIF-11/12). */
  diffLayout: 'side-by-side' | 'inline'
  /** Hide trim-whitespace changes and the line-ending strip with them (FDIF-16). */
  diffIgnoreWhitespace: boolean
  /** The Commits list, paged in (FCMT-02); null before it loads or with no base. */
  commits: CommitPage | null
  /** Changed files in the worktree — the count the uncommitted row shows (FCMT-14). */
  uncommittedCount: number
  /** Bumped when every open diff must re-read against a new git state (FDIF-31). */
  refreshToken: number
  /** Disk batches that named each listed Uncommitted file, by path (FWIG-25). */
  diskRevisions: Readonly<Record<string, number>>
  /** Absolute path the launcher row acts on (FXPL-26); null when nothing is picked. */
  launchTarget: string | null
  setMode: (mode: FilesMode) => void
  setBase: (base: string) => void
  setDiffLayout: (layout: 'side-by-side' | 'inline') => void
  setDiffIgnoreWhitespace: (ignore: boolean) => void
  /** Opens or folds a folder; opening it lists its children once (FXPL-05). */
  toggleFolder: (path: string) => void
  /** Folds or unfolds a folder of a diff mode's tree (FDCL-01/02). */
  toggleCollapsed: (path: string) => void
  /** Records the folder the user just clicked, for the launchers (FXPL-26). */
  selectFolder: (path: string) => void
  openFile: (path: string) => void
  /** Opens the diff of one listed change, in the mode it was listed by (FDIF-01/02). */
  openDiff: (changed: ChangedPath, mode: DiffMode) => void
  /** Which two sides a file of the current mode compares, for the stack. */
  requestFor: (changed: ChangedPath) => DiffRequest | null
  /** Opens, or focuses, the tab holding one commit's stack of diffs (FCMT-16). */
  openCommit: (row: CommitRow) => void
  /** Appends the next page of commits below the ones shown (FCMT-09). */
  loadMoreCommits: () => void
  /** Asks main to open a pushed commit's page; main builds the URL (FCMT-24/28). */
  openCommitInBrowser: (sha: string) => Promise<LaunchResult>
  focusTab: (key: string) => void
  closeTab: (key: string) => void
  /**
   * Discards exactly these uncommitted entries, as the confirmation listed them
   * (FDSC-45), then settles the tabs the result touched and re-lists the mode
   * (FDSC-28..32). Never rejects: a failed request reads as every entry kept.
   */
  discard: (entries: ChangedPath[]) => Promise<DiscardResult>
  /** Pins an unpinned tab or unpins a pinned one; the focus stays where it is (FPOL-01/03/04). */
  togglePin: (key: string) => void
  /** One of the strip's bulk closes, on the selected worktree's tabs (FPOL-06..11). */
  closeTabs: (action: BulkClose) => void
  /** The last Hide unchanged / Show unchanged press of one tab, or null (FOLD-14). */
  unchangedFor: (key: string) => UnchangedChoice | null
  /** Records a press of Hide unchanged or Show unchanged in one tab (FOLD-12, FOLD-13). */
  pressUnchanged: (key: string, mode: UnchangedMode) => void
  /** The Pull request mode's state for this worktree (F4). */
  pr: UsePullRequest
  /**
   * Opens, or focuses, the PR diff of one file of the pull request shown
   * (FPRA-16), landing at `at` when a thread asked for it (FPRA-12).
   */
  openPrDiff: (file: PrFile, at: DiffSpot | null) => void
  /** Forgets where a PR diff tab was to land, once it has landed there. */
  clearReveal: (key: string) => void
}

/**
 * The Files direction's state (AD-004): tabs, expanded folders and the current
 * listing live here, per worktree, so switching away and back restores what the
 * user left (FXPL-06/18). The mode, the base and the two diff preferences
 * persist through App instead, since they outlive the session (FXPL-13,
 * FDIF-12/16, design D4).
 *
 * The hook is mounted by App, above the direction switch, so leaving Files can
 * stop the watch: `files:watch` is called with the selected worktree while the
 * direction is Files and with `null` otherwise (FXPL-23).
 *
 * A `files:changed` batch is reacted to as narrowly as each thing needs. The
 * open file tabs the batch touches are re-read (FXPL-21) and so are the
 * uncommitted diffs of those same paths (FDIF-30) — an agent writing one file
 * must not re-read forty. The mode's list is re-listed unconditionally, because
 * a commit or a `git add` changes what both diff modes list without touching
 * any path in the batch. That same signal, `gitStateChanged`, is the one that
 * re-reads *every* open diff and the counts (FDIF-31): the diff-to-origin side
 * of a file only moves when history does.
 */
/** How long a focus refresh of the Commits list waits out another focus (FCMT-32). */
const FOCUS_REFRESH_MS = 5000

export function useFiles({
  worktreePath,
  active,
  ui,
  onPersist,
  treeRevision,
  prLookup
}: UseFilesOptions): UseFiles {
  const [byWorktree, setByWorktree] = useState<Record<string, WorktreeFiles>>({})
  const [refreshToken, setRefreshToken] = useState(0)
  const here = (worktreePath && byWorktree[worktreePath]) || EMPTY
  const { mode, base } = filesStateFor(ui, worktreePath ?? '')
  // FXPL-10: until the user picks one, the base is whatever `origin/HEAD` names.
  const effectiveBase = base ?? here.bases?.defaultBase ?? undefined
  // FDIF-11/16: absent means side by side with whitespace shown.
  const diffLayout = ui.diffLayout ?? 'side-by-side'
  const diffIgnoreWhitespace = ui.diffIgnoreWhitespace ?? false
  const mergeBase = here.changed?.mergeBase ?? null

  const patchFiles = useCallback(
    (wt: string, patch: (state: WorktreeFiles) => Partial<WorktreeFiles>): void => {
      setByWorktree((prev) => {
        const current = prev[wt] ?? EMPTY
        return { ...prev, [wt]: { ...current, ...patch(current) } }
      })
    },
    []
  )

  const loadDir = useCallback(
    (wt: string, dir: string): Promise<void> => {
      return api
        .invoke('files:list-dir', { worktreePath: wt, dir })
        .then((listing) => patchFiles(wt, (s) => ({ entries: { ...s.entries, [dir]: listing } })))
        .catch(console.error)
    },
    [patchFiles]
  )

  const loadChanged = useCallback(
    (wt: string, from: string): Promise<void> => {
      return api
        .invoke('files:changed-since', { worktreePath: wt, base: from })
        .then((changed) => patchFiles(wt, () => ({ changed })))
        .catch(console.error)
    },
    [patchFiles]
  )

  const loadUncommitted = useCallback(
    (wt: string): Promise<void> => {
      return api
        .invoke('worktrees:changes', { worktreePath: wt })
        .then((files) => patchFiles(wt, () => ({ uncommitted: files })))
        .catch(console.error)
    },
    [patchFiles]
  )

  /** The counts behind the stack's header and every section header (FDIF-19/20). */
  const loadStats = useCallback(
    (wt: string, lens: FilesMode, from: string | undefined): Promise<void> => {
      // Commits mode has no list of its own to count: each commit's tab brings
      // its own counts back with `commits:files`. Pull request mode counts
      // nothing locally: its files are the provider's (FPRA-15).
      if (
        lens === 'full' ||
        lens === 'commits' ||
        lens === 'pull-request' ||
        (lens === 'since-base' && !from)
      ) {
        patchFiles(wt, () => ({ stats: [] }))
        return Promise.resolve()
      }
      return api
        .invoke('files:diff-stats', { worktreePath: wt, mode: lens, base: from })
        .then((stats) => patchFiles(wt, () => ({ stats })))
        .catch(console.error)
    },
    [patchFiles]
  )

  /** The first page of the Commits list, replacing whatever was paged in before. */
  const loadCommits = useCallback(
    (wt: string, from: string | undefined): Promise<void> => {
      // FCMT-07: with no base there is no merge base to stop at, and F1's base
      // prompt takes the list's place rather than the app guessing one.
      if (!from) {
        patchFiles(wt, () => ({ commits: null }))
        return Promise.resolve()
      }
      return api
        .invoke('commits:list', { worktreePath: wt, base: from })
        .then((commits) => patchFiles(wt, () => ({ commits })))
        .catch(console.error)
    },
    [patchFiles]
  )

  /** What one open commit tab shows (FCMT-16); read once per tab. */
  const readCommit = useCallback(
    (wt: string, sha: string): void => {
      api
        .invoke('commits:files', { worktreePath: wt, sha })
        .then((detail) =>
          patchFiles(wt, (s) => ({
            tabs: s.tabs.map((tab) =>
              tab.kind === 'commit' && tab.sha === sha ? { ...tab, detail } : tab
            )
          }))
        )
        .catch(console.error)
    },
    [patchFiles]
  )

  const readTab = useCallback(
    (wt: string, path: string): Promise<void> => {
      return api
        .invoke('files:read', { worktreePath: wt, relPath: path })
        .then((content) =>
          patchFiles(wt, (s) => ({
            tabs: s.tabs.map((tab) =>
              tab.kind === 'file' && tab.path === path ? { ...tab, content } : tab
            )
          }))
        )
        .catch(console.error)
    },
    [patchFiles]
  )

  /**
   * Reads both sides of one open diff tab. A diff-to-origin tab whose base no
   * longer resolves has no sides to read at all: the tab shows F1's base prompt
   * rather than the diff it last held (spec §Edge Cases).
   */
  const readDiff = useCallback(
    (wt: string, tab: DiffTab, from: string | null): Promise<void> => {
      const key = tabKeyOf(tab)
      const put = (sides: DiffSides | null): void =>
        patchFiles(wt, (s) => ({
          tabs: s.tabs.map((open) => (tabKeyOf(open) === key ? { ...open, sides } : open))
        }))
      const request = diffRequestFor(tab.mode, tab.changed, from)
      if (!request) {
        put(null)
        return Promise.resolve()
      }
      return api
        .invoke('files:diff-sides', { worktreePath: wt, request })
        .then(put)
        .catch(console.error)
    },
    [patchFiles]
  )

  /**
   * Re-lists whatever the current mode shows, and its counts (FXPL-22/23,
   * FDIF-19). Settles once every read it started has settled (FWIG-21); like
   * the loaders, it never rejects.
   */
  const refreshMode = useCallback(
    (wt: string, lens: FilesMode, from: string | undefined, expanded: string[]): Promise<void> => {
      const reads = [loadStats(wt, lens, from)]
      if (lens === 'full') {
        reads.push(loadDir(wt, ''))
        for (const dir of expanded) reads.push(loadDir(wt, dir))
      } else if (lens === 'uncommitted') {
        reads.push(loadUncommitted(wt))
      } else if (lens === 'commits') {
        reads.push(loadCommits(wt, from))
        // The uncommitted row's count is read the way the uncommitted mode
        // reads its list, not from the tree snapshot the design suggested: the
        // snapshot only moves when the app re-reads the tree, so a file saved
        // while the list is open would leave the row's number stale.
        reads.push(loadUncommitted(wt))
      } else if (lens === 'pull-request') {
        // The pull request's files come from its provider, through
        // `usePullRequest`; nothing is listed from the local repository.
      } else if (from) {
        reads.push(loadChanged(wt, from))
      } else {
        // FXPL-11: with no base there is nothing to compare, and the picker
        // asks for one rather than the app guessing.
        patchFiles(wt, () => ({ changed: null }))
      }
      return Promise.allSettled(reads).then(() => undefined)
    },
    [loadDir, loadUncommitted, loadChanged, loadCommits, loadStats, patchFiles]
  )

  // What the `files:changed` subscription needs to read without resubscribing
  // on every keystroke of state.
  const live = useRef({ worktreePath, active, mode, effectiveBase, here, mergeBase })
  useEffect(() => {
    live.current = { worktreePath, active, mode, effectiveBase, here, mergeBase }
  })

  // The picker's choices and the `origin/HEAD` default (FXPL-09/10/11). One git
  // call per worktree visit; the diff mode cannot list until it resolves.
  useEffect(() => {
    if (!active || !worktreePath) return
    api
      .invoke('files:bases', { worktreePath })
      .then((bases) => patchFiles(worktreePath, () => ({ bases })))
      .catch(console.error)
  }, [active, worktreePath, patchFiles])

  // The current mode's list. `expanded` is read through the ref on purpose: as a
  // dependency it would re-list a folder that `toggleFolder` has just listed.
  useEffect(() => {
    if (!active || !worktreePath) return
    refreshMode(worktreePath, mode, effectiveBase, live.current.here.expanded)
  }, [active, worktreePath, mode, effectiveBase, refreshMode])

  // FDIF-32: the base moved, so every diff-to-origin diff compares against a
  // different commit. Keyed on the resolved merge base rather than on the chosen
  // branch, because that is what the two sides are actually read at, and it is
  // only known once the new listing has come back. Uncommitted diffs compare
  // `HEAD` against the disk and are untouched by it.
  useEffect(() => {
    if (!active || !worktreePath) return
    const wt = worktreePath
    for (const tab of live.current.here.tabs) {
      if (tab.kind === 'diff' && tab.mode === 'since-base') readDiff(wt, tab, mergeBase)
    }
  }, [active, worktreePath, mergeBase, readDiff])

  // FCMT-32: the tree was re-read, which is what the status bar does after a
  // push, sync, publish or fetch succeeds. Re-listing recomputes the markers.
  // Compared against the last value rather than merely depended on, so the
  // mount and a mode switch do not fetch the page a second time.
  const seenTree = useRef(treeRevision)
  useEffect(() => {
    if (seenTree.current === treeRevision) return
    seenTree.current = treeRevision
    const current = live.current
    if (!current.active || !current.worktreePath || current.mode !== 'commits') return
    loadCommits(current.worktreePath, current.effectiveBase)
  }, [treeRevision, loadCommits])

  // FCMT-32: a push from outside the app moves the same refs and gives no
  // signal at all, so the window regaining focus stands in — debounced by 5 s,
  // the way App debounces its own focus refresh, against focus flapping.
  const lastFocusAt = useRef(0)
  useEffect(() => {
    const onFocus = (): void => {
      const now = Date.now()
      if (now - lastFocusAt.current < FOCUS_REFRESH_MS) return
      lastFocusAt.current = now
      const current = live.current
      if (!current.active || !current.worktreePath || current.mode !== 'commits') return
      loadCommits(current.worktreePath, current.effectiveBase)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [loadCommits])

  // FXPL-23: one worktree is watched, and only while the direction is Files.
  // Pull request mode shows the provider's copy, so the disk is not watched.
  const watching = active && mode !== 'pull-request'
  useEffect(() => {
    api.invoke('files:watch', { worktreePath: watching ? worktreePath : null }).catch(console.error)
  }, [watching, worktreePath])

  // F4: the Pull request lens, over the lookup App shares with the status bar (F6).
  const pr = usePullRequest({
    worktreePath,
    active: active && mode === 'pull-request',
    lookup: prLookup
  })

  /**
   * One batch refresh, run by the gate (FWIG-18..21). It reads the view as it
   * is when it starts, not as it was when the batch arrived (FWIG-22): a
   * waiting batch may start after a mode switch, and one for a worktree or a
   * direction already left does nothing (FWIG-23). It settles once every read
   * it started has settled, and never rejects.
   */
  const runBatch = useLatestCallback((event: FilesChanged): Promise<void> => {
    const current = live.current
    if (!current.active || !current.worktreePath) return Promise.resolve()
    if (event.worktreePath !== current.worktreePath) return Promise.resolve()
    const wt = current.worktreePath
    const tabs = current.here.tabs
    const reads: Promise<void>[] = []
    // Every open file tab the batch touches is re-read in place (FXPL-21/24).
    const open = tabs.filter((tab): tab is FileTab => tab.kind === 'file').map((tab) => tab.path)
    for (const path of tabsAffected(open, event.paths)) reads.push(readTab(wt, path))

    const diffs = tabs.filter((tab): tab is DiffTab => tab.kind === 'diff')
    if (event.gitStateChanged) {
      // FDIF-31: the index or HEAD moved, so both sides of everything may have.
      for (const tab of diffs) reads.push(readDiff(wt, tab, current.mergeBase))
      setRefreshToken((token) => token + 1)
    } else {
      // FDIF-30: a write on disk only moves the uncommitted diff of that file.
      const uncommitted = diffs.filter((tab) => tab.mode === 'uncommitted')
      const touched = new Set(
        tabsAffected(
          uncommitted.map((tab) => tab.path),
          event.paths
        )
      )
      for (const tab of uncommitted) {
        if (touched.has(tab.path)) reads.push(readDiff(wt, tab, current.mergeBase))
      }
      // FWIG-25: in the uncommitted stack, the sections of the listed files
      // the batch names re-read, and no other.
      if (current.mode === 'uncommitted') {
        const listed = current.here.uncommitted.map((file) => file.path)
        const named = tabsAffected(listed, event.paths)
        if (named.length > 0) {
          patchFiles(wt, (s) => ({ revisions: bumpRevisions(s.revisions, named) }))
        }
      }
    }
    reads.push(refreshMode(wt, current.mode, current.effectiveBase, current.here.expanded))
    return Promise.allSettled(reads).then(() => undefined)
  })

  // One batch refresh at a time, with one merged trailing run (FWIG-18..21).
  // Created once; `runBatch` keeps its identity, so the gate always runs the
  // latest one. Only `files:changed` batches go through it: a mode switch, a
  // base change, a discard and the first listing still refresh at once.
  const [gate] = useState(() => createRefreshGate<FilesChanged>(runBatch, mergeBatches))

  useEffect(() => {
    return api.on('files:changed', (event) => {
      const current = live.current
      if (!current.active || !current.worktreePath) return
      if (event.worktreePath !== current.worktreePath) return
      gate.request(event)
    })
  }, [gate])

  // FWIG-23: a batch waiting for another worktree, or for a direction just
  // left, is dropped; the running one finishes and finds nothing to do.
  useEffect(() => {
    gate.dropWaiting()
  }, [gate, active, worktreePath])

  const persist = useCallback(
    (patch: Partial<FilesState>): void => {
      if (!worktreePath) return
      const next = { ...filesStateFor(ui, worktreePath), ...patch }
      onPersist({ files: { ...(ui.files ?? {}), [worktreePath]: next } })
    },
    [ui, worktreePath, onPersist]
  )

  const setMode = useCallback((next: FilesMode): void => persist({ mode: next }), [persist])
  const setBase = useCallback((next: string): void => persist({ base: next }), [persist])
  // FDIF-12/16: one global choice for every open diff, persisted like the rest
  // of `ui.*` and applied to the editors already on screen.
  const setDiffLayout = useCallback(
    (next: 'side-by-side' | 'inline'): void => onPersist({ diffLayout: next }),
    [onPersist]
  )
  const setDiffIgnoreWhitespace = useCallback(
    (next: boolean): void => onPersist({ diffIgnoreWhitespace: next }),
    [onPersist]
  )

  const toggleFolder = useCallback(
    (path: string): void => {
      if (!worktreePath) return
      const wt = worktreePath
      patchFiles(wt, (s) => ({
        expanded: s.expanded.includes(path)
          ? s.expanded.filter((dir) => dir !== path)
          : [...s.expanded, path]
      }))
      // FXPL-05: a folder's children are listed when it opens, and only once —
      // a folder already listed keeps what it has.
      if (!here.expanded.includes(path) && here.entries[path] === undefined) loadDir(wt, path)
    },
    [worktreePath, patchFiles, loadDir, here]
  )

  const toggleCollapsed = useCallback(
    (path: string): void => {
      if (!worktreePath) return
      patchFiles(worktreePath, (s) => ({
        collapsed: s.collapsed.includes(path)
          ? s.collapsed.filter((dir) => dir !== path)
          : [...s.collapsed, path]
      }))
    },
    [worktreePath, patchFiles]
  )

  const selectFolder = useCallback(
    (path: string): void => {
      if (!worktreePath) return
      patchFiles(worktreePath, () => ({ lastFolder: { path, at: Date.now() } }))
    },
    [worktreePath, patchFiles]
  )

  const openFile = useCallback(
    (path: string): void => {
      if (!worktreePath) return
      const wt = worktreePath
      const at = Date.now()
      const key = tabKeyOf({ kind: 'file', path })
      // Decided from the ref, NOT from inside the updater below: React runs a
      // setState updater at the next render, so a flag assigned in there is
      // still false on the line after the call and the read never fires — the
      // tab opens and sits at "Loading…" forever (caught by the T23 smoke).
      const known = live.current.here.tabs.find(
        (tab): tab is FileTab => tab.kind === 'file' && tab.path === path
      )
      const needsRead = !known || known.content === null
      patchFiles(wt, (s) => {
        const existing = s.tabs.find((tab) => tabKeyOf(tab) === key)
        // FXPL-16: an already-open file focuses its tab instead of opening a second one.
        if (existing) {
          return {
            tabs: s.tabs.map((tab) => (tabKeyOf(tab) === key ? { ...tab, at } : tab)),
            activeTab: key
          }
        }
        const tab: FileTab = { kind: 'file', path, content: null, at }
        return { tabs: [...s.tabs, tab], activeTab: key }
      })
      if (needsRead) readTab(wt, path)
    },
    [worktreePath, patchFiles, readTab]
  )

  const openDiff = useCallback(
    (changed: ChangedPath, lens: DiffMode): void => {
      if (!worktreePath) return
      const wt = worktreePath
      const at = Date.now()
      const key = tabKeyOf({ kind: 'diff', mode: lens, path: changed.path })
      const known = live.current.here.tabs.find((tab) => tabKeyOf(tab) === key)
      const tab: DiffTab = {
        kind: 'diff',
        mode: lens,
        path: changed.path,
        changed,
        sides: null,
        at
      }
      patchFiles(wt, (s) => {
        // FDIF-08: the same path is a different tab in each mode, and different
        // again from its file tab, so an already-open diff focuses rather than
        // duplicating.
        if (s.tabs.some((open) => tabKeyOf(open) === key)) {
          return {
            tabs: s.tabs.map((open) => (tabKeyOf(open) === key ? { ...open, at } : open)),
            activeTab: key
          }
        }
        return { tabs: [...s.tabs, tab], activeTab: key }
      })
      if (!known) readDiff(wt, tab, live.current.mergeBase)
    },
    [worktreePath, patchFiles, readDiff]
  )

  const openCommit = useCallback(
    (row: CommitRow): void => {
      if (!worktreePath) return
      const wt = worktreePath
      const at = Date.now()
      const key = tabKeyOf({ kind: 'commit', sha: row.sha })
      // Read from the ref, not from inside the updater: an updater runs at the
      // next render, so a flag set in there is still false on the line below
      // and the read never fires (the trap `openFile` documents).
      const known = live.current.here.tabs.find(
        (tab): tab is CommitTab => tab.kind === 'commit' && tab.sha === row.sha
      )
      const needsRead = !known || known.detail === null
      patchFiles(wt, (s) => {
        // FCMT-16: an already-open commit focuses its tab, it does not open a
        // second one — the sha is the identity (FCMT-20).
        if (s.tabs.some((open) => tabKeyOf(open) === key)) {
          return {
            tabs: s.tabs.map((open) => (tabKeyOf(open) === key ? { ...open, at } : open)),
            activeTab: key
          }
        }
        const tab: CommitTab = { kind: 'commit', sha: row.sha, row, detail: null, at }
        return { tabs: [...s.tabs, tab], activeTab: key }
      })
      if (needsRead) readCommit(wt, row.sha)
    },
    [worktreePath, patchFiles, readCommit]
  )

  const openPrDiff = useCallback(
    (file: PrFile, at: DiffSpot | null): void => {
      const detail = pr.detail
      if (!worktreePath || !detail) return
      const ref: PrRef = { target: detail.target, id: detail.id }
      const now = Date.now()
      const key = tabKeyOf({ kind: 'pr-diff', pr: ref, path: file.path })
      patchFiles(worktreePath, (s) => {
        // As for every other tab, an open PR diff focuses rather than
        // duplicating; a thread's activation still moves it to its line.
        if (s.tabs.some((open) => tabKeyOf(open) === key)) {
          return {
            tabs: s.tabs.map((open) =>
              tabKeyOf(open) === key ? { ...open, at: now, ...(at ? { reveal: at } : {}) } : open
            ),
            activeTab: key
          }
        }
        const tab: PrDiffTab = {
          kind: 'pr-diff',
          pr: ref,
          path: file.path,
          file,
          reveal: at,
          at: now
        }
        return { tabs: [...s.tabs, tab], activeTab: key }
      })
    },
    [worktreePath, patchFiles, pr.detail]
  )

  const clearReveal = useCallback(
    (key: string): void => {
      if (!worktreePath) return
      patchFiles(worktreePath, (s) => ({
        tabs: s.tabs.map((tab) =>
          tab.kind === 'pr-diff' && tabKeyOf(tab) === key ? { ...tab, reveal: null } : tab
        )
      }))
    },
    [worktreePath, patchFiles]
  )

  const loadMoreCommits = useCallback((): void => {
    const wt = worktreePath
    const page = live.current.here.commits
    if (!wt || !effectiveBase || !page?.hasMore || page.cursor === null) return
    api
      .invoke('commits:list', { worktreePath: wt, base: effectiveBase, cursor: page.cursor })
      .then((next) =>
        patchFiles(wt, (s) => ({
          // The newer page's flags win — `hasMore`, `cursor`, `upstream` — and
          // its rows are appended below the ones already read (FCMT-09).
          commits: s.commits
            ? { ...next, commits: mergePages(s.commits.commits, next.commits) }
            : next
        }))
      )
      .catch(console.error)
  }, [worktreePath, effectiveBase, patchFiles])

  const openCommitInBrowser = useCallback(
    (sha: string): Promise<LaunchResult> => {
      if (!worktreePath) return Promise.resolve({ ok: false, error: 'No worktree is selected.' })
      return api.invoke('commits:open', { worktreePath, sha })
    },
    [worktreePath]
  )

  const requestFor = useCallback(
    // Only the two diff modes compare a path against something. Full-folder
    // mode has no second side, and Commits mode builds its sides from a sha
    // rather than from the mode (FCMT-17). Pull request mode reads both sides
    // from its provider (FPRA-16).
    (changed: ChangedPath): DiffRequest | null =>
      mode === 'full' || mode === 'commits' || mode === 'pull-request'
        ? null
        : diffRequestFor(mode, changed, mergeBase),
    [mode, mergeBase]
  )

  const focusTab = useCallback(
    (key: string): void => {
      if (!worktreePath) return
      patchFiles(worktreePath, (s) => ({
        tabs: s.tabs.map((tab) => (tabKeyOf(tab) === key ? { ...tab, at: Date.now() } : tab)),
        activeTab: key
      }))
    },
    [worktreePath, patchFiles]
  )

  const closeTab = useCallback(
    (key: string): void => {
      if (!worktreePath) return
      patchFiles(worktreePath, (s) => {
        // The strip, not the open tabs: `tabsAfterClose` has to see the fixed
        // tab to refuse closing it and to catch the focus (FDIF-17).
        const keys = tabsWithAllChanges(s.tabs, mode).map(tabKeyOf)
        const index = keys.indexOf(key)
        if (index === -1) return {}
        const after = tabsAfterClose(keys, index, s.activeTab)
        return {
          tabs: s.tabs.filter((tab) => after.tabs.includes(tabKeyOf(tab))),
          activeTab: after.active,
          // A closed tab forgets its choice (FOLD-21).
          unchanged: keepUnchanged(s.unchanged, after.tabs)
        }
      })
    },
    [worktreePath, patchFiles, mode]
  )

  const discard = useCallback(
    async (entries: ChangedPath[]): Promise<DiscardResult> => {
      if (!worktreePath) {
        return { files: entries.map((entry) => keptByGit(entry, 'No worktree is selected.')) }
      }
      const wt = worktreePath
      // FDSC-45: the entries go as the confirmation listed them, never re-derived
      // from whatever the list holds by now.
      const result = await api
        .invoke('files:discard', { worktreePath: wt, entries })
        .catch((err: unknown) => ({
          files: entries.map((entry) =>
            keptByGit(entry, err instanceof Error ? err.message : String(err))
          )
        }))
      // Which tabs close and which re-read is afterDiscard's decision alone.
      patchFiles(wt, (s) => {
        const { close } = afterDiscard(s.tabs.map(tabKeyOf), entries, result)
        if (close.length === 0) return {}
        // One close at a time through the strip, so focus moves the way
        // closing each tab by hand would move it (FXPL-19).
        let keys = tabsWithAllChanges(s.tabs, live.current.mode).map(tabKeyOf)
        let active = s.activeTab
        for (const key of close) {
          const index = keys.indexOf(key)
          if (index === -1) continue
          const after = tabsAfterClose(keys, index, active)
          keys = after.tabs
          active = after.active
        }
        return {
          tabs: s.tabs.filter((tab) => keys.includes(tabKeyOf(tab))),
          activeTab: active,
          // A closed tab forgets its choice (FOLD-21).
          unchanged: keepUnchanged(s.unchanged, keys)
        }
      })
      const current = live.current
      if (current.worktreePath === wt) {
        const { reread } = afterDiscard(current.here.tabs.map(tabKeyOf), entries, result)
        for (const path of reread) readTab(wt, path)
        refreshMode(wt, current.mode, current.effectiveBase, current.here.expanded)
      }
      return result
    },
    [worktreePath, patchFiles, readTab, refreshMode]
  )

  // Pins live on the worktree's tabs, so each worktree keeps its own (FXPL-18).
  const togglePin = useCallback(
    (key: string): void => {
      if (!worktreePath) return
      patchFiles(worktreePath, (s) => {
        const tab = s.tabs.find((open) => tabKeyOf(open) === key)
        if (!tab) return {}
        return { tabs: tab.pinned ? unpinTab(s.tabs, key) : pinTab(s.tabs, key) }
      })
    },
    [worktreePath, patchFiles]
  )

  const closeTabs = useCallback(
    (action: BulkClose): void => {
      if (!worktreePath) return
      patchFiles(worktreePath, (s) => {
        // The strip, as for one close: the rule has to see All changes to
        // spare it and to hand it the focus (FDIF-17).
        const strip = tabsWithAllChanges(s.tabs, mode).map((tab) => ({
          key: tabKeyOf(tab),
          pinned: 'pinned' in tab && tab.pinned === true
        }))
        const after = tabsAfterBulkClose(strip, s.activeTab, action)
        return {
          tabs: s.tabs.filter((tab) => after.keys.includes(tabKeyOf(tab))),
          activeTab: after.active,
          unchanged: keepUnchanged(s.unchanged, after.keys)
        }
      })
    },
    [worktreePath, patchFiles, mode]
  )

  const pressUnchanged = useCallback(
    (key: string, mode: UnchangedMode): void => {
      if (!worktreePath) return
      patchFiles(worktreePath, (s) => ({ unchanged: recordPress(s.unchanged, key, mode) }))
    },
    [worktreePath, patchFiles]
  )

  // `tabsWithAllChanges` is generic over what the strip holds and widens its
  // element type to `TabRef`; nothing it returns is anything but one of the
  // open tabs or the fixed one, which is exactly `StripTab`.
  const strip = tabsWithAllChanges(here.tabs, mode) as StripTab[]
  const keys = strip.map(tabKeyOf)
  // A focus naming a tab that is gone falls to the first of the strip, which in
  // both diff modes is All changes and in Pull request mode the Overview — the
  // reason closing the tab beside it never leaves the column empty (FDIF-17,
  // FPRA-09).
  const stillOpen = here.activeTab !== null && keys.includes(here.activeTab)
  const activeTab = stillOpen ? here.activeTab : (keys[0] ?? null)
  const focused = here.tabs.find((tab) => tabKeyOf(tab) === activeTab) ?? null
  // A commit tab names no path on disk, so it never becomes a launcher target.
  const focusedPath = focused && focused.kind !== 'commit' ? focused : null
  const target = launcherTarget(
    focusedPath ? { path: focusedPath.path, at: focusedPath.at } : null,
    here.lastFolder
  )

  return {
    mode,
    base: effectiveBase,
    mergeBase,
    bases: here.bases,
    entries: here.entries,
    expanded: here.expanded,
    collapsed: here.collapsed,
    changed: here.changed,
    uncommitted: here.uncommitted,
    changedFiles: mode === 'uncommitted' ? here.uncommitted : (here.changed?.files ?? []),
    stats: here.stats,
    commits: here.commits,
    uncommittedCount: here.uncommitted.length,
    tabs: here.tabs,
    strip,
    activeTab,
    diffLayout,
    diffIgnoreWhitespace,
    refreshToken,
    diskRevisions: here.revisions,
    launchTarget: worktreePath && target !== null ? absoluteIn(worktreePath, target) : null,
    setMode,
    setBase,
    setDiffLayout,
    setDiffIgnoreWhitespace,
    toggleFolder,
    toggleCollapsed,
    selectFolder,
    openFile,
    openDiff,
    requestFor,
    openCommit,
    loadMoreCommits,
    openCommitInBrowser,
    focusTab,
    closeTab,
    discard,
    togglePin,
    closeTabs,
    unchangedFor: (key) => here.unchanged[key] ?? null,
    pressUnchanged,
    pr,
    openPrDiff,
    clearReveal
  }
}

/** An entry the discard could not act on, reported with git's cause (design, Error Handling). */
function keptByGit(entry: ChangedPath, detail: string): DiscardResult['files'][number] {
  return { path: entry.path, kept: { cause: 'git', detail } }
}

/**
 * A worktree-relative path as the launchers need it: absolute, with the
 * worktree's own separators. `explorer.exe /select,` parses its own command line and wants
 * backslashes, and every tool the launcher row offers is Windows-only.
 */
export function absoluteIn(worktreePath: string, relPath: string): string {
  const root = worktreePath.replace(/[\\/]+$/, '')
  if (root.startsWith('/')) return relPath === '' ? root : `${root}/${relPath}`
  const rest = relPath.replace(/\//g, '\\')
  return rest === '' ? root : `${root}\\${rest}`
}
