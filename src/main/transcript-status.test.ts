import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readTurn, turnFromTail } from './transcript-status'

const lines = (...entries: unknown[]): string =>
  entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
const assistant = (stop_reason: string | null, extra = {}): unknown => ({
  type: 'assistant',
  message: { stop_reason },
  ...extra
})
const user = { type: 'user', message: { role: 'user', content: 'go' } }
const turnDuration = { type: 'system', subtype: 'turn_duration' }
const noise = [
  { type: 'attachment' },
  { type: 'api-request' },
  { type: 'system', subtype: 'other' }
]

describe('turnFromTail (HCS-10, HCS-11)', () => {
  it.each([
    ['an ended turn', [user, assistant('end_turn'), turnDuration], 'waiting'],
    ['an ended turn with no duration entry', [user, assistant('end_turn')], 'waiting'],
    ['a tool call', [turnDuration, user, assistant('tool_use')], 'working'],
    ['a tool result', [assistant('tool_use'), user], 'working'],
    ['a new prompt after an ended turn', [assistant('end_turn'), turnDuration, user], 'working'],
    ['an answer being written', [user, assistant(null)], 'working'],
    ['entries it does not know after the end', [assistant('end_turn'), ...noise], 'waiting'],
    [
      "a subagent's entries after the end",
      [assistant('end_turn'), assistant('tool_use', { isSidechain: true })],
      'waiting'
    ]
  ])('%s', (_, entries, turn) => {
    expect(turnFromTail(lines(...entries))).toBe(turn)
  })

  it('answers null when no entry tells', () => {
    expect(turnFromTail('')).toBeNull()
    expect(turnFromTail(lines(...noise))).toBeNull()
  })

  it('skips a line cut short at either end', () => {
    expect(turnFromTail(`_reason":"tool_use"}}\n${lines(assistant('end_turn'))}{"type":"us`)).toBe(
      'waiting'
    )
  })
})

describe('readTurn', () => {
  const dir = mkdtempSync(join(tmpdir(), 'transcript-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('looks further back when a long tool result fills the end', async () => {
    const path = join(dir, 'long.jsonl')
    const big = { type: 'attachment', text: 'x'.repeat(600 * 1024) }
    writeFileSync(path, lines(user, assistant('end_turn'), big))
    await expect(readTurn(path)).resolves.toBe('waiting')
  })

  it('answers null for an empty file and rejects for a missing one', async () => {
    const path = join(dir, 'empty.jsonl')
    writeFileSync(path, '')
    await expect(readTurn(path)).resolves.toBeNull()
    await expect(readTurn(join(dir, 'none.jsonl'))).rejects.toThrow()
  })
})
