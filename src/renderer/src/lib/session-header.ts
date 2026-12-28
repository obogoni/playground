/**
 * How the session header fits on one line beside the file panel
 * (file-panel-watch AC 14, 15, AD-071), decided without the DOM: the component
 * measures, this chooses.
 */

/** What the title keeps before any button gives up its label. */
export const TITLE_MIN_WIDTH = 56

/**
 * What the activity pill counts for, whatever it says: its text changes with
 * every tool call, and the buttons must not switch back and forth with it.
 */
export const PILL_MIN_WIDTH = 48

export interface HeaderWidths {
  /** The header's width inside its padding. */
  room: number
  /** The agent's tile, the clock and the gaps between the parts. */
  fixed: number
  /** The buttons, side by side, with their labels. */
  labelled: number
}

/** True when the buttons show only their icons: the labels do not fit even with the title cut short. */
export function headerIsCompact({ room, fixed, labelled }: HeaderWidths): boolean {
  return fixed + PILL_MIN_WIDTH + TITLE_MIN_WIDTH + labelled > room
}
