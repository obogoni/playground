import { win32 as path } from 'node:path'
import type { PanelTarget, PanelTargetRequest } from '../shared/panel'
import { BINARY_SNIFF_BYTES, MAX_VIEW_BYTES } from './file-reader'
import { localFileOfUrl, resolvePrinted } from './link-opener'

/** Shown by a browser as an image or a document, never read as text (file-panel AC 2). */
export const NON_TEXT_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.svg',
  '.pdf'
] as const

/** Every OS touch, injected so the unit tests run on fakes. */
export interface PanelTargetDeps {
  /** How paths are spelled; Windows when absent. */
  platform?: NodeJS.Platform
  homedir(): string
  stat(path: string): Promise<{ isDirectory(): boolean; size: number }>
  /** `fs.realpath.native`: the long, on-disk form of the path (door 2). */
  realpath(path: string): Promise<string>
  /** Up to `bytes` bytes from the start of the file. */
  readHead(path: string, bytes: number): Promise<Uint8Array>
}

/**
 * The text rule (AC 2): at most 1 MB, no NUL in the first 8000 bytes, and an
 * extension that is not an image or a PDF. The same bounds as the Files
 * direction's viewer, so the panel never refuses what a tab would show.
 */
export function isTextFile(filePath: string, size: number, head: Uint8Array): boolean {
  const ext = path.extname(filePath).toLowerCase()
  if ((NON_TEXT_EXTENSIONS as readonly string[]).includes(ext)) return false
  if (size > MAX_VIEW_BYTES) return false
  return !head.subarray(0, BINARY_SNIFF_BYTES).includes(0)
}

/**
 * What a Ctrl+click points at (door 1): `text` with its real path opens in the
 * panel; a folder, a file that is not text, or a URL that is not local goes to
 * the system as before; `missing` is reported by the system path's own toast.
 */
export async function panelTargetOf(
  deps: PanelTargetDeps,
  request: PanelTargetRequest
): Promise<PanelTarget> {
  let absolutePath: string | null
  let line: number | null
  let col: number | null
  if ('fileUrl' in request) {
    const local = localFileOfUrl(request.fileUrl, deps.platform)
    if (!local) return { kind: 'external' }
    ;({ path: absolutePath, line, col } = local)
  } else {
    absolutePath = resolvePrinted(deps.homedir(), request.cwd, request.pathText, deps.platform)
    line = request.line ?? null
    col = request.col ?? null
  }
  if (!absolutePath) return { kind: 'missing' }
  let size: number
  try {
    const info = await deps.stat(absolutePath)
    if (info.isDirectory()) return { kind: 'external' }
    size = info.size
  } catch {
    return { kind: 'missing' }
  }
  // An image or an oversized file is decided without reading a byte of it.
  if (!isTextFile(absolutePath, size, new Uint8Array())) return { kind: 'external' }
  try {
    const head = await deps.readHead(absolutePath, BINARY_SNIFF_BYTES)
    if (!isTextFile(absolutePath, size, head)) return { kind: 'external' }
    return { kind: 'text', path: await deps.realpath(absolutePath), line, col }
  } catch {
    return { kind: 'missing' }
  }
}
