import { describe, expect, it } from 'vitest'
import { decodeRecord, encodeRecord, type TerminalRecord } from './terminal-record'

const RECORD: TerminalRecord = {
  session: {
    id: 's1',
    agent: 'Claude',
    cwd: '/work/é',
    title: 'Título "com aspas"',
    task: { id: 7, title: null }
  },
  token: 'tok',
  hookPort: 4000,
  claudeSessionId: 'c1',
  transcriptPath: '/t.jsonl'
}

describe('terminal records', () => {
  it('come back as they were written', () => {
    expect(decodeRecord(encodeRecord(RECORD))).toEqual(RECORD)
  })

  it.each([undefined, '', 'nope', '1', 'null'])('are null for %j', (text) => {
    expect(decodeRecord(text)).toBeNull()
  })

  it('keep what is usable of a broken one (HCS-18)', () => {
    const text = JSON.stringify({
      session: { id: 5, title: 'Kept', task: { id: 'x' } },
      token: '',
      hookPort: '4000'
    })
    const record = decodeRecord(text)!
    expect(record.session.title).toBe('Kept')
    expect(record.session.id).toBeUndefined()
    expect(record.session.task).toBeUndefined()
    expect(record.token).toBeUndefined()
    expect(record.hookPort).toBeUndefined()
    expect(decodeRecord('{}')!.session.title).toBeUndefined()
  })
})
