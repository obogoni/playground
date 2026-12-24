import { describe, expect, it } from 'vitest'
import { renderDocument } from './markdown'
import { alignBlocks, landingBlock, ReadingMemory } from './reading-point'

const blocksOf = (source: string): string[] => renderDocument(source).blocks

describe('landingBlock (AC 4)', () => {
  const before = '# Plan\n\nIntro\n\n## Findings\n\nFirst\n\nSecond\n'

  it('W4 keeps the block at the top when a paragraph is added above it', () => {
    const next = blocksOf('# Plan\n\nIntro\n\nNew\n\n## Findings\n\nFirst\n\nSecond\n')
    const top = blocksOf(before).findIndex((b) => b.includes('Findings'))
    expect(top).toBe(2)
    expect(landingBlock(blocksOf(before), next, top)).toBe(3)
  })

  it('W4 answers null for a block the new version removed', () => {
    const next = blocksOf('# Plan\n\nIntro\n\n## Findings\n\nSecond\n')
    expect(landingBlock(blocksOf(before), next, 3)).toBeNull()
  })

  it('W4 follows a block that moved, and picks the right one of equal blocks', () => {
    expect(landingBlock(['a', 'b', 'c'], ['c', 'x', 'a'], 0)).toBe(2)
    // Three equal rules: the one after `b` is still the one after `b`.
    expect(landingBlock(['-', 'a', '-', 'b', '-'], ['new', '-', 'a', '-', 'b', '-'], 4)).toBe(5)
    expect(landingBlock(['-', 'a', '-', 'b', '-'], ['new', '-', 'a', '-', 'b', '-'], 2)).toBe(3)
  })

  it('W4 stays in its section when every section repeats the same headings', () => {
    const story = (name: string): string =>
      `## Story ${name}\n\n### Acceptance Criteria\n\n${name} rule\n\n---\n`
    const old = blocksOf(['A', 'B', 'C'].map(story).join('\n'))
    const next = blocksOf(['New', 'A', 'B', 'C'].map(story).join('\n'))
    // Every block of A, B and C is four further down, their numbered anchors aside.
    expect(old.map((_, i) => landingBlock(old, next, i))).toEqual(old.map((_, i) => i + 4))
    // One story rewritten above and another below: the one read is still found.
    const both = blocksOf(['X', 'Y', 'B', 'Z'].map(story).join('\n'))
    expect([4, 5, 6, 7].map((i) => landingBlock(old, both, i))).toEqual([8, 9, 10, 11])
  })

  it('W4 does not guess for a repeated block whose section is gone', () => {
    expect(landingBlock(['a', '-', 'b', '-', 'c'], ['a', '-', 'c'], 3)).not.toBe(0)
    expect(landingBlock(['x', '-', 'y', '-'], ['-', 'x'], 3)).toBeNull()
  })

  it('W4 finds a diagram, a table and a code block by what they say', () => {
    const doc = '```mermaid\npie\n```\n\n| a |\n| - |\n| 1 |\n\n```ts\nlet a\n```\n'
    // A diagram added above renumbers the others; they are still the same blocks.
    const next = blocksOf(`\`\`\`mermaid\nflowchart LR\n\`\`\`\n\n${doc}`)
    expect(blocksOf(doc).map((_, i) => landingBlock(blocksOf(doc), next, i))).toEqual([1, 2, 3])
  })
})

describe('alignBlocks', () => {
  it('W4 keeps every block a rewrite left alone, in order', () => {
    expect(alignBlocks(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd'])).toEqual([0, -1, 2, 3])
    expect(alignBlocks(['a', 'b'], ['a', 'b'])).toEqual([0, 1])
    expect(alignBlocks([], ['a'])).toEqual([-1])
    expect(alignBlocks(['a'], [])).toEqual([])
    expect(alignBlocks(['a', 'a'], ['a'])).toEqual([0])
    const kept = alignBlocks(['p', 'q', 'r', 's'], ['z', 'r', 'q', 'y']).filter((i) => i !== -1)
    expect(kept).toEqual([...kept].sort((a, b) => a - b))
  })
})

describe('ReadingMemory (AC 13)', () => {
  it('W13 follows a click once, and later mounts return to the reading point', () => {
    const memory = new ReadingMemory()
    expect(memory.previewPoint()).toBeNull()
    expect(memory.pending(4)).toBe(true)
    memory.spend(4)
    expect(memory.pending(4)).toBe(false)
    expect(memory.pending(5)).toBe(true)
    memory.savePreview({ blocks: ['a'], index: 0, offset: -3, scrollTop: 40 })
    memory.saveCode({ scrollTop: 2000, scrollLeft: 0 })
    expect(memory.previewPoint()).toMatchObject({ index: 0, scrollTop: 40 })
    expect(memory.codePoint()).toEqual({ scrollTop: 2000, scrollLeft: 0 })
  })
})
