import { describe, expect, it } from 'vitest'
import { SessionRingBuffer } from './session-ring-buffer'

const ESC = '\x1b'
const SCREEN = ['TOPO', ...Array(20).fill('meio'), 'RODAPE'].map((l) => l + '\r\n').join('')
const FRAME = `${ESC}[?2026h${ESC}[7AEnchanting${'\r\n'.repeat(7)}${ESC}[?2026l`

const count = (text: string, word: string): number => text.split(word).length - 1
const topAndBottom = (text: string): string =>
  `TOPO=${count(text, 'TOPO')} RODAPE=${count(text, 'RODAPE')}`

describe('SessionRingBuffer redraw handling', () => {
  it('case-1: redraw frames do not push the screen out of the buffer', () => {
    const buf = new SessionRingBuffer()
    buf.append(SCREEN)
    for (let i = 0; i < 2000; i++) buf.append(FRAME)
    expect(topAndBottom(buf.snapshot())).toBe('TOPO=1 RODAPE=1')
  })

  it('case-1a: several cursor-up counts are summed, and a bare ESC[A counts as 1', () => {
    const text = `${ESC}[1A`.repeat(3) + `${ESC}[A`.repeat(4) + 'Enchanting' + '\r\n'.repeat(7)
    const buf = new SessionRingBuffer()
    buf.append(SCREEN)
    for (let i = 0; i < 2000; i++) buf.append(text)
    expect(topAndBottom(buf.snapshot())).toBe('TOPO=1 RODAPE=1')
  })

  it('case-2: a redraw cut into 5-character pieces keeps the same screen', () => {
    const all = FRAME.repeat(2000)
    const buf = new SessionRingBuffer()
    buf.append(SCREEN)
    for (let i = 0; i < all.length; i += 5) buf.append(all.slice(i, i + 5))
    expect(topAndBottom(buf.snapshot())).toBe('TOPO=1 RODAPE=1')
  })

  it('case-3: only the newlines past the climbed rows create lines', () => {
    const buf = new SessionRingBuffer()
    for (let i = 1; i <= 6000; i++) buf.append(`${ESC}[2A\n\nline-${i}\n`)
    expect(count(buf.snapshot(), 'line-')).toBe(4999)
  })

  it('case-4: without redraws the last 5,000 lines are kept', () => {
    const buf = new SessionRingBuffer()
    for (let i = 1; i <= 6000; i++) buf.append(`line-${i}\n`)
    const parts = buf.snapshot().split('\n')
    expect(`${parts.length} ${parts[0]}`).toBe('5000 line-1002')
  })

  it('case-5: the 1 MB byte cap still holds with redraw frames', () => {
    const buf = new SessionRingBuffer()
    buf.append(SCREEN)
    for (let i = 0; i < 30000; i++) buf.append(FRAME)
    expect(Buffer.byteLength(buf.snapshot(), 'utf8')).toBeLessThanOrEqual(1_000_000)
  })

  it('case-6: tail() still counts every newline', () => {
    const buf = new SessionRingBuffer()
    buf.append(SCREEN)
    for (let i = 0; i < 2000; i++) buf.append(FRAME)
    expect(JSON.stringify(buf.tail(2))).toBe('"\\r\\n\\u001b[?2026l"')
  })

  it('a cut inside a cursor-up keeps the pending climb for the text after it', () => {
    const buf = new SessionRingBuffer({ maxLines: 3, maxBytes: 10 })
    buf.append('\x1b[2Ax\ny\nz\n')
    buf.append('w\n')
    expect(buf.snapshot()).toBe('y\nz\nw\n')
    buf.append('v\n')
    expect(buf.snapshot()).toBe('w\nv\n')
  })

  it('keeps the newline-line limit with redraws mixed in', () => {
    const buf = new SessionRingBuffer({ maxLines: 3 })
    buf.append('a\n')
    buf.append(`${ESC}[1Ab\n`)
    buf.append('c\n')
    buf.append('d\n')
    expect(buf.snapshot()).toBe(`${ESC}[1Ab\nc\nd\n`)
    buf.append('e\n')
    expect(buf.snapshot()).toBe('d\ne\n')
  })

  it('gives the same snapshot however the redraw text is split', () => {
    const text = Array.from({ length: 50 }, (_, i) => `${ESC}[2A\n\nline-${i}\n`).join('')
    const whole = new SessionRingBuffer({ maxLines: 10 })
    whole.append(text)
    const expected = whole.snapshot()
    for (let size = 1; size <= 7; size++) {
      const buf = new SessionRingBuffer({ maxLines: 10 })
      for (let i = 0; i < text.length; i += size) {
        buf.append(text.slice(i, i + size))
        buf.snapshot()
      }
      expect(buf.snapshot()).toBe(expected)
    }
  })

  it('ESC[0A moves one row, like ESC[A', () => {
    const buf = new SessionRingBuffer({ maxLines: 3 })
    buf.append(`${ESC}[0A\n`)
    buf.append('a\n')
    buf.append('b\n')
    expect(buf.snapshot()).toBe(`${ESC}[0A\na\nb\n`)
  })

  it('appends 10,000 lines into a full buffer in under 250 ms', () => {
    const buf = new SessionRingBuffer()
    for (let i = 0; i < 5000; i++) buf.append(`line-${i}\n`)
    const start = performance.now()
    for (let i = 0; i < 10_000; i++) buf.append(`line-${i}\n`)
    expect(performance.now() - start).toBeLessThan(250)
  })
})
