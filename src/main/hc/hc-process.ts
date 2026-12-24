import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix } from 'node:path'
import type { HcTransport } from './hc-connection'
import { hcDir, hcFileName, type HcBuild } from './hc-install'
import { HC_ANSWER_MS, type HcShell } from './hc-port'
import { hcConfigHome, UnwatchedSize } from './unwatched-size'
import { sweepProcesses } from './process-sweep'

export interface HcProcessOptions {
  build: HcBuild
  /** The profile's hc session (HCS-08). */
  session: string
  dataDir: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  uid?: number
}

/** A switch restarts the core and waits for its holders, so it gets longer than a call. */
const SWITCH_MS = 30_000

/**
 * What hc's own processes run with: the app's environment without the marks of
 * an hc terminal the app may have been started from, and, on Linux, a runtime
 * folder of their own. With the user's own one hc starts as a systemd user
 * service and turns lingering on for the account, so its terminals would
 * outlive a logout (HCS-20, design D7).
 */
export function hcEnv(
  options: Pick<HcProcessOptions, 'session' | 'env' | 'platform' | 'uid'>,
  exists: (path: string) => boolean = existsSync
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(options.env ?? process.env)) {
    if (!/^HC_/i.test(key)) env[key] = value
  }
  env.HC_SESSION = options.session
  if ((options.platform ?? process.platform) === 'linux') {
    const own = `/run/user/${options.uid ?? process.getuid?.()}`
    const runtime = env.XDG_RUNTIME_DIR || (exists(own) ? own : undefined)
    if (runtime) env.XDG_RUNTIME_DIR = posix.join(runtime, 'playground')
  }
  return env
}

/** The real `HcShell`: the one place that starts hc. Hand-verified (TESTING.md). */
export function createHcShell(options: HcProcessOptions): HcShell {
  const { build, session, dataDir } = options
  const platform = options.platform ?? process.platform
  const env: NodeJS.ProcessEnv = {
    ...hcEnv(options),
    XDG_CONFIG_HOME: hcConfigHome(dataDir)
  }
  const unwatched = new UnwatchedSize(dataDir)
  // Never the app's own folder, which the core would keep in use.
  const cwd = homedir()

  const run = (binary: string, args: string[], timeout: number): Promise<string> =>
    new Promise((resolve, reject) => {
      execFile(
        binary,
        args,
        { env, cwd, timeout, windowsHide: true, encoding: 'utf8' },
        (err, stdout, stderr) => {
          if (!err) resolve(stdout)
          else if (err.killed) reject(new Error(`no answer within ${timeout / 1000} s`))
          else reject(new Error(messageOf(stderr) || startFailure(err)))
        }
      )
    })

  return {
    get size() {
      return unwatched.get()
    },
    set size(size) {
      unwatched.set(size)
    },

    async open() {
      if (env.XDG_RUNTIME_DIR && platform === 'linux') {
        mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 })
      }
      await run(build.binary, ['server', 'start', '--json'], HC_ANSWER_MS)
      return connect(build.binary, session, env, cwd)
    },

    async switchFrom(running) {
      // Replacing the file the running core came from matters: a holder that
      // loses its core starts one from that path (design D9).
      const old = join(hcDir(dataDir, running), hcFileName(platform))
      if (existsSync(old)) await run(old, ['update', '--from', build.binary, '--json'], SWITCH_MS)
      else await run(build.binary, ['server', 'restart', '--json'], SWITCH_MS)
    },

    async sweep(terminal) {
      if (platform === 'linux') {
        await sweepProcesses({
          HC_SESSION: session,
          ...(terminal === undefined ? {} : { HC_TERMINAL_ID: terminal })
        })
      } else if (terminal === undefined) {
        // Elsewhere the job object ends what a terminal started; only a core
        // that did not answer in time is left to stop.
        await run(build.binary, ['server', 'stop', '--json'], HC_ANSWER_MS)
      }
    }
  }
}

/** `hc connect` as a transport: it copies bytes between its stdio and the core. */
function connect(
  binary: string,
  session: string,
  env: NodeJS.ProcessEnv,
  cwd: string
): HcTransport {
  const child = spawn(binary, ['connect', '--session', session], {
    env,
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (text: string) => {
    stderr = (stderr + text).slice(-4096)
  })
  // A write racing the child's end fails with EPIPE; its exit is what is told.
  child.stdin.on('error', () => {})
  return {
    write: (bytes) => {
      child.stdin.write(bytes)
    },
    onData: (cb) => {
      child.stdout.on('data', cb)
    },
    onClose: (cb) => {
      let told = false
      const tell = (message: string): void => {
        if (told) return
        told = true
        cb(message)
      }
      child.on('error', (err) => tell(startFailure(err)))
      child.on('close', () => tell(messageOf(stderr)))
    },
    close: () => {
      child.kill()
    }
  }
}

/** hc reports an error as JSON when its output is not a terminal; else its last line. */
function messageOf(stderr: string): string {
  const lines = stderr.trim().split(/\r?\n/)
  const last = lines[lines.length - 1] ?? ''
  try {
    const parsed = JSON.parse(last) as { message?: string; error?: { message?: string } }
    return parsed.error?.message ?? parsed.message ?? last
  } catch {
    return last
  }
}

function startFailure(err: Error): string {
  const code = (err as NodeJS.ErrnoException).code
  if (code === 'ENOENT') return 'binary missing'
  if (code === 'EACCES' || code === 'EPERM') return 'binary blocked'
  return err.message
}
