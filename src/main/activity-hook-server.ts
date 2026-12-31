/**
 * The loopback endpoint Claude Code's http hooks POST to (AD-019, ACTV-04).
 *
 * One listener serves every session: the bearer token both authenticates the
 * request and says which session it belongs to (AD-008). A token is registered when its session
 * spawns and revoked when it stops, so a late POST from a dying agent is
 * rejected rather than resurrecting state (ACTV-32).
 *
 * **This server answers, it never decides.** Claude Code reads an http hook's
 * response body as a decision — it could allow or deny a permission on the
 * user's behalf. `/hooks` and `/task` always answer with an empty body, so no
 * response of theirs can ever carry one (ACTV-10). It also answers before
 * dispatching, because the agent is blocked until the hook returns.
 *
 * A second path takes the session's task link from its agent (ATSK-02). It is
 * no hook, so it answers after applying the link: a 204 means linked, and every
 * refusal is a status code with no body.
 *
 * A third path, `/mcp`, is where Claude Code speaks MCP (SCTX-09 to SCTX-11).
 * The empty-body rule (AD-019) still holds for `/hooks` and `/task`; `/mcp` is
 * not a hook, so Claude Code never reads its answer as a decision, and it may
 * carry a body. This server does not know the protocol: whoever is registered
 * with `onMcp` answers.
 */

import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Socket } from 'node:net'
import type { SessionTask } from '../shared/tasks'
import type { McpAnswer, McpRequest } from './mcp-protocol'

/** `PostToolUse` carries the whole tool response; past this we stop reading. */
const MAX_BODY_BYTES = 8 * 1024 * 1024

const HOOKS_PATH = '/hooks'
const TASK_PATH = '/task'
const MCP_PATH = '/mcp'

/** A link body is a few hundred bytes; past this it is refused (ATSK-10). */
const MAX_TASK_BODY_BYTES = 4 * 1024

/** An MCP call is small; past this it is refused (SCTX-11). */
const MAX_MCP_BODY_BYTES = 64 * 1024

/** Azure DevOps' `System.Title` limit (ATSK-09). */
const MAX_TITLE_LENGTH = 255

export type HookEventListener = (sessionId: string, payload: Record<string, unknown>) => void

export type TaskLinkListener = (sessionId: string, task: SessionTask) => void

export type McpResponder = (sessionId: string, request: McpRequest) => Promise<McpAnswer>

export interface ActivityHookServer {
  /** Bind `port` on loopback, or a free one for 0 or none; `url` is what the
   *  settings file points at, `taskUrl` is where an agent links its session to a
   *  task (ATSK-01), `mcpUrl` is where Claude Code speaks MCP (SCTX-09). A port
   *  it could not bind rejects, and can be tried again. */
  start(port?: number): Promise<{ url: string; taskUrl: string; mcpUrl: string; port: number }>
  /** A live session's token. Registered before the agent is spawned. */
  register(token: string, sessionId: string): void
  /** Drop a token — later requests with it are rejected. */
  revoke(token: string): void
  onEvent(listener: HookEventListener): void
  /** Called with a valid link before its 204 is sent (ATSK-02). */
  onTaskLink(listener: TaskLinkListener): void
  /** Who answers `/mcp`; the last one registered wins, and with none it answers 404. */
  onMcp(responder: McpResponder): void
  stop(): Promise<void>
}

function bearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization
  if (typeof header !== 'string') return undefined
  const match = /^Bearer (.+)$/.exec(header)
  return match ? match[1] : undefined
}

/** Answer with a status and nothing else. */
function answer(res: ServerResponse, status: number): void {
  res.writeHead(status)
  res.end()
}

/** Send whoever answers `/mcp`; an exception there is a 500, and the server goes on. */
async function answerMcp(
  res: ServerResponse,
  responder: McpResponder,
  sessionId: string,
  request: McpRequest
): Promise<void> {
  try {
    const { status, body } = await responder(sessionId, request)
    if (body === null) {
      answer(res, status)
      return
    }
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(body)
  } catch (err) {
    console.error('[activity-hooks] mcp responder failed', err)
    answer(res, 500)
  }
}

function asEventObject(body: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(body)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** The link a body asks for, or null when it breaks any rule of ATSK-09. */
function asTaskLink(body: string): SessionTask | null {
  const parsed = asEventObject(body)
  if (parsed === null) return null
  const { id, title } = parsed
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return null
  if (title === undefined || title === null) return { id, title: null }
  if (typeof title !== 'string') return null
  const trimmed = title.trim()
  if (trimmed.length > MAX_TITLE_LENGTH) return null
  return { id, title: trimmed === '' ? null : trimmed }
}

export function createActivityHookServer(): ActivityHookServer {
  const sessionByToken = new Map<string, string>()
  const warned = new Set<string>()
  const sockets = new Set<Socket>()
  let listener: HookEventListener | null = null
  let taskListener: TaskLinkListener | null = null
  let mcpResponder: McpResponder | null = null

  const warnOnce = (token: string, message: string): void => {
    if (warned.has(token)) return
    warned.add(token)
    console.warn(`[activity-hooks] ${message}`)
  }

  const httpServer: HttpServer = createServer((req, res) => {
    if (req.method !== 'POST') {
      req.resume()
      answer(res, 405)
      return
    }
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    if (path !== HOOKS_PATH && path !== TASK_PATH && path !== MCP_PATH) {
      req.resume()
      answer(res, 404)
      return
    }
    if (path === MCP_PATH && req.headers.origin !== undefined) {
      // Only a web page sends `Origin`; Claude Code does not.
      req.resume()
      answer(res, 403)
      return
    }
    const token = bearerToken(req)
    const sessionId = token ? sessionByToken.get(token) : undefined
    if (token === undefined || sessionId === undefined) {
      req.resume()
      answer(res, 401)
      return
    }
    const responder = path === MCP_PATH ? mcpResponder : null
    if (path === MCP_PATH && responder === null) {
      req.resume()
      answer(res, 404)
      return
    }

    const cap =
      path === MCP_PATH
        ? MAX_MCP_BODY_BYTES
        : path === TASK_PATH
          ? MAX_TASK_BODY_BYTES
          : MAX_BODY_BYTES
    let size = 0
    let oversized = false
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => {
      size += Buffer.byteLength(chunk, 'utf8')
      if (size > cap) {
        oversized = true
        body = ''
        return
      }
      body += chunk
    })
    req.on('end', () => {
      if (responder !== null) {
        if (oversized) {
          warnOnce(token, `mcp body over ${MAX_MCP_BODY_BYTES} bytes refused`)
          answer(res, 413)
          return
        }
        const version = req.headers['mcp-protocol-version']
        void answerMcp(res, responder, sessionId, {
          version: typeof version === 'string' ? version : undefined,
          body
        })
        return
      }

      if (path === TASK_PATH) {
        if (oversized) {
          warnOnce(token, `task link body over ${MAX_TASK_BODY_BYTES} bytes refused`)
          answer(res, 413)
          return
        }
        const task = asTaskLink(body)
        if (task === null) {
          warnOnce(token, 'task link body was not a valid link')
          answer(res, 400)
          return
        }
        taskListener?.(sessionId, task)
        answer(res, 204)
        return
      }

      answer(res, 204)
      if (oversized) {
        warnOnce(token, `hook body over ${MAX_BODY_BYTES} bytes ignored`)
        return
      }
      const payload = asEventObject(body)
      if (payload === null) {
        warnOnce(token, 'hook body was not a JSON object')
        return
      }
      listener?.(sessionId, payload)
    })
  })

  httpServer.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })

  return {
    start(wanted = 0) {
      return new Promise((resolve, reject) => {
        // A `listen` that failed leaves its callback behind for the next one.
        httpServer.removeAllListeners('listening')
        httpServer.once('error', reject)
        httpServer.listen(wanted, '127.0.0.1', () => {
          httpServer.off('error', reject)
          const { port } = httpServer.address() as AddressInfo
          const base = `http://127.0.0.1:${port}`
          resolve({
            url: `${base}${HOOKS_PATH}`,
            taskUrl: `${base}${TASK_PATH}`,
            mcpUrl: `${base}${MCP_PATH}`,
            port
          })
        })
      })
    },
    register(token, sessionId) {
      sessionByToken.set(token, sessionId)
    },
    revoke(token) {
      sessionByToken.delete(token)
      warned.delete(token)
    },
    onEvent(next) {
      listener = next
    },
    onTaskLink(next) {
      taskListener = next
    },
    onMcp(next) {
      mcpResponder = next
    },
    stop() {
      return new Promise((resolve, reject) => {
        // Keep-alive connections would hold close() open past app quit.
        for (const socket of sockets) socket.destroy()
        sockets.clear()
        // Quit paths can run twice (window-all-closed then before-quit), and a
        // second close would reject with "Server is not running".
        if (!httpServer.listening) {
          resolve()
          return
        }
        httpServer.close((err) => (err ? reject(err) : resolve()))
      })
    }
  }
}
