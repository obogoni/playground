import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'

/** The folder a dev run keeps its data in, apart from the installed app's (HCS-08, #159). */
export const DEV_PROFILE = 'Playground-dev'

/**
 * The userData folder to set for this run, or null to keep Electron's: a dev
 * run gets its own, unless one was named on the command line. On Windows a dev
 * run's default, `playground`, is the installed app's `Playground` spelled
 * another way.
 */
export function devUserData(run: {
  isPackaged: boolean
  explicitUserData: boolean
  appData: string
  platform?: NodeJS.Platform
}): string | null {
  if (run.isPackaged || run.explicitUserData) return null
  const { join } = (run.platform ?? process.platform) === 'win32' ? win32 : posix
  return join(run.appData, DEV_PROFILE)
}

/** The profile's own herdr-core session: one per userData folder (HCS-08). */
export function hcSessionName(
  userData: string,
  platform: NodeJS.Platform = process.platform
): string {
  // One folder, one session, however its path is spelled.
  const key = platform === 'win32' ? win32.normalize(userData).toLowerCase() : userData
  return `playground-${createHash('sha256').update(key).digest('hex').slice(0, 8)}`
}

/** Where the profile's copies of hc go: local data, which no roaming or update touches (HCS-07). */
export function localDataDir(run: {
  userData: string
  home: string
  env: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}): string {
  if ((run.platform ?? process.platform) === 'win32') {
    const base = run.env.LOCALAPPDATA || win32.join(run.home, 'AppData', 'Local')
    return win32.join(base, win32.basename(run.userData))
  }
  const base = run.env.XDG_DATA_HOME || posix.join(run.home, '.local', 'share')
  return posix.join(base, posix.basename(run.userData))
}
