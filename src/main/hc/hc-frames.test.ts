import { describe, expect, it } from 'vitest'
import {
  creditPayload,
  encodeFrame,
  FRAME,
  FrameDecoder,
  HEADER_BYTES,
  MAX_FRAME_BYTES,
  resizePayload,
  type Frame
} from './hc-frames'

const text = (item: string | Frame): string =>
  typeof item === 'string' ? item : `${item.channel}/${item.kind}/${item.payload.toString()}`

describe('hc frames', () => {
  it('lays a frame out as channel, kind, length and payload, little endian', () => {
    expect([...encodeFrame(258, FRAME.CLOSE, Buffer.from('ab'))]).toEqual([
      2, 1, 0, 0, 2, 2, 0, 0, 0, 97, 98
    ])
    expect([...creditPayload(256)]).toEqual([0, 1, 0, 0])
    expect([...resizePayload(120, 40)]).toEqual([120, 0, 40, 0])
  })

  it('reads the hello line, then the frames that came with it', () => {
    const decoder = new FrameDecoder()
    const bytes = Buffer.concat([
      Buffer.from('{"id":1}\n'),
      encodeFrame(0, FRAME.DATA, Buffer.from('{"id":2}')),
      encodeFrame(7, FRAME.DATA, Buffer.from('out'))
    ])
    expect(decoder.push(bytes).map(text)).toEqual(['{"id":1}', '0/0/{"id":2}', '7/0/out'])
  })

  it('answers the same whatever the reads were cut into', () => {
    const bytes = Buffer.concat([
      Buffer.from('hello\n'),
      encodeFrame(1, FRAME.DATA, Buffer.alloc(300, 'x')),
      encodeFrame(2, FRAME.CLOSE, Buffer.alloc(0)),
      encodeFrame(1, FRAME.DATA, Buffer.from('é'))
    ])
    const whole = new FrameDecoder().push(bytes).map(text)
    for (const size of [1, 3, HEADER_BYTES, 64]) {
      const decoder = new FrameDecoder()
      const out: string[] = []
      for (let i = 0; i < bytes.length; i += size) {
        out.push(...decoder.push(bytes.subarray(i, i + size)).map(text))
      }
      expect(out).toEqual(whole)
    }
  })

  it('refuses a length no frame can have', () => {
    const decoder = new FrameDecoder()
    decoder.push(Buffer.from('hello\n'))
    const header = encodeFrame(1, FRAME.DATA, Buffer.alloc(0))
    header.writeUInt32LE(MAX_FRAME_BYTES + 1, 5)
    expect(() => decoder.push(header)).toThrow(/frame of/)
  })
})
