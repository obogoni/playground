import type { Config } from 'dompurify'

/**
 * Mermaid fences drawn as SVG (markdown-view S2; design D1).
 *
 * `pele` draws (Landing 1) and DOMPurify cleans what it drew before anything
 * touches the DOM (Landing 2). Both are loaded only when a document has a
 * `mermaid` fence, through dynamic imports Vite splits into their own chunks.
 * Colours stay `var(--pele-*)` references that the view maps to the app's
 * theme tokens, so a theme toggle recolours without a redraw.
 */

export const DIAGRAM_ERROR_PREFIX = 'Diagram error: '

export type DrawnDiagram = { ok: true; svg: string } | { ok: false; message: string }

export interface DiagramRenderer {
  /** The SVG for one fence's source; throws with the renderer's message on bad syntax. */
  render(source: string): Promise<string>
  /** The SVG made safe to insert. */
  sanitize(svg: string): string
}

/**
 * What survives in a diagram: SVG and its filters, no script, no foreign HTML,
 * no `<style>` sheet, no link that could navigate the window. Event-handler
 * attributes are always removed by DOMPurify. The `style` attribute stays: it
 * carries the `--pele-*` theme variables.
 */
export const SANITIZE_CONFIG: Config = {
  USE_PROFILES: { svg: true, svgFilters: true },
  FORBID_TAGS: ['foreignObject', 'script', 'style', 'a'],
  KEEP_CONTENT: true
}

/** The line shown in place of a fence that could not be drawn. */
export function diagramErrorText(message: string): string {
  return DIAGRAM_ERROR_PREFIX + message
}

/**
 * Draws fences with a renderer loaded at most once, and only when there is a
 * fence to draw (AC 13). A renderer that fails to load fails every fence with
 * its error; the document around them still renders.
 */
export function createDiagramDrawer(load: () => Promise<DiagramRenderer>): {
  draw(sources: string[]): Promise<DrawnDiagram[]>
} {
  let loading: Promise<DiagramRenderer> | null = null
  return {
    async draw(sources) {
      if (sources.length === 0) return []
      loading ??= load()
      let renderer: DiagramRenderer
      try {
        renderer = await loading
      } catch (err) {
        // A later document may try again: a chunk that failed once can load next time.
        loading = null
        const message = messageOf(err)
        return sources.map(() => ({ ok: false, message }))
      }
      return Promise.all(
        sources.map(async (source): Promise<DrawnDiagram> => {
          try {
            return { ok: true, svg: renderer.sanitize(await renderer.render(source)) }
          } catch (err) {
            return { ok: false, message: messageOf(err) }
          }
        })
      )
    }
  }
}

/** The real renderer: `pele/lazy` and DOMPurify, each in its own chunk. */
export async function loadDiagramRenderer(): Promise<DiagramRenderer> {
  const [pele, purify] = await Promise.all([import('pele/lazy'), import('dompurify')])
  return {
    render: async (source) => (await pele.renderAsync(source)).svg,
    sanitize: (svg) => purify.default.sanitize(svg, SANITIZE_CONFIG)
  }
}

/** The app's one drawer, shared by every open markdown view. */
export const diagramDrawer = createDiagramDrawer(loadDiagramRenderer)

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * A drawn diagram's own size, from its root `<svg>`'s `width` and `height`,
 * else its `viewBox`; 0×0 when it names neither.
 */
export function svgNaturalSize(svg: string): { width: number; height: number } {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? ''
  const read = (name: string): number => {
    const value = new RegExp(`\\s${name}="([\\d.]+)(?:px)?"`).exec(root)?.[1]
    return value === undefined ? NaN : Number(value)
  }
  const width = read('width')
  const height = read('height')
  if (width > 0 && height > 0) return { width, height }
  const box = /\sviewBox="[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)"/.exec(root)
  return box ? { width: Number(box[1]), height: Number(box[2]) } : { width: 0, height: 0 }
}
