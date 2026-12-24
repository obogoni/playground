import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileContent } from '../../../shared/files'
import type { PanelChanged } from '../../../shared/panel'
import { api } from './api'
import {
  activeTabOf,
  applyContent,
  closeOtherTabs,
  closeTabs,
  folderKeyOf,
  openInPanel,
  panelOf,
  tabKeyOf,
  updateTab,
  withPanel,
  type FolderPanel,
  type OpenTarget,
  type Panels
} from './file-panel'
import { useLatestCallback } from './use-latest-callback'

/** How long a file that could not be read is left alone before the second try. */
const LOCKED_RETRY_MS = 500

/** The file panels of every work folder, with what the Agents direction does to them. */
export interface UseFilePanels {
  panelFor(folder: string): FolderPanel | undefined
  /** Opens or reuses the tab, then reads the file (AC 1, 12). */
  open(folder: string, target: OpenTarget): void
  focusTab(folder: string, key: string): void
  close(folder: string, keys: readonly string[]): void
  closeOthers(folder: string, key: string): void
  setView(folder: string, key: string, view: 'preview' | 'source'): void
  /**
   * `Reload from Disk` (AC 20). Answers what the disk said, or null for a tab that
   * closed: a file that is gone or cannot be read keeps its content, and the
   * panel says so (file-panel-watch AC 11).
   */
  reload(folder: string, key: string): Promise<FileContent | null>
  /**
   * The folder whose panel is on screen, or null when none is: its active tab is
   * the one file watched, and is read again on every show (file-panel-watch AC 8, 13).
   */
  show(folder: string | null): void
  setWidth(folder: string, width: number): void
  /**
   * Bumped by every open, for the folder it opened in: that folder's panel
   * takes the keyboard focus once for it (AC 6). Selecting a session or a
   * reload makes no request, so the focus stays in the agent's terminal.
   */
  focusRequest: { seq: number; folder: string } | null
  /** True while `seq` is unspent; spending it outlives the panel's mounts. */
  focusPending(seq: number): boolean
  spendFocus(seq: number): void
}

/**
 * Held by `App`, above the directions, so switching to Files and back keeps
 * every folder's tabs; nothing is written to disk (AC 25: a restart starts
 * with no panel; restoring is `FilePanelRestore`).
 */
export function useFilePanels(): UseFilePanels {
  const [panels, setPanels] = useState<Panels>({})
  const [focusRequest, setFocusRequest] = useState<{ seq: number; folder: string } | null>(null)
  const focusHandled = useRef(0)
  // One counter for flashes, reveals and anchors, so each click is told apart.
  const seq = useRef(0)

  const change = useCallback(
    (folder: string, edit: (panel: FolderPanel) => FolderPanel | null): void => {
      setPanels((current) => {
        const panel = panelOf(current, folder)
        if (!panel) return current
        const next = edit(panel)
        return next === panel ? current : withPanel(current, folder, next)
      })
    },
    []
  )

  // Every look at the disk is numbered per tab, and only the newest one writes:
  // a slow read never brings an older text back, or lifts a strike put after it.
  const looks = useRef(new Map<string, number>())
  const look = useCallback((folder: string, key: string): (() => boolean) => {
    const name = `${folderKeyOf(folder)}|${key}`
    const mine = (looks.current.get(name) ?? 0) + 1
    looks.current.set(name, mine)
    return () => looks.current.get(name) === mine
  }, [])

  const read = useCallback(
    async (folder: string, key: string, path: string): Promise<FileContent> => {
      const newest = look(folder, key)
      const content = await api.invoke('panel:read', { path }).catch((err: unknown) => ({
        kind: 'error' as const,
        message: err instanceof Error ? err.message : String(err)
      }))
      if (newest()) change(folder, (panel) => applyContent(panel, key, content))
      return content
    },
    [change, look]
  )

  const open = useCallback(
    (folder: string, target: OpenTarget): void => {
      seq.current += 1
      const at = seq.current
      setPanels((current) =>
        withPanel(current, folder, openInPanel(panelOf(current, folder), target, at).panel)
      )
      setFocusRequest({ seq: at, folder })
      void read(folder, tabKeyOf(target.path), target.path)
    },
    [read]
  )

  // The one file watched: the active tab of the panel on screen (AC 8). The
  // watch starts before the read, so a write in between is not lost, and the
  // read is what brings an inactive tab up to date when it is shown (AC 13).
  const [shown, setShown] = useState<string | null>(null)
  const watched = shown === null ? undefined : activeTabOf(panelOf(panels, shown))
  const watchedKey = watched?.key ?? null
  const watchedPath = watched?.path ?? null
  useEffect(() => {
    const watching = api.invoke('panel:watch', { path: watchedPath })
    if (shown === null || watchedKey === null || watchedPath === null) {
      watching.catch(console.error)
      return
    }
    let current = true
    watching
      .catch(console.error)
      .then(() => (current ? read(shown, watchedKey, watchedPath) : undefined))
    return () => {
      current = false
    }
  }, [shown, watchedKey, watchedPath, read])

  const onChanged = useLatestCallback(({ path, exists }: PanelChanged) => {
    if (shown === null || watchedKey === null || path !== watchedPath) return
    if (exists) {
      const [folder, key] = [shown, watchedKey]
      void read(folder, key, path).then(async (content) => {
        // Locked by whoever is writing it: once more, when the write is over.
        if (content.kind !== 'error') return
        await new Promise((resolve) => setTimeout(resolve, LOCKED_RETRY_MS))
        await read(folder, key, path)
      })
      return
    }
    look(shown, watchedKey)
    change(shown, (panel) => applyContent(panel, watchedKey, { kind: 'missing' }))
  })
  useEffect(() => api.on('panel:changed', onChanged), [onChanged])

  return useMemo(
    () => ({
      panelFor: (folder) => panelOf(panels, folder),
      open,
      focusTab: (folder, key) => change(folder, (panel) => ({ ...panel, active: key })),
      close: (folder, keys) => change(folder, (panel) => closeTabs(panel, keys)),
      closeOthers: (folder, key) => change(folder, (panel) => closeOtherTabs(panel, key)),
      setView: (folder, key, view) => change(folder, (panel) => updateTab(panel, key, { view })),
      reload: async (folder, key) => {
        const tab = panelOf(panels, folder)?.tabs.find((t) => t.key === key)
        return tab ? read(folder, key, tab.path) : null
      },
      show: setShown,
      setWidth: (folder, width) => change(folder, (panel) => ({ ...panel, width })),
      focusRequest,
      focusPending: (at) => at > focusHandled.current,
      spendFocus: (at) => {
        focusHandled.current = Math.max(focusHandled.current, at)
      }
    }),
    [panels, open, change, read, focusRequest]
  )
}
