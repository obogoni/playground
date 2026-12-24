import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX, PointerEvent as ReactPointerEvent } from 'react'
import { api } from '../lib/api'
import {
  activeTabOf,
  fileNameOf,
  linkBaseOf,
  panelLinkAction,
  relativeInside,
  splitPath,
  tabMenuItems,
  type FolderPanel,
  type PanelTab,
  type TabMenuId
} from '../lib/file-panel'
import type { LinkTarget } from '../lib/markdown-links'
import { viewerFor } from '../lib/markdown-view'
import { followAppTheme } from '../lib/monaco-setup'
import type { UseFilePanels } from '../lib/use-file-panels'
import { CodeViewer } from './CodeViewer'
import { FileIcon } from './FileIcon'
import { FilePlaceholder } from './FilePlaceholder'
import { Icon } from './Icon'
import { MarkdownView } from './MarkdownView'
import './FilePanel.css'

interface FilePanelProps {
  /** The work folder (`workCwdOf`) whose tabs these are (AC 23). */
  folder: string
  panel: FolderPanel
  panels: UseFilePanels
  /** The width to draw at, already clamped (AC 5). */
  width: number
  /** Called with the width a drag of the left edge asks for, unclamped. */
  onResize: (width: number) => void
  onToast: (message: string) => void
}

interface TabMenu {
  x: number
  y: number
  key: string
}

/**
 * The read-only file panel at the right of an agent's terminal (file-panel;
 * the right-hand pane of `captures/orca-review-6.png`): the tab strip, the
 * path line and the document. Files only (AD-070): no new-tab, pane or
 * sidebar buttons. What it shows is decided in `lib/file-panel`.
 */
export function FilePanel({
  folder,
  panel,
  panels,
  width,
  onResize,
  onToast
}: FilePanelProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<TabMenu | null>(null)
  const active = activeTabOf(panel)

  // Monaco's theme is global and only the Files direction set it; the panel's
  // code and Source views follow the app's theme as well.
  useEffect(() => followAppTheme(), [])

  // file-panel-watch AC 8, 13: the active tab of the panel on screen is watched,
  // and read again each time it is shown.
  const { show } = panels
  useEffect(() => {
    show(folder)
    return () => show(null)
  }, [show, folder])

  // AC 13: the active tab is brought into view when the strip scrolls.
  const activeKey = active?.key
  useEffect(() => {
    rootRef.current
      ?.querySelector('.file-panel-tab.active')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeKey, panel.tabs.length])

  // AC 6: every open from the terminal moves the keyboard focus into the document.
  // Only a new request moves it: mounting the panel, switching sessions or a
  // reload leaves the focus where it is (in the agent's terminal).
  const { focusRequest, focusPending, spendFocus } = panels
  const activeContent = active?.content ?? null
  useEffect(() => {
    if (!focusRequest || focusRequest.folder !== folder) return
    if (!focusPending(focusRequest.seq)) return
    const { seq } = focusRequest
    const frame = requestAnimationFrame(() => {
      // The content arrives after the open; the request is spent once it is
      // drawn and focused. A render before the frame runs cancels it, and the
      // request stays pending for the next one.
      if (activeContent !== null) spendFocus(seq)
      const body = rootRef.current?.querySelector<HTMLElement>('.file-panel-doc:not([hidden])')
      const scroller = body?.querySelector<HTMLElement>('.markdown-view-scroller')
      const editor = body?.querySelector<HTMLElement>('.monaco-editor textarea')
      const target = scroller ?? editor ?? body ?? rootRef.current
      if (target && target === scroller) target.tabIndex = -1
      target?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [focusRequest, focusPending, spendFocus, folder, activeContent])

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

  const copy = useCallback(
    (text: string, message: string | null): void => {
      navigator.clipboard
        .writeText(text)
        .then(() => message && onToast(message))
        .catch((err: unknown) => onToast(err instanceof Error ? err.message : String(err)))
    },
    [onToast]
  )

  const runMenu = (id: TabMenuId, key: string): void => {
    setMenu(null)
    const tab = panel.tabs.find((t) => t.key === key)
    if (!tab) return
    switch (id) {
      case 'close':
        panels.close(folder, [key])
        return
      case 'close-others':
        panels.closeOthers(folder, key)
        return
      case 'close-all':
        panels.close(
          folder,
          panel.tabs.map((t) => t.key)
        )
        return
      case 'copy-path':
        copy(tab.path, null)
        return
      case 'copy-relative-path':
        copy(relativeInside(folder, tab.path) ?? tab.path, null)
        return
      case 'reveal':
        api
          .invoke('panel:reveal', { path: tab.path })
          .then((result) => {
            if (!result.ok) onToast(result.error ?? `Couldn’t reveal ${tab.path}`)
          })
          .catch((err: unknown) => onToast(err instanceof Error ? err.message : String(err)))
        return
    }
  }

  // file-panel-watch AC 11: a file that is gone keeps its text, and says so.
  const reload = (tab: PanelTab): void => {
    panels
      .reload(folder, tab.key)
      .then((content) => {
        if (content?.kind === 'missing') onToast(`${tab.path} no longer exists`)
        if (content?.kind === 'error') onToast(content.message)
      })
      .catch((err: unknown) => onToast(err instanceof Error ? err.message : String(err)))
  }

  // AC 5: the left edge drags the width; AgentsView clamps it to the area.
  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    const startX = event.clientX
    const startWidth = width
    const move = (moved: PointerEvent): void => onResize(startWidth + (startX - moved.clientX))
    const end = (): void => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }

  const path = active ? splitPath(active.path) : null
  const markdownView = active?.view ?? null

  return (
    <div className="file-panel" ref={rootRef} style={{ width }} tabIndex={-1}>
      <div
        className="file-panel-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize file panel"
        onPointerDown={startResize}
      />
      <div className="file-panel-strip" role="tablist" aria-label="Open files">
        {panel.tabs.map((tab) => {
          const name = fileNameOf(tab.path)
          const selected = tab.key === active?.key
          return (
            <div
              key={tab.key}
              className={`file-panel-tab${selected ? ' active' : ''}${tab.deleted ? ' deleted' : ''}`}
              title={tab.path}
              onAuxClick={(event) => {
                // AC 14: a middle-click closes, as in a browser.
                if (event.button === 1) {
                  event.preventDefault()
                  panels.close(folder, [tab.key])
                }
              }}
              onMouseDown={(event) => {
                if (event.button === 1) event.preventDefault()
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
                setMenu({ x: event.clientX, y: event.clientY, key: tab.key })
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                className="file-panel-tab-label"
                onClick={() => panels.focusTab(folder, tab.key)}
              >
                <FileIcon name={name} kind="file" />
                <span className="file-panel-tab-name">{name}</span>
              </button>
              <button
                type="button"
                className="file-panel-tab-close"
                aria-label="Close tab"
                title="Close tab"
                onClick={() => panels.close(folder, [tab.key])}
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          )
        })}
      </div>

      {menu && (
        <div
          className="file-tabs-menu"
          role="menu"
          ref={(element) => {
            // Opened near the window's right or bottom edge, it moves back inside.
            if (!element) return
            const box = element.getBoundingClientRect()
            element.style.left = `${Math.max(4, Math.min(menu.x, innerWidth - box.width - 4))}px`
            element.style.top = `${Math.max(4, Math.min(menu.y, innerHeight - box.height - 4))}px`
          }}
          style={{ left: menu.x, top: menu.y }}
        >
          {tabMenuItems(panel, menu.key, folder).map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className="file-tabs-menu-item"
              disabled={item.disabled}
              onClick={(event) => {
                event.stopPropagation()
                runMenu(item.id, menu.key)
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      {active && path && (
        <div className="file-panel-pathline">
          <button
            type="button"
            className="file-panel-path"
            title={active.path}
            onClick={() => copy(active.path, 'File path copied')}
          >
            <span className="file-panel-path-folder">{path.folder}</span>
            <span className="file-panel-path-name">{path.name}</span>
          </button>
          <div className="file-panel-actions">
            <button
              type="button"
              className="file-panel-action"
              aria-label="Reload from Disk"
              title="Reload from Disk"
              onClick={() => reload(active)}
            >
              <Icon name="refresh" size={15} />
            </button>
            {markdownView !== null && <span className="file-panel-divider" aria-hidden="true" />}
            {markdownView !== null && (
              <div className="file-panel-toggle" role="group" aria-label="View">
                <button
                  type="button"
                  className="file-panel-action"
                  aria-label="Source"
                  title="Source"
                  aria-pressed={markdownView === 'source'}
                  onClick={() => panels.setView(folder, active.key, 'source')}
                >
                  <Icon name="code" size={15} />
                </button>
                <button
                  type="button"
                  className="file-panel-action"
                  aria-label="Preview"
                  title="Preview"
                  aria-pressed={markdownView === 'preview'}
                  onClick={() => panels.setView(folder, active.key, 'preview')}
                >
                  <Icon name="eye" size={15} />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="file-panel-body">
        {panel.tabs.map((tab) => (
          <PanelDocument
            key={tab.key}
            tab={tab}
            hidden={tab.key !== active?.key}
            folder={folder}
            panels={panels}
            onToast={onToast}
          />
        ))}
      </div>
    </div>
  )
}

/** One tab's document, kept mounted while hidden so it keeps its scroll. */
function PanelDocument({
  tab,
  hidden,
  folder,
  panels,
  onToast
}: {
  tab: PanelTab
  hidden: boolean
  folder: string
  panels: UseFilePanels
  onToast: (message: string) => void
}): JSX.Element {
  // AC 12: a reuse flashes the document once; a tab shown again does not.
  const [flash, setFlash] = useState<number | null>(null)
  const seenFlash = useRef(tab.flash)
  useEffect(() => {
    if (tab.flash === seenFlash.current) return
    seenFlash.current = tab.flash
    setFlash(tab.flash)
  }, [tab.flash])

  const { name } = splitPath(tab.path)
  const base = linkBaseOf(tab.path)

  // AC 22: a link resolves against the file's own folder, and a text target
  // opens here, inside or outside the work folder.
  const onFileLink = useCallback(
    (target: Extract<LinkTarget, { kind: 'file' }>): void => {
      api
        .invoke('links:target', { cwd: base, pathText: target.path })
        .catch(() => ({ kind: 'missing' as const }))
        .then((answer) => {
          const action = panelLinkAction(target, answer)
          switch (action.do) {
            case 'open-panel':
              panels.open(folder, { path: action.path, anchor: action.anchor })
              return
            case 'open-path':
              return api
                .invoke('links:openPath', { cwd: base, pathText: action.pathText })
                .then((result) => {
                  if (!result.ok) onToast(result.error ?? 'Could not open the link')
                })
            case 'toast':
              onToast(action.message)
              return
            default:
              return
          }
        })
        .catch((err: unknown) => onToast(err instanceof Error ? err.message : String(err)))
    },
    [base, folder, panels, onToast]
  )

  return (
    <div className="file-panel-doc" hidden={hidden}>
      <PanelBody tab={tab} name={name} base={base} onFileLink={onFileLink} onToast={onToast} />
      {flash !== null && (
        <div key={flash} className="file-panel-flash" onAnimationEnd={() => setFlash(null)} />
      )}
    </div>
  )
}

/** What a tab shows: the file, or the Files direction's placeholder for why not (AC 9). */
function PanelBody({
  tab,
  name,
  base,
  onFileLink,
  onToast
}: {
  tab: PanelTab
  name: string
  base: string
  onFileLink: (target: Extract<LinkTarget, { kind: 'file' }>) => void
  onToast: (message: string) => void
}): JSX.Element {
  const content = tab.content
  if (!content) return <div className="file-tabs-note">Loading…</div>
  const viewer = viewerFor(tab.path, content)
  const { anchor, memory } = tab
  switch (content.kind) {
    case 'text':
      return viewer === 'markdown' ? (
        <MarkdownView
          // A link to a heading of an open tab scrolls it there again.
          key={anchor?.seq ?? 0}
          path={name}
          text={content.text}
          worktreePath={base}
          showingSource={tab.view === 'source'}
          onOpenFile={() => {}}
          onToast={onToast}
          // Once: a view that comes back returns to its reading point.
          initialAnchor={anchor && memory.pending(anchor.seq) ? anchor.anchor : null}
          onAnchorUsed={() => anchor && memory.spend(anchor.seq)}
          onFileLink={onFileLink}
          reveal={tab.reveal}
          memory={memory}
        />
      ) : (
        <CodeViewer path={name} text={content.text} reveal={tab.reveal} memory={memory} />
      )
    case 'binary':
      return <FilePlaceholder path={name} kind="binary" size={content.size} />
    case 'too-large':
      return <FilePlaceholder path={name} kind="too-large" size={content.size} />
    case 'missing':
      return <FilePlaceholder path={name} kind="missing" />
    case 'error':
      return <div className="file-tabs-error">{content.message}</div>
  }
}
