import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PanelChanged } from '../shared/panel'
import { BATCH_MS } from './file-watcher'
import { fileVersion, PanelWatcher, POLL_MS } from './panel-watcher'

const PLAN = 'C:\\Users\\dev\\.claude\\plans\\plan.md'

/** A disk that holds one version a path, and a clock the test moves by hand. */
function harness(disk: Record<string, string | null> = { [PLAN]: 'v0' }): {
  watcher: PanelWatcher
  disk: Record<string, string | null>
  emitted: PanelChanged[]
  looks: string[]
  waiting: () => number
  pass(ms: number): Promise<void>
} {
  const emitted: PanelChanged[] = []
  const looks: string[] = []
  let now = 0
  let timers: { at: number; fn: () => void }[] = []
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  }
  return {
    watcher: new PanelWatcher({
      schedule: {
        after: (ms, fn) => {
          const timer = { at: now + ms, fn }
          timers.push(timer)
          return () => {
            timers = timers.filter((t) => t !== timer)
          }
        }
      },
      look: async (path) => {
        looks.push(path)
        return disk[path] ?? null
      },
      emit: (event) => emitted.push(event)
    }),
    disk,
    emitted,
    looks,
    waiting: () => timers.length,
    pass: async (ms) => {
      const end = now + ms
      for (;;) {
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        now = due.at
        timers = timers.filter((t) => t !== due)
        due.fn()
        await settle()
      }
      now = end
      await settle()
    }
  }
}

describe('PanelWatcher', () => {
  it('W1 tells of a new version once, within a second', async () => {
    const h = harness()
    await h.watcher.select(PLAN)
    await h.pass(5000)
    expect(h.emitted).toEqual([])
    h.disk[PLAN] = 'v1'
    await h.pass(POLL_MS + BATCH_MS)
    expect(POLL_MS + BATCH_MS).toBeLessThan(1000)
    expect(h.emitted).toEqual([{ path: PLAN, exists: true }])
    await h.pass(5000)
    expect(h.emitted).toHaveLength(1)
  })

  it('W1 has looked at the file when the selection answers', async () => {
    const h = harness()
    await h.watcher.select(PLAN)
    expect(h.looks).toEqual([PLAN])
    // Written before the first timed look: noticed all the same.
    h.disk[PLAN] = 'v1'
    await h.pass(1000)
    expect(h.emitted).toHaveLength(1)
  })

  it('W2 reads five writes 50 ms apart once, after the last, wherever a look falls', async () => {
    for (let lead = 0; lead < POLL_MS; lead += 25) {
      const h = harness()
      await h.watcher.select(PLAN)
      await h.pass(lead)
      for (let i = 1; i <= 5; i++) {
        h.disk[PLAN] = `v${i}`
        expect(h.emitted).toEqual([])
        await h.pass(i < 5 ? 50 : 1000)
      }
      expect(h.emitted).toHaveLength(1)
    }
  })

  it('W2 reads two writes a second apart twice', async () => {
    const h = harness()
    await h.watcher.select(PLAN)
    h.disk[PLAN] = 'v1'
    await h.pass(1000)
    h.disk[PLAN] = 'v2'
    await h.pass(1000)
    expect(h.emitted).toHaveLength(2)
  })

  it('W3 looks at no other file', async () => {
    const h = harness()
    await h.watcher.select(PLAN)
    h.disk[`${PLAN}.tmp`] = 'v1'
    await h.pass(5000)
    expect(new Set(h.looks)).toEqual(new Set([PLAN]))
    expect(h.emitted).toEqual([])
  })

  it('W8 follows at most one file: the last request wins and null stops', async () => {
    const h = harness({ [PLAN]: 'v0', 'C:\\r\\b.md': 'b0' })
    await h.watcher.select(PLAN)
    h.disk[PLAN] = 'v1'
    await h.watcher.select('C:\\r\\b.md')
    expect(h.waiting()).toBe(1)
    await h.pass(5000)
    expect(h.emitted).toEqual([])
    await h.watcher.select(null)
    expect(h.waiting()).toBe(0)
    // Two at once, as fast tab clicks do: the first never starts.
    void h.watcher.select(PLAN)
    await h.watcher.select('C:\\r\\b.md')
    await h.pass(0)
    expect(h.waiting()).toBe(1)
    h.looks.length = 0
    await h.pass(1000)
    expect(new Set(h.looks)).toEqual(new Set(['C:\\r\\b.md']))
  })

  it('W8 drops an answer that arrives after it moved on', async () => {
    const answers: ((version: string | null) => void)[] = []
    const emitted: PanelChanged[] = []
    let run: () => void = () => {}
    const watcher = new PanelWatcher({
      schedule: {
        after: (_ms, fn) => {
          run = fn
          return () => {}
        }
      },
      look: () => new Promise((resolve) => answers.push(resolve)),
      emit: (event) => emitted.push(event)
    })
    const selected = watcher.select(PLAN)
    answers[0]('v0')
    await selected
    run()
    answers[1]('v1')
    await Promise.resolve()
    await Promise.resolve()
    run()
    await watcher.select(null)
    answers[2]?.('v1')
    await Promise.resolve()
    await Promise.resolve()
    expect(emitted).toEqual([])
  })

  it('W9 says a deleted file does not exist, and that it does when it is back', async () => {
    const h = harness()
    await h.watcher.select(PLAN)
    h.disk[PLAN] = null
    await h.pass(1000)
    h.disk[PLAN] = 'v0'
    await h.pass(1000)
    expect(h.emitted).toEqual([
      { path: PLAN, exists: false },
      { path: PLAN, exists: true }
    ])
  })

  it('W9 takes a file away for a moment for a rewrite, not for a deletion', async () => {
    const h = harness()
    await h.watcher.select(PLAN)
    h.disk[PLAN] = null
    await h.pass(POLL_MS)
    h.disk[PLAN] = 'v1'
    await h.pass(1000)
    expect(h.emitted).toEqual([{ path: PLAN, exists: true }])
  })
})

describe('PanelWatcher over the real disk', () => {
  let dir: string
  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'panel-watch-')))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

  it('W1 W9 W10 follows a write, a rename over the file, a renamed folder and its return', async () => {
    const folder = join(dir, 'docs', 'deep')
    mkdirSync(folder, { recursive: true })
    const file = join(folder, 'plan.md')
    writeFileSync(file, 'one')
    const emitted: PanelChanged[] = []
    const watcher = new PanelWatcher({
      schedule: {
        after: (ms, fn) => {
          const timer = setTimeout(fn, ms / 10)
          return () => clearTimeout(timer)
        }
      },
      look: fileVersion,
      emit: (event) => emitted.push(event)
    })
    const next = async (act: () => void): Promise<PanelChanged | undefined> => {
      emitted.length = 0
      // Two writes in one tick of the file clock, 1 ms or so on Windows, get the same time.
      await new Promise((resolve) => setTimeout(resolve, 20))
      act()
      for (let i = 0; i < 80 && emitted.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return emitted[0]
    }
    await watcher.select(file)
    try {
      expect(await next(() => writeFileSync(file, 'two'))).toEqual({ path: file, exists: true })
      expect(
        await next(() => {
          writeFileSync(join(folder, 'plan.md.tmp'), 'six')
          renameSync(join(folder, 'plan.md.tmp'), file)
        })
      ).toEqual({ path: file, exists: true })
      // The folder above is free to go while the file is followed (AD-075).
      expect(await next(() => renameSync(join(dir, 'docs'), join(dir, 'old')))).toEqual({
        path: file,
        exists: false
      })
      expect(await next(() => renameSync(join(dir, 'old'), join(dir, 'docs')))).toEqual({
        path: file,
        exists: true
      })
      expect(await next(() => rmSync(file))).toEqual({ path: file, exists: false })
    } finally {
      await watcher.select(null)
    }
  })

  it('W1 tells apart a file replaced by one of the same size and time', async () => {
    const [a, b] = [join(dir, 'a.md'), join(dir, 'b.md')]
    const time = new Date(2026, 0, 1)
    for (const path of [a, b]) {
      writeFileSync(path, 'same')
      utimesSync(path, time, time)
    }
    const before = await fileVersion(a)
    renameSync(b, a)
    expect(await fileVersion(a)).not.toBe(before)
    expect(await fileVersion(dir)).toBeNull()
  })
})
