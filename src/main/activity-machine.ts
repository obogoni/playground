/**
 * Folds Claude Code's lifecycle-hook events into what a session's agent is
 * doing (AD-019). Pure: no I/O and no timers. The event's time is a parameter
 * (`Date.now()` only as its default), so every row is a unit test with a fixed
 * clock. The spec's Transition Table is the whole contract, and every row is a
 * unit test.
 *
 * Two rules shape everything here:
 *
 * 1. **Never invent a state.** A session holds no activity until an event sets
 *    one, and an event this module does not consume returns the state it was
 *    given, by reference, so the caller can skip an emit (ACTV-06, ACTV-13).
 * 2. **Never derive a false "your turn".** Where the hooks are silent, the last
 *    state stands rather than being guessed forward. A user interrupt fires
 *    nothing (documented); the transcript tells it ({@link applyInterrupt}).
 */

import { isDeepStrictEqual } from 'node:util'
import type { ActivityState, SessionActivity, SubagentActivity } from '../shared/config'

/** A live subagent as the machine keeps it; `asking` is derived from `askedBy`. */
type LiveSubagent = Omit<SubagentActivity, 'asking'>

export interface MachineState {
  view: SessionActivity
  /**
   * The live subagents, in the order they started; their count is `view.subagents`.
   * `asking` is not kept here: {@link showSubagents} derives it from `askedBy`.
   */
  subagents: LiveSubagent[]
  /** State to restore when the compaction that interrupted it finishes. */
  beforeCompact?: ActivityState
  /**
   * Ids the main agent's last `Stop` listed in `background_tasks`: subagents and
   * shells still running, whose results will wake it again. Absent until a
   * `Stop` carries the list (it is undocumented; measured on Claude Code 2.1.283).
   */
  background?: string[]
  /**
   * Background subagents that stopped but whose result has not reached the
   * main agent yet. It arrives as a `<task-notification>` prompt a few
   * milliseconds after a `Stop` that already lists nothing (measured).
   */
  owed?: string[]
  /** Whether the main agent's turn has ended: set by its `Stop`, cleared by its next act. */
  mainStopped?: boolean
  /**
   * Who asked the question on screen: `agent_id`s, or {@link MAIN}. Only their
   * own next act answers it (ASUB-07, ASUB-08). Empty or absent means the asker
   * is unknown, and any event moves the state on, as before.
   */
  askedBy?: string[]
}

/** The sender of a hook that carries no `agent_id`: the main agent. */
const MAIN = 'main'

const TOOL_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']
const QUESTION_EVENTS = ['PermissionRequest', 'Elicitation']
/** Events that start over from nothing, whatever was pending. */
const RESET_EVENTS = ['SessionStart', 'SessionEnd']

interface BackgroundTask {
  id: string
  type: string
  description?: unknown
  agent_type?: unknown
}

/**
 * How Claude Code describes the watch it keeps on an artifact the session
 * created or opened (measured on 2.1.358). Its type is `monitor`, shared with
 * monitors the agent runs, so only the description tells it apart.
 */
const ARTIFACT_WATCH = /^live updates for artifact\b/

/** Notification types that mean the agent is blocked on the user. */
const APPROVAL_NOTIFICATIONS = ['permission_prompt']
const INPUT_NOTIFICATIONS = ['elicitation_dialog', 'elicitation_url_dialog']

/**
 * SessionEnd reasons that do NOT mean the agent is gone: the CLI stays up and a
 * new session begins at its prompt, so the agent is waiting on the user.
 *
 * It waits rather than merely keeping its old state because **`SessionStart`
 * never reaches an http hook** — measured on Claude Code 2.1.273, both at launch
 * and mid-session after `/clear`: the same event delivered to a `command` hook
 * and not to an `http` one. So nothing else would ever correct the state.
 */
const CONTINUING_END_REASONS = ['clear', 'resume']

function str(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key]
  return typeof value === 'string' ? value : undefined
}

/** A non-empty string, or `undefined`: an empty text counts as absent. */
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function backgroundTasks(payload: Record<string, unknown>): BackgroundTask[] | undefined {
  const value = payload.background_tasks
  if (!Array.isArray(value)) return undefined
  return value.filter(
    (task): task is BackgroundTask =>
      typeof task === 'object' &&
      task !== null &&
      typeof (task as Record<string, unknown>).id === 'string' &&
      typeof (task as Record<string, unknown>).type === 'string'
  )
}

/**
 * A watch on an artifact lasts as long as the session and only listens for
 * comments and new versions: it is not work the turn is waiting on (ASUB-19).
 */
function isArtifactWatch(task: BackgroundTask): boolean {
  return (
    task.type === 'monitor' &&
    typeof task.description === 'string' &&
    ARTIFACT_WATCH.test(task.description)
  )
}

/** Build the next state, keeping the private fields and dropping stale detail. */
function to(
  state: MachineState | null,
  next: ActivityState,
  detail: { tool?: string; error?: string } = {}
): MachineState {
  const subagents = state?.subagents ?? []
  return {
    ...state,
    view: {
      state: next,
      subagents: subagents.length,
      ...(detail.tool ? { tool: detail.tool } : {}),
      ...(detail.error ? { error: detail.error } : {})
    },
    subagents
  }
}

/** Same state and detail, with a different subagent list. */
function withSubagents(state: MachineState, subagents: LiveSubagent[]): MachineState {
  return {
    ...state,
    view: { ...state.view, subagents: subagents.length },
    subagents
  }
}

/**
 * The only place that writes the subagent list into the `view`, so it stays
 * right even when {@link attribute} keeps the view from before a question
 * (ASUB-07). A list with no entries leaves the field out.
 */
function showSubagents(state: MachineState): MachineState {
  const view = { ...state.view }
  if (state.subagents.length === 0) {
    delete view.liveSubagents
  } else {
    view.liveSubagents = state.subagents.map((entry) =>
      state.askedBy?.includes(entry.id) ? { ...entry, asking: true as const } : { ...entry }
    )
  }
  return { ...state, view }
}

/**
 * A subagent's own tool event sets or clears the tool on its entry only, and
 * never on the main agent's view. `Elicitation` leaves the tool alone: its
 * question comes from a tool that is still running.
 */
function withSubagentTool(
  state: MachineState,
  event: string,
  sender: string,
  payload: Record<string, unknown>
): MachineState {
  const sets = event === 'PreToolUse' || event === 'PermissionRequest'
  const clears = event === 'PostToolUse' || event === 'PostToolUseFailure'
  if ((!sets && !clears) || !state.subagents.some((entry) => entry.id === sender)) return state
  const tool = text(payload.tool_name)
  return {
    ...state,
    subagents: state.subagents.map((entry) => {
      if (entry.id !== sender) return entry
      const copy = { ...entry }
      if (clears || tool === undefined) delete copy.tool
      else copy.tool = tool
      return copy
    })
  }
}

export function applyHookEvent(
  state: MachineState | null,
  payload: Record<string, unknown>,
  now: number = Date.now()
): MachineState | null {
  const event = str(payload, 'hook_event_name')
  if (event === undefined) return state
  const sender = str(payload, 'agent_id') ?? MAIN
  // Claude Code's side agents (prompt suggestion, session recap) run tools with
  // an agent_id that never started as a subagent; they are not the session's work.
  if (
    TOOL_EVENTS.includes(event) &&
    sender !== MAIN &&
    !state?.subagents.some((entry) => entry.id === sender)
  ) {
    return state
  }
  const next = applyEvent(state, event, payload, now)
  const acted =
    next !== null &&
    sender === MAIN &&
    (event === 'UserPromptSubmit' || TOOL_EVENTS.includes(event))
      ? { ...next, mainStopped: false }
      : next
  const result = attribute(state, acted, event, sender)
  if (result === null || result === state) return result
  return showSubagents(withSubagentTool(result, event, sender, payload))
}

function isBlocked(state: MachineState | null): boolean {
  return state?.view.state === 'needs-approval' || state?.view.state === 'needs-input'
}

function withoutAskers(state: MachineState): MachineState {
  return state.askedBy === undefined ? state : { ...state, askedBy: undefined }
}

/**
 * Keeps a question on screen until the agent that asked moves (ASUB-07,
 * ASUB-08). While it is pending, anyone else's event still updates the
 * bookkeeping — subagents, background, owed results — but not the view.
 * Notifications are nobody's act: they repeat the question or report idleness.
 */
function attribute(
  before: MachineState | null,
  next: MachineState | null,
  event: string,
  sender: string
): MachineState | null {
  if (next === null || next === before || RESET_EVENTS.includes(event)) return next
  const askers = before?.askedBy ?? []
  if (QUESTION_EVENTS.includes(event)) {
    return { ...next, askedBy: askers.includes(sender) ? askers : [...askers, sender] }
  }
  if (before === null || !isBlocked(before) || askers.length === 0) {
    return isBlocked(next) ? next : withoutAskers(next)
  }
  const remaining = event === 'Notification' ? askers : askers.filter((id) => id !== sender)
  if (remaining.length > 0) {
    return { ...next, view: { ...before.view, subagents: next.view.subagents }, askedBy: remaining }
  }
  // The asker acted, so the question is answered. Its tool event or answer maps
  // as usual; its SubagentStop maps to nothing, so it settles here.
  return withoutAskers(
    event === 'SubagentStop' ? to(next, stillBusy(next) ? 'working' : 'waiting') : next
  )
}

/** Whether work is still going on once a question is answered (ASUB-08). */
function stillBusy(state: MachineState): boolean {
  return !state.mainStopped || backgroundBusy(state) || (state.owed ?? []).length > 0
}

/** What the last `Stop` listed, or without a list, the live subagents (ASUB-16). */
function backgroundBusy(state: MachineState | null): boolean {
  return state?.background !== undefined
    ? state.background.length > 0
    : (state?.subagents.length ?? 0) > 0
}

function applyEvent(
  state: MachineState | null,
  event: string,
  payload: Record<string, unknown>,
  now: number
): MachineState | null {
  switch (event) {
    case 'SessionStart':
      // Currently unreachable: Claude Code 2.1.273 does not deliver SessionStart
      // to http hooks (see CONTINUING_END_REASONS). Kept because it is the
      // correct mapping the day it does, and because a session that never
      // reports simply shows `running`, which is the documented degrade path.
      // A compaction re-starts the session mid-turn; the turn is still running,
      // and PostCompact is what resumes it.
      return str(payload, 'source') === 'compact' ? state : to(null, 'waiting')
    case 'UserPromptSubmit':
      return withResultDelivered(to(state, 'working'), str(payload, 'prompt'))
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'ElicitationResult':
      return to(state, 'working')
    case 'PreToolUse':
      return to(state, 'working', { tool: str(payload, 'tool_name') })
    case 'PermissionRequest':
      return to(state, 'needs-approval', { tool: str(payload, 'tool_name') })
    case 'Elicitation':
      return to(state, 'needs-input')
    case 'Stop':
      return applyStop(state, backgroundTasks(payload), now)
    case 'StopFailure':
      return to(state, 'error', { error: str(payload, 'error') })
    case 'Notification':
      return applyNotification(state, str(payload, 'notification_type'))
    case 'PreCompact':
      return { ...to(state, 'compacting'), beforeCompact: state?.view.state }
    case 'PostCompact':
      // Nothing to restore means the app attached mid-compaction; working is the
      // cheap error (a stale "your turn" is the expensive one).
      return to(state, state?.beforeCompact ?? 'working')
    case 'SubagentStart':
      return startSubagent(state, str(payload, 'agent_id'), text(payload.agent_type), now)
    case 'SubagentStop':
      return applySubagentStop(state, payload)
    case 'SessionEnd':
      return CONTINUING_END_REASONS.includes(str(payload, 'reason') ?? '')
        ? to(null, 'waiting')
        : to(null, 'exited')
    default:
      return state
  }
}

function applyNotification(
  state: MachineState | null,
  type: string | undefined
): MachineState | null {
  if (type === undefined) return state
  if (APPROVAL_NOTIFICATIONS.includes(type)) return to(state, 'needs-approval')
  if (INPUT_NOTIFICATIONS.includes(type)) return to(state, 'needs-input')
  if (type === 'idle_prompt') return applyIdlePrompt(state)
  return state
}

/**
 * The main agent ended a turn. Background work it started wakes it again with
 * its result, so the turn is the user's only when its `background_tasks` lists
 * nothing still running, subagents and shells alike (ASUB-01, ASUB-03), an
 * artifact watch aside (ASUB-19). The list is also the truth about live
 * subagents, so it replaces the counted set (ASUB-17). A `Stop` without the
 * list — an older Claude Code — falls back to the counted subagents (ASUB-16).
 */
function applyStop(
  state: MachineState | null,
  tasks: BackgroundTask[] | undefined,
  now: number
): MachineState {
  const owing = (state?.owed ?? []).length > 0
  if (tasks === undefined) {
    const busy = owing || (state?.subagents.length ?? 0) > 0
    return { ...to(state, busy ? 'working' : 'waiting'), background: undefined, mainStopped: true }
  }
  const background = tasks.filter((task) => !isArtifactWatch(task)).map((task) => task.id)
  const cited = tasks.filter((task) => task.type === 'subagent')
  const current = state?.subagents ?? []
  // Those already live keep their order and their start; the newly cited join at the end.
  const kept = current
    .filter((entry) => cited.some((task) => task.id === entry.id))
    .map((entry) => describedBy(entry, cited.find((task) => task.id === entry.id)!))
  const added = cited
    .filter((task) => !current.some((entry) => entry.id === task.id))
    .map((task) => describedBy({ id: task.id, startedAt: now }, task))
  const next = to(state, owing || background.length > 0 ? 'working' : 'waiting')
  return { ...withSubagents(next, [...kept, ...added]), background, mainStopped: true }
}

/**
 * The task's description becomes the label, and a missing type takes the task's
 * `agent_type`. A description that is absent or empty keeps the label known so far.
 */
function describedBy(entry: LiveSubagent, task: BackgroundTask): LiveSubagent {
  const type = entry.type ?? text(task.agent_type)
  const label = text(task.description) ?? entry.label
  return {
    ...entry,
    ...(type ? { type } : {}),
    ...(label ? { label } : {})
  }
}

/**
 * A background subagent stopping is still listed in its own `SubagentStop`,
 * and its result will wake the main agent once more: until that result is
 * delivered, the job is not over (ASUB-14). Side agents and foreground
 * subagents are not listed, so they owe nothing.
 */
function applySubagentStop(
  state: MachineState | null,
  payload: Record<string, unknown>
): MachineState | null {
  const agentId = str(payload, 'agent_id')
  const next = stopSubagent(state, agentId)
  if (next === null || agentId === undefined) return next
  const listed = backgroundTasks(payload)?.some(
    (task) => task.id === agentId && task.type === 'subagent'
  )
  const owed = next.owed ?? []
  return listed && !owed.includes(agentId) ? { ...next, owed: [...owed, agentId] } : next
}

/** A `<task-notification>` prompt delivers the result of the task it names (ASUB-15). */
function withResultDelivered(state: MachineState, prompt: string | undefined): MachineState {
  if (prompt === undefined || state.owed === undefined) return state
  const owed = state.owed.filter((id) => !prompt.includes(`<task-id>${id}</task-id>`))
  return owed.length === state.owed.length ? state : { ...state, owed }
}

/**
 * `idle_prompt` fires 60 s after the main agent stops even while background
 * work runs (measured), so it means "your turn" only when the last `Stop`
 * listed nothing — or, without a list, when no subagent is live (ASUB-05,
 * ASUB-16). It does not come after an interrupt: see {@link applyInterrupt}.
 */
function applyIdlePrompt(state: MachineState | null): MachineState | null {
  // A result still owed at this point was lost; waiting is the recovery.
  return backgroundBusy(state) ? state : { ...withSubagents(to(state, 'waiting'), []), owed: [] }
}

/** A subagent starting: added to the end of the list, unless it is already there. */
function startSubagent(
  state: MachineState | null,
  agentId: string | undefined,
  type: string | undefined,
  now: number
): MachineState | null {
  if (state === null || agentId === undefined) return state
  if (state.subagents.some((entry) => entry.id === agentId)) return state
  const entry: LiveSubagent = { id: agentId, ...(type ? { type } : {}), startedAt: now }
  return withSubagents(state, [...state.subagents, entry])
}

/** A subagent stopping: it leaves the list; one not in the list changes nothing. */
function stopSubagent(
  state: MachineState | null,
  agentId: string | undefined
): MachineState | null {
  if (state === null || agentId === undefined) return state
  if (!state.subagents.some((entry) => entry.id === agentId)) return state
  return withSubagents(
    state,
    state.subagents.filter((entry) => entry.id !== agentId)
  )
}

/**
 * The user typed into a session that is blocked on them. No hook fires between
 * a permission being granted and the approved tool finishing, so the keystroke
 * that answered the dialog is the only signal that work resumed (ACTV-12).
 */
export function applyKeystroke(state: MachineState | null): MachineState | null {
  if (state === null) return state
  const blocked = state.view.state === 'needs-approval' || state.view.state === 'needs-input'
  return blocked ? showSubagents(withoutAskers(to(state, 'working'))) : state
}

/**
 * The transcript shows the turn was interrupted (Esc), which no hook tells
 * (ACTV-28). The agents the turn was waiting on end with it, but background
 * work goes on and wakes the main agent again, so with some listed the session
 * is still busy (ASUB-03). A turn that had already ended was not interrupted.
 */
export function applyInterrupt(state: MachineState | null): MachineState | null {
  if (state?.view.state !== 'working' || state.mainStopped) return state
  if ((state.background ?? []).length > 0) {
    return showSubagents({ ...to(state, 'working'), mainStopped: true })
  }
  return showSubagents({ ...withSubagents(to(state, 'waiting'), []), owed: [], mainStopped: true })
}

/** Whether two views would render identically — the ACTV-06 emit gate. */
export function sameView(a: SessionActivity | null, b: SessionActivity | null): boolean {
  if (a === null || b === null) return a === b
  return (
    a.state === b.state &&
    a.tool === b.tool &&
    a.subagents === b.subagents &&
    a.error === b.error &&
    isDeepStrictEqual(a.liveSubagents, b.liveSubagents)
  )
}

/**
 * The state of a session taken back after the app restarted, read from its
 * transcript (HCS-10). What was pending is unknown, so nothing else is held.
 */
export function recoveredState(turn: 'waiting' | 'working'): MachineState {
  return { ...to(null, turn), mainStopped: turn === 'waiting' }
}
