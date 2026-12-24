import { describe, expect, it } from 'vitest'
import {
  classifyLink,
  headingSlug,
  linkAction,
  normalizeAnchor,
  uniqueSlug
} from './markdown-links'

describe('headingSlug (AC 16)', () => {
  it('C19 slugs headings as GitHub does, accents stripped', () => {
    expect(headingSlug('Problem')).toBe('problem')
    expect(headingSlug('Problema Atual')).toBe('problema-atual')
    expect(headingSlug('Situação do código')).toBe('situacao-do-codigo')
    expect(headingSlug('What (and why?) — v2.0!')).toBe('what-and-why--v20')
    expect(headingSlug('snake_case and-dash')).toBe('snake_case-and-dash')

    const seen = new Map<string, number>()
    expect(['Notes', 'Notes', 'Notes', 'Other'].map((t) => uniqueSlug(t, seen))).toEqual([
      'notes',
      'notes-1',
      'notes-2',
      'other'
    ])
  })

  it('normalizes an anchor to the form headings carry', () => {
    expect(normalizeAnchor('Problema-Atual')).toBe('problema-atual')
    expect(normalizeAnchor('situa%C3%A7%C3%A3o')).toBe('situacao')
    expect(normalizeAnchor('situação')).toBe('situacao')
    expect(normalizeAnchor('100%')).toBe('100%')
  })
})

describe('classifyLink and linkAction (AC 16–21)', () => {
  it('C19 classifies a same-file anchor', () => {
    expect(classifyLink('#problem', 'docs/a.md')).toEqual({ kind: 'anchor', anchor: 'problem' })
    expect(linkAction(classifyLink('#problem', 'docs/a.md'))).toEqual({
      do: 'scroll',
      anchor: 'problem'
    })
    // No heading carries it: the view finds nothing to scroll to and stays put.
    expect(classifyLink('#nao-existe', 'docs/a.md')).toEqual({
      kind: 'anchor',
      anchor: 'nao-existe'
    })
    expect(headingSlug('Problem')).not.toBe('nao-existe')
  })

  it('C20 opens a file inside the worktree in a Files tab', () => {
    const up = classifyLink('../spec.md', 'docs/a.md')
    const code = classifyLink('src/foo.ts', 'docs/a.md')
    const anchored = classifyLink('spec.md#problem', 'docs/a.md')

    expect(up).toEqual({ kind: 'file', path: 'spec.md', anchor: null, inside: true })
    expect(code).toEqual({ kind: 'file', path: 'docs/src/foo.ts', anchor: null, inside: true })
    expect(anchored).toEqual({
      kind: 'file',
      path: 'docs/spec.md',
      anchor: 'problem',
      inside: true
    })

    expect(linkAction(up, 'file')).toEqual({ do: 'open-tab', path: 'spec.md', anchor: null })
    expect(linkAction(code, 'file')).toEqual({
      do: 'open-tab',
      path: 'docs/src/foo.ts',
      anchor: null
    })
    expect(linkAction(anchored, 'file')).toEqual({
      do: 'open-tab',
      path: 'docs/spec.md',
      anchor: 'problem'
    })
  })

  it('reads a leading slash from the worktree root and decodes the path', () => {
    expect(classifyLink('/README.md', 'docs/deep/a.md')).toEqual({
      kind: 'file',
      path: 'README.md',
      anchor: null,
      inside: true
    })
    expect(classifyLink('my%20notes.md', 'a.md')).toEqual({
      kind: 'file',
      path: 'my notes.md',
      anchor: null,
      inside: true
    })
    expect(classifyLink('./x/../y.md', 'a.md')).toEqual({
      kind: 'file',
      path: 'y.md',
      anchor: null,
      inside: true
    })
  })

  it('C21 sends a file outside the worktree to the OS', () => {
    const outside = classifyLink('../../x.md', 'docs/a.md')

    expect(outside).toEqual({ kind: 'file', path: '../x.md', anchor: null, inside: false })
    expect(linkAction(outside, 'file')).toEqual({ do: 'open-path', pathText: '../x.md' })
    // A folder inside the worktree has no tab to open: it goes to Explorer too.
    expect(linkAction(classifyLink('src', 'a.md'), 'dir')).toEqual({
      do: 'open-path',
      pathText: 'src'
    })
  })

  it('C22 toasts a missing target and opens nothing', () => {
    expect(linkAction(classifyLink('../gone.md', 'docs/a.md'), 'missing')).toEqual({
      do: 'toast',
      message: 'Link target not found: gone.md'
    })
    expect(linkAction(classifyLink('../../gone.md', 'docs/a.md'), 'missing')).toEqual({
      do: 'toast',
      message: 'Link target not found: ../gone.md'
    })
  })

  it('C23 sends an https link to the browser', () => {
    const target = classifyLink('https://example.com/a?b=1#c', 'a.md')

    expect(target).toEqual({ kind: 'https', url: 'https://example.com/a?b=1#c' })
    expect(linkAction(target)).toEqual({ do: 'open-url', url: 'https://example.com/a?b=1#c' })
  })

  it('C24 does nothing for any other scheme', () => {
    for (const raw of [
      'http://example.com',
      'javascript:alert(1)',
      'file:///C:/x.md',
      'mailto:a@b.c',
      'C:/Users/x.md',
      '//host/share/x.md',
      ''
    ]) {
      const target = classifyLink(raw, 'docs/a.md')
      expect(target).toEqual({ kind: 'none' })
      expect(linkAction(target)).toEqual({ do: 'nothing' })
    }
  })
})
