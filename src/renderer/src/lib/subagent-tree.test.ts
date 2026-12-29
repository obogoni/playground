import { describe, expect, it } from 'vitest'
import type { SessionView, SubagentActivity } from '../../../shared/config'
import { runningTime, subagentTree } from './subagent-tree'

function session(
  live: SubagentActivity[] | undefined,
  overrides: Partial<SessionView> = {}
): SessionView {
  return {
    id: 's1',
    agent: 'Claude',
    cwd: 'C:/code/Code-24173',
    title: 'Claude · 24173-fix-login',
    status: 'running',
    pathMissing: false,
    activity: { state: 'working', subagents: live?.length ?? 0, liveSubagents: live },
    ...overrides
  }
}

const explore: SubagentActivity = {
  id: 'sub-1',
  type: 'Explore',
  tool: 'Grep',
  startedAt: 2000,
  label: 'find the auth code'
}
const reviewer: SubagentActivity = { id: 'sub-2', type: 'security-reviewer', startedAt: 3000 }

describe('subagentTree', () => {
  it('shows one row per live subagent, in the order they started, named subagent when untyped', () => {
    const tree = subagentTree(session([explore, reviewer, { id: 'sub-3', startedAt: 4000 }]), false)

    expect(tree?.count).toBe('3 subagents')
    expect(tree?.rows.map((row) => [row.id, row.name])).toEqual([
      ['sub-1', 'Explore'],
      ['sub-2', 'security-reviewer'],
      ['sub-3', 'subagent']
    ])
  })

  it('gives each row its own label and start time', () => {
    const tree = subagentTree(session([explore, reviewer]), false)

    expect(tree?.rows.map((row) => [row.label, row.startedAt])).toEqual([
      ['find the auth code', 2000],
      [undefined, 3000]
    ])
  })

  it('returns null when the session is not running', () => {
    expect(subagentTree(session([explore], { status: 'stopped' }), false)).toBeNull()
  })

  it('returns null when the session has no activity', () => {
    expect(subagentTree(session(undefined, { activity: undefined }), false)).toBeNull()
  })

  it('returns null when no subagent is live', () => {
    expect(subagentTree(session(undefined), false)).toBeNull()
    expect(subagentTree(session([]), false)).toBeNull()
  })

  it('shortens an MCP tool in doing and keeps the full name in the tooltip', () => {
    const tree = subagentTree(
      session([
        {
          id: 'sub-1',
          type: 'Explore',
          tool: 'mcp__github__search_code',
          startedAt: 2000,
          label: 'find it'
        }
      ]),
      false
    )

    expect(tree?.rows[0].doing).toBe('MCP github')
    expect(tree?.rows[0].tooltip).toBe('Explore · mcp__github__search_code · find it')
  })

  it('marks needs you only on the subagent that asks, with and without a tool', () => {
    const tree = subagentTree(
      session([
        explore,
        { ...reviewer, tool: 'Bash', asking: true },
        { id: 'sub-3', type: 'Plan', startedAt: 4000, asking: true }
      ]),
      false
    )

    expect(tree?.rows.map((row) => [row.doing, row.asking])).toEqual([
      ['Grep', false],
      ['Bash · needs you', true],
      ['needs you', true]
    ])
  })

  it('gives the shortened tool apart from the mark, so a long name can shrink alone', () => {
    const tree = subagentTree(
      session([
        { ...explore, tool: 'mcp__claude_ai_Google_Calendar__create_event', asking: true },
        reviewer,
        { id: 'sub-3', type: 'Plan', startedAt: 4000, asking: true }
      ]),
      false
    )

    expect(tree?.rows.map((row) => [row.tool, row.doing])).toEqual([
      ['MCP claude_ai_Google_Calendar', 'MCP claude_ai_Google_Calendar · needs you'],
      ['', ''],
      ['', 'needs you']
    ])
  })

  it('keeps only the count when collapsed', () => {
    expect(subagentTree(session([explore]), true)).toEqual({ count: '1 subagent', rows: [] })
    expect(subagentTree(session([explore, reviewer]), true)?.count).toBe('2 subagents')
  })
})

describe('runningTime', () => {
  it('formats the elapsed time without a zero hour or a leading zero digit', () => {
    const times = [2000, 44999, 72000, 3601999, 3602000, 3727000, 1000].map((now) =>
      runningTime(2000, now)
    )

    expect(times).toEqual(['0:00', '0:42', '1:10', '59:59', '1:00:00', '1:02:05', '0:00'])
  })

  it('keeps minutes past ten and hours past ten as two digits', () => {
    expect(runningTime(0, 600_000)).toBe('10:00')
    expect(runningTime(0, 36_000_000)).toBe('10:00:00')
  })
})
