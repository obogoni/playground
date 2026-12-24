import { createHash, randomUUID } from 'node:crypto'
import { chmod, cp, link, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

/** The bundle's manifest, written by `scripts/hc-fetch.mjs`. */
const MANIFEST = 'hc.json'

export interface HcBuild {
  version: string
  /** The copy the app runs, never the one in the install folder (HCS-07). */
  binary: string
}

export interface HcInstallPaths {
  /** The build the app ships: `herdr-core[.exe]`, `hc.json` and what goes beside them. */
  bundleDir: string
  /** The profile's local data folder; builds go to `<dataDir>/hc/<version>/`. */
  dataDir: string
  platform?: NodeJS.Platform
}

/** `hc.exe` or `hc`: the name hc's own installer gives it. */
export const hcFileName = (platform: NodeJS.Platform): string =>
  platform === 'win32' ? 'hc.exe' : 'hc'

const bundledName = (platform: NodeJS.Platform): string =>
  platform === 'win32' ? 'herdr-core.exe' : 'herdr-core'

export const hcDir = (dataDir: string, version: string): string => join(dataDir, 'hc', version)

/**
 * Copy the bundled hc to the user's data folder and answer where it is
 * (HCS-07): the core outlives the app, so it cannot run from a folder an
 * update replaces, or that is only there while the app runs (an AppImage).
 * A copy that is already there and identical is used as it is.
 */
export async function installHc(paths: HcInstallPaths): Promise<HcBuild> {
  const platform = paths.platform ?? process.platform
  const source = join(paths.bundleDir, bundledName(platform))
  let version: string
  try {
    const manifest = JSON.parse(await readFile(join(paths.bundleDir, MANIFEST), 'utf8')) as {
      version?: unknown
    }
    if (typeof manifest.version !== 'string' || !/^[\w.-]+$/.test(manifest.version)) {
      throw new Error(`${MANIFEST} names no version`)
    }
    version = manifest.version
  } catch (err) {
    throw isMissing(err) ? new Error('binary missing') : err
  }
  const dir = hcDir(paths.dataDir, version)
  const binary = join(dir, hcFileName(platform))
  let wanted: string
  try {
    wanted = await sha256(source)
  } catch (err) {
    throw isMissing(err) ? new Error('binary missing') : err
  }
  if ((await sha256(binary).catch(() => null)) === wanted) return { version, binary }

  // Built beside its place and moved in, so a copy cut short is never run.
  const staged = `${dir}.${randomUUID()}.tmp`
  await mkdir(join(paths.dataDir, 'hc'), { recursive: true })
  try {
    await cp(paths.bundleDir, staged, { recursive: true })
    if (platform === 'win32') {
      // As hc's own installer lays it out: `hc update` replaces `herdr-core.exe`,
      // and `hc.exe` with it only while the two are one file.
      await link(join(staged, bundledName(platform)), join(staged, hcFileName(platform)))
    } else {
      await rename(join(staged, bundledName(platform)), join(staged, hcFileName(platform)))
      await chmod(join(staged, hcFileName(platform)), 0o755)
    }
    await rename(staged, dir).catch(async () => {
      // The folder is there with another build of the same version (a dev build
      // made again): replace the binary alone, which works under a running core.
      for (const name of new Set([bundledName(platform), hcFileName(platform)])) {
        if (platform === 'win32') {
          // A running file can be moved there, not replaced.
          await rename(join(dir, name), join(dir, `${name}.${randomUUID()}.old`)).catch(() => {})
        } else if (name !== hcFileName(platform)) continue
        await rename(join(staged, name), join(dir, name))
      }
    })
  } finally {
    await rm(staged, { recursive: true, force: true })
  }
  return { version, binary }
}

/** Remove the builds of other versions. Only once no core or holder runs from them. */
export async function removeOtherBuilds(dataDir: string, version: string): Promise<void> {
  const root = join(dataDir, 'hc')
  for (const entry of await readdir(root).catch(() => [] as string[])) {
    if (entry !== version) await rm(join(root, entry), { recursive: true, force: true })
  }
}

async function sha256(path: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}
