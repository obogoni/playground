import { posix, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PathKind, ProbeResult } from '../shared/links'
import type { LaunchResult } from '../shared/shortcuts'

/** Every OS touch the opener makes, injected so the unit tests run on fakes (no spawn, no fs). */
export interface LinkOpenerDeps {
  homedir(): string
  stat(path: string): Promise<{ isDirectory(): boolean }>
  /** `shell.openPath`: resolves with '' on success, an error message otherwise. */
  openPath(path: string): Promise<string>
  openExternal(url: string): Promise<void>
  spawnDetached(command: string, args: string[]): Promise<boolean>
  /** How paths are spelled and opened; Windows when absent. */
  platform?: NodeJS.Platform
  /** Whether Windows associates an app with the extension (leading dot included). */
  hasAssociation(ext: string): Promise<boolean>
}

/** Candidates past this many in one probe are reported missing without a stat (design §Risks). */
export const PROBE_BATCH_LIMIT = 32

/**
 * Resolves, stats and opens what the terminal links point at — the only place
 * that validates URL schemes and touches the OS on a link's behalf (design
 * §LinkOpener). Renderer sends text; main decides.
 */
export class LinkOpener {
  constructor(private readonly deps: LinkOpenerDeps) {}

  /** `~/` → home, relative → against cwd; null unless the result is absolute (LINK-12, LINK-29). */
  resolveCandidate(cwd: string, pathText: string): string | null {
    return resolvePrinted(this.deps.homedir(), cwd, pathText, this.deps.platform)
  }

  async probe(cwd: string, paths: string[]): Promise<ProbeResult[]> {
    return Promise.all(
      paths.map(async (pathText, index): Promise<ProbeResult> => {
        const absolutePath = index < PROBE_BATCH_LIMIT ? this.resolveCandidate(cwd, pathText) : null
        const kind = absolutePath ? await this.kindOf(absolutePath) : 'missing'
        return { pathText, absolutePath, kind }
      })
    )
  }

  /** Only http and https reach the browser; every other scheme is refused here, not in the renderer (LINK-04). */
  async openUrl(url: string): Promise<LaunchResult> {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return { ok: false, error: `Only http and https links open here — ${url}` }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: `Only http and https links open here — ${url}` }
    }
    try {
      await this.deps.openExternal(parsed.toString())
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: `Couldn’t open ${url}: ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  /**
   * Directory → Explorer; file → the Windows default app, or the native "Open
   * with" chooser when there is no association (LINK-09..11, LINK-13). The
   * chooser is launched explicitly: on Windows 11 `shell.openPath` no-ops on an
   * unassociated file (electron#36605). Executables take the same route (AD-041).
   */
  async openPath(cwd: string, pathText: string): Promise<LaunchResult> {
    const absolutePath = this.resolveCandidate(cwd, pathText)
    return absolutePath
      ? this.openAbsolute(absolutePath)
      : { ok: false, error: `${pathText} no longer exists` }
  }

  /**
   * An OSC 8 `file://` target (what Claude Code emits for every path once
   * `FORCE_HYPERLINK` is set) opens through the same rules as a printed path
   * (LINK-21). Only a local URL is accepted — a UNC host is refused, like any
   * other scheme; a `#L10C5` fragment or `:line:col` suffix is dropped (LINK-09).
   */
  async openFileUrl(url: string): Promise<LaunchResult> {
    const local = localFileOfUrl(url, this.deps.platform)
    return local
      ? this.openAbsolute(local.path)
      : { ok: false, error: `Only local file links open here — ${url}` }
  }

  /** Directory → Explorer; file → default app or the chooser (LINK-09..11, LINK-13). */
  private async openAbsolute(absolutePath: string): Promise<LaunchResult> {
    const kind = await this.kindOf(absolutePath)
    if (kind === 'missing') {
      return { ok: false, error: `${absolutePath} no longer exists` }
    }
    if ((this.deps.platform ?? 'win32') !== 'win32') {
      // The desktop's own handler opens folders and files alike.
      const failure = await this.deps.openPath(absolutePath)
      return failure === ''
        ? { ok: true }
        : { ok: false, error: `Couldn’t open ${absolutePath}: ${failure}` }
    }
    if (kind === 'dir') {
      return this.launch('explorer.exe', [absolutePath], absolutePath)
    }
    const ext = win32.extname(absolutePath)
    if (ext && (await this.deps.hasAssociation(ext))) {
      const failure = await this.deps.openPath(absolutePath)
      if (failure === '') return { ok: true }
    }
    return this.launch('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', absolutePath], absolutePath)
  }

  private async launch(command: string, args: string[], target: string): Promise<LaunchResult> {
    return (await this.deps.spawnDetached(command, args))
      ? { ok: true }
      : { ok: false, error: `Couldn’t open ${target}` }
  }

  private async kindOf(absolutePath: string): Promise<PathKind> {
    try {
      return (await this.deps.stat(absolutePath)).isDirectory() ? 'dir' : 'file'
    } catch {
      return 'missing'
    }
  }
}

/** `~/` → home, relative → against cwd; null unless the result is absolute (LINK-12, LINK-29). */
export function resolvePrinted(
  homedir: string,
  cwd: string,
  pathText: string,
  platform: NodeJS.Platform = 'win32'
): string | null {
  const path = platform === 'win32' ? win32 : posix
  const expanded = /^~[\\/]/.test(pathText) ? path.join(homedir, pathText.slice(2)) : pathText
  const resolved = path.isAbsolute(expanded) ? path.normalize(expanded) : path.join(cwd, expanded)
  return path.isAbsolute(resolved) ? resolved : null
}

/**
 * The local path an OSC 8 `file:` URL names, with the line and column it
 * points at: a `:line[:col]` suffix or a `#L10C5` fragment (LINK-21, file-panel
 * AC 7). Null for any other scheme, a UNC host, or a URL with no drive path.
 */
export function localFileOfUrl(
  url: string,
  platform: NodeJS.Platform = 'win32'
): { path: string; line: number | null; col: number | null } | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'file:' || (parsed.hostname && parsed.hostname !== 'localhost')) {
    return null
  }
  const fragment = /^#L(\d+)(?:C(\d+))?$/i.exec(parsed.hash)
  parsed.hash = ''
  parsed.search = ''
  let absolutePath: string
  try {
    absolutePath = fileURLToPath(parsed, { windows: platform === 'win32' })
  } catch {
    return null
  }
  const suffix = /((?::\d+){1,2})$/.exec(absolutePath)
  const numbers = suffix ? suffix[1].slice(1).split(':').map(Number) : []
  if (suffix) absolutePath = absolutePath.slice(0, -suffix[1].length)
  const line = numbers[0] ?? (fragment ? Number(fragment[1]) : null)
  const col = numbers[1] ?? (fragment?.[2] !== undefined ? Number(fragment[2]) : null)
  return { path: (platform === 'win32' ? win32 : posix).normalize(absolutePath), line, col }
}
