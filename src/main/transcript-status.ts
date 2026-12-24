import { open } from 'node:fs/promises'

/** Whether the agent's last turn is over (`waiting`) or still going (`working`). */
export type TurnState = 'waiting' | 'working'

/** Read first; most transcripts end their last turn well inside it. */
const FIRST_READ_BYTES = 256 * 1024
/** One tool result can fill the first read, so the search goes back this far. */
const MAX_READ_BYTES = 8 * 1024 * 1024

/** What Claude Code writes, as the user's, when a turn is interrupted (Esc). */
const INTERRUPTED = /^\[Request interrupted by user/
/** A slash command the user typed. One that Claude Code runs by itself leaves its output next. */
const COMMAND = /^\s*<command-(name|message)>/
const COMMAND_OUTPUT = /^\s*<local-command-(stdout|stderr)>/
/** A `!` shell line. */
const SHELL_LINE = /^\s*<bash-(input|stdout|stderr)>/

/** The words of an entry, without what tools answered. */
function textOf(message: unknown): string {
  const content = (message as { content?: unknown } | undefined)?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const text = content.find((part) => (part as { type?: unknown } | null)?.type === 'text')
  return String((text as { text?: unknown } | undefined)?.text ?? '')
}

/** What a user entry says: not all of them are a prompt the agent answers. */
function userTurn(message: unknown, isMeta: unknown): TurnState | 'command' | 'output' | null {
  const text = textOf(message)
  if (INTERRUPTED.test(text)) return 'waiting'
  if (COMMAND_OUTPUT.test(text)) return 'output'
  if (isMeta === true || SHELL_LINE.test(text)) return null
  return COMMAND.test(text) ? 'command' : 'working'
}

/**
 * What one transcript line says about the turn, or null for the entries that
 * say nothing about it. The format is not documented (spec, External
 * behavior), so only the entries seen to matter are read and every other is
 * skipped. A subagent's entries (`isSidechain`) are not the session's turn.
 */
function turnOf(line: string): TurnState | 'command' | 'output' | null {
  let entry: unknown
  try {
    entry = JSON.parse(line)
  } catch {
    // The line being written, or the one the read cut in half.
    return null
  }
  if (typeof entry !== 'object' || entry === null) return null
  const { type, subtype, isSidechain, isMeta, message } = entry as Record<string, unknown>
  if (isSidechain === true) return null
  if (type === 'system') return subtype === 'turn_duration' ? 'waiting' : null
  if (type === 'user') return userTurn(message, isMeta)
  if (type !== 'assistant') return null
  const stop = (message as { stop_reason?: unknown } | undefined)?.stop_reason
  return stop === 'end_turn' ? 'waiting' : 'working'
}

/** The state the end of a transcript shows, or null when no entry in it tells (HCS-10, HCS-11). */
export function turnFromTail(text: string): TurnState | null {
  const lines = text.split('\n')
  let answered = false // the command above ran without the agent
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() === '') continue
    const turn = turnOf(lines[i])
    if (turn === 'output') answered = true
    else if (turn === 'command') {
      if (!answered) return 'working'
      answered = false
    } else if (turn !== null) return turn
  }
  return null
}

/** `turnFromTail` over a file, read backwards in growing pieces. Rejects when unreadable. */
export async function readTurn(path: string): Promise<TurnState | null> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    for (let want = FIRST_READ_BYTES; ; want *= 4) {
      const length = Math.min(want, size, MAX_READ_BYTES)
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await file.read(buffer, 0, length, size - length)
      const turn = turnFromTail(buffer.toString('utf8', 0, bytesRead))
      if (turn !== null || length === size || length === MAX_READ_BYTES) return turn
    }
  } finally {
    await file.close()
  }
}
