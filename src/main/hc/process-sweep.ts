import { readdirSync, readFileSync, statSync } from 'node:fs'

/** How long a leftover process has to end by itself before it is killed. */
export const SWEEP_GRACE_MS = 500
const POLL_MS = 50

/**
 * The processes of this user that carry every variable in `marks` in their
 * environment (design D6). Children inherit hc's variables however they detach,
 * so this finds what `setsid` and `nohup` hide from the terminal. Linux only.
 */
export function processesWith(
  marks: Record<string, string>,
  except: ReadonlySet<number>
): number[] {
  const wanted = Object.entries(marks).map(([key, value]) => `\0${key}=${value}\0`)
  const uid = process.getuid?.()
  const found: number[] = []
  for (const entry of readdirSync('/proc')) {
    const pid = Number(entry)
    if (!Number.isInteger(pid) || except.has(pid)) continue
    try {
      if (statSync(`/proc/${entry}`).uid !== uid) continue
      const env = `\0${readFileSync(`/proc/${entry}/environ`, 'latin1')}\0`
      if (wanted.every((mark) => env.includes(mark))) found.push(pid)
    } catch {
      // Gone meanwhile, or not ours to read.
    }
  }
  return found
}

/** This process and the ones it descends from, which a sweep must never end. */
export function ownLineage(): Set<number> {
  const pids = new Set<number>()
  let pid = process.pid
  while (pid > 1 && !pids.has(pid)) {
    pids.add(pid)
    try {
      // `pid (name) state ppid ...`; the name may hold spaces and parentheses.
      const stat = readFileSync(`/proc/${pid}/stat`, 'latin1')
      pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
    } catch {
      break
    }
  }
  return pids
}

function signal(pids: number[], name: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, name)
    } catch {
      // Already gone.
    }
  }
}

/** Ask every process carrying `marks` to end, then kill the ones still there. */
export async function sweepProcesses(marks: Record<string, string>): Promise<void> {
  const except = ownLineage()
  let left = processesWith(marks, except)
  if (left.length === 0) return
  signal(left, 'SIGTERM')
  for (let waited = 0; waited < SWEEP_GRACE_MS; waited += POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    left = processesWith(marks, except)
    if (left.length === 0) return
  }
  signal(left, 'SIGKILL')
}
