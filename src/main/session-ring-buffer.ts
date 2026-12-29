/**
 * Bounded per-session scrollback. A detached session keeps running in main and
 * accumulates its PTY output here so that, on re-attach, the renderer can be
 * handed everything it missed (`snapshot()`) before the live stream resumes.
 *
 * Raw PTY bytes — ANSI escape sequences included — are stored verbatim so the
 * replay reproduces colours/cursor moves exactly when written back to xterm.
 * The buffer is capped on two axes (bytes and lines); whichever cap is hit
 * first, the *oldest* content is dropped and the recent tail is preserved.
 *
 * The line cap ignores the newlines that only bring the cursor back down after
 * a cursor-up `ESC[<n>A` (a spinner repainting its frame in place). Those bytes
 * still count against the byte cap. A trim relies on the same scan that counted
 * the lines, so it re-reads only the text it cuts.
 *
 * Everything trimmed off the head is folded into a `TerminalModeTracker`, and
 * `snapshot()` prepends the mode prefix it yields: a TUI sets the alternate
 * screen, mouse tracking and bracketed paste once at startup, so those
 * sequences are long gone by the time a session switch replays the buffer.
 *
 * The content is a deque of the appended chunks with running byte, newline and
 * line totals, so an append costs O(chunk + trimmed) whatever is retained
 * (PERF-01): trims walk from the head and never re-split or re-measure the
 * whole buffer.
 *
 * Pure (string ops only) and therefore fully unit-tested.
 */

import { TerminalModeTracker } from './terminal-mode-tracker'

export interface SessionRingBufferOptions {
  /** Hard cap on retained bytes (UTF-8); defaults to ~1 MB. */
  maxBytes?: number
  /** Hard cap on retained lines; defaults to ~5,000. Newlines cancelled by a cursor-up do not count. */
  maxLines?: number
}

const DEFAULT_MAX_BYTES = 1_000_000
const DEFAULT_MAX_LINES = 5_000

/** Dropped head slots are compacted away once they are this many and half the deque. */
const COMPACT_AFTER = 1024

// Both patterns are built from strings (not regex literals) so no raw control
// character lives in the source; they still target the ESC introducer, hence the
// no-control-regex exception.

/** Finds cursor-up moves `ESC[<n>A` (n optional) and newlines; the first one matched is the move's count. */
// eslint-disable-next-line no-control-regex
const ROW_MOVES = new RegExp('\\u001b\\[([0-9]*)A|\\n', 'g')

/**
 * Trailing text that could still grow into a cursor-up: a lone `ESC`, an
 * `ESC [`, or an `ESC [` with its digits so far. Carried to the next read so a
 * move cut across two chunks is counted once.
 */
// eslint-disable-next-line no-control-regex
const PARTIAL_CLIMB = new RegExp('\\u001b(?:\\[[0-9]*)?$')

/** Where a scan of the text left off, so the next read continues from there. */
interface LineScan {
  /** Rows climbed by `ESC[<n>A` and not yet paid back by a newline. */
  climbed: number
  /** Incomplete escape at the end of the text read so far. */
  carry: string
}

interface Chunk {
  text: string
  /** UTF-8 length of `text`. */
  bytes: number
  /** `'\n'` count of `text`, cancelled or not. */
  newlines: number
  /** Newlines in `text` that create a line, given the scan state where `text` starts. */
  lines: number
}

function countNewlines(text: string): number {
  let n = 0
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++
  return n
}

/**
 * Reads `text` after the state `from` and counts the newlines that create a
 * line. A `ESC[<n>A` adds `n` (`ESC[A` adds 1) to `climbed`; a newline pays
 * one back instead of creating a line. With `limit`, stops at the newline that
 * makes the `limit`-th line and returns `at`, the index just after it.
 * Without `limit`, `at` is `text.length`.
 */
function scanLines(
  from: LineScan,
  text: string,
  limit = Infinity
): { lines: number; at: number; state: LineScan } {
  const stream = from.carry + text
  let climbed = from.climbed
  let lines = 0
  ROW_MOVES.lastIndex = 0
  for (let m = ROW_MOVES.exec(stream); m !== null; m = ROW_MOVES.exec(stream)) {
    if (m[0] !== '\n') {
      climbed += Number(m[1]) || 1
    } else if (climbed > 0) {
      climbed--
    } else {
      lines++
      if (lines === limit) {
        return {
          lines,
          at: ROW_MOVES.lastIndex - from.carry.length,
          state: { climbed, carry: '' }
        }
      }
    }
  }
  return {
    lines,
    at: text.length,
    state: { climbed, carry: PARTIAL_CLIMB.exec(stream)?.[0] ?? '' }
  }
}

/**
 * Walks `text` by code point from the start until at least `need` UTF-8 bytes
 * are covered and returns the index reached. A surrogate pair counts its real
 * 4 bytes and is never split; a lone surrogate counts the 3 bytes of the
 * replacement character it encodes to (PERF-02).
 */
function walkUtf8(text: string, need: number): number {
  let i = 0
  let bytes = 0
  while (i < text.length && bytes < need) {
    const c = text.charCodeAt(i)
    if (c < 0x80) {
      bytes += 1
      i += 1
    } else if (c < 0x800) {
      bytes += 2
      i += 1
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      const pair = next >= 0xdc00 && next <= 0xdfff
      bytes += pair ? 4 : 3
      i += pair ? 2 : 1
    } else {
      bytes += 3
      i += 1
    }
  }
  return i
}

export class SessionRingBuffer {
  readonly maxBytes: number
  readonly maxLines: number
  /** Live chunks are `#chunks[#head..]`; slots before `#head` are dropped. */
  #chunks: Chunk[] = []
  #head = 0
  #bytes = 0
  #newlines = 0
  #lines = 0
  /** Scan state after the last text appended. */
  #tailScan: LineScan = { climbed: 0, carry: '' }
  /**
   * Scan state where the retained text starts. It reads the same stream as
   * `#tailScan`, at the head, so re-counting a cut gives the same numbers.
   */
  #headScan: LineScan = { climbed: 0, carry: '' }
  readonly #modes = new TerminalModeTracker()

  constructor(opts: SessionRingBufferOptions = {}) {
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
    this.maxLines = opts.maxLines ?? DEFAULT_MAX_LINES
  }

  /** Appends a raw PTY chunk, then drops oldest content past either cap. */
  append(chunk: string): void {
    if (chunk === '') return
    const scan = scanLines(this.#tailScan, chunk)
    this.#tailScan = scan.state
    const entry: Chunk = {
      text: chunk,
      bytes: Buffer.byteLength(chunk, 'utf8'),
      newlines: countNewlines(chunk),
      lines: scan.lines
    }
    this.#chunks.push(entry)
    this.#bytes += entry.bytes
    this.#newlines += entry.newlines
    this.#lines += entry.lines
    this.#trimToLines()
    this.#trimToBytes()
    if (this.#head > COMPACT_AFTER && this.#head > this.#chunks.length / 2) {
      this.#chunks.splice(0, this.#head)
      this.#head = 0
    }
  }

  /**
   * Full retained scrollback, ready to write straight back to a terminal: the
   * modes trimmed off the head first, then the content that survived. The live
   * chunks are joined once and kept as one, so a repeated attach costs O(1).
   */
  snapshot(): string {
    if (this.#chunks.length - this.#head > 1) {
      const text = this.#chunks
        .slice(this.#head)
        .map((c) => c.text)
        .join('')
      this.#chunks = [{ text, bytes: this.#bytes, newlines: this.#newlines, lines: this.#lines }]
      this.#head = 0
    }
    return this.#modes.prefix() + (this.#chunks[this.#head]?.text ?? '')
  }

  /** The last `lines` lines, for a card's last-output preview. */
  tail(lines: number): string {
    if (lines <= 0 || this.#head >= this.#chunks.length) return ''
    // The last `lines` lines are everything after the `lines`-th newline from the end.
    const parts: string[] = []
    let need = lines
    for (let k = this.#chunks.length - 1; k >= this.#head; k--) {
      const { text, newlines } = this.#chunks[k]
      if (newlines < need) {
        parts.push(text)
        need -= newlines
        continue
      }
      let at = text.length
      for (let n = 0; n < need; n++) at = text.lastIndexOf('\n', at - 1)
      parts.push(text.slice(at + 1))
      break
    }
    return parts.reverse().join('')
  }

  /**
   * Drop oldest lines, keeping the most recent `maxLines`. Only the newlines
   * that create a line are counted; the cut lands just after the newline that
   * would make one line too many, so the retained head starts on a line break.
   */
  #trimToLines(): void {
    let excess = this.#lines + 1 - this.maxLines
    if (excess <= 0) return
    const dropped: string[] = []
    while (excess > 0) {
      const head = this.#chunks[this.#head]
      if (head.lines < excess) {
        excess -= head.lines
        this.#dropHead(dropped)
        continue
      }
      const { at } = scanLines(this.#headScan, head.text, excess)
      this.#cutHead(at, dropped)
      excess = 0
    }
    this.#modes.feed(dropped.join(''))
  }

  /**
   * Drop oldest bytes until under `maxBytes`. The cut is advanced to the next
   * line boundary so the retained head starts cleanly rather than mid-escape;
   * with no newline left it stays where the excess ran out. Byte trimming
   * counts every newline, cancelled or not.
   */
  #trimToBytes(): void {
    let excess = this.#bytes - this.maxBytes
    if (excess <= 0) return
    const dropped: string[] = []
    // Chunks the excess covers whole fall off without being scanned.
    while (this.#head < this.#chunks.length && this.#chunks[this.#head].bytes <= excess) {
      excess -= this.#chunks[this.#head].bytes
      this.#dropHead(dropped)
    }
    if (this.#head < this.#chunks.length) {
      const head = this.#chunks[this.#head]
      const walked = walkUtf8(head.text, excess)
      const walkedNewlines = countNewlines(head.text.slice(0, walked))
      if (this.#newlines === walkedNewlines) {
        // No line boundary after the walk point anywhere: cut right there.
        this.#cutHead(walked, dropped)
      } else if (head.newlines > walkedNewlines) {
        this.#cutHead(head.text.indexOf('\n', walked) + 1, dropped)
      } else {
        this.#dropHead(dropped)
        while (this.#chunks[this.#head].newlines === 0) this.#dropHead(dropped)
        this.#cutHead(this.#chunks[this.#head].text.indexOf('\n') + 1, dropped)
      }
    }
    this.#modes.feed(dropped.join(''))
  }

  /** Drops the whole head chunk, collecting its text for the mode tracker. */
  #dropHead(dropped: string[]): void {
    const head = this.#chunks[this.#head]
    this.#headScan = scanLines(this.#headScan, head.text).state
    this.#head++
    this.#bytes -= head.bytes
    this.#newlines -= head.newlines
    this.#lines -= head.lines
    dropped.push(head.text)
  }

  /** Drops the head chunk's first `at` UTF-16 units, collecting them. */
  #cutHead(at: number, dropped: string[]): void {
    const head = this.#chunks[this.#head]
    if (at <= 0) return
    if (at >= head.text.length) {
      this.#dropHead(dropped)
      return
    }
    const cut = head.text.slice(0, at)
    const bytes = Buffer.byteLength(cut, 'utf8')
    const newlines = countNewlines(cut)
    const scan = scanLines(this.#headScan, cut)
    this.#headScan = scan.state
    this.#chunks[this.#head] = {
      text: head.text.slice(at),
      bytes: head.bytes - bytes,
      newlines: head.newlines - newlines,
      lines: head.lines - scan.lines
    }
    this.#bytes -= bytes
    this.#newlines -= newlines
    this.#lines -= scan.lines
    dropped.push(cut)
  }
}
