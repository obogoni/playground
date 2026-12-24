import { useCallback, useMemo, useRef, useState } from 'react'
import { api } from './api'
import {
  closeOtherTabs,
  closeTabs,
  openInPanel,
  panelOf,
  tabKeyOf,
  updateTab,
  withPanel,
  type FolderPanel,
  type OpenTarget,
  type Panels
} from './file-panel'

/** The file panels of every work folder, with what the Agents direction does to them. */
export interface UseFilePanels {
  panelFor(folder: string): FolderPanel | undefined
  /** Opens or reuses the tab, then reads the file (AC 1, 12). */
  open(folder: string, target: OpenTarget): void
  focusTab(folder: string, key: string): void
  close(folder: string, keys: readonly string[]): void
  closeOthers(folder: string, key: string): void
  setView(folder: string, key: string, view: 'preview' | 'source'): void
  /** `Reload from Disk` (AC 20). */
  reload(folder: string, key: string): void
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
        return panel ? withPanel(current, folder, edit(panel)) : current
      })
    },
    []
  )

  // The read that answers last writes the tab; a tab closed meanwhile stays closed.
  const read = useCallback(
    (folder: string, key: string, path: string): void => {
      api
        .invoke('panel:read', { path })
        .catch((err: unknown) => ({
          kind: 'error' as const,
          message: err instanceof Error ? err.message : String(err)
        }))
        .then((content) => change(folder, (panel) => updateTab(panel, key, { content })))
    },
    [change]
  )

  const open = useCallback(
    (folder: string, target: OpenTarget): void => {
      seq.current += 1
      const at = seq.current
      setPanels((current) =>
        withPanel(current, folder, openInPanel(panelOf(current, folder), target, at).panel)
      )
      setFocusRequest({ seq: at, folder })
      read(folder, tabKeyOf(target.path), target.path)
    },
    [read]
  )

  return useMemo(
    () => ({
      panelFor: (folder) => panelOf(panels, folder),
      open,
      focusTab: (folder, key) => change(folder, (panel) => ({ ...panel, active: key })),
      close: (folder, keys) => change(folder, (panel) => closeTabs(panel, keys)),
      closeOthers: (folder, key) => change(folder, (panel) => closeOtherTabs(panel, key)),
      setView: (folder, key, view) => change(folder, (panel) => updateTab(panel, key, { view })),
      reload: (folder, key) => {
        const tab = panelOf(panels, folder)?.tabs.find((t) => t.key === key)
        if (tab) read(folder, key, tab.path)
      },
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
