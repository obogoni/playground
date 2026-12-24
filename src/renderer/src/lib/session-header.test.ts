import { describe, expect, it } from 'vitest'
import { headerIsCompact, PILL_MIN_WIDTH, TITLE_MIN_WIDTH } from './session-header'

describe('headerIsCompact (AC 14, 15)', () => {
  const fixed = 170
  const labelled = 290
  const exact = fixed + PILL_MIN_WIDTH + TITLE_MIN_WIDTH + labelled

  it('W15 drops the labels only when they do not fit with the title cut short', () => {
    expect(headerIsCompact({ room: exact, fixed, labelled })).toBe(false)
    expect(headerIsCompact({ room: exact - 1, fixed, labelled })).toBe(true)
    // A wide header keeps them, and so does a narrow one with short buttons.
    expect(headerIsCompact({ room: 1200, fixed, labelled })).toBe(false)
    expect(headerIsCompact({ room: 384, fixed, labelled: 80 })).toBe(false)
  })
})
