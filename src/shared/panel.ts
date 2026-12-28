/**
 * What a Ctrl+click in an agent's terminal points at, as the file panel sees it
 * (file-panel S1). Main decides; the renderer opens a tab for `text` and sends
 * everything else to the system, exactly as before the panel.
 */
export type PanelTarget =
  /** `path` is the real path (`realpath`, long form): the tab's identity (door 2). */
  | { kind: 'text'; path: string; line: number | null; col: number | null }
  /** A folder, a file that is not text, or a URL that is not a local `file:` one. */
  | { kind: 'external' }
  | { kind: 'missing' }

/** A printed path (resolved against the session's launch folder), or an OSC 8 `file:` URL. */
export type PanelTargetRequest =
  | { cwd: string; pathText: string; line?: number | null; col?: number | null }
  | { fileUrl: string }

/**
 * What main says about the file the panel watches (file-panel-watch door 1):
 * it was written, or it is gone. `path` is the one the panel asked for, so a
 * late answer about another tab is told apart.
 */
export interface PanelChanged {
  path: string
  exists: boolean
}
