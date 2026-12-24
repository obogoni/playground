import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { JSX, KeyboardEvent, MouseEvent } from 'react'
import { api } from '../lib/api'
import { diagramDrawer, diagramErrorText } from '../lib/diagram'
import { renderDocument } from '../lib/markdown'
import type { PanelReveal } from '../lib/file-panel'
import { classifyLink, linkAction, type LinkAction, type LinkTarget } from '../lib/markdown-links'
import { languageForFence } from '../lib/markdown-view'
import {
  alignBlocks,
  landingBlock,
  type PreviewPoint,
  type ReadingMemory
} from '../lib/reading-point'
import { monaco } from '../lib/monaco-setup'
import { CodeViewer } from './CodeViewer'
import { DiagramViewer } from './DiagramViewer'
import './MarkdownView.css'

interface MarkdownViewProps {
  /** The document's path relative to the worktree root, forward slashes. */
  path: string
  text: string
  /** The worktree, absolute: what relative links outside it are resolved against. */
  worktreePath: string
  /** The tab shows its Monaco source; the switch lives in the tab strip's launcher row. */
  showingSource: boolean
  /** Opens a file of the worktree in a tab, scrolled to `anchor` when it is markdown. */
  onOpenFile: (path: string, anchor: string | null) => void
  onToast: (message: string) => void
  /** A heading to scroll to once, when the tab was opened by a link to it. */
  initialAnchor?: string | null
  /** Called once `initialAnchor` was scrolled to, so a later visit starts at the top. */
  onAnchorUsed?: () => void
  /**
   * The file panel's own rule for a link to a file (file-panel AC 22): when
   * given, every file link goes here instead of the worktree's probe and tabs.
   */
  onFileLink?: (target: Extract<LinkTarget, { kind: 'file' }>) => void
  /** The line the Source view brings into view (file-panel AC 7). */
  reveal?: PanelReveal | null
  /** Where each view was read, kept by the panel's tab while it is off screen (file-panel-watch AC 13). */
  memory?: ReadingMemory
}

/**
 * A markdown file of the worktree, rendered for reading (markdown-view; design
 * D1, AD-068): no editing, one switch to the Monaco source. The HTML comes
 * from `renderDocument`, which is inert; this component only decorates it —
 * Monaco colours the fenced code, `pele` draws the mermaid fences — and turns
 * clicks into the actions `linkAction` decides.
 *
 * New text lands under the reader (file-panel-watch AC 4): only the blocks that
 * changed are replaced, and the block at the top of the view stays there. What
 * was decorated, folded or selected in the others is left as it is.
 */
export function MarkdownView({
  path,
  text,
  worktreePath,
  showingSource,
  onOpenFile,
  onToast,
  initialAnchor = null,
  onAnchorUsed,
  onFileLink,
  reveal = null,
  memory
}: MarkdownViewProps): JSX.Element {
  return (
    <div className="markdown-view">
      {showingSource ? (
        <CodeViewer path={path} text={text} reveal={reveal} memory={memory} />
      ) : (
        <RenderedDocument
          path={path}
          text={text}
          worktreePath={worktreePath}
          onOpenFile={onOpenFile}
          onToast={onToast}
          initialAnchor={initialAnchor}
          onAnchorUsed={onAnchorUsed}
          onFileLink={onFileLink}
          memory={memory}
        />
      )}
    </div>
  )
}

function RenderedDocument({
  path,
  text,
  worktreePath,
  onOpenFile,
  onToast,
  initialAnchor,
  onAnchorUsed,
  onFileLink,
  memory
}: Omit<MarkdownViewProps, 'showingSource' | 'reveal'>): JSX.Element {
  const rendered = useMemo(() => renderDocument(text), [text])
  const scrollerRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  // What each fence on screen holds. By element, not by index: an index moves
  // when a fence is added above, and the element stays.
  const fences = useRef(new WeakMap<HTMLElement, { source: string; svg: string | null }>())
  const coloured = useRef(new WeakMap<HTMLElement, number>())
  // The blocks on screen, and the reading point a change aims for while its
  // diagrams are still to be drawn.
  const shown = useRef<readonly string[]>([])
  const aim = useRef<{ point: PreviewPoint; reached: number } | null>(null)
  const drawing = useRef(0)
  // Where the reader last was, and whether the text changed under a hidden tab:
  // it has no size, so the point is brought back when it is shown.
  const last = useRef<PreviewPoint | null>(memory?.previewPoint() ?? null)
  const missed = useRef(false)
  const [viewing, setViewing] = useState<{ svg: string; from: HTMLElement } | null>(null)
  const [themeTick, setThemeTick] = useState(0)

  // Monaco's token classes are numbered per theme, so colours are redone on a toggle.
  useEffect(() => {
    const observer = new MutationObserver(() => setThemeTick((tick) => tick + 1))
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    })
    return () => observer.disconnect()
  }, [])

  // The document is written here rather than through `dangerouslySetInnerHTML`:
  // React would write it again on any re-render (a theme toggle, the viewer
  // opening) and wipe the diagrams and colours drawn into it below. Mermaid
  // fences are drawn once the document is on screen (AC 9, 11, 13).
  useLayoutEffect(() => {
    const body = bodyRef.current
    const scroller = scrollerRef.current
    if (!body || !scroller) return
    const first = body.childElementCount === 0
    const hidden = scroller.clientHeight === 0
    const point =
      first || hidden ? last.current : pointOf(scroller, body, shown.current, aim.current)
    holdAnchoring(scroller)
    const holders = replaceBlocks(body, rendered.html, shown.current, rendered.blocks)
    shown.current = rendered.blocks
    if (hidden) missed.current = true
    const aimed = point && !hidden ? aimFor(scroller, body, point, rendered.blocks) : null
    if (holders.length > 0) drawing.current++
    aim.current = drawing.current > 0 ? aimed : null

    const added = holders.map((holder) => {
      const source = rendered.diagrams[Number(holder.dataset.diagram)]
      fences.current.set(holder, { source, svg: null })
      holder.dataset.state = 'loading'
      holder.textContent = 'Drawing diagram…'
      return source
    })
    void diagramDrawer.draw(added).then((results) => {
      if (results.length === 0) return
      drawing.current--
      // A newer text may have taken a fence away while it was being drawn.
      if (!body.isConnected) return
      const before = pointOf(scroller, body, shown.current, aim.current)
      holdAnchoring(scroller)
      results.forEach((result, i) => {
        const holder = holders[i]
        if (!holder.isConnected) return
        if (result.ok) {
          fences.current.set(holder, { source: added[i], svg: result.svg })
          holder.dataset.state = 'drawn'
          holder.innerHTML = result.svg
          holder.setAttribute('role', 'button')
          holder.setAttribute('tabindex', '0')
          holder.title = 'Open the diagram'
        } else {
          holder.dataset.state = 'error'
          const message = document.createElement('div')
          message.className = 'md-diagram-error'
          message.textContent = diagramErrorText(result.message)
          const source = document.createElement('pre')
          source.className = 'md-diagram-source'
          source.textContent = added[i]
          holder.replaceChildren(message, source)
        }
      })
      // The drawings are taller than the lines that stood for them.
      if (scroller.clientHeight === 0) return
      const aimed = aimFor(scroller, body, before, shown.current)
      aim.current = drawing.current > 0 ? aimed : null
    })
  }, [rendered, memory])

  // Fenced code with a language Monaco knows is coloured by Monaco itself (AC 7):
  // what is new, and everything again after a theme toggle.
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const languages = monaco.languages.getLanguages()
    body.querySelectorAll<HTMLElement>('pre.md-code[data-lang] > code').forEach((code) => {
      if (coloured.current.get(code) === themeTick) return
      coloured.current.set(code, themeTick)
      const info = code.parentElement?.dataset.lang ?? ''
      const language = languageForFence(info, languages)
      if (!language) return
      const source = code.dataset.source ?? code.textContent ?? ''
      code.dataset.source = source
      monaco.editor
        // A fence's content ends with its last newline; Monaco would draw it as an empty line.
        .colorize(source.replace(/\r?\n$/, ''), language, { tabSize: 4 })
        .then((html) => {
          if (coloured.current.get(code) === themeTick && code.isConnected) code.innerHTML = html
        })
        .catch(() => {
          // Left as plain monospace: colouring is the only thing lost.
        })
    })
  }, [rendered, themeTick])

  // Where the reader is, for a text that arrives while the tab is hidden and for
  // when this view comes back (file-panel-watch AC 13). A hidden tab has no size
  // and says nothing.
  const remember = useCallback((): void => {
    const body = bodyRef.current
    const scroller = scrollerRef.current
    if (!body || !scroller || scroller.clientHeight === 0 || missed.current) return
    last.current = pointOf(scroller, body, shown.current, aim.current)
    memory?.savePreview(last.current)
  }, [memory])

  useEffect(() => {
    const body = bodyRef.current
    const scroller = scrollerRef.current
    if (!body || !scroller) return
    const observer = new ResizeObserver(() => {
      if (!missed.current || scroller.clientHeight === 0) return
      missed.current = false
      if (last.current) aimFor(scroller, body, last.current, shown.current)
    })
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [])

  // A tab opened by a link to one of its headings starts there.
  useEffect(() => {
    if (!initialAnchor) return
    aim.current = null
    scrollToAnchor(bodyRef.current, initialAnchor)
    onAnchorUsed?.()
    // Only on mount: the anchor belongs to the click that opened the tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const act = useCallback(
    (action: LinkAction): void => {
      const fail = (result: { ok: boolean; error?: string }): void => {
        if (!result.ok) onToast(result.error ?? 'Could not open the link')
      }
      const failed = (err: unknown): void =>
        onToast(err instanceof Error ? err.message : String(err))
      switch (action.do) {
        case 'nothing':
          return
        case 'scroll':
          scrollToAnchor(bodyRef.current, action.anchor)
          return
        case 'open-url':
          api.invoke('links:openUrl', { url: action.url }).then(fail).catch(failed)
          return
        case 'open-tab':
          onOpenFile(action.path, action.anchor)
          return
        case 'open-path':
          api
            .invoke('links:openPath', { cwd: worktreePath, pathText: action.pathText })
            .then(fail)
            .catch(failed)
          return
        case 'toast':
          onToast(action.message)
          return
      }
    },
    [onOpenFile, onToast, worktreePath]
  )

  const openDiagram = (holder: HTMLElement): void => {
    if (holder.dataset.state !== 'drawn') return
    const svg = fences.current.get(holder)?.svg
    if (svg) setViewing({ svg, from: holder })
  }

  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    const element = event.target as HTMLElement
    const holder = element.closest<HTMLElement>('.md-diagram')
    if (holder) {
      openDiagram(holder)
      return
    }
    const link = element.closest<HTMLElement>('a')
    if (!link) return
    event.preventDefault()
    const raw = link.getAttribute('data-target')
    if (raw === null) return
    const target = classifyLink(raw, path)
    // `this.md#x` from this very document is a jump within it, not a new tab.
    if (target.kind === 'file' && target.inside && target.path === path) {
      if (target.anchor) act({ do: 'scroll', anchor: target.anchor })
      return
    }
    if (target.kind !== 'file') {
      act(linkAction(target))
      return
    }
    if (onFileLink) {
      onFileLink(target)
      return
    }
    api
      .invoke('links:probe', { cwd: worktreePath, paths: [target.path] })
      .then(([probe]) => act(linkAction(target, probe?.kind ?? 'missing')))
      .catch((err) => onToast(err instanceof Error ? err.message : String(err)))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const holder = (event.target as HTMLElement).closest<HTMLElement>('.md-diagram')
    if (!holder) return
    event.preventDefault()
    openDiagram(holder)
  }

  const closeViewer = useCallback(() => {
    setViewing((open) => {
      open?.from.focus({ preventScroll: true })
      return null
    })
  }, [])

  return (
    <div ref={scrollerRef} className="markdown-view-scroller" onScroll={remember}>
      <div
        ref={bodyRef}
        className="markdown-doc md-diagram-theme"
        onClick={onClick}
        onKeyDown={onKeyDown}
      />
      {viewing && <DiagramViewer svg={viewing.svg} onClose={closeViewer} />}
    </div>
  )
}

function scrollToAnchor(body: HTMLElement | null, anchor: string): void {
  body?.querySelector(`[data-anchor="${CSS.escape(anchor)}"]`)?.scrollIntoView({ block: 'start' })
}

/**
 * Writes `html` into the document, keeping the elements whose block is still
 * there; the mermaid placeholders it added, still to be drawn.
 */
function replaceBlocks(
  body: HTMLElement,
  html: string,
  previous: readonly string[],
  next: readonly string[]
): HTMLElement[] {
  const template = document.createElement('template')
  template.innerHTML = html
  const fresh = [...template.content.children]
  const old = [...body.children]
  const aligned =
    // One element per block, or nothing can be told apart and everything is new.
    old.length === previous.length && fresh.length === next.length
      ? alignBlocks(previous, next)
      : fresh.map(() => -1)
  const kept = new Set(aligned)
  old.forEach((element, i) => {
    if (!kept.has(i)) element.remove()
  })
  const added: Element[] = []
  let before: Element | null = body.firstElementChild
  fresh.forEach((element, i) => {
    if (aligned[i] !== -1) {
      const kept = old[aligned[i]]
      copyAnchors(element, kept)
      before = kept.nextElementSibling
      return
    }
    body.insertBefore(element, before)
    added.push(element)
  })
  return added.flatMap((element) => [
    ...(element.matches('.md-diagram') ? [element as HTMLElement] : []),
    ...element.querySelectorAll<HTMLElement>('.md-diagram')
  ])
}

/** A kept heading may have a new number: `data-anchor` is no part of what a block is. */
function copyAnchors(from: Element, to: Element): void {
  const anchored = (element: Element): Element[] => [
    ...(element.matches('[data-anchor]') ? [element] : []),
    ...element.querySelectorAll('[data-anchor]')
  ]
  const targets = anchored(to)
  anchored(from).forEach((element, i) =>
    targets[i]?.setAttribute('data-anchor', element.getAttribute('data-anchor') ?? '')
  )
}

/**
 * Keeps the browser's own scroll anchoring out of a change this view answers
 * for itself; two would fight. It is back on the next frame: it is what holds
 * the reading point when the panel or the window changes width.
 */
function holdAnchoring(scroller: HTMLElement): void {
  scroller.style.overflowAnchor = 'none'
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      scroller.style.overflowAnchor = ''
    })
  )
}

/** How far the top edge of `element` is below the top of the view. */
function offsetIn(scroller: HTMLElement, element: Element): number {
  return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top
}

/**
 * The reading point now. While diagrams are still to be drawn and the view is
 * where the change left it, that is the point the change aimed for: the document
 * may be too short yet to reach it.
 */
function pointOf(
  scroller: HTMLElement,
  body: HTMLElement,
  blocks: readonly string[],
  aim: { point: PreviewPoint; reached: number } | null
): PreviewPoint {
  if (aim && aim.reached === scroller.scrollTop) return aim.point
  const top = scroller.getBoundingClientRect().top
  let low = 0
  let high = body.children.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (body.children[middle].getBoundingClientRect().bottom > top) high = middle
    else low = middle + 1
  }
  const element = body.children[low]
  return {
    blocks,
    index: element ? low : null,
    offset: element ? offsetIn(scroller, element) : 0,
    scrollTop: scroller.scrollTop
  }
}

/** Brings `point` back to the top of a document that now holds `blocks` (AC 4). */
function aimFor(
  scroller: HTMLElement,
  body: HTMLElement,
  point: PreviewPoint,
  blocks: readonly string[]
): { point: PreviewPoint; reached: number } {
  const index =
    point.index === null
      ? null
      : point.blocks === blocks
        ? point.index
        : landingBlock(point.blocks, blocks, point.index)
  if (index === null) {
    // Gone: the offset stays, and the browser caps it at the new end.
    scroller.scrollTop = point.scrollTop
    return { point: { ...point, blocks, index: null }, reached: scroller.scrollTop }
  }
  scroller.scrollTop += offsetIn(scroller, body.children[index]) - point.offset
  return { point: { ...point, blocks, index }, reached: scroller.scrollTop }
}
