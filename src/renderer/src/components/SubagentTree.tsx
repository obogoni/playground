import type { JSX } from 'react'
import { useState } from 'react'
import type { SessionView } from '../../../shared/config'
import { useSharedNow } from '../lib/shared-tick'
import { runningTime, subagentTree } from '../lib/subagent-tree'
import { Icon } from './Icon'

/** The sessions whose tree is folded. Kept at module level, not in state alone:
 *  the rail unmounts when the app changes direction, and a row remounts when its
 *  session changes group, so a fold must survive both while the app is open (AD-077). */
const foldedSessions = new Set<string>()

/** The subagents running under a session's rail row (AD-077). */
export function SubagentTree({ session }: { session: SessionView }): JSX.Element | null {
  const [folded, setFolded] = useState(() => foldedSessions.has(session.id))
  const tree = subagentTree(session, folded)
  if (!tree) return null

  const toggle = (): void => {
    const next = !folded
    if (next) foldedSessions.add(session.id)
    else foldedSessions.delete(session.id)
    setFolded(next)
  }

  return (
    <div className="subagent-tree">
      <button type="button" className="subagent-count" aria-expanded={!folded} onClick={toggle}>
        <span className={`subagent-chevron${folded ? '' : ' open'}`}>
          <Icon name="chevron-down" size={11} />
        </span>
        {tree.count}
      </button>
      {tree.rows.map((row) => (
        <div key={row.id} className="subagent-row" title={row.tooltip}>
          <div className="subagent-line">
            <span className="subagent-name">{row.name}</span>
            {row.doing && (
              // The tool and the mark are separate elements so a long name shrinks
              // without cutting `needs you`.
              <span className={`subagent-doing${row.asking ? ' asking' : ''}`}>
                {row.tool && <span className="subagent-tool">{row.tool}</span>}
                {row.asking && (
                  <span className="subagent-mark">{row.doing.slice(row.tool.length)}</span>
                )}
              </span>
            )}
            <RunningClock startedAt={row.startedAt} />
          </div>
          {row.label && <div className="subagent-label">{row.label}</div>}
        </div>
      ))}
    </div>
  )
}

/** Its own component so the once-a-second tick re-renders only the time, not the rail. */
function RunningClock({ startedAt }: { startedAt: number }): JSX.Element {
  const now = useSharedNow(1000)
  return <span className="subagent-time">{runningTime(startedAt, now)}</span>
}
