/**
 * The `--settings` payload the app appends to a Claude Code launch so that one
 * session reports its lifecycle to the app (AD-019, ACTV-01).
 *
 * `--settings` applies for a single session and writes to no settings file, and
 * hook entries merge across levels, so the user's own hooks keep running beside
 * these. The two allowlist keys are lists and merge the same way: naming our own
 * url and env var keeps the hooks working if the user or an administrator ever
 * defines `allowedHttpHookUrls` / `httpHookAllowedEnvVars`.
 *
 * Pure: the port is decided by the server, and the token is per session and
 * arrives through the environment, so this file is the same for every launch.
 */

/** Environment variable the app sets on the PTY; the hook reads it for its header. */
export const ACTIVITY_TOKEN_ENV = 'PLAYGROUND_ACTIVITY_TOKEN'

/** Environment variable the app sets beside the token: where the agent links its session to a task (ATSK-01). */
export const TASK_URL_ENV = 'PLAYGROUND_TASK_URL'

/**
 * Claude Code blocks on an http hook until it answers, so the bound must be
 * short: the app is a local process that either answers in milliseconds or is
 * wedged, and five seconds is the spec's ceiling (ACTV-11).
 */
export const HOOK_TIMEOUT_SECONDS = 5

/** Exactly the events the spec's Transition Table reads. */
export const HOOKED_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Notification',
  'Elicitation',
  'ElicitationResult',
  'Stop',
  'StopFailure',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'SessionEnd'
] as const

export interface HttpHook {
  type: 'http'
  url: string
  timeout: number
  headers: Record<string, string>
  allowedEnvVars: string[]
}

/**
 * The MCP server name and the tool permission. Both are the names
 * `contextServer` (`session-context.ts`) serves, so they must match it.
 */
const MCP_SERVER = 'playground'
const SET_CONTEXT_PERMISSION = `mcp__${MCP_SERVER}__set_context`

export interface ClaudeHookSettings {
  hooks: Record<string, { hooks: HttpHook[] }[]>
  allowedHttpHookUrls: string[]
  httpHookAllowedEnvVars: string[]
  permissions: { allow: string[] }
}

export function buildClaudeHookSettings(url: string): ClaudeHookSettings {
  const handler: HttpHook = {
    type: 'http',
    url,
    timeout: HOOK_TIMEOUT_SECONDS,
    headers: { Authorization: `Bearer $${ACTIVITY_TOKEN_ENV}` },
    allowedEnvVars: [ACTIVITY_TOKEN_ENV]
  }
  // No `matcher`: every occurrence of each event is reported, because the
  // machine decides what matters from the payload, not from a filter.
  const hooks = Object.fromEntries(HOOKED_EVENTS.map((event) => [event, [{ hooks: [handler] }]]))
  return {
    hooks,
    allowedHttpHookUrls: [url],
    httpHookAllowedEnvVars: [ACTIVITY_TOKEN_ENV],
    // Only the context tool is pre-approved; the session asks for nothing else.
    permissions: { allow: [SET_CONTEXT_PERMISSION] }
  }
}

/** The `--mcp-config` payload (content of `claude-mcp.json`), per session launch (SCTX-06). */
export interface ClaudeMcpConfig {
  mcpServers: Record<
    string,
    { type: 'http'; url: string; headers: Record<string, string>; alwaysLoad: boolean }
  >
}

/**
 * The `--mcp-config` file the app writes beside the hook settings. Claude Code
 * expands `${PLAYGROUND_ACTIVITY_TOKEN}` itself, so no token is written to disk.
 * `alwaysLoad` makes the tool available from the first turn (SCTX-06).
 */
export function buildClaudeMcpConfig(url: string): ClaudeMcpConfig {
  return {
    mcpServers: {
      [MCP_SERVER]: {
        type: 'http',
        url,
        headers: { Authorization: `Bearer \${${ACTIVITY_TOKEN_ENV}}` },
        alwaysLoad: true
      }
    }
  }
}
