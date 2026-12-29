import type { JSX, KeyboardEvent, MouseEvent } from 'react'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { AgentDef } from '../../../shared/agents'
import type { SessionView } from '../../../shared/config'
import type { PromptEntry } from '../../../shared/prompt-template'
import type { PinnedTaskView, SessionTask } from '../../../shared/tasks'
import type { PeriodTaskChoice, TimeSnapshot } from '../../../shared/time'
import type { WorkspaceNode } from '../../../shared/tree'
import { workCwdOf } from '../../../shared/worktree-match'
import { agentTileStyle } from '../lib/agent-color'
import {
  adjacentRowId,
  buildRailGroups,
  flatRows,
  headerCounts,
  railRowEqual,
  statusClass,
  type RailGroup,
  type RailRow,
  type RowAction,
  type RowStatus
} from '../lib/rail-groups'
import { badgeTypeOf, stateClass, typeClass } from '../lib/task-pills'
import { timeIndex } from '../lib/time-index'
import { useLatestCallback } from '../lib/use-latest-callback'
import { Icon } from './Icon'
import { PerfProfiler } from './PerfProfiler'
import { PresetMenu, type PickablePreset } from './PresetMenu'
import { TaskPicker } from './TaskPicker'
import { SessionClock, TotalClock } from './TimeCounter'
import { SubagentTree } from './SubagentTree'
import './SessionRail.css'

/** Above this many live sessions the rail warns about resource use (AGCF-06). */
const CONCURRENCY_WARN_AT = 4

interface SessionRailProps {
  sessions: SessionView[]
  tree: WorkspaceNode[]
  agents: AgentDef[]
  tasks: PinnedTaskView[]
  /** Time snapshot for the row counters and group totals (TIME-22, TIME-26, TIME-27). */
  time: TimeSnapshot
  selectedId: string | null
  onSelect: (id: string) => void
  onStop: (id: string) => void
  onRespawn: (id: string) => void
  onRemove: (id: string) => void
  onNew: () => void
  /** A preset picked from the split button's menu (PRST-18). */
  onPickPreset: (entry: PickablePreset, prompts: PromptEntry[]) => void
  /** The menu's Manage presets… (PRST-37). */
  onManagePresets: () => void
  /** Links a session to a task, or back to its branch with null (HTSK-19). */
  onSetTask: (id: string, task: SessionTask | null) => void
}

/** A row's context menu, or the picker it opened, at the pointer. */
interface RowMenu {
  sessionId: string
  x: number
  y: number
}

/** 344px master list (rail v2): header + one card per task group, one row per
 *  session. Every label, status, tooltip and action set comes from
 *  `buildRailGroups` — this component decides nothing. */
export function SessionRail({
  sessions,
  tree,
  agents,
  tasks,
  time,
  selectedId,
  onSelect: onSelectProp,
  onStop: onStopProp,
  onRespawn: onRespawnProp,
  onRemove: onRemoveProp,
  onNew,
  onPickPreset,
  onManagePresets,
  onSetTask
}: SessionRailProps): JSX.Element {
  const { running: runningCount, working, needYou } = headerCounts(sessions)
  const groups = buildRailGroups(sessions, tree, tasks)
  const rows = flatRows(groups)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const rowRefs = useRef(new Map<string, HTMLDivElement>())
  const [menu, setMenu] = useState<RowMenu | null>(null)
  const [picker, setPicker] = useState<RowMenu | null>(null)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const closePresets = useLatestCallback((): void => setPresetsOpen(false))
  // Every function a row receives keeps one identity across renders, so the
  // memoized row can ignore function props in its comparator (PERF-09).
  const onSelect = useLatestCallback(onSelectProp)
  const onStop = useLatestCallback(onStopProp)
  const onRespawn = useLatestCallback(onRespawnProp)
  const onRemove = useLatestCallback(onRemoveProp)

  // Any click or Escape dismisses the row menu, as in the sidebar and the
  // commit list. The menu renders outside the row: RAIL-12 allows no new
  // control on a row.
  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null)
    }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const openMenu = useLatestCallback((event: MouseEvent, id: string): void => {
    event.preventDefault()
    setPicker(null)
    setMenu({ sessionId: id, x: event.clientX, y: event.clientY })
  })

  // A session picker has no No task; From branch removes the link (HTSK-13).
  const chooseTask = (sessionId: string, choice: PeriodTaskChoice): void => {
    setPicker(null)
    onSetTask(sessionId, choice.kind === 'task' ? { id: choice.id, title: choice.title } : null)
  }

  // Roving tabIndex: the focused row is the rail's single tab stop. It follows
  // the selection until an arrow key moves it, and falls back to the first row.
  const held = (id: string | null): boolean => id !== null && rows.some((row) => row.id === id)
  const tabStopId = held(focusedId)
    ? focusedId
    : held(selectedId)
      ? selectedId
      : (rows[0]?.id ?? null)

  const registerRow = useLatestCallback((id: string, node: HTMLDivElement | null): void => {
    if (node) rowRefs.current.set(id, node)
    else rowRefs.current.delete(id)
  })

  // Arrows move focus only — the active session, and therefore the TerminalPane
  // mount, is untouched until Enter or Space (RAIL-21, RAIL-22, RAIL-23).
  const onRowKeyDown = useLatestCallback(
    (event: KeyboardEvent<HTMLDivElement>, id: string): void => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const next = adjacentRowId(groups, id, event.key === 'ArrowDown' ? 1 : -1)
        if (next === null) return
        setFocusedId(next)
        rowRefs.current.get(next)?.focus()
        return
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        onSelect(id)
      }
    }
  )

  return (
    <PerfProfiler name="SessionRail">
      <aside className="session-rail">
        <header className="session-rail-header">
          <div className="session-rail-title-row">
            <span className="session-rail-title">AGENTS</span>
            <span className="session-rail-count">
              {runningCount} running
              {working > 0 && <span className="working"> · {working} working</span>}
              {needYou > 0 && <span className="need-you"> · {needYou} need you</span>}
            </span>
          </div>
          {/* Split button (PRST-18): the main part opens New Session as before,
              the arrow opens the preset menu anchored under it. */}
          <div className="session-rail-new-split">
            <button type="button" className="session-rail-new" onClick={onNew}>
              <Icon name="plus" size={14} strokeWidth={2.2} /> New session
            </button>
            <button
              type="button"
              className="session-rail-new-arrow"
              aria-haspopup="menu"
              aria-expanded={presetsOpen}
              aria-label="Agent presets"
              onClick={(event) => {
                // The menu's outside-click listener is attached while this very
                // click is still bubbling; stopping it keeps the menu open.
                event.stopPropagation()
                setPresetsOpen((open) => !open)
              }}
            >
              <Icon name="chevron-down" size={14} strokeWidth={2.2} />
            </button>
            {presetsOpen && (
              <PresetMenu
                agents={agents}
                onPick={onPickPreset}
                onManage={onManagePresets}
                onClose={closePresets}
              />
            )}
          </div>
        </header>
        {runningCount >= CONCURRENCY_WARN_AT && (
          <div className="session-rail-warning" role="status">
            <Icon name="alert" size={14} />
            <span>
              {runningCount} live sessions — each is a real OS process consuming resources.
            </span>
          </div>
        )}
        <div className="session-rail-list" role="listbox" aria-label="Agent sessions">
          {groups.length === 0 ? (
            <div className="session-rail-empty">No sessions yet.</div>
          ) : (
            groups.map((group) => (
              <TaskGroupCard
                key={group.key}
                group={group}
                agents={agents}
                time={time}
                selectedId={selectedId}
                tabStopId={tabStopId}
                registerRow={registerRow}
                onRowKeyDown={onRowKeyDown}
                onSelect={onSelect}
                onStop={onStop}
                onRespawn={onRespawn}
                onRemove={onRemove}
                onMenu={openMenu}
              />
            ))
          )}
        </div>
        {menu && (
          <div className="rail-ctx-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
            <button
              type="button"
              role="menuitem"
              className="rail-ctx-item rail-change-task"
              onClick={() => {
                setMenu(null)
                setPicker(menu)
              }}
            >
              <Icon name="tag" size={13} /> Change task…
            </button>
          </div>
        )}
        {picker && (
          <TaskPicker
            key={picker.sessionId}
            tasks={tasks}
            at={{ x: picker.x, y: picker.y }}
            onChoose={(choice) => chooseTask(picker.sessionId, choice)}
            onClose={() => setPicker(null)}
          />
        )}
      </aside>
    </PerfProfiler>
  )
}

interface TaskGroupCardProps {
  group: RailGroup
  agents: AgentDef[]
  time: TimeSnapshot
  selectedId: string | null
  tabStopId: string | null
  registerRow: (id: string, node: HTMLDivElement | null) => void
  onRowKeyDown: (event: KeyboardEvent<HTMLDivElement>, id: string) => void
  onSelect: (id: string) => void
  onStop: (id: string) => void
  onRespawn: (id: string) => void
  onRemove: (id: string) => void
  onMenu: (event: MouseEvent, id: string) => void
}

/** One group card: a header variant plus its rows. The card itself is never
 *  clickable — only its rows are (handoff §4.1). */
function TaskGroupCard({
  group,
  agents,
  time,
  selectedId,
  tabStopId,
  registerRow,
  onRowKeyDown,
  onSelect,
  onStop,
  onRespawn,
  onRemove,
  onMenu
}: TaskGroupCardProps): JSX.Element {
  const holdsSelection = group.rows.some((row) => row.id === selectedId)
  // Task groups total by task id; an orphan group is one session, and a level
  // group holds sessions at one path, so both total by the first row's
  // attributed folder: the worktree it follows, else its cwd (SFWT-11).
  // The index is cached per snapshot, so a tick never rescans the history (PERF-14).
  const index = timeIndex(time)
  const total =
    group.kind === 'task'
      ? {
          totalAt: (now: number) => index.taskTotalMs(group.taskId, now),
          live: time.open.some((p) => p.taskId === group.taskId)
        }
      : {
          totalAt: (now: number) => index.worktreeTotalMs(workCwdOf(group.rows[0].session), now),
          live: time.open.some(
            (p) => p.cwd.toLowerCase() === workCwdOf(group.rows[0].session).toLowerCase()
          )
        }

  return (
    <div
      className={`rail-group${holdsSelection ? ' selected' : ''}`}
      role="group"
      aria-label={group.ariaLabel}
    >
      {group.kind === 'task' ? (
        <div className="rail-group-header" title={group.branch}>
          <div className="rail-group-head-row">
            {group.details && (
              <span className={`task-pill ${typeClass(badgeTypeOf(group.details))}`}>
                <span className="task-pill-dot" />
                {badgeTypeOf(group.details)}
              </span>
            )}
            <span className="rail-group-id">#{group.taskId}</span>
            <span className="rail-group-spacer" />
            <TotalClock className="rail-group-time" {...total} />
            {group.details && (
              <span className={`task-pill ${stateClass(group.details.state)}`}>
                {group.details.state}
              </span>
            )}
          </div>
          {/* A linked task without pinned details shows the link's title (HTSK-20). */}
          {group.details ? (
            <span className="rail-group-title">{group.details.title}</span>
          ) : group.title ? (
            <span className="rail-group-title linked">{group.title}</span>
          ) : (
            <span className="rail-group-branch">{group.branch}</span>
          )}
        </div>
      ) : group.kind === 'level' ? (
        <div className="rail-group-header" title={group.label}>
          <div className="rail-group-head-row">
            <Icon name={group.level === 'workspace' ? 'folder' : 'git-branch'} size={12} />
            <span className="rail-group-name">{group.label}</span>
            <TotalClock className="rail-group-time" {...total} />
          </div>
          <span className="rail-group-note level">{group.note}</span>
        </div>
      ) : (
        <div className="rail-group-header" title={group.label}>
          <div className="rail-group-head-row">
            <Icon name="git-fork" size={12} />
            <span className="rail-group-name">{group.label}</span>
            <TotalClock className="rail-group-time" {...total} />
          </div>
          <span className={`rail-group-note ${group.reason}`}>{group.note}</span>
        </div>
      )}
      <div className="rail-group-rows">
        {group.rows.map((row) => (
          <SessionRow
            key={row.id}
            row={row}
            agents={agents}
            time={time}
            selected={row.id === selectedId}
            tabStop={row.id === tabStopId}
            registerRow={registerRow}
            onRowKeyDown={onRowKeyDown}
            onSelect={onSelect}
            onStop={onStop}
            onRespawn={onRespawn}
            onRemove={onRemove}
            onMenu={onMenu}
          />
        ))}
      </div>
    </div>
  )
}

interface SessionRowProps {
  row: RailRow
  agents: AgentDef[]
  time: TimeSnapshot
  selected: boolean
  tabStop: boolean
  registerRow: (id: string, node: HTMLDivElement | null) => void
  onRowKeyDown: (event: KeyboardEvent<HTMLDivElement>, id: string) => void
  onSelect: (id: string) => void
  onStop: (id: string) => void
  onRespawn: (id: string) => void
  onRemove: (id: string) => void
  onMenu: (event: MouseEvent, id: string) => void
}

/** Statuses that mean the agent is mid-work, and so spin (ACTV-14). */
const SPINNING: RowStatus[] = ['working', 'compacting']

/** The 8px dot, or a spinning loader while the agent is working. The label
 *  beside it carries the accessible name, so this is decorative (ACTV-14..18). */
function StatusIndicator({ status }: { status: RowStatus }): JSX.Element {
  const className = statusClass(status)
  if (SPINNING.includes(status)) {
    return (
      <span className={`rail-row-loader ${className}`} aria-hidden="true">
        <Icon name="loader" size={11} strokeWidth={2.4} />
      </span>
    )
  }
  return <span className={`rail-row-dot ${className}`} aria-hidden="true" />
}

/** Icon, glyph size and tooltip verb for each action the model can list. */
const ACTION_ICON = {
  stop: { name: 'stop-square', size: 10, verb: 'Stop' },
  respawn: { name: 'refresh', size: 12, verb: 'Respawn' },
  remove: { name: 'trash', size: 12, verb: 'Remove' }
} as const

/** A row re-renders only when what it shows changed: the row by content, the
 *  other data props by identity. Function props are ignored — `SessionRail`
 *  routes every one of them through `useLatestCallback` (PERF-09). */
function railRowPropsEqual(a: SessionRowProps, b: SessionRowProps): boolean {
  return (
    railRowEqual(a.row, b.row) &&
    a.agents === b.agents &&
    a.time === b.time &&
    a.selected === b.selected &&
    a.tabStop === b.tabStop
  )
}

const SessionRow = memo(function SessionRow({
  row,
  agents,
  time,
  selected,
  tabStop,
  registerRow,
  onRowKeyDown,
  onSelect,
  onStop,
  onRespawn,
  onRemove,
  onMenu
}: SessionRowProps): JSX.Element {
  const handlers: Record<RowAction, (id: string) => void> = {
    stop: onStop,
    respawn: onRespawn,
    remove: onRemove
  }

  // One ref callback per row id: an inline one would detach and re-attach the
  // row node on every render.
  const rowRef = useCallback(
    (node: HTMLDivElement | null) => registerRow(row.id, node),
    [registerRow, row.id]
  )

  // Action buttons live inside the selection control, so every one of them
  // stops the click from reaching the row (RAIL-17).
  const act = (event: MouseEvent, fn: () => void): void => {
    event.stopPropagation()
    fn()
  }

  // SPEC_DEVIATION: design.md types the row as `<button role="option">`; it is a
  // div instead.
  // Reason: the row contains the action buttons, and a button inside a button is
  // invalid HTML. Handoff §6 offers `role="option"` as the sanctioned alternative,
  // and the roles, focus and selection semantics the ACs name are unchanged.
  return (
    <PerfProfiler name="SessionRow" id={row.id}>
      <div
        className={`rail-row${selected ? ' selected' : ''}`}
        role="option"
        aria-selected={selected}
        tabIndex={tabStop ? 0 : -1}
        ref={rowRef}
        title={row.tooltip}
        onClick={() => onSelect(row.id)}
        onKeyDown={(event) => onRowKeyDown(event, row.id)}
        onContextMenu={(event) => onMenu(event, row.id)}
      >
        <span className="rail-row-tile" style={agentTileStyle(agents, row.session.agent)}>
          {row.session.agent.charAt(0)}
        </span>
        <span className="rail-row-label">{row.label}</span>
        <span className={`rail-row-status ${statusClass(row.status)}`} aria-label={row.status}>
          {row.status}
        </span>
        {/* The one addition AD-021 allows on a row beyond RAIL-12's list. */}
        <SessionClock className="rail-row-time" snapshot={time} sessionId={row.id} />
        <StatusIndicator status={row.status} />
        <span className="rail-row-actions">
          {row.actions.map((action) => (
            <button
              key={action}
              type="button"
              className={`rail-row-btn${action === 'remove' ? ' red' : ''}`}
              title={`${ACTION_ICON[action].verb} ${row.label} session`}
              aria-label={`${ACTION_ICON[action].verb} ${row.label} session`}
              onClick={(e) => act(e, () => handlers[action](row.id))}
            >
              <Icon name={ACTION_ICON[action].name} size={ACTION_ICON[action].size} />
            </button>
          ))}
        </span>
      </div>
      {/* Outside the row: its count is a button, and RAIL-12 allows no new control
          inside the row (AD-077). */}
      <SubagentTree session={row.session} />
    </PerfProfiler>
  )
}, railRowPropsEqual)
