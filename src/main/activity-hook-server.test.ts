import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionTask } from '../shared/tasks'
import { createActivityHookServer, type ActivityHookServer } from './activity-hook-server'
import type { McpAnswer, McpRequest } from './mcp-protocol'

/** Payload shape from the Claude Code hooks reference. */
const STOP_EVENT = {
  session_id: 'abc123',
  hook_event_name: 'Stop',
  last_assistant_message: 'done'
}

describe('ActivityHookServer', () => {
  let server: ActivityHookServer
  let url: string
  let received: { sessionId: string; payload: Record<string, unknown> }[]

  beforeEach(async () => {
    received = []
    server = createActivityHookServer()
    server.onEvent((sessionId, payload) => received.push({ sessionId, payload }))
    url = (await server.start()).url
    server.register('token-1', 'session-1')
  })

  afterEach(async () => {
    await server.stop()
  })

  const post = async (
    body: string,
    token?: string,
    method = 'POST'
  ): Promise<{ status: number; body: string }> => {
    const res = await fetch(url, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      ...(method === 'POST' ? { body } : {})
    })
    return { status: res.status, body: await res.text() }
  }

  it('binds loopback only', async () => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/hooks$/)
  })

  it('routes a registered token to its session and answers 2xx with no body (ACTV-10)', async () => {
    const res = await post(JSON.stringify(STOP_EVENT), 'token-1')

    expect(res.status).toBe(204)
    expect(res.body).toBe('')
    expect(received).toEqual([{ sessionId: 'session-1', payload: STOP_EVENT }])
  })

  it('rejects a request with no token and dispatches nothing (ACTV-04)', async () => {
    const res = await post(JSON.stringify(STOP_EVENT))

    expect(res.status).toBe(401)
    expect(received).toEqual([])
  })

  it('rejects a token of no live session (ACTV-04)', async () => {
    const res = await post(JSON.stringify(STOP_EVENT), 'token-of-nobody')

    expect(res.status).toBe(401)
    expect(received).toEqual([])
  })

  it('rejects a revoked token, which is the late POST after a session stopped (ACTV-32)', async () => {
    server.revoke('token-1')

    const res = await post(JSON.stringify(STOP_EVENT), 'token-1')

    expect(res.status).toBe(401)
    expect(received).toEqual([])
  })

  it('accepts but ignores a body that is not JSON', async () => {
    const res = await post('not json at all', 'token-1')

    expect(res.status).toBe(204)
    expect(received).toEqual([])
  })

  it.each([
    ['an array', '[1,2,3]'],
    ['a bare string', '"Stop"'],
    ['null', 'null']
  ])('accepts but ignores %s, which is not an event object', async (_label, body) => {
    const res = await post(body, 'token-1')

    expect(res.status).toBe(204)
    expect(received).toEqual([])
  })

  it('accepts but ignores a body past the size cap', async () => {
    const huge = JSON.stringify({ ...STOP_EVENT, tool_response: 'x'.repeat(9_000_000) })

    const res = await post(huge, 'token-1')

    expect(res.status).toBe(204)
    expect(received).toEqual([])
  })

  it('never answers with a body on any path it can produce (ACTV-10)', async () => {
    const responses = [
      await post(JSON.stringify(STOP_EVENT), 'token-1'),
      await post(JSON.stringify(STOP_EVENT)),
      await post(JSON.stringify(STOP_EVENT), 'token-of-nobody'),
      await post('not json', 'token-1'),
      await post('', 'token-1', 'GET')
    ]

    for (const res of responses) {
      expect(res.body).toBe('')
      expect(res.status).toBeGreaterThanOrEqual(200)
    }
  })

  it('serves every registered session from one listener', async () => {
    server.register('token-2', 'session-2')

    await post(JSON.stringify(STOP_EVENT), 'token-1')
    await post(JSON.stringify(STOP_EVENT), 'token-2')

    expect(received.map((r) => r.sessionId)).toEqual(['session-1', 'session-2'])
  })

  it('stops listening when the app quits', async () => {
    await server.stop()

    await expect(post(JSON.stringify(STOP_EVENT), 'token-1')).rejects.toThrow()
  })
})

describe('ActivityHookServer task link', () => {
  let server: ActivityHookServer
  let hooksUrl: string
  let taskUrl: string
  let links: { sessionId: string; task: SessionTask }[]
  let events: { sessionId: string; payload: Record<string, unknown> }[]

  beforeEach(async () => {
    links = []
    events = []
    server = createActivityHookServer()
    server.onEvent((sessionId, payload) => events.push({ sessionId, payload }))
    server.onTaskLink((sessionId, task) => links.push({ sessionId, task }))
    ;({ url: hooksUrl, taskUrl } = await server.start())
    server.register('token-1', 'session-1')
    server.register('token-2', 'session-2')
  })

  afterEach(async () => {
    await server.stop()
  })

  const send = async (
    body: string,
    opts: { token?: string; method?: string; to?: string } = {}
  ): Promise<{ status: number; body: string }> => {
    const method = opts.method ?? 'POST'
    const res = await fetch(opts.to ?? taskUrl, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {})
      },
      ...(method === 'POST' ? { body } : {})
    })
    return { status: res.status, body: await res.text() }
  }

  /** A body of exactly `bytes` bytes: JSON whitespace pads it without changing its value. */
  const paddedTo = (bytes: number): string => {
    const head = '{"id":12345,"title":"Example task"'
    return head + ' '.repeat(bytes - head.length - 1) + '}'
  }

  it('publishes the link url on the hooks listener (ATSK-01)', () => {
    const port = new URL(hooksUrl).port

    expect(taskUrl).toBe(`http://127.0.0.1:${port}/task`)
  })

  it('links the calling session and answers 204 with no body (ATSK-02)', async () => {
    const res = await send(JSON.stringify({ id: 12345, title: 'Example task' }), {
      token: 'token-1'
    })

    expect(res).toEqual({ status: 204, body: '' })
    expect(links).toEqual([{ sessionId: 'session-1', task: { id: 12345, title: 'Example task' } }])
    expect(events).toEqual([])
  })

  it('stores the title trimmed (ATSK-02)', async () => {
    await send(JSON.stringify({ id: 12345, title: '  Example task \n' }), { token: 'token-1' })

    expect(links.map((l) => l.task)).toEqual([{ id: 12345, title: 'Example task' }])
  })

  it('accepts a title of exactly 255 characters after trimming (ATSK-02)', async () => {
    const title = 'x'.repeat(255)

    const res = await send(JSON.stringify({ id: 12345, title: ` ${title} ` }), {
      token: 'token-1'
    })

    expect(res.status).toBe(204)
    expect(links.map((l) => l.task)).toEqual([{ id: 12345, title }])
  })

  it.each([
    ['omitted', { id: 12345 }],
    ['null', { id: 12345, title: null }],
    ['blank', { id: 12345, title: '   ' }]
  ])('stores a null title when it is %s (ATSK-03)', async (_label, body) => {
    const res = await send(JSON.stringify(body), { token: 'token-1' })

    expect(res.status).toBe(204)
    expect(links.map((l) => l.task)).toEqual([{ id: 12345, title: null }])
  })

  it('changes only the session its token names (ATSK-08)', async () => {
    await send(JSON.stringify({ id: 7, title: 'B' }), { token: 'token-2' })

    expect(links).toEqual([{ sessionId: 'session-2', task: { id: 7, title: 'B' } }])
  })

  it.each([
    ['no token', undefined],
    ['a token of no live session', 'token-of-nobody']
  ])('answers 401 with no body to %s and links nothing (ATSK-07)', async (_label, token) => {
    const res = await send(JSON.stringify({ id: 12345, title: 'x' }), { token })

    expect(res).toEqual({ status: 401, body: '' })
    expect(links).toEqual([])
  })

  it('answers 401 to a revoked token and links nothing (ATSK-07)', async () => {
    server.revoke('token-1')

    const res = await send(JSON.stringify({ id: 12345, title: 'x' }), { token: 'token-1' })

    expect(res).toEqual({ status: 401, body: '' })
    expect(links).toEqual([])
  })

  it.each([
    ['a body that is not JSON', 'not json'],
    ['an array', '[12345]'],
    ['null', 'null'],
    ['a missing id', JSON.stringify({ title: 'x' })],
    ['an id that is a string', JSON.stringify({ id: '12345', title: 'x' })],
    ['an id of 0', JSON.stringify({ id: 0, title: 'x' })],
    ['a negative id', JSON.stringify({ id: -1, title: 'x' })],
    ['a fractional id', JSON.stringify({ id: 1.5, title: 'x' })],
    ['an id above 2^53-1', JSON.stringify({ id: 2 ** 53, title: 'x' })],
    ['a title that is a number', JSON.stringify({ id: 12345, title: 42 })],
    ['a title of 256 characters after trimming', JSON.stringify({ id: 1, title: 'x'.repeat(256) })]
  ])('answers 400 with no body to %s and links nothing (ATSK-09)', async (_label, body) => {
    const res = await send(body, { token: 'token-1' })

    expect(res).toEqual({ status: 400, body: '' })
    expect(links).toEqual([])
  })

  it('accepts an id of exactly 2^53-1 (ATSK-09)', async () => {
    const res = await send(JSON.stringify({ id: Number.MAX_SAFE_INTEGER }), { token: 'token-1' })

    expect(res.status).toBe(204)
    expect(links.map((l) => l.task.id)).toEqual([Number.MAX_SAFE_INTEGER])
  })

  it('answers 405 with no body to a method other than POST (ATSK-10)', async () => {
    const res = await send('', { token: 'token-1', method: 'GET' })

    expect(res).toEqual({ status: 405, body: '' })
    expect(links).toEqual([])
  })

  it('answers 404 with no body to a POST on a path it does not serve (ATSK-10)', async () => {
    const other = taskUrl.replace(/\/task$/, '/other')

    const res = await send(JSON.stringify({ id: 12345, title: 'x' }), {
      token: 'token-1',
      to: other
    })

    expect(res).toEqual({ status: 404, body: '' })
    expect(links).toEqual([])
    expect(events).toEqual([])
  })

  it('accepts a body of exactly 4 KiB (ATSK-10)', async () => {
    const res = await send(paddedTo(4096), { token: 'token-1' })

    expect(res.status).toBe(204)
    expect(links.map((l) => l.task)).toEqual([{ id: 12345, title: 'Example task' }])
  })

  it('answers 413 with no body to a body over 4 KiB and links nothing (ATSK-10)', async () => {
    const res = await send(paddedTo(4097), { token: 'token-1' })

    expect(res).toEqual({ status: 413, body: '' })
    expect(links).toEqual([])
  })

  it('still folds a hook posted to the hooks url into activity, never into a link (ATSK-11)', async () => {
    const res = await send(JSON.stringify(STOP_EVENT), { token: 'token-1', to: hooksUrl })

    expect(res).toEqual({ status: 204, body: '' })
    expect(events).toEqual([{ sessionId: 'session-1', payload: STOP_EVENT }])
    expect(links).toEqual([])
  })

  it('never treats a link body posted to the hooks url as a link (ATSK-11)', async () => {
    await send(JSON.stringify({ id: 12345, title: 'x' }), { token: 'token-1', to: hooksUrl })

    expect(links).toEqual([])
  })
})

describe('ActivityHookServer mcp', () => {
  let server: ActivityHookServer
  let hooksUrl: string
  let taskUrl: string
  let mcpUrl: string
  let events: { sessionId: string; payload: Record<string, unknown> }[]
  let links: { sessionId: string; task: SessionTask }[]
  let calls: { sessionId: string; request: McpRequest }[]
  let reply: McpAnswer

  const respond = async (sessionId: string, request: McpRequest): Promise<McpAnswer> => {
    calls.push({ sessionId, request })
    return reply
  }

  beforeEach(async () => {
    events = []
    links = []
    calls = []
    reply = { status: 200, body: '{"ok":true}' }
    server = createActivityHookServer()
    server.onEvent((sessionId, payload) => events.push({ sessionId, payload }))
    server.onTaskLink((sessionId, task) => links.push({ sessionId, task }))
    server.onMcp(respond)
    ;({ url: hooksUrl, taskUrl, mcpUrl } = await server.start())
    server.register('token-1', 'session-1')
    server.register('token-2', 'session-2')
  })

  afterEach(async () => {
    await server.stop()
  })

  const send = async (
    body: string,
    opts: {
      token?: string
      method?: string
      headers?: Record<string, string>
      url?: string
    } = {}
  ): Promise<{ status: number; body: string; type: string | null }> => {
    const method = opts.method ?? 'POST'
    const res = await fetch(opts.url ?? mcpUrl, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.headers ?? {})
      },
      ...(method === 'POST' ? { body } : {})
    })
    return { status: res.status, body: await res.text(), type: res.headers.get('content-type') }
  }

  it('publishes the mcp url on the same loopback listener (SCTX-10)', () => {
    const port = new URL(hooksUrl).port

    expect(mcpUrl).toBe(`http://127.0.0.1:${port}/mcp`)
  })

  it('hands the session, the protocol version and the exact body to the responder (SCTX-10)', async () => {
    const res = await send('{"jsonrpc":"2.0"}', {
      token: 'token-1',
      headers: { 'MCP-Protocol-Version': '2025-11-25' }
    })

    expect(calls).toEqual([
      { sessionId: 'session-1', request: { version: '2025-11-25', body: '{"jsonrpc":"2.0"}' } }
    ])
    expect(res).toEqual({ status: 200, body: '{"ok":true}', type: 'application/json' })
  })

  it('hands an undefined version when the protocol header is missing (SCTX-10)', async () => {
    await send('x', { token: 'token-1' })

    expect(calls).toEqual([{ sessionId: 'session-1', request: { version: undefined, body: 'x' } }])
  })

  it('gives each request to the session its own token names (SCTX-10)', async () => {
    await send('a', { token: 'token-1' })
    await send('b', { token: 'token-2' })

    expect(calls.map((c) => c.sessionId)).toEqual(['session-1', 'session-2'])
  })

  it('answers the status the responder gives with no body when it gives null (SCTX-10)', async () => {
    reply = { status: 202, body: null }

    const res = await send('x', { token: 'token-1' })

    expect(res).toEqual({ status: 202, body: '', type: null })
  })

  it('sends only the most recently registered responder (SCTX-10)', async () => {
    const second: McpAnswer[] = []
    server.onMcp(async (sessionId, request) => {
      second.push({ status: 200, body: null })
      return respond(sessionId, request)
    })

    await send('x', { token: 'token-1' })

    expect(second).toEqual([{ status: 200, body: null }])
    expect(calls).toHaveLength(1)
  })

  it.each([
    ['no token', undefined],
    ['a token of no live session', 'token-of-nobody']
  ])('answers 401 with no body to %s and calls no responder (SCTX-09)', async (_label, token) => {
    const res = await send('x', { token })

    expect(res).toEqual({ status: 401, body: '', type: null })
    expect(calls).toEqual([])
  })

  it('answers 401 to a revoked token and calls no responder (SCTX-09)', async () => {
    server.revoke('token-1')

    const res = await send('x', { token: 'token-1' })

    expect(res).toEqual({ status: 401, body: '', type: null })
    expect(calls).toEqual([])
  })

  it('answers 405 with no body to a GET and calls no responder (SCTX-11)', async () => {
    const res = await send('', { token: 'token-1', method: 'GET' })

    expect(res).toEqual({ status: 405, body: '', type: null })
    expect(calls).toEqual([])
  })

  it('answers 403 with no body to a request carrying Origin and calls no responder (SCTX-11)', async () => {
    const res = await send('x', { token: 'token-1', headers: { Origin: 'http://localhost' } })

    expect(res).toEqual({ status: 403, body: '', type: null })
    expect(calls).toEqual([])
  })

  it('answers 413 with no body to a body of 65537 bytes and calls no responder (SCTX-11)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const res = await send('é'.repeat(32768) + 'a', { token: 'token-1' })

      expect(res).toEqual({ status: 413, body: '', type: null })
      expect(calls).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })

  it('reads a body of exactly 65536 bytes and passes it on unchanged (SCTX-11)', async () => {
    const body = 'é'.repeat(32768)

    const res = await send(body, { token: 'token-1' })

    expect(res.status).toBe(200)
    expect(calls).toEqual([{ sessionId: 'session-1', request: { version: undefined, body } }])
  })

  it('refuses a GET with Origin and no token by method first, so 405 (SCTX-11)', async () => {
    const res = await send('', {
      method: 'GET',
      headers: { Origin: 'http://localhost' }
    })

    expect(res).toEqual({ status: 405, body: '', type: null })
  })

  it('refuses a POST with Origin and no token by Origin first, so 403 (SCTX-11)', async () => {
    const res = await send('x', { headers: { Origin: 'http://localhost' } })

    expect(res).toEqual({ status: 403, body: '', type: null })
  })

  it('answers 401 to no token and 404 to a valid token with no responder, both before an oversized body is read (SCTX-11)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const bare = createActivityHookServer()
    try {
      const urls = await bare.start()
      bare.register('token-1', 'session-1')
      const unanswered = await fetch(urls.mcpUrl, {
        method: 'POST',
        headers: { authorization: 'Bearer token-1' },
        body: 'é'.repeat(32768) + 'a'
      })
      const noToken = await fetch(urls.mcpUrl, {
        method: 'POST',
        body: 'é'.repeat(32768) + 'a'
      })

      expect(unanswered.status).toBe(404)
      expect(noToken.status).toBe(401)
    } finally {
      await bare.stop()
      warn.mockRestore()
    }
  })

  it.each([
    ['hooks', 'url'],
    ['task', 'taskUrl']
  ] as const)(
    'keeps the %s path answering 204 with no body, even with Origin (SCTX-11)',
    async (_label, which) => {
      const target = which === 'url' ? hooksUrl : taskUrl
      const body = which === 'url' ? JSON.stringify({ hook_event_name: 'Stop' }) : '{"id":5}'

      const res = await send(body, {
        token: 'token-1',
        url: target,
        headers: { Origin: 'http://localhost' }
      })

      expect(res).toEqual({ status: 204, body: '', type: null })
      expect(calls).toEqual([])
    }
  )

  it('keeps /hooks and /task answering as before and never calls the responder (SCTX-11)', async () => {
    const hook = await send(JSON.stringify({ hook_event_name: 'Stop' }), {
      token: 'token-1',
      url: hooksUrl
    })
    const task = await send('{"id":5}', { token: 'token-1', url: taskUrl })
    const other = await send('{"id":5}', {
      token: 'token-1',
      url: taskUrl.replace(/\/task$/, '/other')
    })

    expect(hook).toEqual({ status: 204, body: '', type: null })
    expect(task).toEqual({ status: 204, body: '', type: null })
    expect(other).toEqual({ status: 404, body: '', type: null })
    expect(events).toHaveLength(1)
    expect(links).toHaveLength(1)
    expect(calls).toEqual([])
  })

  it('answers 404 with no body when no responder is registered (SCTX-11)', async () => {
    const bare = createActivityHookServer()
    try {
      const { mcpUrl: url } = await bare.start()
      bare.register('token-1', 'session-1')
      const res = await fetch(url, {
        method: 'POST',
        headers: { authorization: 'Bearer token-1' },
        body: 'x'
      })

      expect(res.status).toBe(404)
      expect(await res.text()).toBe('')
    } finally {
      await bare.stop()
    }
  })

  it.each([
    ['rejects', async (): Promise<McpAnswer> => Promise.reject(new Error('boom'))],
    [
      'throws synchronously',
      (): Promise<McpAnswer> => {
        throw new Error('boom')
      }
    ]
  ])(
    'answers 500 with no body when the responder %s, and goes on serving (SCTX-11)',
    async (_label, failing) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        server.onMcp(failing)

        const failed = await send('x', { token: 'token-1' })
        expect(failed).toEqual({ status: 500, body: '', type: null })
        expect(error).toHaveBeenCalledWith(
          '[activity-hooks] mcp responder failed',
          expect.any(Error)
        )

        server.onMcp(respond)
        const next = await send('x', { token: 'token-1' })
        expect(next.status).toBe(200)
      } finally {
        error.mockRestore()
      }
    }
  )
})
