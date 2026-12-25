import type { FileContent } from '../../../shared/files'
import type { PanelTarget } from '../../../shared/panel'
import type { LinkTarget } from './markdown-links'
import { isMarkdownPath } from './markdown-view'
import { ReadingMemory } from './reading-point'

/**
 * The file panel beside an agent's terminal (file-panel), decided without the
 * DOM: which tabs a work folder holds, which one is active, how wide the panel
 * is, what a tab's menu offers and where a link in a panel document goes. The
 * components only draw what these functions return.
 */

/** The panel gets no narrower than this (AC 5). */
export const PANEL_MIN_WIDTH = 320

/** Nor does the terminal beside it: the session header needs this much on one line (AD-071). */
export const TERMINAL_MIN_WIDTH = 420

/** How long a reused tab's document flashes (AC 12), as Orca's `editor-reveal-flash`. */
export const PANEL_FLASH_MS = 1200

/** A line and column to bring into view, once; `seq` tells two clicks on one line apart. */
export interface PanelReveal {
  line: number
  col: number | null
  seq: number
}

export interface PanelTab {
  /** `tabKeyOf(path)`: the identity two spellings of one file share (door 2). */
  key: string
  /** The real path as main returned it: what the tab shows, copies and reads. */
  path: string
  /** Markdown only: rendered (`preview`) or Monaco (`source`); null for any other file. */
  view: 'preview' | 'source' | null
  reveal: PanelReveal | null
  /** A heading to scroll to, once, when a link to it opened or reused the tab. */
  anchor: { anchor: string; seq: number } | null
  /** Bumped on each reuse; the document flashes when it changes. 0 = never reused. */
  flash: number
  /** null until the first read answers. */
  content: FileContent | null
  /** The file is gone: the name is struck and the last content stays (file-panel-watch AC 9). */
  deleted: boolean
  /** Where it was read, for when it comes back on screen (file-panel-watch AC 13). */
  memory: ReadingMemory
}

export interface FolderPanel {
  tabs: PanelTab[]
  active: string
  /** The width the user dragged to; null = half the detail area. */
  width: number | null
}

/** Every work folder's panel, by `folderKeyOf`. A folder with no tabs has no entry. */
export type Panels = Readonly<Record<string, FolderPanel>>

/** What a click or a link asks the panel to show. */
export interface OpenTarget {
  path: string
  line?: number | null
  col?: number | null
  anchor?: string | null
}

/** A Linux path: Windows spells an absolute one with a drive or two backslashes. */
function isPosix(path: string): boolean {
  return path.startsWith('/')
}

/**
 * Case and separator blind: Windows paths name one file however they are spelled
 * (AC 12). On Linux case is part of the name.
 */
export function tabKeyOf(path: string): string {
  if (isPosix(path)) return path.replace(/\/+$/, '')
  return path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

/** The key a work folder's panel is kept under (AC 23). */
export function folderKeyOf(folder: string): string {
  return tabKeyOf(folder)
}

/**
 * Opens `target` in a work folder's panel, or reuses its tab (AC 12, 13): a new
 * tab goes at the right end and becomes active; an open one becomes active and
 * flashes. A line opens a markdown file in Source, where the line is (AC 7).
 * The tab is there before its content is read, so two quick clicks on one file
 * still give one tab.
 */
export function openInPanel(
  panel: FolderPanel | undefined,
  target: OpenTarget,
  seq: number
): { panel: FolderPanel; reused: boolean } {
  const key = tabKeyOf(target.path)
  const line = target.line ?? null
  const reveal = line === null ? null : { line, col: target.col ?? null, seq }
  const anchor = target.anchor ? { anchor: target.anchor, seq } : null
  const markdown = isMarkdownPath(target.path)
  const existing = panel?.tabs.find((tab) => tab.key === key)
  if (panel && existing) {
    const tabs = panel.tabs.map((tab) =>
      tab.key !== key
        ? tab
        : {
            ...tab,
            flash: seq,
            reveal: reveal ?? tab.reveal,
            anchor: anchor ?? tab.anchor,
            view: markdown && reveal ? ('source' as const) : tab.view
          }
    )
    return { panel: { ...panel, tabs, active: key }, reused: true }
  }
  const tab: PanelTab = {
    key,
    path: target.path,
    view: markdown ? (reveal ? 'source' : 'preview') : null,
    reveal,
    anchor,
    flash: 0,
    content: null,
    deleted: false,
    memory: new ReadingMemory()
  }
  return {
    panel: { tabs: [...(panel?.tabs ?? []), tab], active: key, width: panel?.width ?? null },
    reused: false
  }
}

/**
 * Closes tabs (AC 16, 17). When the active one goes, the tab to its right takes
 * over, else the one to its left; with none left the folder has no panel.
 */
export function closeTabs(panel: FolderPanel, keys: readonly string[]): FolderPanel | null {
  const closing = new Set(keys)
  const tabs = panel.tabs.filter((tab) => !closing.has(tab.key))
  if (tabs.length === 0) return null
  if (!closing.has(panel.active)) return { ...panel, tabs }
  const index = panel.tabs.findIndex((tab) => tab.key === panel.active)
  const right = panel.tabs.slice(index + 1).find((tab) => !closing.has(tab.key))
  const left = [...panel.tabs.slice(0, index)].reverse().find((tab) => !closing.has(tab.key))
  return { ...panel, tabs, active: (right ?? left ?? tabs[0]).key }
}

/** `Close Others`: every tab but `key`, which becomes active. */
export function closeOtherTabs(panel: FolderPanel, key: string): FolderPanel | null {
  const kept = closeTabs(
    panel,
    panel.tabs.filter((tab) => tab.key !== key).map((tab) => tab.key)
  )
  return kept && { ...kept, active: key }
}

/** Replaces one tab's fields; a tab that closed meanwhile is left closed. */
export function updateTab(
  panel: FolderPanel,
  key: string,
  change: Partial<Pick<PanelTab, 'view'>>
): FolderPanel {
  return {
    ...panel,
    tabs: panel.tabs.map((tab) => (tab.key === key ? { ...tab, ...change } : tab))
  }
}

/**
 * What a read, or the watch, found on disk for a tab (file-panel-watch AC 1, 6,
 * 9, 10, 13). A missing file strikes the tab and keeps what it showed; one that
 * cannot be read, locked by whoever writes it, keeps it too; anything else is the
 * new content and lifts the strike. The same text gives the same
 * panel back, so nothing is drawn again; so does a tab that closed meanwhile.
 */
export function applyContent(panel: FolderPanel, key: string, content: FileContent): FolderPanel {
  const tab = panel.tabs.find((t) => t.key === key)
  if (!tab) return panel
  const next =
    content.kind === 'missing'
      ? { ...tab, deleted: true, content: tab.content ?? content }
      : {
          ...tab,
          deleted: false,
          content: content.kind === 'error' ? (tab.content ?? content) : content
        }
  if (tab.deleted === next.deleted && sameContent(tab.content, next.content)) return panel
  return { ...panel, tabs: panel.tabs.map((t) => (t.key === key ? next : t)) }
}

function sameContent(a: FileContent | null, b: FileContent | null): boolean {
  if (a === b) return true
  if (!a || !b || a.kind !== b.kind) return false
  if (a.kind === 'text') return b.kind === 'text' && a.text === b.text
  if (a.kind === 'error') return b.kind === 'error' && a.message === b.message
  if (a.kind === 'missing') return true
  return 'size' in b && a.size === b.size
}

/** The tab the panel shows: the active one. */
export function activeTabOf(panel: FolderPanel | undefined): PanelTab | undefined {
  return panel?.tabs.find((tab) => tab.key === panel.active) ?? panel?.tabs[0]
}

/** The panel of the folder a session works in, or undefined when it has no tabs (AC 23). */
export function panelOf(panels: Panels, folder: string): FolderPanel | undefined {
  return panels[folderKeyOf(folder)]
}

/** Writes a folder's panel back; null removes it, so the folder shows no panel (AC 17). */
export function withPanel(panels: Panels, folder: string, panel: FolderPanel | null): Panels {
  const key = folderKeyOf(folder)
  if (panel) return { ...panels, [key]: panel }
  const rest = { ...panels }
  delete rest[key]
  return rest
}

/**
 * The panel's width in a detail area of `area` px (file-panel-watch AC 16,
 * AD-071): half the area until the user drags, then the drag, both stopping
 * where the terminal keeps 420 px and the panel 320 px. An area too narrow for
 * both splits it in half.
 */
export function panelWidthFor(width: number | null, area: number): number {
  if (area < PANEL_MIN_WIDTH + TERMINAL_MIN_WIDTH) return Math.round(area / 2)
  const wanted = width ?? area / 2
  return Math.round(Math.min(area - TERMINAL_MIN_WIDTH, Math.max(PANEL_MIN_WIDTH, wanted)))
}

/** The line Monaco should bring into view, or null when the file has no such line (AC 7). */
export function revealLine(line: number, lineCount: number): number | null {
  return Number.isInteger(line) && line >= 1 && line <= lineCount ? line : null
}

/** The tab's name: the last segment of its real path (AC 14). */
export function fileNameOf(path: string): string {
  return splitPath(path).name
}

/** The path line's two parts (AC 18): only `folder` is cut with `…` when it does not fit. */
export function splitPath(path: string): { folder: string; name: string } {
  const cut = Math.max(isPosix(path) ? -1 : path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return { folder: path.slice(0, cut + 1), name: path.slice(cut + 1) }
}

/**
 * The folder a panel document's links resolve against (AC 22): the file's own
 * folder, without its trailing separator, or the drive root `C:\` itself.
 */
export function linkBaseOf(path: string): string {
  const folder = splitPath(path).folder.replace(/[\\/]+$/, '')
  if (folder === '') return splitPath(path).folder
  return /^[A-Za-z]:$/.test(folder) ? `${folder}\\` : folder
}

/** `src\a.ts` for a file inside the work folder, null outside it (AC 15). */
export function relativeInside(folder: string, path: string): string | null {
  const base = tabKeyOf(folder)
  const key = tabKeyOf(path)
  if (isPosix(path)) return key.startsWith(`${base}/`) ? path.slice(base.length + 1) : null
  if (!key.startsWith(`${base}\\`)) return null
  return path.replace(/\//g, '\\').slice(base.length + 1)
}

export type TabMenuId =
  | 'close'
  | 'close-others'
  | 'close-all'
  | 'copy-path'
  | 'copy-relative-path'
  | 'reveal'

export interface TabMenuItem {
  id: TabMenuId
  label: string
  disabled: boolean
}

/** A tab's right-click menu (AC 15, AD-070), in Orca's order and labels. */
export function tabMenuItems(panel: FolderPanel, key: string, folder: string): TabMenuItem[] {
  const tab = panel.tabs.find((t) => t.key === key)
  const items: TabMenuItem[] = [
    { id: 'close', label: 'Close', disabled: false },
    { id: 'close-others', label: 'Close Others', disabled: panel.tabs.length < 2 },
    { id: 'close-all', label: 'Close All', disabled: false },
    { id: 'copy-path', label: 'Copy Path', disabled: false }
  ]
  if (tab && relativeInside(folder, tab.path) !== null) {
    items.push({ id: 'copy-relative-path', label: 'Copy Relative Path', disabled: false })
  }
  items.push({ id: 'reveal', label: 'Reveal in File Explorer', disabled: false })
  return items
}

/**
 * Where a Ctrl+click goes (AC 1, 3, 4, 8): text opens in the panel, unless the
 * press was Shift+Ctrl; everything else goes to the system as it did before.
 */
export function panelActionFor(target: PanelTarget, external: boolean): 'panel' | 'system' {
  return !external && target.kind === 'text' ? 'panel' : 'system'
}

export type PanelLinkAction =
  | { do: 'scroll'; anchor: string }
  | { do: 'open-url'; url: string }
  | { do: 'open-panel'; path: string; anchor: string | null }
  | { do: 'open-path'; pathText: string }
  | { do: 'toast'; message: string }
  | { do: 'nothing' }

/**
 * A link in a panel document (AC 22). `classifyLink` resolves it against the
 * document's own folder; for a file, `answer` is what `links:target` found
 * there: text opens a panel tab wherever it is, a folder or a non-text file
 * goes to the system, and a missing one is named in a toast.
 */
export function panelLinkAction(target: LinkTarget, answer?: PanelTarget): PanelLinkAction {
  switch (target.kind) {
    case 'none':
      return { do: 'nothing' }
    case 'anchor':
      return { do: 'scroll', anchor: target.anchor }
    case 'https':
      return { do: 'open-url', url: target.url }
    case 'file':
      if (answer?.kind === 'text') {
        return { do: 'open-panel', path: answer.path, anchor: target.anchor }
      }
      if (answer?.kind === 'external') return { do: 'open-path', pathText: target.path }
      return { do: 'toast', message: `Link target not found: ${target.path}` }
  }
}
