import { describe, expect, it } from 'vitest'
import { renderDocument, renderMarkdown } from './markdown'

/** The real tags of a rendering: escaped text holds `&lt;`, never a raw `<`. */
function tags(html: string): string[] {
  return html.match(/<[^>]*>/g) ?? []
}

/** The value of one attribute on the first tag that has it, or null. */
function attr(html: string, name: string): string | null {
  for (const tag of tags(html)) {
    const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)
    if (match) return match[1]
  }
  return null
}

describe('renderMarkdown (FPRA-10, 21, 22, 24)', () => {
  it('renders a comment as markdown, a generic type in inline code included', () => {
    // Every comment is markdown (T1, S5), and Azure DevOps keeps `<…>` as typed (S4).
    const html = renderMarkdown('**Bold** and `List<string>`')

    expect(html).toBe('<p><strong>Bold</strong> and <code>List&lt;string&gt;</code></p>\n')
  })

  it('renders a script tag as escaped text', () => {
    const html = renderMarkdown('<script>alert(1)</script>')

    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(tags(html).some((tag) => /^<\/?script/i.test(tag))).toBe(false)
  })

  it('renders an image tag with an event handler as escaped text', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)>')

    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(tags(html).some((tag) => /^<img/i.test(tag))).toBe(false)
  })

  it('renders a javascript: link with neither href nor data-href', () => {
    for (const source of ['[x](javascript:alert(1))', '[x](JaVaScRiPt:alert(1))']) {
      const html = renderMarkdown(source)

      expect(attr(html, 'href')).toBeNull()
      expect(attr(html, 'data-href')).toBeNull()
    }
  })

  it('renders an https link with its address in data-href and no href', () => {
    const html = renderMarkdown('[x](https://example.com)')

    expect(html).toBe('<p><a data-href="https://example.com">x</a></p>\n')
  })

  it('renders an image as a link to its source, never an img', () => {
    const html = renderMarkdown('![alt](https://example.com/a.png)')

    expect(tags(html).some((tag) => /^<img/i.test(tag))).toBe(false)
    expect(html).toBe('<p><a data-href="https://example.com/a.png">alt</a></p>\n')
  })

  it('renders an HTML comment and a details block as escaped text', () => {
    const comment = renderMarkdown('<!-- hidden -->')
    const details = renderMarkdown('<details><summary>More</summary>Body</details>')

    expect(comment).toContain('&lt;!-- hidden --&gt;')
    expect(details).toContain('&lt;details&gt;&lt;summary&gt;More&lt;/summary&gt;')
    expect(
      tags(comment)
        .concat(tags(details))
        .some((tag) => /^<(!--|\/?details|\/?summary)/i.test(tag))
    ).toBe(false)
  })

  it('renders a data: link with neither href nor data-href', () => {
    const html = renderMarkdown('[x](data:text/html,<script>alert(1)</script>)')

    expect(attr(html, 'href')).toBeNull()
    expect(attr(html, 'data-href')).toBeNull()
  })

  it('never emits an event attribute or an href, and gives data-href to https only', () => {
    const sources = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '<a href="https://example.com" onclick="alert(1)">x</a>',
      '[x](javascript:alert(1))',
      '[x](data:text/html,x)',
      '[x](http://example.com)',
      '[x](file:///C:/x)',
      '[x](/relative/path)',
      '[x](https://example.com "title")',
      '[ref][1]\n\n[1]: https://example.com',
      '<https://example.com/auto>',
      '![alt](javascript:alert(1))',
      '![alt](http://example.com/a.png)',
      '<!-- hidden -->',
      '<details><summary>More</summary>Body</details>'
    ]
    for (const source of sources) {
      const html = renderMarkdown(source)
      for (const tag of tags(html)) {
        expect(tag).not.toMatch(/\son[a-z]+\s*=/i)
        expect(tag).not.toMatch(/\shref\s*=/i)
        const target = /\sdata-href="([^"]*)"/.exec(tag)?.[1]
        if (target !== undefined) expect(target.startsWith('https://')).toBe(true)
      }
    }
    expect(attr(renderMarkdown('[x](http://example.com)'), 'data-href')).toBeNull()
    expect(attr(renderMarkdown('[x](/relative/path)'), 'data-href')).toBeNull()
  })
})

describe('renderDocument (markdown-view S1–S3)', () => {
  it('C1 draws headings with an anchor, a table and inline code', () => {
    const { html } = renderDocument(
      '# Review\n\n## Problem\n\n| A | B |\n| --- | --- |\n| 1 | `x` |\n\nUse `npm test`.'
    )

    expect(html).toContain('<h1 data-anchor="review">Review</h1>')
    expect(html).toContain('<h2 data-anchor="problem">Problem</h2>')
    expect(html).toMatch(
      /<table>[\s\S]*<th>A<\/th>[\s\S]*<td><code>x<\/code><\/td>[\s\S]*<\/table>/
    )
    expect(html).toContain('<code>npm test</code>')
  })

  it('C5 emits nothing editable', () => {
    const { html } = renderDocument(
      '# T\n\n- [ ] a\n- [x] b\n\n<input value=x>\n\n<textarea>x</textarea>\n\n<button>x</button>\n\n```ts\nlet a\n```'
    )

    for (const tag of tags(html)) {
      expect(tag).not.toMatch(/^<(input|textarea|button|select)\b/i)
      expect(tag).not.toMatch(/contenteditable/i)
    }
  })

  it('C6 shows raw HTML as escaped text', () => {
    const { html } = renderDocument(
      '<details><summary>x</summary></details>\n\n<script>alert(1)</script>'
    )

    expect(html).toContain('&lt;details&gt;&lt;summary&gt;x&lt;/summary&gt;&lt;/details&gt;')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(tags(html).some((tag) => /^<\/?(details|summary|script)/i.test(tag))).toBe(false)
  })

  it('C7 renders line-1 front matter as a Front matter block', () => {
    const { html } = renderDocument('---\nverified_sha: ae2c70e\n---\n# Review')

    expect(html).toMatch(
      /^<details class="md-front-matter" open><summary>Front matter<\/summary><pre><code>verified_sha: ae2c70e<\/code><\/pre><\/details>\n<h1 data-anchor="review">Review<\/h1>/
    )
    expect(html).not.toContain('<hr>')

    const later = renderDocument('# Title\n\n---\n\nverified_sha: x\n\n---\n').html
    expect(later).not.toContain('Front matter')
    expect(later).toContain('<hr>')
  })

  it('C40 reads a document that starts with a byte order mark', () => {
    expect(renderDocument('\uFEFF# Title\n').html).toBe('<h1 data-anchor="title">Title</h1>\n')
    expect(renderDocument('\uFEFF---\na: 1\n---\n# T\n')).toEqual(
      renderDocument('---\na: 1\n---\n# T\n')
    )
  })

  it('C41 closes an empty front matter at the next line', () => {
    const { html } = renderDocument('---\n---\n# Title\n\nbody\n\n---\n\nafter\n')

    expect(html).toBe(
      '<details class="md-front-matter" open><summary>Front matter</summary><pre><code></code></pre></details>\n' +
        '<h1 data-anchor="title">Title</h1>\n<p>body</p>\n<hr>\n<p>after</p>\n'
    )
    // One blank line between the fences is content, not a closing fence.
    expect(renderDocument('---\n\n---\n# T\n').html).toContain('<h1 data-anchor="t">T</h1>')
  })

  it('W4 lists one block per top-level element of the page', () => {
    const { html, blocks, diagrams } = renderDocument(
      '---\na: 1\n---\n# T\n\ntext\nmore\n\n- a\n  - b\n\n  c\n- d\n\n| a |\n| - |\n| 1 |\n\n> q\n>\n> ```mermaid\n> pie\n> ```\n\n---\n\n    code\n\n```ts\nx\n```\n\n[r]: x.md\n\n1. [l][r]\n'
    )
    expect(blocks.map((b) => /^<([a-z0-9]+)/.exec(b)?.[1])).toEqual(
      'details h1 p ul table blockquote hr pre pre ol'.split(' ')
    )
    expect(diagrams).toEqual(['pie\n'])
    expect(blocks[5]).toContain('data-diagram="pie\n"')
    // Nothing is lost or added between the blocks but the anchors, which are numbered.
    expect(blocks.join('').replace('data-diagram="pie\n"', 'data-diagram="0"')).toBe(
      html.replace(' data-anchor="t"', '')
    )
  })

  it('C8 draws task items as read-only boxes', () => {
    const { html } = renderDocument('- [ ] open\n- [x] done\n- [X] also done\n- plain')

    expect(html).toContain(
      '<li class="md-task-item"><span class="md-task" role="checkbox" aria-checked="false" aria-disabled="true"></span>open</li>'
    )
    expect(html).toContain(
      '<li class="md-task-item"><span class="md-task" role="checkbox" aria-checked="true" aria-disabled="true"></span>done</li>'
    )
    expect(html).toContain('aria-checked="true" aria-disabled="true"></span>also done</li>')
    expect(html).toContain('<li>plain</li>')
    expect(tags(html).some((tag) => /^<input/i.test(tag))).toBe(false)
  })

  it('C9 marks fenced code with its info language', () => {
    const { html } = renderDocument(
      '```ts\nconst a = 1 < 2\n```\n\n```foo\nx\n```\n\n```\nplain\n```'
    )

    expect(html).toContain(
      '<pre class="md-code" data-lang="ts"><code>const a = 1 &lt; 2\n</code></pre>'
    )
    expect(html).toContain('<pre class="md-code" data-lang="foo"><code>x\n</code></pre>')
    expect(html).toContain('<pre class="md-code"><code>plain\n</code></pre>')
  })

  it('C11 leaves each mermaid fence as a placeholder carrying its source', () => {
    const { html, diagrams } = renderDocument(
      '```mermaid\nflowchart LR\n  A --> B\n```\n\ntext\n\n```Mermaid\nsequenceDiagram\n  A->>B: hi\n```'
    )

    expect(diagrams).toEqual(['flowchart LR\n  A --> B\n', 'sequenceDiagram\n  A->>B: hi\n'])
    expect(html).toContain('<div class="md-diagram" data-diagram="0"></div>')
    expect(html).toContain('<div class="md-diagram" data-diagram="1"></div>')
    expect(html).not.toContain('flowchart')
  })

  it('C19 gives repeated headings numbered anchors', () => {
    const { html } = renderDocument(
      '## Problema Atual\n\n## Situação\n\n## Notes\n\n## Notes\n\n## Notes'
    )

    expect(html).toContain('<h2 data-anchor="problema-atual">Problema Atual</h2>')
    expect(html).toContain('<h2 data-anchor="situacao">Situação</h2>')
    expect(html).toContain('<h2 data-anchor="notes">Notes</h2>')
    expect(html).toContain('<h2 data-anchor="notes-1">Notes</h2>')
    expect(html).toContain('<h2 data-anchor="notes-2">Notes</h2>')
  })

  it('C20 keeps a relative link target for the view to resolve', () => {
    const { html } = renderDocument('[spec](../spec.md) [p](#problem) [w](https://example.com/a)')

    expect(html).toContain('<a data-target="../spec.md">spec</a>')
    expect(html).toContain('<a data-target="#problem">p</a>')
    expect(html).toContain('<a data-target="https://example.com/a">w</a>')
    expect(attr(html, 'href')).toBeNull()
  })

  it('C24 gives other schemes no target', () => {
    for (const source of [
      '[x](http://example.com)',
      '[x](javascript:alert(1))',
      '[x](file:///C:/x.md)',
      '[x](mailto:a@b.c)',
      '[x](C:/Users/x.md)',
      '[x](//host/x.md)'
    ]) {
      const { html } = renderDocument(source)
      expect(attr(html, 'data-target')).toBeNull()
      expect(attr(html, 'href')).toBeNull()
    }
  })

  it('C25 renders an image as a link, never an img', () => {
    const remote = renderDocument('![shot](https://example.com/a.png)').html
    const local = renderDocument('![diagram](img/a.png)').html
    const inert = renderDocument('![x](http://example.com/a.png)').html

    expect(remote).toBe('<p><a data-target="https://example.com/a.png">shot</a></p>\n')
    expect(local).toBe('<p><a data-target="img/a.png">diagram</a></p>\n')
    expect(inert).toBe('<p><a>x</a></p>\n')
    for (const html of [remote, local, inert]) {
      expect(tags(html).some((tag) => /^<img/i.test(tag))).toBe(false)
    }
  })
})

describe('heading anchors stay unique (AC 16)', () => {
  it('C35 never gives two headings one anchor', () => {
    const { html } = renderDocument('## Notes\n\n## Notes 1\n\n## Notes\n\n## Notes-2\n')
    const anchors = [...html.matchAll(/data-anchor="([^"]*)"/g)].map((m) => m[1])

    expect(anchors.slice(0, 3)).toEqual(['notes', 'notes-1', 'notes-2'])
    expect(new Set(anchors).size).toBe(anchors.length)
  })
})
