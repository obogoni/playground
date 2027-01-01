/**
 * The rules, texts and tool definition of `set_context`, the tool the agent uses to tell
 * Playground what its session works on.
 *
 * This module is pure: it knows no session and no disk. The caller checks the disk and adds
 * to `problems` what it finds, through the texts exported here.
 */
import { win32 } from 'node:path'
import type { McpServer, McpTool } from './mcp-protocol'

export interface ContextReport {
  taskId?: number
  worktree?: string
  pr?: number
}

export interface ContextProblem {
  field: string
  reason: string
}

export interface ContextRead {
  report: ContextReport
  /** Mutable on purpose: the caller adds the problems it finds on disk. */
  problems: ContextProblem[]
}

// The text is measured with a real model (SCTX-07): not one comma may change.
export const CONTEXT_INSTRUCTIONS = [
  'Playground is the app this session runs in. set_context tells it what this session is working on, so its panel shows the right task, worktree and pull request. Send only what changed:',
  '- taskId: when the user gives or changes the Azure DevOps work item, before any other work. Do not send it at any other time, not even together with the other fields: the user may have picked another task by hand, and repeating the old one undoes that. A GitHub issue, a pull request, a port or an error code is not a work item.',
  '- worktree: right after you create or switch to a git worktree. Send its absolute path as "git worktree list" prints it.',
  '- pr: right after you open a pull request. Send its number.',
  'If a call cannot reach Playground, the app is closed. Go on with the work and do not repeat the call; send what is still true with your next report.'
].join('\n')

export const NOT_RUNNING = 'Playground is not running this session. Nothing was changed.'

export const LISTING_FAILED = 'Playground could not list the worktrees'

const NO_FIELD = 'Send at least one of taskId, worktree, pr. Nothing was changed.'

const FIELD_ORDER = ['taskId', 'worktree', 'pr']

export function missingPath(path: string): string {
  return `${path} does not exist`
}

export function unknownWorktree(path: string): string {
  return `${path} is not in a worktree Playground knows. Send the path as "git worktree list" prints it`
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read the arguments of a call: the fields that are right go to `report`, the rest to `problems`. */
export function readContext(args: unknown): ContextRead {
  const report: ContextReport = {}
  const problems: ContextProblem[] = []
  const entries = isObject(args) ? Object.entries(args) : []
  for (const [field, value] of entries) {
    switch (field) {
      case 'taskId':
      case 'pr':
        if (isPositiveInteger(value)) report[field] = value
        else problems.push({ field, reason: 'must be a positive whole number' })
        break
      case 'worktree':
        if (typeof value === 'string' && win32.isAbsolute(value)) report.worktree = value
        else problems.push({ field, reason: 'must be an absolute path' })
        break
      default:
        problems.push({ field, reason: 'is not a field of set_context' })
    }
  }
  return { report, problems }
}

function fieldRank(field: string): number {
  const rank = FIELD_ORDER.indexOf(field)
  return rank === -1 ? FIELD_ORDER.length : rank
}

/** The text that refuses the call, or null when it can be applied. */
export function refusal({ report, problems }: ContextRead): string | null {
  if (problems.length === 0) {
    return Object.keys(report).length === 0 ? NO_FIELD : null
  }
  // A copy, sorted stably: unknown names keep the order in which they came.
  const sorted = [...problems].sort((a, b) => fieldRank(a.field) - fieldRank(b.field))
  const lines = sorted.map(({ field, reason }) => `${field}: ${reason}.`)
  return `${lines.join(' ')} Nothing was changed.`
}

/** The text that answers a call that was applied. */
export function updated({ taskId, worktree, pr }: ContextReport): string {
  const parts: string[] = []
  if (taskId !== undefined) parts.push(`task #${taskId}`)
  if (worktree !== undefined) parts.push(`worktree ${worktree}`)
  if (pr !== undefined) parts.push(`looking up pull request ${pr}`)
  return `Playground updated: ${parts.join(', ')}.`
}

/** The `playground` server: the instruction, and the one tool `set_context`, which calls `report`. */
export function contextServer(version: string, report: McpTool['call']): McpServer {
  return {
    name: 'playground',
    version,
    instructions: CONTEXT_INSTRUCTIONS,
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
            pr: {
              type: 'integer',
              minimum: 1,
              description: 'Pull request number.'
            }
          },
          additionalProperties: false
        },
        call: report
      }
    ]
  }
}
