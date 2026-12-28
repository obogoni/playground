import type { FileContent } from '../../../shared/files'

/**
 * The rules around the rendered markdown view that do not draw anything
 * (markdown-view S1): which viewer a file tab gets, which Monaco language a
 * fence is coloured with, and each tab's rendered/source choice.
 */

export type FileViewer = 'markdown' | 'code' | 'placeholder' | 'error'

/** A `.md` / `.markdown` path, any case. */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path)
}

/**
 * What a file tab shows: a markdown file read as text is rendered, any other
 * text goes to Monaco, and what is not text keeps today's placeholder (AC 8).
 */
export function viewerFor(path: string, content: FileContent): FileViewer {
  switch (content.kind) {
    case 'text':
      return isMarkdownPath(path) ? 'markdown' : 'code'
    case 'binary':
    case 'too-large':
    case 'missing':
      return 'placeholder'
    case 'error':
      return 'error'
  }
}

/** The part of a Monaco language a fence's info string is matched against. */
export interface FenceLanguage {
  id: string
  aliases?: string[]
  extensions?: string[]
}

/**
 * The Monaco language id for a fence's language (` ```ts ` → `typescript`):
 * matched by id, then alias, then extension; null when Monaco knows none, and
 * the block stays plain monospace.
 */
export function languageForFence(info: string, languages: FenceLanguage[]): string | null {
  const name = info.trim().toLowerCase()
  if (name === '') return null
  const byId = languages.find((l) => l.id.toLowerCase() === name)
  if (byId) return byId.id
  const byAlias = languages.find((l) => (l.aliases ?? []).some((a) => a.toLowerCase() === name))
  if (byAlias) return byAlias.id
  const byExtension = languages.find((l) =>
    (l.extensions ?? []).some((e) => e.toLowerCase() === `.${name}`)
  )
  return byExtension?.id ?? null
}

/** The tabs showing their source; every other markdown tab is rendered. */
export type SourceTabs = ReadonlySet<string>

/** Flips one tab between rendered and source. */
export function toggleSource(tabs: SourceTabs, key: string): SourceTabs {
  const next = new Set(tabs)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

/**
 * Drops the choice of every tab no longer open, so a closed tab reopens
 * rendered. Returns the same set when nothing was dropped.
 */
export function forgetClosed(tabs: SourceTabs, openKeys: Iterable<string>): SourceTabs {
  const open = new Set(openKeys)
  if ([...tabs].every((key) => open.has(key))) return tabs
  return new Set([...tabs].filter((key) => open.has(key)))
}

/** The label of the switch for a tab in this state. */
export function sourceToggleLabel(showingSource: boolean): string {
  return showingSource ? 'Show rendered' : 'Show source'
}
