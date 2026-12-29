import type { SessionView } from '../../../shared/config'
import { mcpToolLabel } from './session-activity'
import { formatHms } from './time-format'

/** One live subagent, as a line under its session's rail row. */
export interface SubagentRow {
  id: string
  name: string
  /** True only on the subagent that is waiting for the user's permission. */
  asking: boolean
  startedAt: number
  /** The tool it runs, shortened for MCP servers; empty when there is none. `doing` starts with it. */
  tool: string
  /** The tool it runs (shortened for MCP servers), then `needs you` when asking. Empty when there is nothing to say. */
  doing: string
  label?: string
  /** The full name, tool and label, for the hover title. */
  tooltip: string
}

export interface SubagentTreeModel {
  /** `1 subagent`, `2 subagents`: the count of live subagents. */
  count: string
  /** One row per live subagent, in start order; empty while the tree is folded. */
  rows: SubagentRow[]
}

/**
 * The tree under a session's row, or `null` when the session is not running or
 * has no live subagent. `collapsed` keeps only the count.
 */
export function subagentTree(session: SessionView, collapsed: boolean): SubagentTreeModel | null {
  if (session.status !== 'running') return null
  const live = session.activity?.liveSubagents
  if (!live || live.length === 0) return null

  const count = `${live.length} subagent${live.length === 1 ? '' : 's'}`
  if (collapsed) return { count, rows: [] }

  const rows = live.map((sub): SubagentRow => {
    const name = sub.type || 'subagent'
    const asking = sub.asking === true
    const tool = sub.tool ? mcpToolLabel(sub.tool) : ''
    const doing = [tool, asking && 'needs you'].filter(Boolean).join(' · ')
    return {
      id: sub.id,
      name,
      asking,
      startedAt: sub.startedAt,
      tool,
      doing,
      label: sub.label,
      tooltip: [name, sub.tool, sub.label].filter(Boolean).join(' · ')
    }
  })
  return { count, rows }
}

/**
 * Elapsed time since `startedAt` as `m:ss`, `h:mm:ss` from an hour on. The
 * leading zero hour and the leading zero digit are dropped (`00:00:42` shows
 * as `0:42`); a start in the future counts as zero.
 */
export function runningTime(startedAt: number, now: number): string {
  return formatHms(Math.max(0, now - startedAt)).replace(/^(00:)?0?/, '')
}
