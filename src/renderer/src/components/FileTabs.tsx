import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import type { ChangedPath } from '../../../shared/files'
import type { ShortcutTool } from '../../../shared/shortcuts'
import { api } from '../lib/api'
import { commitTabTitle } from '../lib/commit-view'
import { ALL_CHANGES_KEY, tabKeyOf } from '../lib/diff-view'
import type { BulkClose } from '../lib/files-view'
import {
  forgetClosed,
  sourceToggleLabel,
  toggleSource,
  viewerFor,
  type SourceTabs
} from '../lib/markdown-view'
import type { DiffTab, FileTab, StripTab, UseFiles } from '../lib/use-files'
import { AllChangesTab } from './AllChangesTab'
import { CodeViewer } from './CodeViewer'
import { CommitTab } from './CommitTab'
import { DiffViewer, type DiffHandle } from './DiffViewer'
import { FileIcon } from './FileIcon'
import { FilePlaceholder } from './FilePlaceholder'
import { Icon, type IconName } from './Icon'
import { MarkdownView } from './MarkdownView'
import { PrDiffTab } from './PrDiffTab'
import { PrOverview } from './PrOverview'
import './FileTabs.css'

interface FileTabsProps {
  /** The selected worktree, absolute — what the All changes stack reads in. */
  worktreePath: string
  files: UseFiles
  /** The launcher's existing failure toast (FXPL-30). */
  onToast: (message: string) => void
  /** Opens the discard confirmation for these uncommitted entries (FDSC-38). */
  onDiscard: (entries: ChangedPath[]) => void
}

/** The launcher row of FXPL-25, in the order the requirement lists it. */
const LAUNCHERS: { tool: ShortcutTool; label: string; icon: IconName }[] = [
  { tool: 'explorer', label: 'File Explorer', icon: 'folder' },
  { tool: 'vscode', label: 'VS Code', icon: 'code' },
  { tool: 'vs2022', label: 'VS 2022', icon: 'shield' },
  { tool: 'vs2026', label: 'VS 2026', icon: 'shield' }
]

/**
 * The strip's menu (FPOL-12/13): a tab's own, opened by right-clicking it, or
 * the ⋯ button's, which names no tab and offers only the closes that need none.
 */
interface StripMenu {
  x: number
  y: number
  /** The right-clicked tab's key; null for the ⋯ menu. */
  anchor: string | null
  pinned: boolean
}

/**
 * VS Code's own binding for next / previous change in its diff editor, read out
 * of the installed build by the F2 spike: `Alt+F5` and `Shift+Alt+F5`
 * (FDIF-25). Not F7, which most references still name and which now belongs to
 * the accessible diff viewer.
 *
 * One listener for the whole column, here rather than inside each editor: the
 * strip is what knows whether a diff tab or the All changes stack is in front
 * of the reader, and the stack answers the same keys by walking across files
 * (FDIF-26). Twelve mounted editors each binding the key would race for it.
 */
function changeShortcut(event: KeyboardEvent): 'next' | 'previous' | null {
  if (event.key !== 'F5' || !event.altKey || event.ctrlKey || event.metaKey) return null
  return event.shiftKey ? 'previous' : 'next'
}

/** How a markdown tab is shown and where its links go (markdown-view). */
interface MarkdownHost {
  worktreePath: string
  showingSource: boolean
  onOpenFile: (path: string, anchor: string | null) => void
  onToast: (message: string) => void
  initialAnchor: string | null
  onAnchorUsed: () => void
}

/** What an open file shows: the file, or why it cannot be shown. */
function FileBody({ tab, markdown }: { tab: FileTab; markdown: MarkdownHost }): JSX.Element {
  if (!tab.content) return <div className="file-tabs-note">Loading…</div>
  const content = tab.content
  // `viewerFor` decides every kind (markdown-view AC 1, AC 8): a `.md` read as
  // text renders, with a switch to this same Monaco view; one that is not text
  // keeps today's placeholder.
  const viewer = viewerFor(tab.path, content)
  if (content.kind === 'text') {
    return viewer === 'markdown' ? (
      <MarkdownView path={tab.path} text={content.text} {...markdown} />
    ) : (
      <CodeViewer path={tab.path} text={content.text} />
    )
  }
  if (viewer === 'error' && content.kind === 'error') {
    return <div className="file-tabs-error">{content.message}</div>
  }
  switch (content.kind) {
    case 'binary':
      return <FilePlaceholder path={tab.path} kind="binary" size={content.size} />
    case 'too-large':
      return <FilePlaceholder path={tab.path} kind="too-large" size={content.size} />
    case 'missing':
      return <FilePlaceholder path={tab.path} kind="missing" />
    case 'error':
      return <div className="file-tabs-error">{content.message}</div>
  }
}

/** What an open diff shows, or why it has nothing to compare. */
function DiffBody({
  files,
  tab,
  onHandle
}: {
  files: UseFiles
  tab: DiffTab
  onHandle: (handle: DiffHandle | null) => void
}): JSX.Element {
  // The base stopped resolving, so there is no second side. F1's prompt takes
  // the diff's place rather than the picture it last held (spec §Edge Cases).
  if (tab.mode === 'since-base' && files.changed !== null && files.changed.mergeBase === null) {
    return <div className="file-tabs-note">Choose a base branch to compare this branch with.</div>
  }
  if (!tab.sides) return <div className="file-tabs-note">Loading…</div>
  return (
    <DiffViewer
      path={tab.path}
      sides={tab.sides}
      layout={files.diffLayout}
      ignoreWhitespace={files.diffIgnoreWhitespace}
      unchanged={files.unchangedFor(tabKeyOf(tab))}
      onHandle={onHandle}
    />
  )
}

/**
 * The Files direction's right column: the tab strip (FXPL-16/18/19, FDIF-17),
 * the diff controls and the launcher row under it (FXPL-25), and the active
 * tab's viewer or placeholder.
 *
 * In both diff modes the strip opens with **All changes**, which has no close
 * button and is derived from the mode rather than stored, so it follows a mode
 * switch while the diff tabs beside it keep comparing what they were opened on
 * (FDIF-09/17/18). A diff tab carries a glyph so it reads apart from the file
 * tab of the same path.
 *
 * The launchers act on `launchTarget`, which is the active tab's file — a diff
 * tab's file exactly as a file tab's (FDIF-29) — unless a folder was clicked in
 * the tree more recently (FXPL-26). With nothing picked at all they are
 * disabled rather than hidden: FXPL-25 puts them under the tabs
 * unconditionally, and a row that comes and goes reads as a bug.
 *
 * **This is the only launcher row on screen.** `FilePlaceholder` was built with
 * one of its own (T15) because FXPL-20 asks a binary tab for "the launchers";
 * that row is gone now, because this one sits in the same column, is always
 * visible above the placeholder, and targets the same file.
 *
 * Only the active tab is mounted, keyed by its tab key, so Monaco creates one
 * editor per tab and disposes it when the tab loses focus or closes.
 */
export function FileTabs({ worktreePath, files, onToast, onDiscard }: FileTabsProps): JSX.Element {
  const active: StripTab | null =
    files.strip.find((tab) => tabKeyOf(tab) === files.activeTab) ?? null

  // Whatever diff surface is in front of the reader — one editor, or the whole
  // stack answering for the section the walk is standing in.
  const handle = useRef<DiffHandle | null>(null)
  const [navigable, setNavigable] = useState(false)
  const onHandle = useCallback((next: DiffHandle | null): void => {
    handle.current = next
    setNavigable(next !== null)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const direction = changeShortcut(event)
      if (!direction) return
      event.preventDefault()
      handle.current?.goToDiff(direction)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const [menu, setMenu] = useState<StripMenu | null>(null)

  // markdown-view AC 2: each markdown tab's rendered/source choice, kept while
  // the tab is open and dropped when it closes, so a reopened tab is rendered.
  // Pruned while rendering, when the set of open tabs changes.
  const [sourceTabs, setSourceTabs] = useState<SourceTabs>(() => new Set())
  const openKeys = files.strip.map(tabKeyOf).join('\n')
  const [prunedFor, setPrunedFor] = useState(openKeys)
  if (prunedFor !== openKeys) {
    setPrunedFor(openKeys)
    setSourceTabs((tabs) => forgetClosed(tabs, openKeys.split('\n')))
  }
  // A heading a link asked for, scrolled to when the opened tab first renders.
  const [anchors, setAnchors] = useState<ReadonlyMap<string, string>>(() => new Map())
  const { openFile } = files
  const openFromLink = useCallback(
    (path: string, anchor: string | null): void => {
      const key = tabKeyOf({ kind: 'file', path })
      setAnchors((current) => {
        const next = new Map(current)
        if (anchor) next.set(key, anchor)
        else next.delete(key)
        return next
      })
      openFile(path)
    },
    [openFile]
  )
  const anchorUsed = useCallback((key: string): void => {
    setAnchors((current) => {
      if (!current.has(key)) return current
      const next = new Map(current)
      next.delete(key)
      return next
    })
  }, [])

  // Any click or Escape dismisses the menu and changes no tab, as the sidebar's
  // and the commit list's menus do (FPOL-13).
  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null)
    }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const bulk = (action: BulkClose): void => {
    files.closeTabs(action)
    setMenu(null)
  }

  const launch = (tool: ShortcutTool): void => {
    const path = files.launchTarget
    if (!path) return
    api
      .invoke('shortcuts:launch', { tool, path })
      .then((result) => {
        if (!result.ok) onToast(result.error ?? 'Launch failed')
      })
      .catch((err) => onToast(err instanceof Error ? err.message : String(err)))
  }

  // The open file tab that reads as markdown, which gets the source switch.
  const markdownTab =
    active?.kind === 'file' &&
    active.content !== null &&
    viewerFor(active.path, active.content) === 'markdown'
      ? active
      : null

  // The Overview is not a diff: it gets none of the diff controls.
  const onDiffSurface = active !== null && active.kind !== 'file' && active.kind !== 'pr-overview'
  const diffTab = active?.kind === 'diff' ? active : null
  // A PR diff folds like any one-file diff (FPRA-17).
  const foldTab = active?.kind === 'diff' || active?.kind === 'pr-diff' ? active : null

  return (
    <div className="file-tabs">
      <div className="file-tabs-strip" role="tablist" aria-label="Open files">
        {files.strip.map((tab) => {
          const key = tabKeyOf(tab)
          // FDIF-17, FPRA-09: All changes and the Overview are the strip's
          // fixed tabs — no pin, no close, no menu (#125).
          const fixed = tab.kind === 'all-changes' || tab.kind === 'pr-overview'
          const pinned = 'pinned' in tab && tab.pinned === true
          // FCMT-04: a commit tab is named by its sha and subject, and carries
          // its whole message as the tooltip.
          const label =
            tab.kind === 'all-changes'
              ? 'All changes'
              : tab.kind === 'pr-overview'
                ? 'Overview'
                : tab.kind === 'commit'
                  ? commitTabTitle(tab.row)
                  : (tab.path.split('/').pop() ?? tab.path)
          const title =
            tab.kind === 'all-changes'
              ? 'Every change in this mode'
              : tab.kind === 'pr-overview'
                ? 'The pull request: its description, reviewers and threads'
                : tab.kind === 'commit'
                  ? tab.row.message
                  : tab.path
          return (
            <div
              key={key}
              className={`file-tab${key === files.activeTab ? ' active' : ''}${fixed ? ' fixed' : ''}${pinned ? ' pinned' : ''}`}
              onContextMenu={(event) => {
                event.preventDefault()
                // FPOL-05: a fixed tab offers neither Pin nor a close.
                if (fixed) return
                setMenu({ x: event.clientX, y: event.clientY, anchor: key, pinned })
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={key === files.activeTab}
                className="file-tab-label"
                title={title}
                onClick={() => files.focusTab(key)}
              >
                {(tab.kind === 'file' || tab.kind === 'diff' || tab.kind === 'pr-diff') && (
                  <FileIcon name={label} kind="file" />
                )}
                {/* A PR diff reads apart from the file tab of its path, as a diff does. */}
                {(tab.kind === 'diff' || tab.kind === 'pr-diff') && (
                  <span className="file-tab-glyph" aria-hidden="true">
                    &plusmn;
                  </span>
                )}
                {label}
              </button>
              {/* FPOL-02/03: every tab carries its pin before the close button;
                  it is filled while the tab is pinned, and a click toggles it. */}
              {!fixed && (
                <button
                  type="button"
                  className="file-tab-pin"
                  aria-label={`${pinned ? 'Unpin' : 'Pin'} ${title}`}
                  aria-pressed={pinned}
                  title={pinned ? 'Unpin' : 'Pin'}
                  onClick={() => files.togglePin(key)}
                >
                  <Icon name="pin" size={12} />
                </button>
              )}
              {/* FDIF-17: the fixed tab cannot be closed, so it carries no close button.
                  FPOL-10: a pinned tab keeps it. */}
              {!fixed && (
                <button
                  type="button"
                  className="file-tab-close"
                  aria-label={`Close ${title}`}
                  title="Close"
                  onClick={() => files.closeTab(key)}
                >
                  <Icon name="x" size={12} />
                </button>
              )}
            </div>
          )
        })}
        {/* FPOL-12: the tab-independent closes, at the end of the strip. */}
        <button
          type="button"
          className="file-tabs-more"
          aria-label="Close tabs"
          title="Close tabs"
          onClick={(event) => {
            event.stopPropagation()
            const box = event.currentTarget.getBoundingClientRect()
            setMenu(
              menu?.anchor === null
                ? null
                : { x: box.left, y: box.bottom + 2, anchor: null, pinned: false }
            )
          }}
        >
          <Icon name="ellipsis" size={14} />
        </button>
      </div>

      {menu && (
        <div className="file-tabs-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
          {menu.anchor !== null && (
            <>
              <button
                type="button"
                role="menuitem"
                className="file-tabs-menu-item"
                onClick={() => {
                  files.togglePin(menu.anchor as string)
                  setMenu(null)
                }}
              >
                {menu.pinned ? 'Unpin' : 'Pin'}
              </button>
              <div className="file-tabs-menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="file-tabs-menu-item"
                onClick={() => bulk({ kind: 'close', anchor: menu.anchor as string })}
              >
                Close
              </button>
              <button
                type="button"
                role="menuitem"
                className="file-tabs-menu-item"
                onClick={() => bulk({ kind: 'others', anchor: menu.anchor as string })}
              >
                Close others
              </button>
              <button
                type="button"
                role="menuitem"
                className="file-tabs-menu-item"
                onClick={() => bulk({ kind: 'right', anchor: menu.anchor as string })}
              >
                Close to the right
              </button>
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="file-tabs-menu-item"
            onClick={() => bulk({ kind: 'unpinned' })}
          >
            Close unpinned
          </button>
          <button
            type="button"
            role="menuitem"
            className="file-tabs-menu-item"
            onClick={() => bulk({ kind: 'all' })}
          >
            Close all
          </button>
        </div>
      )}

      {onDiffSurface && (
        <div className="file-tabs-controls" aria-label="Diff controls">
          {/* FDIF-12/16: one global choice, applied to every open diff at once. */}
          <button
            type="button"
            className="file-tabs-toggle"
            aria-pressed={files.diffLayout === 'inline'}
            title="Show the diff inline instead of side by side"
            onClick={() =>
              files.setDiffLayout(files.diffLayout === 'inline' ? 'side-by-side' : 'inline')
            }
          >
            Inline
          </button>
          <button
            type="button"
            className="file-tabs-toggle"
            aria-pressed={files.diffIgnoreWhitespace}
            title="Hide leading and trailing whitespace changes, and line-ending changes with them"
            onClick={() => files.setDiffIgnoreWhitespace(!files.diffIgnoreWhitespace)}
          >
            Ignore whitespace
          </button>
          <span className="file-tabs-controls-gap" />
          {/* FDIF-25: the same move the Alt+F5 binding makes. */}
          <button
            type="button"
            className="file-tabs-nav"
            disabled={!navigable}
            aria-label="Previous change"
            title="Previous change (Shift+Alt+F5)"
            onClick={() => handle.current?.goToDiff('previous')}
          >
            <Icon name="chevron-down" size={14} />
          </button>
          <button
            type="button"
            className="file-tabs-nav next"
            disabled={!navigable}
            aria-label="Next change"
            title="Next change (Alt+F5)"
            onClick={() => handle.current?.goToDiff('next')}
          >
            <Icon name="chevron-down" size={14} />
          </button>
          {/* FOLD-18: one file's diff folds or reveals like All changes, whose
              own buttons sit in its header. */}
          {foldTab && (
            <>
              <button
                type="button"
                className="file-tabs-toggle"
                title="Fold the unchanged lines of this file"
                onClick={() => files.pressUnchanged(tabKeyOf(foldTab), 'hide')}
              >
                Hide unchanged
              </button>
              <button
                type="button"
                className="file-tabs-toggle"
                title="Show the unchanged lines of this file"
                onClick={() => files.pressUnchanged(tabKeyOf(foldTab), 'show')}
              >
                Show unchanged
              </button>
            </>
          )}
          {/* FDIF-27/28: the whole file, unless the change is its deletion. */}
          {diffTab && diffTab.changed.status !== 'deleted' && (
            <button
              type="button"
              className="file-tabs-toggle"
              title={`Open ${diffTab.path} as a file`}
              onClick={() => files.openFile(diffTab.path)}
            >
              Open file
            </button>
          )}
        </div>
      )}

      <div className="file-tabs-launchers">
        {LAUNCHERS.map(({ tool, label, icon }) => (
          <button
            key={tool}
            type="button"
            className="file-tabs-launcher"
            disabled={files.launchTarget === null}
            title={files.launchTarget ?? 'Open a file or pick a folder first'}
            onClick={() => launch(tool)}
          >
            <Icon name={icon} size={14} />
            <span>{label}</span>
          </button>
        ))}
        {/* markdown-view AC 2: a rendered markdown tab's switch to its source sits
            at the right of this row, where Orca keeps it in its header. */}
        {markdownTab && (
          <button
            type="button"
            className="file-tabs-launcher file-tabs-source-toggle"
            aria-pressed={sourceTabs.has(tabKeyOf(markdownTab))}
            onClick={() => setSourceTabs((tabs) => toggleSource(tabs, tabKeyOf(markdownTab)))}
          >
            <Icon name="code" size={14} />
            <span>{sourceToggleLabel(sourceTabs.has(tabKeyOf(markdownTab)))}</span>
          </button>
        )}
      </div>

      <div className="file-tabs-body">
        {active === null ? (
          // FXPL-19: closing the last tab leaves this, not a blank column.
          <div className="file-tabs-empty">No file open. Pick one in the tree.</div>
        ) : active.kind === 'all-changes' ? (
          <AllChangesTab
            key={`all-changes:${files.mode}`}
            worktreePath={worktreePath}
            files={files.changedFiles}
            stats={files.stats}
            requestFor={files.requestFor}
            layout={files.diffLayout}
            ignoreWhitespace={files.diffIgnoreWhitespace}
            refreshToken={files.refreshToken}
            // FWIG-25/28: a disk write re-reads its own section in the
            // uncommitted stack only; diff to origin compares two commits.
            revisions={files.mode === 'uncommitted' ? files.diskRevisions : undefined}
            onHandle={onHandle}
            // FDSC-38/40: the section ↶ belongs to the uncommitted stack only;
            // diff to origin gets none.
            onDiscard={files.mode === 'uncommitted' ? (changed) => onDiscard([changed]) : undefined}
            // One tab across both diff lenses, so one choice (FOLD-20).
            unchanged={files.unchangedFor(ALL_CHANGES_KEY)}
            onUnchanged={(mode) => files.pressUnchanged(ALL_CHANGES_KEY, mode)}
          />
        ) : active.kind === 'diff' ? (
          <DiffBody key={tabKeyOf(active)} files={files} tab={active} onHandle={onHandle} />
        ) : active.kind === 'pr-overview' ? (
          <PrOverview pr={files.pr} onOpenDiff={files.openPrDiff} onToast={onToast} />
        ) : active.kind === 'pr-diff' ? (
          <PrDiffTab
            key={tabKeyOf(active)}
            files={files}
            tab={active}
            onHandle={onHandle}
            onToast={onToast}
          />
        ) : active.kind === 'commit' ? (
          <CommitTab
            key={tabKeyOf(active)}
            worktreePath={worktreePath}
            tab={active}
            layout={files.diffLayout}
            ignoreWhitespace={files.diffIgnoreWhitespace}
            onHandle={onHandle}
            unchanged={files.unchangedFor(tabKeyOf(active))}
            onUnchanged={(mode) => files.pressUnchanged(tabKeyOf(active), mode)}
          />
        ) : (
          <FileBody
            key={tabKeyOf(active)}
            tab={active}
            markdown={{
              worktreePath,
              showingSource: sourceTabs.has(tabKeyOf(active)),
              onOpenFile: openFromLink,
              onToast,
              initialAnchor: anchors.get(tabKeyOf(active)) ?? null,
              onAnchorUsed: () => anchorUsed(tabKeyOf(active))
            }}
          />
        )}
      </div>
    </div>
  )
}
