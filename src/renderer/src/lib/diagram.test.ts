import { describe, expect, it } from 'vitest'
import {
  createDiagramDrawer,
  diagramErrorText,
  loadDiagramRenderer,
  svgNaturalSize,
  type DiagramRenderer
} from './diagram'
import { renderDocument } from './markdown'

const FLOWCHART = 'flowchart LR\n  A[Start] --> B{Ok?}\n  B -- yes --> C[Done]\n'
const SEQUENCE = 'sequenceDiagram\n  Alice->>Bob: hi\n  Bob-->>Alice: hello\n'

/**
 * The real `pele` behind the app's own loader, with nothing cleaning what it
 * draws: DOMPurify needs a browser, so what it removes is proven in the real
 * app by `scripts/smoke-markdown-diagrams.mjs` (AD-074).
 */
async function peleOnly(): Promise<DiagramRenderer> {
  const { render } = await loadDiagramRenderer()
  return { render, sanitize: (svg) => svg }
}

/** The tag names in an SVG string. */
function tagNames(svg: string): string[] {
  return [...svg.matchAll(/<([a-zA-Z][\w:-]*)/g)].map((m) => m[1].toLowerCase())
}

describe('diagram drawing (AC 9–13)', () => {
  it('C11 draws a flowchart and a sequence diagram', async () => {
    const { diagrams } = renderDocument(
      `# Doc\n\n\`\`\`mermaid\n${FLOWCHART}\`\`\`\n\ntext\n\n\`\`\`mermaid\n${SEQUENCE}\`\`\`\n`
    )
    const drawn = await createDiagramDrawer(peleOnly).draw(diagrams)

    expect(drawn).toHaveLength(2)
    for (const result of drawn) {
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      expect(result.svg.startsWith('<svg')).toBe(true)
      expect(tagNames(result.svg)).toContain('text')
    }
    const [flow, sequence] = drawn
    expect(flow.ok && flow.svg).toContain('Start')
    expect(sequence.ok && sequence.svg).toContain('Alice')
  })

  it('C12 keeps the diagram colours as theme variables', async () => {
    const [drawn] = await createDiagramDrawer(peleOnly).draw([FLOWCHART])

    expect(drawn.ok).toBe(true)
    if (!drawn.ok) return
    expect(drawn.svg).toContain('var(--pele-bg')
    expect(drawn.svg).toContain('var(--pele-fg')
    expect(drawn.svg).toContain('var(--pele-line')
    // No fill or stroke is a literal colour: every one goes through a variable.
    for (const m of drawn.svg.matchAll(/\s(fill|stroke)="([^"]*)"/g)) {
      expect(m[2] === 'none' || m[2].startsWith('var(')).toBe(true)
    }
  })

  it('C13 reports a broken fence and draws the others', async () => {
    const drawn = await createDiagramDrawer(peleOnly).draw([
      FLOWCHART,
      'flowchart LR\n  A --> \n',
      SEQUENCE
    ])

    expect(drawn[0].ok).toBe(true)
    expect(drawn[2].ok).toBe(true)
    expect(drawn[1].ok).toBe(false)
    if (drawn[1].ok) return
    expect(drawn[1].message.startsWith('Parse error on line 2')).toBe(true)
    expect(diagramErrorText(drawn[1].message)).toBe(`Diagram error: ${drawn[1].message}`)
  })

  it('C15 loads the diagram renderer only for a mermaid fence', async () => {
    let loads = 0
    const fake: DiagramRenderer = { render: async () => '<svg></svg>', sanitize: (svg) => svg }
    const drawer = createDiagramDrawer(async () => {
      loads += 1
      return fake
    })

    const none = renderDocument('# No diagrams\n\n```ts\nlet a\n```\n').diagrams
    expect(await drawer.draw(none)).toEqual([])
    expect(loads).toBe(0)

    const two = renderDocument('```mermaid\nflowchart LR\n```\n\n```mermaid\npie\n```\n').diagrams
    await drawer.draw(two)
    expect(loads).toBe(1)
  })

  it('C33 reports every fence when the renderer fails to load', async () => {
    const drawer = createDiagramDrawer(async () => {
      throw new Error('Failed to fetch dynamically imported module')
    })

    expect(await drawer.draw(['flowchart LR', 'pie'])).toEqual([
      { ok: false, message: 'Failed to fetch dynamically imported module' },
      { ok: false, message: 'Failed to fetch dynamically imported module' }
    ])
  })
})

describe('svgNaturalSize', () => {
  it('reads the size from width and height, else the viewBox', () => {
    expect(svgNaturalSize('<svg viewBox="0 0 387 77" width="387" height="77">')).toEqual({
      width: 387,
      height: 77
    })
    expect(svgNaturalSize('<svg viewBox="0 0 120.5 40">')).toEqual({ width: 120.5, height: 40 })
    expect(svgNaturalSize('<svg>')).toEqual({ width: 0, height: 0 })
  })
})

describe('the sanitizer on the drawing path (Landing 2)', () => {
  it('C34 every drawn diagram passes through the sanitizer', async () => {
    const raw = '<svg><script>alert(1)</script><rect/></svg>'
    const seen: string[] = []
    const drawer = createDiagramDrawer(async () => ({
      render: async () => raw,
      sanitize: (svg) => {
        seen.push(svg)
        return `<svg data-clean="1">${svg.length}</svg>`
      }
    }))

    expect(await drawer.draw(['flowchart LR', 'pie'])).toEqual([
      { ok: true, svg: `<svg data-clean="1">${raw.length}</svg>` },
      { ok: true, svg: `<svg data-clean="1">${raw.length}</svg>` }
    ])
    expect(seen).toEqual([raw, raw])
  })
})
