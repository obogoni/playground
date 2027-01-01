import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ACTIVITY_TOKEN_ENV,
  buildClaudeHookSettings,
  buildClaudeMcpConfig,
  HOOKED_EVENTS,
  HOOK_TIMEOUT_SECONDS
} from './claude-hook-settings'
import { contextServer } from './session-context'

const URL = 'http://127.0.0.1:51234/hooks'

/** Every event the spec's Transition Table reads, and nothing else. */
const TABLE_EVENTS = [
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
]

describe('HOOKED_EVENTS', () => {
  it('subscribes to exactly the events the transition table reads', () => {
    expect([...HOOKED_EVENTS].sort()).toEqual([...TABLE_EVENTS].sort())
  })
})

describe('buildClaudeHookSettings', () => {
  const settings = buildClaudeHookSettings(URL)

  it('registers one handler for every hooked event', () => {
    expect(Object.keys(settings.hooks).sort()).toEqual([...TABLE_EVENTS].sort())
  })

  it('sends every event to the app over http', () => {
    for (const event of TABLE_EVENTS) {
      const [handler] = settings.hooks[event][0].hooks
      expect(handler.type).toBe('http')
      expect(handler.url).toBe(URL)
    }
  })

  it('bounds each hook so an unresponsive app cannot stall the agent (ACTV-11)', () => {
    expect(HOOK_TIMEOUT_SECONDS).toBeLessThanOrEqual(5)
    for (const event of TABLE_EVENTS) {
      expect(settings.hooks[event][0].hooks[0].timeout).toBe(HOOK_TIMEOUT_SECONDS)
    }
  })

  it('carries the session token as a bearer header from the environment', () => {
    const [handler] = settings.hooks.Stop[0].hooks
    expect(handler.headers.Authorization).toBe(`Bearer $${ACTIVITY_TOKEN_ENV}`)
    expect(handler.allowedEnvVars).toEqual([ACTIVITY_TOKEN_ENV])
  })

  it('leaves every entry unfiltered, so no occurrence of an event is missed', () => {
    for (const event of TABLE_EVENTS) {
      expect(settings.hooks[event][0]).not.toHaveProperty('matcher')
    }
  })

  it('allowlists its own url and env var, so a user or org allowlist merges instead of blocking', () => {
    expect(settings.allowedHttpHookUrls).toEqual([URL])
    expect(settings.httpHookAllowedEnvVars).toEqual([ACTIVITY_TOKEN_ENV])
  })

  it('survives the round trip through the settings file', () => {
    expect(JSON.parse(JSON.stringify(settings))).toEqual(settings)
  })

  it('allows the set_context tool and nothing else, without a prompt (SCTX-06)', () => {
    expect(settings.permissions).toEqual({ allow: ['mcp__playground__set_context'] })
    expect(Object.keys(settings).sort()).toEqual(
      ['allowedHttpHookUrls', 'hooks', 'httpHookAllowedEnvVars', 'permissions'].sort()
    )
  })
})

describe('buildClaudeMcpConfig', () => {
  const MCP_URL = 'http://127.0.0.1:51234/mcp'

  it('serves only the playground server over http, with the session token and alwaysLoad (SCTX-06)', () => {
    expect(buildClaudeMcpConfig(MCP_URL)).toEqual({
      mcpServers: {
        playground: {
          type: 'http',
          url: MCP_URL,
          headers: { Authorization: 'Bearer ${PLAYGROUND_ACTIVITY_TOKEN}' },
          alwaysLoad: true
        }
      }
    })
  })

  it('names the server and the permission the way contextServer does (SCTX-06)', () => {
    const server = contextServer('1.0.0', async () => ({ text: '', isError: false }))
    const config = buildClaudeMcpConfig(MCP_URL)
    expect(Object.keys(config.mcpServers)).toEqual([server.name])
    const allowed = `mcp__${server.name}__${server.tools[0].name}`
    expect(buildClaudeHookSettings(MCP_URL).permissions.allow).toEqual([allowed])
  })
})

describe('README', () => {
  it('tells the user what set_context does and how to recover it (SCTX-30)', () => {
    const readme = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'README.md'),
      'utf8'
    ).replace(/\s+/g, ' ')
    for (const text of [
      'set_context',
      'next **Respawn**',
      'three calls in a row',
      '/mcp',
      '**Reconnect**',
      'another program'
    ]) {
      expect(readme).toContain(text)
    }
  })
})
