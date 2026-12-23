import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { JSX, PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { svgNaturalSize } from '../lib/diagram'
import {
  canZoomIn,
  canZoomOut,
  fitScale,
  fittedView,
  panBy,
  stepZoom,
  viewOffset,
  wheelZoomFactor,
  zoomAt,
  type PanZoomView,
  type Size
} from '../lib/pan-zoom'
import { Icon } from './Icon'
import './DiagramViewer.css'

interface DiagramViewerProps {
  /** A drawn diagram, already sanitized. */
  svg: string
  onClose: () => void
}

/**
 * One diagram over the whole window (markdown-view S4), as Orca's diagram
 * viewer: it opens fitted, the wheel zooms around the pointer, a drag moves
 * it, and the toolbar steps the zoom by ×1.25 between 25% and 800% of the
 * fitted size. Close or Escape returns to the document, which never moved:
 * the viewer is an overlay, not a navigation.
 */
export function DiagramViewer({ svg, onClose }: DiagramViewerProps): JSX.Element {
  const stageRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const [content] = useState<Size>(() => svgNaturalSize(svg))
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 })
  const [view, setView] = useState<PanZoomView>(() => fittedView(content))
  const drag = useRef<{ x: number; y: number } | null>(null)

  const fit = fitScale(content, viewport)
  const scale = fit * view.zoom
  const offset = viewOffset(view, viewport, scale)

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measure = (): void =>
      setViewport({ width: stage.clientWidth, height: stage.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  // Focus moves into the viewer so Escape reaches it, without scrolling the page behind.
  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true })
  }, [])

  // Escape closes the viewer and nothing else that listens for it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  // React's wheel listener is passive, and a zoom has to stop the page scrolling.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const box = stage.getBoundingClientRect()
      const anchor = { x: event.clientX - box.left, y: event.clientY - box.top }
      const size = { width: stage.clientWidth, height: stage.clientHeight }
      setView((current) =>
        zoomAt(
          current,
          current.zoom * wheelZoomFactor(event.deltaY, event.deltaMode),
          anchor,
          size,
          fitScale(content, size),
          content
        )
      )
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [content])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, y: event.clientY }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const from = drag.current
    if (!from) return
    drag.current = { x: event.clientX, y: event.clientY }
    const delta = { x: event.clientX - from.x, y: event.clientY - from.y }
    setView((current) => panBy(current, delta, fit * current.zoom, content))
  }
  const endDrag = (): void => {
    drag.current = null
  }

  const step = useCallback(
    (direction: 'in' | 'out') =>
      setView((current) =>
        stepZoom(current, direction, viewport, fitScale(content, viewport), content)
      ),
    [viewport, content]
  )

  return createPortal(
    <div
      ref={dialogRef}
      className="diagram-viewer md-diagram-theme"
      role="dialog"
      aria-modal="true"
      aria-label="Diagram"
      tabIndex={-1}
    >
      <div className="diagram-viewer-toolbar">
        <span className="diagram-viewer-zoom">{Math.round(view.zoom * 100)}%</span>
        <button
          type="button"
          className="diagram-viewer-button"
          aria-label="Zoom out"
          title="Zoom out"
          disabled={!canZoomOut(view)}
          onClick={() => step('out')}
        >
          <span aria-hidden="true">−</span>
        </button>
        <button
          type="button"
          className="diagram-viewer-button"
          aria-label="Zoom in"
          title="Zoom in"
          disabled={!canZoomIn(view)}
          onClick={() => step('in')}
        >
          <Icon name="plus" size={14} />
        </button>
        <button
          type="button"
          className="diagram-viewer-button wide"
          aria-label="Fit to screen"
          title="Fit to screen"
          onClick={() => setView(fittedView(content))}
        >
          Fit to screen
        </button>
        <button
          type="button"
          className="diagram-viewer-button"
          aria-label="Close"
          title="Close (Esc)"
          onClick={onClose}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      <div
        ref={stageRef}
        className="diagram-viewer-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        {viewport.width > 0 && (
          <div
            className="diagram-viewer-content"
            style={{
              left: offset.x,
              top: offset.y,
              width: content.width * scale,
              height: content.height * scale
            }}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        )}
      </div>
    </div>,
    document.body
  )
}
