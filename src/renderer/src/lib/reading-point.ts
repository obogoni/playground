/**
 * Keeping the reader where they were when a document gets new content
 * (file-panel-watch AC 4, 5, 13), decided without the DOM: which blocks of the
 * old document the new one still holds, and which block takes the top of the
 * view. The components measure and scroll; these functions choose.
 */

/**
 * For each block of `next`, the index of the block of `previous` it is, or -1
 * for a new one. Blocks are compared by their text, in order: indices only grow,
 * so the ones kept never have to move. The common start and end are matched
 * first, which is exact for the usual rewrite of one place; what is left between
 * them is matched to the nearest later occurrence.
 */
export function alignBlocks(previous: readonly string[], next: readonly string[]): number[] {
  const aligned = new Array<number>(next.length).fill(-1)
  const shorter = Math.min(previous.length, next.length)
  let start = 0
  while (start < shorter && previous[start] === next[start]) {
    aligned[start] = start
    start++
  }
  let end = 0
  while (
    end < shorter - start &&
    previous[previous.length - 1 - end] === next[next.length - 1 - end]
  ) {
    aligned[next.length - 1 - end] = previous.length - 1 - end
    end++
  }
  const places = new Map<string, number[]>()
  for (let i = start; i < previous.length - end; i++) {
    const at = places.get(previous[i])
    if (at) at.push(i)
    else places.set(previous[i], [i])
  }
  let from = start
  for (let i = start; i < next.length - end; i++) {
    const at = places.get(next[i])?.find((place) => place >= from)
    if (at === undefined) continue
    aligned[i] = at
    from = at + 1
  }
  return aligned
}

/**
 * Where the block at `index` of `previous` is in `next`: the block it was kept
 * as, else the nearest one with the same text (it moved), else null: it is gone
 * and the scroll offset stays (AC 4).
 */
export function landingBlock(
  previous: readonly string[],
  next: readonly string[],
  index: number
): number | null {
  const kept = alignBlocks(previous, next).indexOf(index)
  if (kept !== -1) return kept
  let nearest: number | null = null
  next.forEach((block, i) => {
    if (block !== previous[index]) return
    if (nearest === null || Math.abs(i - index) < Math.abs(nearest - index)) nearest = i
  })
  return nearest
}

/** The block at the top of a rendered document's view. */
export interface PreviewPoint {
  /** The text of every block of the document it was read in. */
  blocks: readonly string[]
  /** The first block still in view, or null when the document has none. */
  index: number | null
  /** Its top edge, in pixels below the top of the view; negative once it is partly scrolled out. */
  offset: number
  scrollTop: number
}

/** Where the Source view was; Monaco's lines are all one height, so pixels name a line. */
export interface CodePoint {
  scrollTop: number
  scrollLeft: number
}

/**
 * What a panel tab remembers while its document is not on screen: another
 * session, another direction or the other view unmounts it. Mutable on purpose:
 * it changes on every scroll and draws nothing.
 */
export class ReadingMemory {
  private preview: PreviewPoint | null = null
  private code: CodePoint | null = null
  /** The last click whose heading or line was already brought into view. */
  private spent = 0

  previewPoint(): PreviewPoint | null {
    return this.preview
  }

  codePoint(): CodePoint | null {
    return this.code
  }

  savePreview(point: PreviewPoint): void {
    this.preview = point
  }

  saveCode(point: CodePoint): void {
    this.code = point
  }

  /** True until the click `seq` was followed: a later mount returns to the reading point instead. */
  pending(seq: number): boolean {
    return seq > this.spent
  }

  spend(seq: number): void {
    this.spent = Math.max(this.spent, seq)
  }
}
