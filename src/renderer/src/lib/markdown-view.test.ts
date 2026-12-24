import { describe, expect, it } from 'vitest'
import type { FileContent } from '../../../shared/files'
import {
  forgetClosed,
  languageForFence,
  sourceToggleLabel,
  toggleSource,
  viewerFor,
  type FenceLanguage
} from './markdown-view'

const text: FileContent = { kind: 'text', text: '# x', size: 3 }

/** The shape Monaco's own contributions declare (`monaco.languages.getLanguages()`). */
const LANGUAGES: FenceLanguage[] = [
  { id: 'typescript', aliases: ['TypeScript', 'ts', 'typescript'], extensions: ['.ts', '.tsx'] },
  { id: 'csharp', aliases: ['C#', 'csharp'], extensions: ['.cs', '.csx'] },
  { id: 'shell', aliases: ['Shell', 'sh'], extensions: ['.sh', '.bash'] },
  { id: 'markdown', aliases: ['Markdown', 'markdown'], extensions: ['.md'] }
]

describe('viewerFor (AC 1, AC 8)', () => {
  it('C2 picks the markdown viewer for .md and .markdown only', () => {
    expect(viewerFor('docs/plan.md', text)).toBe('markdown')
    expect(viewerFor('notes.markdown', text)).toBe('markdown')
    expect(viewerFor('README.MD', text)).toBe('markdown')
    expect(viewerFor('src/a.ts', text)).toBe('code')
    expect(viewerFor('a.txt', text)).toBe('code')
    expect(viewerFor('README', text)).toBe('code')
    expect(viewerFor('a.md.bak', text)).toBe('code')
  })

  it('C10 keeps the placeholders for a .md that is not text', () => {
    expect(viewerFor('a.md', { kind: 'binary', size: 10 })).toBe('placeholder')
    expect(viewerFor('a.md', { kind: 'too-large', size: 2_000_000 })).toBe('placeholder')
    expect(viewerFor('a.md', { kind: 'missing' })).toBe('placeholder')
    expect(viewerFor('a.md', { kind: 'error', message: 'EACCES' })).toBe('error')
  })
})

describe('languageForFence (AC 7)', () => {
  it("C9 resolves a fence language against Monaco's languages", () => {
    expect(languageForFence('ts', LANGUAGES)).toBe('typescript')
    expect(languageForFence('TypeScript', LANGUAGES)).toBe('typescript')
    expect(languageForFence('cs', LANGUAGES)).toBe('csharp')
    expect(languageForFence('bash', LANGUAGES)).toBe('shell')
    expect(languageForFence('foo', LANGUAGES)).toBeNull()
    expect(languageForFence('', LANGUAGES)).toBeNull()
  })
})

describe('source tabs (AC 2)', () => {
  it('C4 keeps a view choice per open tab and forgets it on close', () => {
    const a = 'file:docs/a.md'
    const b = 'file:docs/b.md'

    const one = toggleSource(new Set(), a)
    expect(one.has(a)).toBe(true)
    expect(one.has(b)).toBe(false)
    expect(sourceToggleLabel(one.has(a))).toBe('Show rendered')
    expect(sourceToggleLabel(one.has(b))).toBe('Show source')

    // Switching tabs closes nothing: the choice stays.
    expect(forgetClosed(one, [a, b])).toBe(one)
    // Pressed again: back to rendered.
    expect(toggleSource(one, a).has(a)).toBe(false)

    // Closing the tab drops it, so reopening starts rendered.
    const closed = forgetClosed(one, [b])
    expect(closed.has(a)).toBe(false)
    expect(forgetClosed(closed, [a, b]).has(a)).toBe(false)
  })
})
