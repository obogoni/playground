import { describe, expect, it, vi } from 'vitest'
import { terminalFontReady } from './terminal-font'

describe('terminalFontReady', () => {
  it('waits for both weights of the web font', async () => {
    const arrive: (() => void)[] = []
    const load = vi.fn(() => new Promise<FontFace[]>((resolve) => arrive.push(() => resolve([]))))
    let ready = false
    const done = terminalFontReady({ load }).then(() => (ready = true))
    arrive[0]()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(ready).toBe(false)
    arrive[1]()
    await done
    expect(load.mock.calls).toEqual([
      ["400 13px 'JetBrains Mono'", 'W'],
      ["700 13px 'JetBrains Mono'", 'W']
    ])
  })

  it('goes on without a font that fails or never comes', async () => {
    await terminalFontReady({ load: () => Promise.reject(new Error('no')) })
    await terminalFontReady({ load: () => new Promise(() => {}) }, 5)
  })
})
