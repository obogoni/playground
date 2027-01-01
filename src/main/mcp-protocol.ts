/**
 * The Model Context Protocol over JSON-RPC, for the revisions with a handshake
 * (`2025-11-25` and `2025-06-18`).
 *
 * This module is pure: it knows no session, no task and no HTTP server. The
 * caller passes the server it offers and the request it received, and gets back
 * the status and body to send. Claude Code first sends `server/discover` with
 * revision `2026-07-28`; the empty 400 for that revision is what makes it fall
 * back to `initialize` with `2025-11-25` (SCTX-02).
 */

export interface ToolAnswer {
  text: string
  isError: boolean
}

export interface McpTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  call(args: Record<string, unknown>): Promise<ToolAnswer>
}

export interface McpServer {
  name: string
  version: string
  instructions: string
  tools: McpTool[]
}

export interface McpRequest {
  /** The `MCP-Protocol-Version` header, or `undefined` when it is missing. */
  version: string | undefined
  /** The text of the request body. */
  body: string
}

export interface McpAnswer {
  status: number
  /** JSON text, or `null` when there is no body to send. */
  body: string | null
}

const LATEST_REVISION = '2025-11-25'
// Typed as unknown so that `includes` accepts any value that came from the JSON.
const REVISIONS: readonly unknown[] = [LATEST_REVISION, '2025-06-18']

const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INTERNAL_ERROR = -32603

type Reply = { result: unknown } | { error: { code: number; message: string } }

interface Message {
  id: string | number | undefined
  method: string
  params: Record<string, unknown>
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** The request or notification in the body, or null when it breaks a JSON-RPC rule. */
function asMessage(body: string): Message | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return null
  }
  const message = asObject(parsed)
  if (message === null || message.jsonrpc !== '2.0') return null
  const { id, method } = message
  if (typeof method !== 'string') return null
  // `undefined` means a notification; `null` is not a valid id, so it is refused.
  if (id !== undefined && typeof id !== 'string' && typeof id !== 'number') return null
  return { id, method, params: asObject(message.params) ?? {} }
}

function invalidParams(message: string): Reply {
  return { error: { code: INVALID_PARAMS, message } }
}

async function callTool(server: McpServer, params: Record<string, unknown>): Promise<Reply> {
  const tool = server.tools.find((candidate) => candidate.name === params.name)
  if (tool === undefined) return invalidParams('Unknown tool')
  const args = params.arguments === undefined ? {} : asObject(params.arguments)
  if (args === null) return invalidParams('arguments must be an object')
  try {
    const { text, isError } = await tool.call(args)
    return { result: { content: [{ type: 'text', text }], isError } }
  } catch (err) {
    // The exception stays in the log; the client only learns that the tool failed.
    console.error(`[mcp] tool ${tool.name} failed`, err)
    return { error: { code: INTERNAL_ERROR, message: 'Tool failed' } }
  }
}

async function dispatch(
  server: McpServer,
  method: string,
  params: Record<string, unknown>
): Promise<Reply> {
  switch (method) {
    case 'initialize':
      return {
        result: {
          protocolVersion: REVISIONS.includes(params.protocolVersion)
            ? params.protocolVersion
            : LATEST_REVISION,
          capabilities: { tools: {} },
          serverInfo: { name: server.name, version: server.version },
          instructions: server.instructions
        }
      }
    case 'ping':
      return { result: {} }
    case 'tools/list':
      return {
        result: {
          tools: server.tools.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema
          }))
        }
      }
    case 'tools/call':
      return callTool(server, params)
    default:
      return { error: { code: METHOD_NOT_FOUND, message: 'Method not found' } }
  }
}

/** Answer one MCP request from the server, following the rules of the spec (SCTX-01 to SCTX-05). */
export async function handleMcp(
  server: McpServer,
  { version, body }: McpRequest
): Promise<McpAnswer> {
  // The version is checked before the body is read.
  if (version !== undefined && !REVISIONS.includes(version)) return { status: 400, body: null }
  const message = asMessage(body)
  if (message === null) return { status: 400, body: null }
  // A message without an id is a notification: it gets no answer and runs nothing.
  if (message.id === undefined) return { status: 202, body: null }
  const reply = await dispatch(server, message.method, message.params)
  return { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: message.id, ...reply }) }
}
