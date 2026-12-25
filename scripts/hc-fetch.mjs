/* Put the herdr-core build the app ships in `resources/hc/<platform>-<arch>/`,
 * where a dev run and electron-builder look for it (HCS-07, AD-072). The folder
 * is not committed.
 *
 *   npm run hc:fetch                      the version in hc-version.json, for this machine
 *   npm run hc:fetch -- --target win32-x64   for another one
 *   npm run hc:fetch -- --version 0.1.22  another version, to test the switch from it
 *   npm run hc:fetch -- --from <file>     a build made from source, for this machine
 *
 * A download is checked against the SHA-256 in the release's own manifest.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const RELEASES = process.env.HERDR_RELEASES_URL ?? 'https://releases.herdr.dev'
/** electron's name for a target, then herdr-core's. */
const TARGETS = {
  'linux-x64': 'linux-x86_64',
  'linux-arm64': 'linux-aarch64',
  'win32-x64': 'windows-x86_64'
}

const { values } = parseArgs({
  options: { from: { type: 'string' }, target: { type: 'string' }, version: { type: 'string' } }
})
const here = dirname(fileURLToPath(import.meta.url))
const target = values.target ?? `${process.platform}-${process.arch}`
if (!TARGETS[target]) fail(`no herdr-core build for ${target}; one of ${Object.keys(TARGETS)}`)
const exe = target.startsWith('win32') ? 'herdr-core.exe' : 'herdr-core'
const root = join(here, '..', 'resources', 'hc')
mkdirSync(root, { recursive: true })
const staged = mkdtempSync(join(root, '.staged-'))
try {
  const version = values.from ? fromFile(resolve(values.from)) : await download()
  if (!existsSync(join(staged, exe))) fail(`the build holds no ${exe}`)
  if (!target.startsWith('win32')) chmodSync(join(staged, exe), 0o755)
  chmodSync(staged, 0o755)
  writeFileSync(join(staged, 'hc.json'), JSON.stringify({ version }) + '\n')
  rmSync(join(root, target), { recursive: true, force: true })
  renameSync(staged, join(root, target))
  console.log(`herdr-core ${version} is in resources/hc/${target}`)
} finally {
  rmSync(staged, { recursive: true, force: true })
}

function fromFile(file) {
  // `hc 0.1.23`, as the build itself says.
  const said = spawnSync(file, ['--version'], { encoding: 'utf8' })
  const version = /(\d+\.\d+\.\d+\S*)/.exec(said.stdout ?? '')?.[1]
  if (!version) fail(`${file} did not say its version: ${said.error?.message ?? said.stderr}`)
  copyFileSync(file, join(staged, exe))
  return version
}

async function download() {
  const version =
    values.version ?? JSON.parse(readFileSync(join(here, 'hc-version.json'), 'utf8')).version
  const manifest = await (await get(`${RELEASES}/core/${version}/manifest.json`)).json()
  const build = manifest.targets?.[TARGETS[target]]
  if (!build) fail(`herdr-core ${version} has no build for ${TARGETS[target]}`)
  const archive = Buffer.from(await (await get(build.url)).arrayBuffer())
  const sum = createHash('sha256').update(archive).digest('hex')
  if (sum !== build.sha256) fail(`${build.url} has SHA-256 ${sum}, not ${build.sha256}`)
  // Windows' own tar opens zips; the one Git Bash puts first on PATH does not.
  const tar =
    process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'
  const file = join(staged, 'archive')
  writeFileSync(file, archive)
  // On Linux a zip, for Windows, needs unzip.
  const [program, args] =
    process.platform !== 'win32' && build.url.endsWith('.zip')
      ? ['unzip', ['-q', file, '-d', staged]]
      : [tar, ['-xf', file, '-C', staged]]
  const unpacked = spawnSync(program, args, { stdio: 'inherit' })
  if (unpacked.status !== 0) fail(`${program} could not unpack ${build.url}`)
  rmSync(file)
  return version
}

async function get(url) {
  const res = await fetch(url).catch((err) => fail(`${url}: ${err.cause?.message ?? err.message}`))
  if (!res.ok) fail(`${url}: HTTP ${res.status}`)
  return res
}

function fail(message) {
  throw new Error(`hc-fetch: ${message}`)
}
