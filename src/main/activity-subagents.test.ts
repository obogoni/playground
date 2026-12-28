import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionActivity, SubagentActivity } from '../shared/config'
import {
  applyHookEvent,
  applyInterrupt,
  applyKeystroke,
  sameView,
  type MachineState
} from './activity-machine'
import { CAPTURED_SEQUENCES, type CapturedEvent } from './activity-sequences.fixture'

/** A hook payload with a fictitious session id; the caller adds the rest. */
function hook(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { session_id: 'abc123', hook_event_name: name, ...extra }
}

/**
 * Replays events from no activity with explicit times: the first event (the
 * prompt) is at 1000 ms, and each event after it comes 1000 ms later.
 */
function replay(...events: Record<string, unknown>[]): MachineState | null {
  return events.reduce<MachineState | null>(
    (state, e, i) => applyHookEvent(state, e, 1000 * (i + 1)),
    null
  )
}

const prompt = hook('UserPromptSubmit', { prompt: 'Fictitious prompt.' })
const start = (id: string, type = 'general-purpose'): Record<string, unknown> =>
  hook('SubagentStart', { agent_id: id, agent_type: type })
const stopTasks = (tasks: unknown[]): Record<string, unknown> =>
  hook('Stop', { background_tasks: tasks })
const stopListing = (...tasks: [string, 'subagent' | 'shell'][]): Record<string, unknown> =>
  stopTasks(tasks.map(([id, type]) => ({ id, type, status: 'running' })))
const idle = hook('Notification', { notification_type: 'idle_prompt' })

describe('the live subagent list', () => {
  it('lists each subagent that starts, in order, with its type and start time', () => {
    const after = replay(prompt, start('sub-1', 'Explore'), start('sub-2', 'security-reviewer'))
    expect(after?.view.liveSubagents).toEqual([
      { id: 'sub-1', type: 'Explore', startedAt: 2000 },
      { id: 'sub-2', type: 'security-reviewer', startedAt: 3000 }
    ])
  })

  it('keeps the entry, and its start time, of a repeated SubagentStart', () => {
    const after = replay(prompt, start('sub-1', 'Explore'), start('sub-1', 'Explore'))
    expect(after?.view.liveSubagents).toEqual([{ id: 'sub-1', type: 'Explore', startedAt: 2000 }])
  })

  it('leaves the type out when the hook gives none', () => {
    const after = replay(prompt, hook('SubagentStart', { agent_id: 'sub-1' }))
    const [entry] = after?.view.liveSubagents ?? []
    expect(entry).toEqual({ id: 'sub-1', startedAt: 2000 })
    expect(entry).not.toHaveProperty('type')
  })

  it('sets a tool only on the entry of the subagent that runs it', () => {
    const after = replay(
      prompt,
      start('sub-1', 'Explore'),
      start('sub-2', 'security-reviewer'),
      hook('PreToolUse', { agent_id: 'sub-2', tool_name: 'Read' })
    )
    expect(after?.view.liveSubagents).toEqual([
      { id: 'sub-1', type: 'Explore', startedAt: 2000 },
      { id: 'sub-2', type: 'security-reviewer', tool: 'Read', startedAt: 3000 }
    ])
  })

  it('clears a subagent tool on its PostToolUse and on its PostToolUseFailure', () => {
    const base = [
      prompt,
      start('sub-1', 'Explore'),
      hook('PreToolUse', { agent_id: 'sub-1', tool_name: 'Grep' })
    ]
    const done = replay(...base, hook('PostToolUse', { agent_id: 'sub-1', tool_name: 'Grep' }))
    expect(done?.view.liveSubagents).toEqual([{ id: 'sub-1', type: 'Explore', startedAt: 2000 }])
    const failed = replay(
      ...base,
      hook('PostToolUseFailure', { agent_id: 'sub-1', tool_name: 'Grep' })
    )
    expect(failed?.view.liveSubagents).toEqual([{ id: 'sub-1', type: 'Explore', startedAt: 2000 }])
  })

  it("keeps the list right while the main agent's question is open (case-2)", () => {
    const after = replay(
      prompt,
      start('sub-1', 'Explore'),
      start('sub-2', 'security-reviewer'),
      hook('PermissionRequest', { tool_name: 'Write' }),
      hook('PreToolUse', { agent_id: 'sub-1', tool_name: 'Grep' }),
      hook('PreToolUse', { agent_id: 'sub-2', tool_name: 'Read' }),
      hook('PostToolUse', { agent_id: 'sub-1', tool_name: 'Grep' })
    )
    expect(after?.view.state).toBe('needs-approval')
    expect(after?.view.tool).toBe('Write')
    expect(after?.view.liveSubagents).toEqual([
      { id: 'sub-1', type: 'Explore', startedAt: 2000 },
      { id: 'sub-2', type: 'security-reviewer', tool: 'Read', startedAt: 3000 }
    ])
  })

  it('leaves the list when a subagent stops', () => {
    const after = replay(
      prompt,
      start('sub-1', 'Explore'),
      start('sub-2', 'security-reviewer'),
      hook('SubagentStop', { agent_id: 'sub-1' })
    )
    expect(after?.view.liveSubagents).toEqual([
      { id: 'sub-2', type: 'security-reviewer', startedAt: 3000 }
    ])
  })

  it('leaves no list once a Stop lists no subagent', () => {
    const after = replay(prompt, start('sub-1'), stopListing())
    expect(after?.view.state).toBe('waiting')
    expect(after?.view).not.toHaveProperty('liveSubagents')
  })

  it('leaves no list at an idle_prompt that counts', () => {
    const after = replay(prompt, stopListing(), start('sub-9'), idle)
    expect(after?.view.state).toBe('waiting')
    expect(after?.view).not.toHaveProperty('liveSubagents')
  })

  it('leaves no list when the session ends', () => {
    const after = replay(prompt, start('sub-1'), hook('SessionEnd', { reason: 'other' }))
    expect(after?.view.state).toBe('exited')
    expect(after?.view).not.toHaveProperty('liveSubagents')
  })

  it('leaves no list on an interrupt that ends the turn', () => {
    const after = applyInterrupt(replay(prompt, start('sub-1')))
    expect(after?.view.state).toBe('waiting')
    expect(after?.view).not.toHaveProperty('liveSubagents')
  })

  it('keeps the list on an interrupt while background work runs', () => {
    const working = replay(
      prompt,
      start('sub-1', 'Explore'),
      stopListing(['sub-1', 'subagent']),
      hook('PreToolUse', { tool_name: 'Bash' })
    )
    const after = applyInterrupt(working)
    expect(after?.view.state).toBe('working')
    expect(after?.view.liveSubagents).toEqual([{ id: 'sub-1', type: 'Explore', startedAt: 2000 }])
  })

  it('does not list side agents, whatever they send', () => {
    const after = replay(
      prompt,
      hook('PreToolUse', { agent_id: 'side-1', tool_name: 'SendFeedback' }),
      hook('PermissionRequest', { agent_id: 'side-1', tool_name: 'Bash' }),
      hook('SubagentStop', { agent_id: 'side-1' })
    )
    expect(after?.view).not.toHaveProperty('liveSubagents')
  })
})

describe('who is asking', () => {
  it('marks only the subagent that asks, for a PermissionRequest', () => {
    const after = replay(
      prompt,
      start('sub-1', 'Explore'),
      start('sub-2', 'security-reviewer'),
      hook('PermissionRequest', { agent_id: 'sub-2', tool_name: 'Bash' })
    )
    expect(after?.view.state).toBe('needs-approval')
    expect(after?.view.liveSubagents).toEqual([
      { id: 'sub-1', type: 'Explore', startedAt: 2000 },
      { id: 'sub-2', type: 'security-reviewer', tool: 'Bash', startedAt: 3000, asking: true }
    ])
  })

  it('marks only the subagent that asks, for an Elicitation', () => {
    const after = replay(
      prompt,
      start('sub-1', 'Explore'),
      hook('Elicitation', { agent_id: 'sub-1' })
    )
    expect(after?.view.liveSubagents).toEqual([
      { id: 'sub-1', type: 'Explore', startedAt: 2000, asking: true }
    ])
  })

  it('takes the mark off when the asker acts again, by a tool event or its answer', () => {
    const asking = replay(
      prompt,
      start('sub-1', 'Explore'),
      hook('Elicitation', { agent_id: 'sub-1' })
    )
    const toolRan = replay(
      prompt,
      start('sub-1', 'Explore'),
      hook('Elicitation', { agent_id: 'sub-1' }),
      hook('PreToolUse', { agent_id: 'sub-1', tool_name: 'Grep' })
    )
    expect(toolRan?.view.liveSubagents).toEqual([
      { id: 'sub-1', type: 'Explore', tool: 'Grep', startedAt: 2000 }
    ])
    const answered = replay(
      prompt,
      start('sub-1', 'Explore'),
      hook('Elicitation', { agent_id: 'sub-1' }),
      hook('ElicitationResult', { agent_id: 'sub-1' })
    )
    expect(answered?.view.liveSubagents).toEqual([
      { id: 'sub-1', type: 'Explore', startedAt: 2000 }
    ])
    expect(asking?.view.liveSubagents?.[0]?.asking).toBe(true)
  })

  it('takes the mark off on a keystroke but keeps the tool that was approved', () => {
    const asking = replay(
      prompt,
      start('sub-1', 'Explore'),
      hook('PermissionRequest', { agent_id: 'sub-1', tool_name: 'Write' })
    )
    const answered = applyKeystroke(asking)
    expect(answered?.view.state).toBe('working')
    expect(answered?.view.liveSubagents).toEqual([
      { id: 'sub-1', type: 'Explore', tool: 'Write', startedAt: 2000 }
    ])
  })

  it('takes the mark off only from the one that acts when two agents ask', () => {
    const both = replay(
      prompt,
      start('sub-1', 'Explore'),
      start('sub-2', 'security-reviewer'),
      hook('PermissionRequest', { agent_id: 'sub-1', tool_name: 'Edit' }),
      hook('PermissionRequest', { agent_id: 'sub-2', tool_name: 'Write' }),
      hook('PostToolUse', { agent_id: 'sub-2', tool_name: 'Write' })
    )
    expect(both?.view.state).toBe('needs-approval')
    expect(both?.view.liveSubagents).toEqual([
      { id: 'sub-1', type: 'Explore', tool: 'Edit', startedAt: 2000, asking: true },
      { id: 'sub-2', type: 'security-reviewer', startedAt: 3000 }
    ])
  })
})

describe('the label, and a list that is corrected at each Stop', () => {
  it('keeps start, type and tool, gives labels, drops the uncited and appends the new', () => {
    const after = replay(
      prompt,
      start('sub-1', 'Explore'),
      start('sub-2', 'security-reviewer'),
      hook('PreToolUse', { agent_id: 'sub-2', tool_name: 'Read' }),
      stopTasks([
        {
          id: 'sub-2',
          type: 'subagent',
          description: 'review the auth code',
          agent_type: 'security-reviewer'
        },
        {
          id: 'sub-9',
          type: 'subagent',
          description: 'review the diff',
          agent_type: 'general-purpose'
        }
      ])
    )
    expect(after?.view.liveSubagents).toEqual([
      {
        id: 'sub-2',
        type: 'security-reviewer',
        tool: 'Read',
        startedAt: 3000,
        label: 'review the auth code'
      },
      { id: 'sub-9', type: 'general-purpose', startedAt: 5000, label: 'review the diff' }
    ])
  })

  it('keeps a known label when a later Stop gives no description', () => {
    const after = replay(
      prompt,
      start('sub-1', 'Explore'),
      stopTasks([{ id: 'sub-1', type: 'subagent', description: 'find the auth code' }]),
      stopTasks([{ id: 'sub-1', type: 'subagent' }])
    )
    expect(after?.view.liveSubagents).toEqual([
      { id: 'sub-1', type: 'Explore', startedAt: 2000, label: 'find the auth code' }
    ])
  })
})

describe('sameView and the live list', () => {
  const base: SessionActivity = {
    state: 'working',
    subagents: 1,
    liveSubagents: [{ id: 'sub-1', type: 'Explore', startedAt: 2000 }]
  }

  it('matches an equal copy of the list', () => {
    expect(sameView(base, structuredClone(base))).toBe(true)
  })

  it.each<[string, Partial<SubagentActivity>]>([
    ['tool', { tool: 'Grep' }],
    ['label', { label: 'x' }],
    ['asking', { asking: true }]
  ])('does not match a list that differs only in %s', (_, change) => {
    const other: SessionActivity = {
      ...base,
      liveSubagents: [{ ...base.liveSubagents![0], ...change }]
    }
    expect(sameView(base, other)).toBe(false)
  })
})

describe('the default clock', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stamps a subagent with the current time when no time is given', () => {
    vi.useFakeTimers({ now: 5000 })
    const working = applyHookEvent(null, prompt)
    const after = applyHookEvent(working, start('sub-1', 'Explore'))
    expect(after?.view.liveSubagents).toEqual([{ id: 'sub-1', type: 'Explore', startedAt: 5000 }])
  })
})

describe('the captured sequences', () => {
  it.each(Object.entries(CAPTURED_SEQUENCES))(
    '%s counts subagents as many as its live list holds, after every event',
    (_, events: readonly CapturedEvent[]) => {
      events.reduce<MachineState | null>((state, e, i) => {
        const next = applyHookEvent(state, e, 1000 * (i + 1))
        if (next !== null) {
          expect(next.view.subagents).toBe((next.view.liveSubagents ?? []).length)
        }
        return next
      }, null)
    }
  )
})
