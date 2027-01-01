/* What a smoke needs to drive the BUILT app on its own: a throwaway home with a
 * git repo and a userData folder, the app launched on it, and one CDP connection
 * to the page and one to the main process. Not a smoke by itself.
 *
 * It never touches a real workspace: everything lives in one temp folder that
 * `close` removes (SMOKE_KEEP=1 keeps it). Hand-run, never in CI (TESTING.md).
 */
import { spawn, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const WINDOWS = process.platform === 'win32'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function until(pred, what, ms = 20_000) {
  const start = Date.now()
  for (;;) {
    const value = await pred()
    if (value) return value
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`)
    await sleep(50)
  }
}

/** Numbered PASS and FAIL lines, and the exit code they add up to. */
export function checklist() {
  const checks = []
  return {
    check(name, ok, detail = '') {
      checks.push(ok)
      console.log(
        `${String(checks.length).padStart(2)}. ${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : ` — ${detail}`}`
      )
    },
    finish() {
      const failed = checks.filter((ok) => !ok).length
      console.log(`\n${checks.length - failed} pass, ${failed} fail`)
      process.exit(failed === 0 ? 0 : 1)
    }
  }
}

/** A temp folder with `work/demo`, a git repo holding `files`, and a userData folder. */
export function makeHome(files, ui = {}) {
  // The long form: Windows' TEMP may be spelled with an 8.3 short name.
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'pg-smoke-')))
  const work = join(home, 'work')
  const repo = join(work, 'demo')
  const userData = join(home, 'userData')
  mkdirSync(userData, { recursive: true })
  mkdirSync(repo, { recursive: true })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  const git = (...args) => {
    const ran = spawnSync(
      'git',
      ['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', ...args],
      { cwd: repo, windowsHide: true, encoding: 'utf8' }
    )
    if (ran.status !== 0) throw new Error(`git ${args[0]}: ${ran.stderr}`)
  }
  git('init', '-b', 'main')
  git('add', '-A')
  git('commit', '-m', 'first')
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify({ ui, workspaces: [{ id: work.toLowerCase(), path: work }] })
  )
  return { home, repo, userData }
}

/** One CDP connection: the page's, or the main process's through the inspector. */
async function connect(port, pick) {
  const target = await until(async () => {
    try {
      return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(pick)
    } catch {
      return null
    }
  }, `port ${port}`)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', () => reject(new Error('CDP socket failed')), { once: true })
  })
  const pending = new Map()
  let nextId = 1
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data)
    const waiting = pending.get(msg.id)
    if (!waiting) return
    pending.delete(msg.id)
    if (msg.error) waiting.reject(new Error(msg.error.message))
    else waiting.resolve(msg.result)
  })
  ws.addEventListener('close', () => {
    for (const waiting of pending.values()) waiting.reject(new Error('the app went away'))
    pending.clear()
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    })
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    }
    return result.value
  }
  return { send, evaluate, close: () => ws.close() }
}

/** Electron's own modules, from an expression evaluated in the main process. */
export const REQUIRE = `process.getBuiltinModule('module').createRequire(${JSON.stringify(join(ROOT, 'package.json'))})`

/** Clicks the first element of `selector` whose text is `text`; false when there is none. */
export const clickText = (selector, text) => `(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((e) => (e.textContent ?? '').trim() === ${JSON.stringify(text)})
  el?.click()
  return !!el
})()`

/** Ends every process this home's environment was given to. */
function endAllOf(home) {
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue
    try {
      if (readFileSync(`/proc/${entry}/environ`, 'utf8').includes(`HOME=${home}\0`))
        process.kill(Number(entry), 'SIGKILL')
    } catch {
      // Gone, or not ours to read.
    }
  }
}

let nextPort = Number(process.env.SMOKE_PORT) || 11000 + (process.pid % 400) * 20

/**
 * Launches the built app on `place`; `close` quits it and removes the folder. `kill`
 * ends the app alone, as a crash does, and leaves the folder for another launch.
 */
export async function launch(place, extraEnv = {}) {
  // New ones for each launch: what a killed app leaves behind may still hold its own.
  const port = nextPort
  nextPort += 2
  // Off Windows the profile, herdr-core and the shell's start-up files are this home's.
  const own = WINDOWS
    ? {}
    : {
        HOME: place.home,
        SHELL: '/bin/bash',
        XDG_RUNTIME_DIR: join(place.home, 'run'),
        XDG_CONFIG_HOME: join(place.home, '.config'),
        XDG_DATA_HOME: join(place.home, '.local', 'share'),
        XDG_STATE_HOME: join(place.home, '.local', 'state')
      }
  if (!WINDOWS) mkdirSync(own.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 })
  const env = { ...process.env, ...own, ...extraEnv }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(
    electron,
    [
      ROOT,
      `--inspect=${port + 1}`,
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${place.userData}`,
      ...(!WINDOWS && process.getuid() === 0 ? ['--no-sandbox'] : [])
    ],
    { env, stdio: 'ignore' }
  )
  const exited = new Promise((resolve) => child.once('exit', resolve))
  const close = async () => {
    // `app.exit` is not a Quit: herdr-core's sessions would outlive the app, and
    // Windows does not remove a folder that one of them runs in.
    await page
      ?.evaluate(
        `(async () => {
          const running = async () =>
            (await window.api.invoke('sessions:list')).filter((s) => s.status === 'running')
          for (const { id } of await running()) await window.api.invoke('sessions:stop', { id })
          for (let i = 0; i < 50 && (await running()).length; i++)
            await new Promise((r) => setTimeout(r, 100))
        })()`
      )
      .catch(() => {})
    // `app.exit` skips the quit dialog; the PTY host dies with its parent.
    await main
      ?.evaluate(`setTimeout(() => ${REQUIRE}('electron').app.exit(0), 50), true`)
      .catch(() => {})
    // Node waits for its debugger to leave before it ends the process.
    page?.close()
    main?.close()
    await Promise.race([exited, sleep(5000)])
    if (child.exitCode === null) child.kill()
    await Promise.race([exited, sleep(5000)])
    // herdr-core itself stays, with no session.
    if (!WINDOWS) endAllOf(place.home)
    if (process.env.SMOKE_KEEP) console.log(`kept ${place.home}`)
    // Windows holds a watched folder for a moment after its process ends.
    else rmSync(place.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
  const kill = async () => {
    child.kill('SIGKILL')
    await exited
    page?.close()
    main?.close()
  }
  let page = null
  let main = null
  try {
    page = await connect(port, (t) => t.type === 'page')
    main = await connect(port + 1, () => true)
    await until(() => page.evaluate(`document.querySelector('.topbar') !== null`), 'the top bar')
    return { page, main, close, kill }
  } catch (err) {
    await close()
    throw err
  }
}
