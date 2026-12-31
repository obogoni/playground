import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { handleMcp, type McpAnswer, type McpServer, type ToolAnswer } from './mcp-protocol'
import {
  CONTEXT_INSTRUCTIONS,
  LISTING_FAILED,
  NOT_RUNNING,
  contextServer,
  missingPath,
  readContext,
  refusal,
  unknownWorktree,
  updated
} from './session-context'

/** The refusal of a call, or null when the call can be applied. */
function refuse(args: unknown): string | null {
  return refusal(readContext(args))
}

function ask(server: McpServer, method: string, params: object): Promise<McpAnswer> {
  return handleMcp(server, {
    version: '2025-11-25',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
}

/** The `result` of an answer that has one. */
function resultOf(answer: McpAnswer): unknown {
  return (JSON.parse(answer.body as string) as { result: unknown }).result
}

describe('CONTEXT_INSTRUCTIONS', () => {
  it('is 842 characters long, with the SHA-256 of the ticket, so no comma can change (SCTX-07)', () => {
    expect(CONTEXT_INSTRUCTIONS.length).toBe(842)
    expect(createHash('sha256').update(CONTEXT_INSTRUCTIONS).digest('hex')).toBe(
      '1c8c2a84d633c86da027becd32b8f3a73b1043372c7cb1bf7b7cfc4b97c27214'
    )
  })
})

describe('contextServer', () => {
  it('is named playground, with the instruction, in the handshake (SCTX-03)', async () => {
    const server = contextServer('1.2.3', async () => ({ text: '', isError: false }))

    const answer = await ask(server, 'initialize', { protocolVersion: '2025-11-25' })

    expect(resultOf(answer)).toEqual(
      expect.objectContaining({
        serverInfo: { name: 'playground', version: '1.2.3' },
        instructions: CONTEXT_INSTRUCTIONS
      })
    )
  })

  it('offers exactly one tool, set_context, with its schema and no required fields (SCTX-04)', async () => {
    const server = contextServer('1.2.3', async () => ({ text: '', isError: false }))

    const answer = await ask(server, 'tools/list', {})

    expect(resultOf(answer)).toEqual({
      tools: [
        {
          name: 'set_context',
          description:
            'Tell Playground what this session is working on: its task, worktree or pull request. Send only what changed.',
          inputSchema: {
            type: 'object',
            properties: {
              taskId: {
                type: 'integer',
                minimum: 1,
                description: 'Azure DevOps work item id. Only when the user gives or changes it.'
              },
              worktree: {
                type: 'string',
                description: 'Absolute path of the worktree, as "git worktree list" prints it.'
              },
              pr: { type: 'integer', minimum: 1, description: 'Pull request number.' }
            },
            additionalProperties: false
          }
        }
      ]
    })
  })

  it('calls the report once with the arguments, and returns its answer (SCTX-04)', async () => {
    const calls: Record<string, unknown>[] = []
    const report = async (args: Record<string, unknown>): Promise<ToolAnswer> => {
      calls.push(args)
      return { text: 'done', isError: false }
    }
    const server = contextServer('1.2.3', report)

    const answer = await ask(server, 'tools/call', { name: 'set_context', arguments: { pr: 42 } })

    expect(calls).toEqual([{ pr: 42 }])
    expect(resultOf(answer)).toEqual({ content: [{ type: 'text', text: 'done' }], isError: false })
  })
})

describe('readContext', () => {
  it.each<[unknown]>([[{}], [null], [[]], ['x']])(
    'reads a call with no object of fields, %j, as no report and no problem (SCTX-12)',
    (args) => {
      expect(readContext(args)).toEqual({ report: {}, problems: [] })
    }
  )

  it.each<[string, unknown]>([
    ['taskId', null],
    ['taskId', '12345'],
    ['taskId', 0],
    ['taskId', -1],
    ['taskId', 1.5],
    ['taskId', 9007199254740992],
    ['pr', null],
    ['pr', '12345'],
    ['pr', 0],
    ['pr', -1],
    ['pr', 1.5],
    ['pr', 9007199254740992]
  ])('reads %s set to %j as a problem, and keeps nothing (SCTX-13)', (field, value) => {
    expect(readContext({ [field]: value })).toEqual({
      report: {},
      problems: [{ field, reason: 'must be a positive whole number' }]
    })
  })

  it.each<[string, number]>([
    ['taskId', 1],
    ['taskId', 9007199254740991],
    ['pr', 1],
    ['pr', 9007199254740991]
  ])('keeps %s set to %d in report, with no problem (SCTX-13)', (field, value) => {
    expect(readContext({ [field]: value })).toEqual({ report: { [field]: value }, problems: [] })
  })

  it.each<[unknown]>([[7], [null], [''], ['a/b'], ['C:repo']])(
    'reads worktree set to %j as a problem, and keeps nothing (SCTX-13)',
    (value) => {
      expect(readContext({ worktree: value })).toEqual({
        report: {},
        problems: [{ field: 'worktree', reason: 'must be an absolute path' }]
      })
    }
  )

  it.each<[string]>([['/repo/x'], ['C:\\repo\\x']])(
    'keeps worktree set to %j in report, unchanged, with no problem (SCTX-13)',
    (value) => {
      expect(readContext({ worktree: value })).toEqual({
        report: { worktree: value },
        problems: []
      })
    }
  )

  it('keeps the right field in report, and reads the unknown one as a problem (SCTX-13)', () => {
    expect(readContext({ taskId: 1, title: 'x' })).toEqual({
      report: { taskId: 1 },
      problems: [{ field: 'title', reason: 'is not a field of set_context' }]
    })
  })
})

describe('refusal', () => {
  it('refuses a call with no field, and a call that is not an object, with the text of the ticket (SCTX-12)', () => {
    const text = 'Send at least one of taskId, worktree, pr. Nothing was changed.'

    expect(refuse({})).toBe(text)
    expect(refuse(null)).toBe(text)
    expect(refuse([])).toBe(text)
    expect(refuse('x')).toBe(text)
  })

  it('applies a call with one field (SCTX-12)', () => {
    expect(refuse({ taskId: 1 })).toBeNull()
  })

  it.each<[string, unknown]>([
    ['taskId', null],
    ['taskId', '12345'],
    ['taskId', 0],
    ['taskId', -1],
    ['taskId', 1.5],
    ['taskId', 9007199254740992],
    ['pr', null],
    ['pr', '12345'],
    ['pr', 0],
    ['pr', -1],
    ['pr', 1.5],
    ['pr', 9007199254740992]
  ])('refuses %s set to %j (SCTX-13)', (field, value) => {
    expect(refuse({ [field]: value })).toBe(
      `${field}: must be a positive whole number. Nothing was changed.`
    )
  })

  it.each<[unknown]>([[7], [null], [''], ['a/b'], ['C:repo']])(
    'refuses worktree set to %j (SCTX-13)',
    (value) => {
      expect(refuse({ worktree: value })).toBe(
        'worktree: must be an absolute path. Nothing was changed.'
      )
    }
  )

  it.each<[unknown]>([
    [{ taskId: 1 }],
    [{ taskId: 9007199254740991 }],
    [{ pr: 1 }],
    [{ pr: 9007199254740991 }],
    [{ worktree: '/repo/x' }],
    [{ worktree: 'C:\\repo\\x' }]
  ])('applies the call %j (SCTX-13)', (args) => {
    expect(refuse(args)).toBeNull()
  })

  it('cites every wrong field in the order of the ticket, with one closing sentence (SCTX-13)', () => {
    expect(refuse({ title: 'x', pr: 0, worktree: 'a/b', taskId: '12345' })).toBe(
      'taskId: must be a positive whole number. worktree: must be an absolute path. pr: must be a positive whole number. title: is not a field of set_context. Nothing was changed.'
    )
  })

  it('keeps the order of unknown names as they came (SCTX-13)', () => {
    expect(refuse({ zeta: 1, alpha: 2 })).toBe(
      'zeta: is not a field of set_context. alpha: is not a field of set_context. Nothing was changed.'
    )
  })

  it('refuses a call that has a good field and an unknown one (SCTX-13)', () => {
    expect(refuse({ taskId: 1, title: 'x' })).toBe(
      'title: is not a field of set_context. Nothing was changed.'
    )
  })

  it('does not change the list of problems when it refuses (SCTX-13)', () => {
    const read = readContext({ title: 'x', worktree: 'a/b' })
    const before = [...read.problems]

    refusal(read)

    expect(read.problems).toEqual(before)
  })

  it.each<[string, string]>([
    [
      missingPath('/w'),
      'worktree: /w does not exist. pr: must be a positive whole number. Nothing was changed.'
    ],
    [
      unknownWorktree('/w'),
      'worktree: /w is not in a worktree Playground knows. Send the path as "git worktree list" prints it. pr: must be a positive whole number. Nothing was changed.'
    ],
    [
      LISTING_FAILED,
      'worktree: Playground could not list the worktrees. pr: must be a positive whole number. Nothing was changed.'
    ]
  ])(
    'puts the disk problem %s first, by field order, when the caller adds it (SCTX-13)',
    (reason, expected) => {
      const read = readContext({ worktree: '/w', pr: 0 })
      read.problems.push({ field: 'worktree', reason })

      expect(refusal(read)).toBe(expected)
      expect(read.problems.map((problem) => problem.field)).toEqual(['pr', 'worktree'])
    }
  )
})

describe('missingPath', () => {
  it('says the path does not exist (SCTX-13)', () => {
    expect(missingPath('/w')).toBe('/w does not exist')
  })
})

describe('unknownWorktree', () => {
  it('says the path is not a worktree Playground knows (SCTX-13)', () => {
    expect(unknownWorktree('/w')).toBe(
      '/w is not in a worktree Playground knows. Send the path as "git worktree list" prints it'
    )
  })
})

describe('LISTING_FAILED', () => {
  it('says Playground could not list the worktrees (SCTX-13)', () => {
    expect(LISTING_FAILED).toBe('Playground could not list the worktrees')
  })
})

describe('updated', () => {
  it('cites task, worktree and pull request in that order, however they came (SCTX-16)', () => {
    expect(updated({ pr: 42, worktree: '/repo/x', taskId: 12345 })).toBe(
      'Playground updated: task #12345, worktree /repo/x, looking up pull request 42.'
    )
  })

  it('cites only the task when only the task came (SCTX-16)', () => {
    expect(updated({ taskId: 12345 })).toBe('Playground updated: task #12345.')
  })

  it('cites only the worktree when only the worktree came (SCTX-16)', () => {
    expect(updated({ worktree: '/repo/x' })).toBe('Playground updated: worktree /repo/x.')
  })

  it('cites only the pull request when only the pull request came (SCTX-16)', () => {
    expect(updated({ pr: 42 })).toBe('Playground updated: looking up pull request 42.')
  })
})

describe('NOT_RUNNING', () => {
  it('says Playground is not running this session (SCTX-15)', () => {
    expect(NOT_RUNNING).toBe('Playground is not running this session. Nothing was changed.')
  })
})
