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
const says = (text: string, extra = {}): unknown => ({
  type: 'user',
  message: { role: 'user', content: text },
  ...extra
})
const interrupted = (text: string): unknown => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'text', text }] }
})
const command = says('<command-name>/model</command-name>\n<command-args></command-args>')
const output = says('<local-command-stdout>Set model</local-command-stdout>')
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
    ['a turn interrupted', [user, interrupted('[Request interrupted by user]')], 'waiting'],
    [
      'a turn interrupted in a tool',
      [assistant('tool_use'), user, interrupted('[Request interrupted by user for tool use]')],
      'waiting'
    ],
    [
      'a prompt after an interruption',
      [interrupted('[Request interrupted by user]'), user],
      'working'
    ],
    ['a command with no agent in it', [assistant('end_turn'), command, output], 'waiting'],
    ['one while a turn goes on', [user, assistant('tool_use'), command, output], 'working'],
    ['a command the agent answers', [assistant('end_turn'), command], 'working'],
    [
      'a shell line and a note of Claude Code',
      [
        assistant('end_turn'),
        says('<bash-input>ls</bash-input><bash-stdout>a</bash-stdout>'),
        says('note', { isMeta: true })
      ],
      'waiting'
    ],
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
