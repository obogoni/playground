import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hcDir, installHc, removeOtherBuilds } from './hc-install'

let root: string
let bundleDir: string
let dataDir: string

function bundle(version: string, content: string, platform: 'linux' | 'win32' = 'linux'): void {
  mkdirSync(join(bundleDir, 'conpty'), { recursive: true })
  writeFileSync(join(bundleDir, 'hc.json'), JSON.stringify({ version }))
  writeFileSync(join(bundleDir, platform === 'win32' ? 'herdr-core.exe' : 'herdr-core'), content)
  writeFileSync(join(bundleDir, 'conpty', 'conpty.dll'), 'dll')
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hc-install-'))
  bundleDir = join(root, 'bundle')
  dataDir = join(root, 'data')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('installHc (HCS-07)', () => {
  it('copies the build, and what goes beside it, to the data folder', async () => {
    bundle('0.1.23', 'binary')
    const build = await installHc({ bundleDir, dataDir, platform: 'linux' })
    expect(build).toEqual({ version: '0.1.23', binary: join(dataDir, 'hc', '0.1.23', 'hc') })
    expect(readFileSync(build.binary, 'utf8')).toBe('binary')
    expect(readdirSync(join(dataDir, 'hc'))).toEqual(['0.1.23'])
    expect(readdirSync(join(dataDir, 'hc', '0.1.23')).sort()).toEqual(['conpty', 'hc', 'hc.json'])
    if (process.platform !== 'win32') expect(statSync(build.binary).mode & 0o111).not.toBe(0)
  })

  it('names it hc.exe on Windows, one file with the herdr-core.exe an update replaces', async () => {
    bundle('0.1.23', 'binary', 'win32')
    const { binary } = await installHc({ bundleDir, dataDir, platform: 'win32' })
    const dir = hcDir(dataDir, '0.1.23')
    expect(binary).toBe(join(dir, 'hc.exe'))
    expect(statSync(binary).ino).toBe(statSync(join(dir, 'herdr-core.exe')).ino)
  })

  it('replaces both names on Windows, moving the running files aside', async () => {
    bundle('0.1.23', 'one', 'win32')
    await installHc({ bundleDir, dataDir, platform: 'win32' })
    writeFileSync(join(bundleDir, 'herdr-core.exe'), 'two')
    const { binary } = await installHc({ bundleDir, dataDir, platform: 'win32' })
    const dir = hcDir(dataDir, '0.1.23')
    expect(readFileSync(binary, 'utf8')).toBe('two')
    expect(statSync(binary).ino).toBe(statSync(join(dir, 'herdr-core.exe')).ino)
    expect(readdirSync(dir).filter((f) => f.endsWith('.old'))).toHaveLength(2)
  })

  it('uses an identical copy as it is', async () => {
    bundle('0.1.23', 'binary')
    const { binary } = await installHc({ bundleDir, dataDir, platform: 'linux' })
    const { ino, mtimeMs } = statSync(binary)
    await installHc({ bundleDir, dataDir, platform: 'linux' })
    expect(statSync(binary)).toMatchObject({ ino, mtimeMs })
  })

  it('replaces a different build of the same version', async () => {
    bundle('0.1.23', 'one')
    await installHc({ bundleDir, dataDir, platform: 'linux' })
    writeFileSync(join(bundleDir, 'herdr-core'), 'two')
    const { binary } = await installHc({ bundleDir, dataDir, platform: 'linux' })
    expect(readFileSync(binary, 'utf8')).toBe('two')
    expect(readdirSync(join(dataDir, 'hc'))).toEqual(['0.1.23'])
  })

  it('says the binary is missing when the app ships none (HCS-26)', async () => {
    await expect(installHc({ bundleDir, dataDir })).rejects.toThrow('binary missing')
    bundle('0.1.23', 'binary')
    rmSync(join(bundleDir, 'herdr-core'))
    await expect(installHc({ bundleDir, dataDir, platform: 'linux' })).rejects.toThrow(
      'binary missing'
    )
  })

  it('refuses a version that is not a folder name', async () => {
    bundle('../../etc', 'binary')
    await expect(installHc({ bundleDir, dataDir, platform: 'linux' })).rejects.toThrow(
      'names no version'
    )
  })
})

describe('removeOtherBuilds', () => {
  it('keeps the build in use only', async () => {
    for (const version of ['0.1.21', '0.1.22', '0.1.23']) {
      mkdirSync(hcDir(dataDir, version), { recursive: true })
    }
    await removeOtherBuilds(dataDir, '0.1.23')
    expect(readdirSync(join(dataDir, 'hc'))).toEqual(['0.1.23'])
  })

  it('does nothing without a data folder', async () => {
    await expect(removeOtherBuilds(dataDir, '0.1.23')).resolves.toBeUndefined()
  })
})
