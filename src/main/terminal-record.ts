import type { PersistedSession } from '../shared/config'
import type { SessionTask } from '../shared/tasks'

/**
 * What the app writes on a terminal it starts, so that a later run of the app
 * can take the terminal back: the session it belongs to, how its hooks reach
 * the app, and where Claude keeps its transcript (herdr-sessions design, D2).
 */
export interface TerminalRecord {
  session: Omit<PersistedSession, 'status'>
  /** The bearer token in the agent's environment; it lives as long as the agent. */
  token?: string
  /** The hook port the agent's settings pointed at when it started (HCS-32). */
  hookPort?: number
  claudeSessionId?: string
  transcriptPath?: string
}

export function encodeRecord(record: TerminalRecord): string {
  return JSON.stringify(record)
}

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

function taskOf(value: unknown): SessionTask | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { id, title } = value as Record<string, unknown>
  if (typeof id !== 'number' || !Number.isSafeInteger(id)) return undefined
  return { id, title: typeof title === 'string' ? title : null }
}

/**
 * Reads a record back, keeping every field that is usable: a terminal whose
 * record is partly broken still gets its row (HCS-18). Null when there is
 * nothing to read.
 */
export function decodeRecord(text: string | undefined): PartialRecord | null {
  if (text === undefined) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const record = parsed as Record<string, unknown>
  const session = (
    typeof record.session === 'object' && record.session !== null ? record.session : {}
  ) as Record<string, unknown>
  return {
    session: {
      id: str(session.id),
      agent: str(session.agent),
      title: str(session.title),
      cwd: str(session.cwd),
      command: str(session.command),
      followedPath: str(session.followedPath),
      task: taskOf(session.task)
    },
    token: str(record.token),
    hookPort: typeof record.hookPort === 'number' ? record.hookPort : undefined,
    claudeSessionId: str(record.claudeSessionId),
    transcriptPath: str(record.transcriptPath)
  }
}

export interface PartialRecord extends Omit<TerminalRecord, 'session'> {
  session: { [K in keyof TerminalRecord['session']]?: TerminalRecord['session'][K] }
}
