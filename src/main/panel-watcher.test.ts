import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PanelChanged } from '../shared/panel'
import { BATCH_MS, type WatchHandle, type WatchPort } from './file-watcher'
import { PanelWatcher } from './panel-watcher'
import { watchPort } from './watch-port'

const PLAN = 'C:\\Users\\dev\\.claude\\plans\\plan.md'

interface FakeHandle extends WatchHandle {
  path: string
  recursive: boolean
  closed: boolean
  fire(relPath: string): void
}

/** A watch port that records its handles, and a clock the test moves by hand. */
function harness(present: () => boolean = () => true): {
  watcher: PanelWatcher
  handles: FakeHandle[]
  open: () => FakeHandle[]
  emitted: PanelChanged[]
  looks: string[]
  pass(ms: number): Promise<void>
} {
  const handles: FakeHandle[] = []
  const emitted: PanelChanged[] = []
  const looks: string[] = []
  const watch: WatchPort = (path, opts, listener) => {
    const handle: FakeHandle = {
      path,
      recursive: opts.recursive,
      closed: false,
      fire: listener,
      close: () => {
        handle.closed = true
      }
    }
    handles.push(handle)
    return handle
  }
  let now = 0
  let timers: { at: number; fn: () => void }[] = []
  return {
    watcher: new PanelWatcher({
      watch,
      schedule: {
        after: (ms, fn) => {
          const timer = { at: now + ms, fn }
          timers.push(timer)
          return () => {
            timers = timers.filter((t) => t !== timer)
          }
        }
      },
      exists: async (path) => {
        looks.push(path)
        return present()
      },
      emit: (event) => emitted.push(event)
    }),
    handles,
    open: () => handles.filter((h) => !h.closed),
    emitted,
    looks,
    pass: async (ms) => {
      now += ms
      const due = timers.filter((t) => t.at <= now)
      timers = timers.filter((t) => t.at > now)
      due.forEach((t) => t.fn())
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    }
  }
}

describe('PanelWatcher', () => {
  it('W1 watches the folder of the file, not recursively, and emits one change', async () => {
    const h = harness()
    h.watcher.select(PLAN)
    expect(h.handles).toHaveLength(1)
    expect(h.handles[0]).toMatchObject({
      path: 'C:\\Users\\dev\\.claude\\plans\\',
      recursive: false
    })
    h.handles[0].fire('plan.md')
    await h.pass(BATCH_MS)
    expect(h.emitted).toEqual([{ path: PLAN, exists: true }])
  })

  it('W1 keeps the separator of a file in a drive root', () => {
    const h = harness()
    h.watcher.select('C:\\README.md')
    expect(h.handles[0].path).toBe('C:\\')
  })

  it('W2 reads five writes 50 ms apart once, after the last', async () => {
    const h = harness()
    h.watcher.select(PLAN)
    for (let i = 0; i < 5; i++) {
      h.handles[0].fire('plan.md')
      await h.pass(50)
    }
    expect(h.emitted).toEqual([])
    await h.pass(BATCH_MS - 50)
    expect(h.emitted).toHaveLength(1)
    await h.pass(1000)
    expect(h.emitted).toHaveLength(1)
  })

  it('W2 reads two writes 300 ms apart twice', async () => {
    const h = harness()
    h.watcher.select(PLAN)
    h.handles[0].fire('plan.md')
    await h.pass(300)
    h.handles[0].fire('plan.md')
    await h.pass(300)
    expect(h.emitted).toHaveLength(2)
  })

  it('W3 ignores another file of the folder and matches the name in any case', async () => {
    const h = harness()
    h.watcher.select(PLAN)
    h.handles[0].fire('plan.md.tmp')
    h.handles[0].fire('other.md')
    await h.pass(BATCH_MS)
    expect(h.looks).toEqual([])
    h.handles[0].fire('PLAN.MD')
    await h.pass(BATCH_MS)
    // An event the platform did not name may be this file's.
    h.handles[0].fire('')
    await h.pass(BATCH_MS)
    expect(h.emitted).toHaveLength(2)
  })

  it('W9 looks at the file when its folder is the one that was renamed', async () => {
    const h = harness(() => false)
    h.watcher.select('C:\\r\\docs\\plan.md')
    h.handles[0].fire('docs')
    await h.pass(BATCH_MS)
    expect(h.emitted).toEqual([{ path: 'C:\\r\\docs\\plan.md', exists: false }])
  })

  it('W8 watches at most one file: the last request wins and null stops', async () => {
    const h = harness()
    h.watcher.select(PLAN)
    h.handles[0].fire('plan.md')
    h.watcher.select('C:\\r\\b.md')
    expect(h.open().map((o) => o.path)).toEqual(['C:\\r\\'])
    // The batch of the first file dies with its watch, and so does a late event.
    h.handles[0].fire('plan.md')
    await h.pass(BATCH_MS)
    expect(h.emitted).toEqual([])
    h.watcher.select(null)
    expect(h.open()).toEqual([])
  })

  it('W8 drops an answer that arrives after the watch moved on', async () => {
    let answer: (exists: boolean) => void = () => {}
    const emitted: PanelChanged[] = []
    let run: () => void = () => {}
    let fire: (relPath: string) => void = () => {}
    const watcher = new PanelWatcher({
      watch: (_path, _opts, listener) => {
        fire = listener
        return { close: () => {} }
      },
      schedule: {
        after: (_ms, fn) => {
          run = fn
          return () => {}
        }
      },
      exists: () => new Promise((resolve) => (answer = resolve)),
      emit: (event) => emitted.push(event)
    })
    watcher.select(PLAN)
    fire('plan.md')
    run()
    watcher.select(null)
    answer(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(emitted).toEqual([])
  })

  it('W9 says a deleted file does not exist, and that it does when it is back', async () => {
    let there = false
    const h = harness(() => there)
    h.watcher.select(PLAN)
    h.handles[0].fire('plan.md')
    await h.pass(BATCH_MS)
    there = true
    h.handles[0].fire('plan.md')
    await h.pass(BATCH_MS)
    expect(h.emitted).toEqual([
      { path: PLAN, exists: false },
      { path: PLAN, exists: true }
    ])
  })
})

describe('PanelWatcher over the real fs.watch', () => {
  let dir: string
  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'panel-watch-')))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

  it('W1 W9 W10 follows a write, a rename over the file, a delete and a return', async () => {
    const file = join(dir, 'plan.md')
    writeFileSync(file, 'one')
    mkdirSync(join(dir, 'sub'))
    const emitted: PanelChanged[] = []
    const watcher = new PanelWatcher({
      watch: watchPort,
      schedule: {
        after: (ms, fn) => {
          const timer = setTimeout(fn, ms)
          return () => clearTimeout(timer)
        }
      },
      exists: async (path) => statSync(path).isFile(),
      emit: (event) => emitted.push(event)
    })
    const next = async (act: () => void): Promise<PanelChanged | undefined> => {
      emitted.length = 0
      act()
      for (let i = 0; i < 40 && emitted.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return emitted[0]
    }
    watcher.select(file)
    try {
      expect(await next(() => writeFileSync(file, 'two'))).toEqual({ path: file, exists: true })
      expect(
        await next(() => {
          writeFileSync(join(dir, 'plan.md.tmp'), 'three')
          renameSync(join(dir, 'plan.md.tmp'), file)
        })
      ).toEqual({ path: file, exists: true })
      expect(await next(() => rmSync(file))).toEqual({ path: file, exists: false })
      expect(await next(() => writeFileSync(file, 'four'))).toEqual({ path: file, exists: true })
    } finally {
      watcher.select(null)
    }
  })
})
