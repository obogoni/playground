/**
 * The pan and zoom of the full-window diagram viewer (markdown-view S4), on
 * Orca's model (`pan-zoom-view.ts`, `image-viewer-zoom.ts`): zoom is relative
 * to the fitted size, so 100% is "fit to screen", and the view is the content
 * point shown at the middle of the window.
 */

export const MIN_ZOOM = 0.25
export const MAX_ZOOM = 8
export const ZOOM_STEP = 1.25
/** The margin the fitted diagram keeps from each window edge, in pixels. */
export const FIT_PADDING = 16

/** One mouse-wheel notch (100 px) zooms as far as one button step. */
const WHEEL_SENSITIVITY = 100 / Math.log(ZOOM_STEP)
const MAX_WHEEL_DELTA = 100
const PIXELS_PER_LINE = 16
const PIXELS_PER_PAGE = 800

export interface Size {
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/** `center` is the content point, in the diagram's own units, at the window's middle. */
export interface PanZoomView {
  zoom: number
  center: Point
}

/** The scale at which the content fills the window inside the margin; vectors scale up too. */
export function fitScale(content: Size, viewport: Size): number {
  const width = viewport.width - Math.min(FIT_PADDING, viewport.width / 4) * 2
  const height = viewport.height - Math.min(FIT_PADDING, viewport.height / 4) * 2
  if (content.width <= 0 || content.height <= 0 || width <= 0 || height <= 0) return 1
  return Math.min(width / content.width, height / content.height)
}

/** The view on opening and after "Fit to screen": 100%, centred. */
export function fittedView(content: Size): PanZoomView {
  return { zoom: 1, center: { x: content.width / 2, y: content.height / 2 } }
}

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
}

/** Zooms to `nextZoom` (clamped to 25%–800%) keeping the content point under `anchor` where it is. */
export function zoomAt(
  view: PanZoomView,
  nextZoom: number,
  anchor: Point,
  viewport: Size,
  fit: number
): PanZoomView {
  const zoom = clampZoom(nextZoom)
  const from = { x: anchor.x - viewport.width / 2, y: anchor.y - viewport.height / 2 }
  const scale = fit * view.zoom
  const nextScale = fit * zoom
  // Not clamped: the point under the pointer stays put at every zoom; only a
  // drag keeps the diagram reachable (`panBy`).
  return {
    zoom,
    center: {
      x: view.center.x + from.x / scale - from.x / nextScale,
      y: view.center.y + from.y / scale - from.y / nextScale
    }
  }
}

/** "Zoom in" / "Zoom out": one ×1.25 step around the window's middle. */
export function stepZoom(
  view: PanZoomView,
  direction: 'in' | 'out',
  viewport: Size,
  fit: number
): PanZoomView {
  const next = direction === 'in' ? view.zoom * ZOOM_STEP : view.zoom / ZOOM_STEP
  const middle = { x: viewport.width / 2, y: viewport.height / 2 }
  return zoomAt(view, next, middle, viewport, fit)
}

export function canZoomIn(view: PanZoomView): boolean {
  return view.zoom < MAX_ZOOM - 1e-9
}

export function canZoomOut(view: PanZoomView): boolean {
  return view.zoom > MIN_ZOOM + 1e-9
}

/** Moves the content with a drag of `delta` window pixels; its middle can never leave the diagram. */
export function panBy(view: PanZoomView, delta: Point, scale: number, content: Size): PanZoomView {
  return {
    zoom: view.zoom,
    center: keepReachable(
      { x: view.center.x - delta.x / scale, y: view.center.y - delta.y / scale },
      content
    )
  }
}

/** The zoom factor for one wheel event: up zooms in, down zooms out, bounded per event. */
export function wheelZoomFactor(deltaY: number, deltaMode: number): number {
  if (deltaY === 0) return 1
  const pixels =
    deltaMode === 1 ? deltaY * PIXELS_PER_LINE : deltaMode === 2 ? deltaY * PIXELS_PER_PAGE : deltaY
  const bounded = Math.max(-MAX_WHEEL_DELTA, Math.min(MAX_WHEEL_DELTA, pixels))
  return Math.exp(-bounded / WHEEL_SENSITIVITY)
}

/** Where the content's top-left corner sits in the window, for a CSS transform. */
export function viewOffset(view: PanZoomView, viewport: Size, scale: number): Point {
  return {
    x: viewport.width / 2 - view.center.x * scale,
    y: viewport.height / 2 - view.center.y * scale
  }
}

function keepReachable(center: Point, content: Size): Point {
  return {
    x: Math.min(content.width, Math.max(0, center.x)),
    y: Math.min(content.height, Math.max(0, center.y))
  }
}
