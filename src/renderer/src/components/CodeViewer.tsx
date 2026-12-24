import { useEffect, useRef } from 'react'
import type { JSX } from 'react'
import { revealLine, type PanelReveal } from '../lib/file-panel'
import { languageForPath, monaco } from '../lib/monaco-setup'
import type { ReadingMemory } from '../lib/reading-point'
import './CodeViewer.css'

interface CodeViewerProps {
  /** Path relative to the worktree root. Picks the language (FXPL-17). */
  path: string
  /** The `text` of a `FileContent` — the viewer never sees the other kinds. */
  text: string
  /**
   * A line to scroll to and select, or with a column to put the cursor on,
   * once per `seq` (file-panel AC 7). A line the file does not have is ignored.
   */
  reveal?: PanelReveal | null
  /** Where the panel's tab was read, for when it comes back on screen (file-panel-watch AC 13). */
  memory?: ReadingMemory
}

/**
 * The read-only file viewer (FXPL-17): Monaco, one editor per mounted tab,
 * highlighted by the Monarch contribution matching the path.
 *
 * It shows the file and says nothing about diffs. FXPL-14's caption was there
 * only while F2 had no diff to open; now a click in either diff mode opens one
 * (FDIF-10), and the only way here is the full-folder mode.
 *
 * The editor is created once and then fed new text, never recreated, because a
 * disk change must update the tab in place and keep the scroll position
 * (FXPL-21). `setValue` resets the scroll, so the offset is captured and
 * restored around the edit — cheap, and it survives a content replacement of
 * any size.
 */
export function CodeViewer({ path, text, reveal = null, memory }: CodeViewerProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)

  useEffect(() => {
    if (!containerRef.current) return
    const editor = monaco.editor.create(containerRef.current, {
      value: text,
      language: languageForPath(path),
      readOnly: true,
      // A read-only viewer has nothing to type into, and the cursor's blink
      // reads as an invitation to edit.
      domReadOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false
    })
    editorRef.current = editor
    const point = memory?.codePoint()
    if (point) editor.setScrollPosition(point)
    const scrolled = editor.onDidScrollChange(({ scrollTop, scrollLeft }) => {
      // A hidden tab has no size and says nothing.
      if (editor.getLayoutInfo().height > 0) memory?.saveCode({ scrollTop, scrollLeft })
    })
    return () => {
      scrolled.dispose()
      editorRef.current = null
      // Disposing the editor does not dispose its model (FXPL-18: tabs come and
      // go while the app runs, so a leak here accumulates for the session).
      editor.getModel()?.dispose()
      editor.dispose()
    }
    // Created once per mounted tab; `text` and `path` are applied by the effects
    // below so the editor survives a content replacement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model || model.getValue() === text) return
    const scrollTop = editor.getScrollTop()
    const scrollLeft = editor.getScrollLeft()
    model.setValue(text)
    editor.setScrollTop(scrollTop)
    editor.setScrollLeft(scrollLeft)
  }, [text])

  useEffect(() => {
    const model = editorRef.current?.getModel()
    if (model) monaco.editor.setModelLanguage(model, languageForPath(path))
  }, [path])

  // After the text effect above, so the line is looked for in the current text.
  const revealSeq = reveal?.seq ?? null
  useEffect(() => {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model || !reveal) return
    // Followed before this mount: the tab is back at its reading point.
    if (memory && !memory.pending(reveal.seq)) return
    memory?.spend(reveal.seq)
    const line = revealLine(reveal.line, model.getLineCount())
    if (line === null) return
    const col =
      reveal.col !== null ? Math.min(Math.max(1, reveal.col), model.getLineMaxColumn(line)) : null
    editor.setSelection(
      col === null
        ? new monaco.Selection(line, 1, line, model.getLineMaxColumn(line))
        : new monaco.Selection(line, col, line, col)
    )
    editor.revealLineInCenter(line)
    // Only a new click moves the view; a re-render with the same reveal does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealSeq])

  return (
    <div className="code-viewer">
      <div className="code-viewer-editor" ref={containerRef} />
    </div>
  )
}
