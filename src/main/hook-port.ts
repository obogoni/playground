import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** How long to wait for the profile's port before taking another (HCS-32). */
export const HOOK_PORT_WAIT_MS = 10_000
export const HOOK_PORT_RETRY_MS = 250

/** The profile's hook port, kept beside its hook settings file (HCS-08). */
export interface HookPortStore {
  read(): number | null
  write(port: number): void
}

export function createHookPortStore(hooksDir: string): HookPortStore {
  const path = join(hooksDir, 'port.json')
  return {
    read() {
      try {
        const { port } = JSON.parse(readFileSync(path, 'utf8')) as { port?: unknown }
        return typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536
          ? port
          : null
      } catch {
        return null
      }
    },
    write(port) {
      mkdirSync(hooksDir, { recursive: true })
      writeFileSync(path, JSON.stringify({ port }) + '\n', 'utf8')
    }
  }
}

export interface HookPortDeps {
  store: HookPortStore
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  log: (line: string) => void
}

/** What a port in use, or one the system keeps for itself, answers. */
const TAKEN = ['EADDRINUSE', 'EACCES']

/**
 * Start the hook server on the port the profile used before, so agents that
 * outlived the app reach it again: Claude reads the address once, when it
 * starts. The previous instance may still be closing, so a port in use is
 * retried for 10 s; after that the profile moves to a free one (HCS-32).
 */
export async function startOnProfilePort<T extends { port: number }>(
  start: (port: number) => Promise<T>,
  deps: HookPortDeps
): Promise<T> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const saved = deps.store.read()
  if (saved !== null) {
    const deadline = now() + HOOK_PORT_WAIT_MS
    for (;;) {
      try {
        return await start(saved)
      } catch (err) {
        if (!TAKEN.includes((err as NodeJS.ErrnoException).code ?? '')) throw err
        if (now() >= deadline) break
        await sleep(HOOK_PORT_RETRY_MS)
      }
    }
    deps.log(`[activity-hooks] port ${saved} is taken by another program; using a new one`)
  }
  const started = await start(0)
  deps.store.write(started.port)
  return started
}
