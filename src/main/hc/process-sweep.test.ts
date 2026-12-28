import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { ownLineage, processesWith, sweepProcesses } from './process-sweep'

const children: ChildProcess[] = []
function start(script: string, env: Record<string, string>): Promise<ChildProcess> {
  const child = spawn('/bin/sh', ['-c', `${script}; echo ready; while :; do sleep 0.05; done`], {
    env: { PATH: process.env.PATH, ...env },
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore']
  })
  children.push(child)
  return new Promise((resolve) => child.stdout!.once('data', () => resolve(child)))
}
const ended = (child: ChildProcess): Promise<NodeJS.Signals | null> =>
  new Promise((resolve) => child.once('exit', (_, signal) => resolve(signal)))

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
})

// Reads /proc, which only Linux has; elsewhere hc's own job object does this work.
describe.skipIf(process.platform !== 'linux')('sweepProcesses (HCS-17, HCS-19)', () => {
  it('ends only what carries every mark', async () => {
    const HC_SESSION = randomUUID()
    const mine = await start(':', { HC_SESSION, HC_TERMINAL_ID: 'a' })
    const other = await start(':', { HC_SESSION, HC_TERMINAL_ID: 'ab' })
    const gone = ended(mine)
    await sweepProcesses({ HC_SESSION, HC_TERMINAL_ID: 'a' })
    expect(await gone).toBe('SIGTERM')
    expect(processesWith({ HC_SESSION }, new Set())).toContain(other.pid)
  })

  it('kills one that ignores being asked', async () => {
    const HC_SESSION = randomUUID()
    const stubborn = await start('trap "" TERM', { HC_SESSION })
    const gone = ended(stubborn)
    await sweepProcesses({ HC_SESSION })
    expect(await gone).toBe('SIGKILL')
  })

  it('never counts this process or what it descends from', () => {
    const lineage = ownLineage()
    expect(lineage).toContain(process.pid)
    expect(lineage).toContain(process.ppid)
  })
})
