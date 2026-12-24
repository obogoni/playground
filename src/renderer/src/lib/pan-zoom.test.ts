import { describe, expect, it } from 'vitest'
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
  type PanZoomView
} from './pan-zoom'

const content = { width: 400, height: 100 }
const viewport = { width: 1000, height: 600 }

/** Where a content point is drawn in the window under this view. */
function screenOf(
  view: PanZoomView,
  fit: number,
  point: { x: number; y: number }
): {
  x: number
  y: number
} {
  const scale = fit * view.zoom
  const offset = viewOffset(view, viewport, scale)
  return { x: offset.x + point.x * scale, y: offset.y + point.y * scale }
}

describe('the diagram viewer (AC 23–27)', () => {
  it('C26 fits the diagram inside the window margin', () => {
    // 1000 - 2×16 = 968 wide over 400 → 2.42; 600 - 32 = 568 over 100 → 5.68.
    expect(fitScale(content, viewport)).toBeCloseTo(2.42, 10)
    // A tall diagram is bound by the height instead.
    expect(fitScale({ width: 100, height: 1000 }, viewport)).toBeCloseTo(0.568, 10)

    const view = fittedView(content)
    expect(view).toEqual({ zoom: 1, center: { x: 200, y: 50 } })
    const fit = fitScale(content, viewport)
    // Fitted: the diagram's left and right edges sit 16 px from the window's.
    expect(screenOf(view, fit, { x: 0, y: 50 }).x).toBeCloseTo(16, 10)
    expect(screenOf(view, fit, { x: 400, y: 50 }).x).toBeCloseTo(984, 10)
  })

  it('C27 zooms around the pointer within 25% and 800%', () => {
    const fit = fitScale(content, viewport)
    const view = fittedView(content)
    const pointer = { x: 700, y: 200 }
    const under = {
      x: (pointer.x - viewOffset(view, viewport, fit).x) / fit,
      y: (pointer.y - viewOffset(view, viewport, fit).y) / fit
    }

    // Wheel up zooms in, down zooms out.
    expect(wheelZoomFactor(-100, 0)).toBeGreaterThan(1)
    expect(wheelZoomFactor(100, 0)).toBeLessThan(1)
    expect(wheelZoomFactor(0, 0)).toBe(1)
    // One notch is one button step; a notch in lines counts 16 px a line.
    expect(wheelZoomFactor(-100, 0)).toBeCloseTo(1.25, 10)
    expect(wheelZoomFactor(100, 0)).toBeCloseTo(1 / 1.25, 10)
    expect(wheelZoomFactor(-3, 1)).toBeCloseTo(Math.exp((48 * Math.log(1.25)) / 100), 10)

    const zoomed = zoomAt(view, view.zoom * wheelZoomFactor(-100, 0), pointer, viewport, fit)
    expect(zoomed.zoom).toBeGreaterThan(1)
    const after = screenOf(zoomed, fit, under)
    expect(after.x).toBeCloseTo(pointer.x, 6)
    expect(after.y).toBeCloseTo(pointer.y, 6)

    expect(zoomAt(view, 50, pointer, viewport, fit).zoom).toBe(8)
    expect(zoomAt(view, 0.01, pointer, viewport, fit).zoom).toBe(0.25)
  })

  it('C28 pans by the drag distance', () => {
    const fit = fitScale(content, viewport)
    const view = { zoom: 2, center: { x: 200, y: 50 } }
    const scale = fit * view.zoom
    const before = screenOf(view, fit, { x: 120, y: 40 })

    const moved = panBy(view, { x: 30, y: -12 }, scale, content)
    const after = screenOf(moved, fit, { x: 120, y: 40 })

    expect(after.x - before.x).toBeCloseTo(30, 10)
    expect(after.y - before.y).toBeCloseTo(-12, 10)
    expect(moved.zoom).toBe(2)
  })

  it('C29 steps by 1.25 and stops at the bounds', () => {
    const fit = fitScale(content, viewport)
    let view = fittedView(content)

    view = stepZoom(view, 'in', viewport, fit)
    expect(view.zoom).toBeCloseTo(1.25, 10)
    view = stepZoom(view, 'out', viewport, fit)
    expect(view.zoom).toBeCloseTo(1, 10)

    for (let i = 0; i < 20; i++) view = stepZoom(view, 'in', viewport, fit)
    expect(view.zoom).toBe(8)
    expect(canZoomIn(view)).toBe(false)
    expect(canZoomOut(view)).toBe(true)

    for (let i = 0; i < 40; i++) view = stepZoom(view, 'out', viewport, fit)
    expect(view.zoom).toBe(0.25)
    expect(canZoomOut(view)).toBe(false)
    expect(canZoomIn(view)).toBe(true)

    // At 100% both buttons are enabled.
    expect(canZoomIn(fittedView(content))).toBe(true)
    expect(canZoomOut(fittedView(content))).toBe(true)
  })

  it('C30 fit returns to the fitted view', () => {
    const fit = fitScale(content, viewport)
    const wandered = panBy(
      zoomAt(fittedView(content), 3, { x: 100, y: 100 }, viewport, fit),
      { x: 250, y: 80 },
      fit * 3,
      content
    )
    expect(wandered).not.toEqual(fittedView(content))

    expect(fittedView(content)).toEqual({ zoom: 1, center: { x: 200, y: 50 } })
  })
})

describe('zooming out around the pointer (AC 24)', () => {
  it('C36 zooming out keeps the point under the pointer', () => {
    const fit = fitScale(content, viewport)
    const pointer = { x: 700, y: 200 }
    let view = fittedView(content)
    const scale0 = fit * view.zoom
    const offset0 = viewOffset(view, viewport, scale0)
    const under = { x: (pointer.x - offset0.x) / scale0, y: (pointer.y - offset0.y) / scale0 }

    for (let notch = 1; notch <= 12; notch++) {
      view = zoomAt(view, view.zoom * wheelZoomFactor(100, 0), pointer, viewport, fit)
      const after = screenOf(view, fit, under)
      expect(after.x).toBeCloseTo(pointer.x, 6)
      expect(after.y).toBeCloseTo(pointer.y, 6)
    }
    expect(view.zoom).toBe(0.25)
  })
})
