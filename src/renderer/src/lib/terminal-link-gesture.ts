/**
 * The Ctrl+click link gesture, decided without the DOM (spec LINK-14..18,
 * LINK-30). `mousedown` says whether the pane intercepts the press; `mouseup`
 * says whether the release opens what was pressed. Time and pointer positions
 * come in as arguments, so the pane stays a thin adapter (TCU precedent).
 */

/** A press that travels this far or further before release is a drag, never a click (LINK-17). */
export const DRAG_THRESHOLD_PX = 4

export interface LinkMouseEvent {
  button: number
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

export interface PendingLinkGesture {
  clientX: number
  clientY: number
}

/**
 * Intercept a Ctrl + primary press over a link: bare Ctrl opens it in the file
 * panel when it is text, Shift+Ctrl (`external`) with the system app as before
 * the panel (file-panel AC 8). A plain click, any other chord, or a press over
 * nothing stays the agent's (LINK-14/15/16).
 */
export function linkGestureOnMouseDown(
  event: LinkMouseEvent,
  hit: unknown | null
): 'intercept' | 'external' | 'pass' {
  const ctrl = event.button === 0 && event.ctrlKey && !event.altKey && !event.metaKey
  if (!ctrl || hit === null) return 'pass'
  return event.shiftKey ? 'external' : 'intercept'
}

/** Open only if the press is still pending and the pointer stayed under the drag threshold. */
export function linkGestureOnMouseUp(
  pending: PendingLinkGesture | null,
  event: { clientX: number; clientY: number }
): 'open' | 'ignore' {
  if (!pending) return 'ignore'
  const moved = Math.hypot(event.clientX - pending.clientX, event.clientY - pending.clientY)
  return moved < DRAG_THRESHOLD_PX ? 'open' : 'ignore'
}
