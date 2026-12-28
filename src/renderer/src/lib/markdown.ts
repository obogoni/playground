import MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import { isActionableTarget, uniqueSlug } from './markdown-links'

/**
 * Markdown other people wrote — PR descriptions and review comments — as
 * inert HTML (FPRA-10, 21, 22, 24; design D1).
 *
 * `html: false` means markdown-it never parses HTML at all: a `<script>`, an
 * `<img onerror>`, a comment or a `<details>` block becomes escaped text, so
 * there is no markup to sanitize afterwards. What markdown itself can make is
 * narrowed by two rules:
 * - a link never carries `href`, so nothing in the page can navigate. An
 *   `https:` address goes to `data-href`, which the view hands to main to open
 *   (FPRA-23); any other scheme gets neither attribute.
 * - an image is rendered as a link to its source and never loaded: the CSP
 *   blocks remote images anyway, and Azure DevOps attachments need auth.
 *
 * Every comment is rendered as markdown, as Azure DevOps' own web view does
 * whether or not the thread says it supports markdown (T1, S5). `linkify` is
 * off, so bare text is never turned into a link.
 */
const md = new MarkdownIt({ html: false, linkify: false })

md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  const token = tokens[idx]
  const href = token.attrGet('href')
  token.attrs = null
  if (href !== null && isHttps(href)) token.attrSet('data-href', href)
  return self.renderToken(tokens, idx, options)
}

md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  const src = token.attrGet('src') ?? ''
  const alt = self.renderInlineAsText(token.children ?? [], options, env)
  const target = isHttps(src) ? ` data-href="${md.utils.escapeHtml(src)}"` : ''
  return `<a${target}>${md.utils.escapeHtml(alt === '' ? src : alt)}</a>`
}

/** The HTML for one piece of third-party markdown. Pure. */
export function renderMarkdown(source: string): string {
  return md.render(source)
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * A markdown file of the worktree, rendered for reading (markdown-view S1–S3;
 * design D1). The same inert base as `renderMarkdown` — `html: false`, no
 * `href`, images never loaded — on its own instance, so PR comments render
 * exactly as before. On top of it:
 * - YAML front matter on line 1 becomes one "Front matter" block, expanded.
 * - every heading carries `data-anchor`, its slug (`headingSlug`).
 * - a link or image whose target can act (`isActionableTarget`) carries it in
 *   `data-target`; the view resolves it on click.
 * - `- [ ]` / `- [x]` items get a box nothing can toggle.
 * - a fenced block keeps its language in `data-lang` for the view to colour;
 *   a `mermaid` fence becomes an empty placeholder, its source in `diagrams`.
 */
export interface RenderedDocument {
  html: string
  /** The source of each `mermaid` fence, by the placeholder's `data-diagram` index. */
  diagrams: string[]
  /**
   * What each top-level element of `html` says, in order: its HTML, with a
   * diagram's source in place of its index, which moves when one is added above, and
   * without the headings' anchors, which are numbered when a heading repeats.
   * Two versions of a document are compared by it (`reading-point`).
   */
  blocks: string[]
}

interface DocumentEnv {
  diagrams: string[]
}

const doc = new MarkdownIt({ html: false, linkify: false })

doc.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  const token = tokens[idx]
  const href = token.attrGet('href')
  token.attrs = null
  if (href !== null && isActionableTarget(href)) token.attrSet('data-target', href)
  return self.renderToken(tokens, idx, options)
}

doc.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  const src = token.attrGet('src') ?? ''
  const alt = self.renderInlineAsText(token.children ?? [], options, env)
  const target = isActionableTarget(src) ? ` data-target="${doc.utils.escapeHtml(src)}"` : ''
  return `<a${target}>${doc.utils.escapeHtml(alt === '' ? src : alt)}</a>`
}

doc.renderer.rules.fence = (tokens, idx, _options, env: DocumentEnv) => {
  const token = tokens[idx]
  const lang = token.info.trim().split(/\s+/)[0] ?? ''
  if (lang.toLowerCase() === 'mermaid') {
    env.diagrams.push(token.content)
    return `<div class="md-diagram" data-diagram="${env.diagrams.length - 1}"></div>\n`
  }
  const data = lang === '' ? '' : ` data-lang="${doc.utils.escapeHtml(lang)}"`
  return `<pre class="md-code"${data}><code>${doc.utils.escapeHtml(token.content)}</code></pre>\n`
}

doc.renderer.rules.md_task = (tokens, idx) => {
  const checked = tokens[idx].meta?.checked === true
  return `<span class="md-task" role="checkbox" aria-checked="${checked}" aria-disabled="true"></span>`
}

/** Every heading gets its slug; repeats are numbered in document order. */
doc.core.ruler.push('md_heading_anchors', (state) => {
  const seen = new Map<string, number>()
  state.tokens.forEach((token, i) => {
    if (token.type !== 'heading_open') return
    const text = inlineText(state.tokens[i + 1])
    token.attrSet('data-anchor', uniqueSlug(text, seen))
  })
})

/** `[ ] ` / `[x] ` at the start of a list item's first paragraph becomes a box. */
doc.core.ruler.push('md_task_lists', (state) => {
  state.tokens.forEach((token, i) => {
    if (token.type !== 'list_item_open') return
    const inline = state.tokens[i + 2]
    if (state.tokens[i + 1]?.type !== 'paragraph_open' || inline?.type !== 'inline') return
    const first = inline.children?.[0]
    const match = first?.type === 'text' ? /^\[([ xX])\] /.exec(first.content) : null
    if (!first || !match) return
    first.content = first.content.slice(match[0].length)
    const box = new state.Token('md_task', '', 0)
    box.meta = { checked: match[1] !== ' ' }
    inline.children?.unshift(box)
    token.attrJoin('class', 'md-task-item')
  })
})

/** The HTML and diagram sources for one markdown file of the worktree. Pure. */
export function renderDocument(source: string): RenderedDocument {
  const env: DocumentEnv = { diagrams: [] }
  // Windows tools write UTF-8 with a byte order mark; left in, it hides whatever
  // line 1 starts with: a heading, a list or the front matter's `---`.
  const text = source.replace(/^\uFEFF/, '')
  // The empty alternative first: `---` right under `---` closes an empty block.
  const front = /^---[ \t]*\r?\n(?:|([\s\S]*?)\r?\n)---[ \t]*(?:\r?\n|$)/.exec(text)
  const body = front ? text.slice(front[0].length) : text
  const block = front
    ? `<details class="md-front-matter" open><summary>Front matter</summary><pre><code>${doc.utils.escapeHtml(front[1] ?? '')}</code></pre></details>\n`
    : ''
  const parts = front ? [block] : []
  for (const tokens of topLevelBlocks(doc.parse(body, env))) {
    parts.push(doc.renderer.render(tokens, doc.options, env))
  }
  return {
    html: parts.join(''),
    diagrams: env.diagrams,
    blocks: parts.map((part) =>
      part
        .replace(/ data-diagram="(\d+)"/g, (_, i) => ` data-diagram="${env.diagrams[Number(i)]}"`)
        .replace(/ data-anchor="[^"]*"/g, '')
    )
  }
}

/** The tokens of each top-level element: one that stands alone, or from its opening to its closing. */
function topLevelBlocks(tokens: Token[]): Token[][] {
  const blocks: Token[][] = []
  let depth = 0
  for (const token of tokens) {
    if (depth === 0) blocks.push([])
    blocks[blocks.length - 1].push(token)
    depth += token.nesting
  }
  return blocks
}

/** The visible text of a heading's inline token: its text and code, no markup. */
function inlineText(token: Token | undefined): string {
  return (token?.children ?? [])
    .filter((child) => child.type === 'text' || child.type === 'code_inline')
    .map((child) => child.content)
    .join('')
}
