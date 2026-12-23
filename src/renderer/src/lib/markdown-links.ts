import type { PathKind } from '../../../shared/links'

/**
 * Where a link in a rendered markdown file points, and what a click on it does
 * (markdown-view S3). Pure: the view resolves the target here, asks main
 * whether a file exists, and acts on what `linkAction` returns.
 */
export type LinkTarget =
  | { kind: 'anchor'; anchor: string }
  | { kind: 'https'; url: string }
  /**
   * `path` is relative to the worktree root, forward slashes. Outside the
   * worktree it starts with `../`, which is how main is asked to open it.
   */
  | { kind: 'file'; path: string; anchor: string | null; inside: boolean }
  | { kind: 'none' }

export type LinkAction =
  | { do: 'scroll'; anchor: string }
  | { do: 'open-url'; url: string }
  | { do: 'open-tab'; path: string; anchor: string | null }
  | { do: 'open-path'; pathText: string }
  | { do: 'toast'; message: string }
  | { do: 'nothing' }

/**
 * The slug a heading is reached by: GitHub's rule — lowercase, punctuation
 * dropped, spaces to `-` — with accents stripped (`Situação` → `situacao`).
 * Repeats are numbered by `uniqueSlug`.
 */
export function headingSlug(text: string): string {
  return stripAccents(text.trim().toLowerCase())
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-')
}

/**
 * The slug for the next heading of a document: `x`, then `x-1`, `x-2`…,
 * skipping any slug already handed out — `Notes`, `Notes 1`, `Notes` gives
 * `notes`, `notes-1`, `notes-2`, as GitHub's slugger does. `seen` holds every
 * slug given so far, with the last number tried for each base.
 */
export function uniqueSlug(text: string, seen: Map<string, number>): string {
  const base = headingSlug(text)
  let slug = base
  while (seen.has(slug)) {
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    slug = `${base}-${count}`
  }
  seen.set(slug, 0)
  return slug
}

/**
 * An anchor as a link writes it, in the form headings carry: `#Situa%C3%A7%C3%A3o`
 * and `#situacao` both reach `## Situação`.
 */
export function normalizeAnchor(anchor: string): string {
  let decoded = anchor
  try {
    decoded = decodeURIComponent(anchor)
  } catch {
    // A stray `%` is kept as written.
  }
  return stripAccents(decoded.toLowerCase())
}

/**
 * Whether a raw link target can do anything at all, before knowing the
 * document: a same-file anchor, `https:`, or a relative path. Every other
 * scheme — `http:`, `javascript:`, `file:`, `mailto:`, a Windows drive — and a
 * protocol-relative `//host` is inert.
 */
export function isActionableTarget(target: string): boolean {
  if (target === '' || target.startsWith('//')) return false
  if (target.startsWith('#')) return true
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(target)
  if (!scheme) return true
  return scheme[1].toLowerCase() === 'https'
}

/**
 * Resolves a link written in the document at `docPath` (relative to the
 * worktree, forward slashes). A path starting with `/` is read from the
 * worktree root, as GitHub reads it.
 */
export function classifyLink(target: string, docPath: string): LinkTarget {
  if (!isActionableTarget(target)) return { kind: 'none' }
  if (target.startsWith('#')) return { kind: 'anchor', anchor: normalizeAnchor(target.slice(1)) }
  if (/^https:/i.test(target)) {
    try {
      return { kind: 'https', url: new URL(target).toString() }
    } catch {
      return { kind: 'none' }
    }
  }
  const hash = target.indexOf('#')
  const rawAnchor = hash === -1 ? null : target.slice(hash + 1)
  const rawPath = (hash === -1 ? target : target.slice(0, hash)).replace(/\?.*$/, '')
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    return { kind: 'none' }
  }
  if (decoded === '') {
    return rawAnchor === null
      ? { kind: 'none' }
      : { kind: 'anchor', anchor: normalizeAnchor(rawAnchor) }
  }
  const base = decoded.startsWith('/') ? [] : docPath.split('/').slice(0, -1)
  const segments = [...base]
  let above = 0
  for (const segment of decoded.split(/[\\/]/)) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.length > 0) segments.pop()
      else above += 1
    } else {
      segments.push(segment)
    }
  }
  if (segments.length === 0 && above === 0) return { kind: 'none' }
  const path = [...Array<string>(above).fill('..'), ...segments].join('/')
  return {
    kind: 'file',
    path,
    anchor: rawAnchor === null || rawAnchor === '' ? null : normalizeAnchor(rawAnchor),
    inside: above === 0
  }
}

/**
 * What a click does with a resolved target, given what main found at a file
 * target's path (`probe`; ignored for the other kinds).
 */
export function linkAction(target: LinkTarget, probe?: PathKind): LinkAction {
  switch (target.kind) {
    case 'none':
      return { do: 'nothing' }
    case 'anchor':
      return { do: 'scroll', anchor: target.anchor }
    case 'https':
      return { do: 'open-url', url: target.url }
    case 'file':
      if (probe === 'missing' || probe === undefined) {
        return { do: 'toast', message: `Link target not found: ${target.path}` }
      }
      if (target.inside && probe === 'file') {
        return { do: 'open-tab', path: target.path, anchor: target.anchor }
      }
      return { do: 'open-path', pathText: target.path }
  }
}

function stripAccents(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '')
}
