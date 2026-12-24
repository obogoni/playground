import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { JSX, KeyboardEvent, MouseEvent } from 'react'
import { api } from '../lib/api'
import { diagramDrawer, diagramErrorText } from '../lib/diagram'
import { renderDocument } from '../lib/markdown'
import type { PanelReveal } from '../lib/file-panel'
import { classifyLink, linkAction, type LinkAction, type LinkTarget } from '../lib/markdown-links'
import { languageForFence } from '../lib/markdown-view'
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
}

/**
 * A markdown file of the worktree, rendered for reading (markdown-view; design
 * D1, AD-068): no editing, one switch to the Monaco source. The HTML comes
 * from `renderDocument`, which is inert; this component only decorates it —
 * Monaco colours the fenced code, `pele` draws the mermaid fences — and turns
 * clicks into the actions `linkAction` decides.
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
  reveal = null
}: MarkdownViewProps): JSX.Element {
  return (
    <div className="markdown-view">
      {showingSource ? (
        <CodeViewer path={path} text={text} reveal={reveal} />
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
  onFileLink
}: Omit<MarkdownViewProps, 'showingSource' | 'reveal'>): JSX.Element {
  const rendered = useMemo(() => renderDocument(text), [text])
  const scrollerRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const drawn = useRef<Map<number, string>>(new Map())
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
  // opening) and wipe the diagrams and colours drawn into it below.
  useLayoutEffect(() => {
    if (bodyRef.current) bodyRef.current.innerHTML = rendered.html
  }, [rendered])

  // Fenced code with a language Monaco knows is coloured by Monaco itself (AC 7).
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    let current = true
    const languages = monaco.languages.getLanguages()
    body.querySelectorAll<HTMLElement>('pre.md-code[data-lang] > code').forEach((code) => {
      const info = code.parentElement?.dataset.lang ?? ''
      const language = languageForFence(info, languages)
      if (!language) return
      const source = code.dataset.source ?? code.textContent ?? ''
      code.dataset.source = source
      monaco.editor
        // A fence's content ends with its last newline; Monaco would draw it as an empty line.
        .colorize(source.replace(/\r?\n$/, ''), language, { tabSize: 4 })
        .then((html) => {
          if (current && code.isConnected) code.innerHTML = html
        })
        .catch(() => {
          // Left as plain monospace: colouring is the only thing lost.
        })
    })
    return () => {
      current = false
    }
  }, [rendered, themeTick])

  // Mermaid fences are drawn after the document is on screen; a newer render
  // discards what an older one was still drawing (AC 9, 11, 13).
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    let current = true
    drawn.current = new Map()
    const holders = rendered.diagrams.map((_, i) =>
      body.querySelector<HTMLElement>(`.md-diagram[data-diagram="${i}"]`)
    )
    holders.forEach((holder) => {
      if (!holder) return
      holder.dataset.state = 'loading'
      holder.textContent = 'Drawing diagram…'
    })
    void diagramDrawer.draw(rendered.diagrams).then((results) => {
      if (!current) return
      results.forEach((result, i) => {
        const holder = holders[i]
        if (!holder || !holder.isConnected) return
        if (result.ok) {
          drawn.current.set(i, result.svg)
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
          source.textContent = rendered.diagrams[i]
          holder.replaceChildren(message, source)
        }
      })
    })
    return () => {
      current = false
    }
  }, [rendered])

  // A tab opened by a link to one of its headings starts there.
  useEffect(() => {
    if (!initialAnchor) return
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
    const svg = drawn.current.get(Number(holder.dataset.diagram))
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
    <div ref={scrollerRef} className="markdown-view-scroller">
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
