/**
 * hc's framed mode (herdr-core `schema/README.md`, "Framed mode"): every frame
 * is `[channel u32 LE][kind u8][len u32 LE][payload]`. Channel 0 carries
 * JSON-RPC, every other channel one terminal stream. Pure byte work.
 */

export const FRAME = { DATA: 0, CREDIT: 1, CLOSE: 2, RESIZE: 3 } as const

export const HEADER_BYTES = 9

/** hc's own ceiling; a longer length means the stream is not frames at all. */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024

export interface Frame {
  channel: number
  kind: number
  payload: Buffer
}

export function encodeFrame(channel: number, kind: number, payload: Uint8Array): Buffer {
  const frame = Buffer.allocUnsafe(HEADER_BYTES + payload.length)
  frame.writeUInt32LE(channel, 0)
  frame.writeUInt8(kind, 4)
  frame.writeUInt32LE(payload.length, 5)
  frame.set(payload, HEADER_BYTES)
  return frame
}

/** CREDIT: how many stream bytes the viewer has taken. */
export function creditPayload(bytes: number): Buffer {
  const payload = Buffer.allocUnsafe(4)
  payload.writeUInt32LE(bytes, 0)
  return payload
}

/** RESIZE: the viewer's size in cells. */
export function resizePayload(cols: number, rows: number): Buffer {
  const payload = Buffer.allocUnsafe(4)
  payload.writeUInt16LE(cols, 0)
  payload.writeUInt16LE(rows, 2)
  return payload
}

/**
 * Splits the byte stream of one connection. It starts in plain mode, one JSON
 * message per line, and switches to frames right after the `hello` reply, which
 * is always the first line (`hello` with `framed: true` is the first call).
 */
export class FrameDecoder {
  #chunks: Buffer[] = []
  #size = 0
  #framed = false

  /** The `hello` reply's line, then every complete frame, in order. Throws on a corrupt length. */
  push(chunk: Buffer): (string | Frame)[] {
    this.#chunks.push(chunk)
    this.#size += chunk.length
    const out: (string | Frame)[] = []
    if (!this.#framed) {
      const all = this.#join()
      const end = all.indexOf(0x0a)
      if (end === -1) return out
      out.push(all.toString('utf8', 0, end))
      this.#framed = true
      this.#keep(all.subarray(end + 1))
    }
    // Joined only when a whole frame may be there, so a large frame arriving
    // in many small reads is not copied once per read.
    while (this.#size >= HEADER_BYTES) {
      if (this.#chunks[0].length < HEADER_BYTES) this.#join()
      const length = this.#chunks[0].readUInt32LE(5)
      if (length > MAX_FRAME_BYTES) throw new Error(`hc sent a frame of ${length} bytes`)
      const total = HEADER_BYTES + length
      if (this.#size < total) return out
      const all = this.#join()
      out.push({
        channel: all.readUInt32LE(0),
        kind: all.readUInt8(4),
        payload: all.subarray(HEADER_BYTES, total)
      })
      this.#keep(all.subarray(total))
    }
    return out
  }

  #join(): Buffer {
    if (this.#chunks.length !== 1) this.#chunks = [Buffer.concat(this.#chunks)]
    return this.#chunks[0]
  }

  #keep(rest: Buffer): void {
    this.#chunks = rest.length === 0 ? [] : [rest]
    this.#size = rest.length
  }
}
