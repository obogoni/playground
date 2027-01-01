import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { preProcessFile } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { handleMcp, type McpAnswer, type McpServer, type ToolAnswer } from './mcp-protocol'

type Call = (args: Record<string, unknown>) => Promise<ToolAnswer>

/** The server of these tests: one tool `echo` that records the arguments of each call. */
function makeServer(call?: Call): { server: McpServer; calls: Record<string, unknown>[] } {
  const calls: Record<string, unknown>[] = []
  const server: McpServer = {
    name: 'playground',
    version: '1.0.0',
    instructions: 'do it',
    tools: [
      {
        name: 'echo',
        description: 'Echo',
        inputSchema: { type: 'object' },
        call: async (args) => {
          calls.push(args)
          return call ? call(args) : { text: JSON.stringify(args), isError: false }
        }
      }
    ]
  }
  return { server, calls }
}

/** The JSON text of a message with id 7 and jsonrpc 2.0; a field set to undefined is left out. */
function message(fields: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: '2.0', id: 7, ...fields })
}

function ask(server: McpServer, body: string, version?: string): Promise<McpAnswer> {
  return handleMcp(server, { version, body })
}

/** The parsed JSON body of an answer that has one. */
function parse(answer: McpAnswer): unknown {
  return JSON.parse(answer.body as string)
}

describe('handleMcp', () => {
  describe('version and handshake', () => {
    it('turns server/discover away with an empty 400, and the initialize that follows is answered (SCTX-02)', async () => {
      const { server } = makeServer()

      const discover = await ask(server, message({ method: 'server/discover' }), '2026-07-28')
      expect(discover).toEqual({ status: 400, body: null })

      // The fallback Claude Code makes: initialize with no header version.
      const init = await ask(
        server,
        message({ method: 'initialize', params: { protocolVersion: '2025-11-25' } })
      )
      expect(init.status).toBe(200)
      expect(parse(init)).toMatchObject({ result: { protocolVersion: '2025-11-25' } })
    })

    it.each<[string | undefined]>([['2025-11-25'], ['2025-06-18'], [undefined]])(
      'answers ping when the header version is %j (SCTX-02)',
      async (version) => {
        const { server } = makeServer()

        const answer = await ask(server, message({ method: 'ping' }), version)

        expect(answer.status).toBe(200)
      }
    )

    it.each<[string]>([['2025-03-26'], ['2026-07-28'], ['']])(
      'turns ping away with an empty 400 when the header version is %j (SCTX-02)',
      async (version) => {
        const { server } = makeServer()

        const answer = await ask(server, message({ method: 'ping' }), version)

        expect(answer).toEqual({ status: 400, body: null })
      }
    )
  })

  describe('initialize', () => {
    it.each<[unknown, string]>([
      ['2025-06-18', '2025-06-18'],
      ['2025-11-25', '2025-11-25'],
      ['2026-07-28', '2025-11-25'],
      [42, '2025-11-25'],
      [undefined, '2025-11-25']
    ])('answers protocolVersion %j with %j (SCTX-03)', async (requested, expected) => {
      const { server } = makeServer()

      const answer = await ask(
        server,
        message({ method: 'initialize', params: { protocolVersion: requested } })
      )

      expect(parse(answer)).toMatchObject({ result: { protocolVersion: expected } })
    })

    it('answers 2025-11-25 when the request has no params (SCTX-03)', async () => {
      const { server } = makeServer()

      const answer = await ask(server, message({ method: 'initialize' }))

      expect(parse(answer)).toMatchObject({ result: { protocolVersion: '2025-11-25' } })
    })

    it('answers only protocolVersion, capabilities, serverInfo and instructions (SCTX-03)', async () => {
      const { server } = makeServer()

      const answer = await ask(
        server,
        message({ method: 'initialize', params: { protocolVersion: '2025-06-18' } })
      )

      expect(parse(answer)).toEqual({
        jsonrpc: '2.0',
        id: 7,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'playground', version: '1.0.0' },
          instructions: 'do it'
        }
      })
    })
  })

  describe('ping, tools/list and notifications', () => {
    it('answers ping with an empty result (SCTX-04)', async () => {
      const { server } = makeServer()

      const answer = await ask(server, message({ method: 'ping' }))

      expect(parse(answer)).toEqual({ jsonrpc: '2.0', id: 7, result: {} })
    })

    it('lists each tool with its name, description and inputSchema (SCTX-04)', async () => {
      const { server } = makeServer()
      server.tools.push({
        name: 'other',
        description: 'Other',
        inputSchema: { type: 'object', properties: {} },
        call: async () => ({ text: '', isError: false })
      })

      const answer = await ask(server, message({ method: 'tools/list' }))

      expect(parse(answer)).toEqual({
        jsonrpc: '2.0',
        id: 7,
        result: {
          tools: [
            { name: 'echo', description: 'Echo', inputSchema: { type: 'object' } },
            { name: 'other', description: 'Other', inputSchema: { type: 'object', properties: {} } }
          ]
        }
      })
    })

    it.each<[string, Record<string, unknown>]>([
      ['notifications/initialized', { method: 'notifications/initialized' }],
      ['tools/call of echo', { method: 'tools/call', params: { name: 'echo', arguments: {} } }],
      ['an unknown method', { method: 'nope/unknown' }]
    ])(
      'answers a message without id (%s) with an empty 202 and runs nothing (SCTX-04)',
      async (_label, fields) => {
        const { server, calls } = makeServer()

        const answer = await ask(server, message({ ...fields, id: undefined }))

        expect(answer).toEqual({ status: 202, body: null })
        expect(calls).toEqual([])
      }
    )
  })

  describe('tools/call', () => {
    it('calls the tool with the arguments and returns its text in content (SCTX-01)', async () => {
      const { server, calls } = makeServer()

      const answer = await ask(
        server,
        message({ method: 'tools/call', params: { name: 'echo', arguments: { a: 1 } } })
      )

      expect(calls).toEqual([{ a: 1 }])
      expect(answer.status).toBe(200)
      expect(parse(answer)).toEqual({
        jsonrpc: '2.0',
        id: 7,
        result: { content: [{ type: 'text', text: '{"a":1}' }], isError: false }
      })
    })

    it('calls the tool with an empty object when arguments are missing (SCTX-01)', async () => {
      const { server, calls } = makeServer()

      await ask(server, message({ method: 'tools/call', params: { name: 'echo' } }))

      expect(calls).toEqual([{}])
    })

    it('returns the isError the tool said, with its text (SCTX-01)', async () => {
      const { server } = makeServer(async () => ({ text: 'boom', isError: true }))

      const answer = await ask(
        server,
        message({ method: 'tools/call', params: { name: 'echo', arguments: {} } })
      )

      expect(answer.status).toBe(200)
      expect(parse(answer)).toEqual({
        jsonrpc: '2.0',
        id: 7,
        result: { content: [{ type: 'text', text: 'boom' }], isError: true }
      })
    })
  })

  describe('errors', () => {
    it('answers an unknown method with -32601 (SCTX-05)', async () => {
      const { server } = makeServer()

      const answer = await ask(server, message({ id: 'a', method: 'resources/list' }))

      expect(answer.status).toBe(200)
      expect(parse(answer)).toMatchObject({ id: 'a', error: { code: -32601 } })
    })

    it('answers tools/call of another tool with -32602 (SCTX-05)', async () => {
      const { server, calls } = makeServer()

      const answer = await ask(
        server,
        message({ id: 'a', method: 'tools/call', params: { name: 'outra', arguments: {} } })
      )

      expect(answer.status).toBe(200)
      expect(parse(answer)).toMatchObject({ id: 'a', error: { code: -32602 } })
      expect(calls).toEqual([])
    })

    it.each<[unknown]>([[[]], [null], ['x'], [1]])(
      'answers arguments %j with -32602 and does not call the tool (SCTX-05)',
      async (argumentsValue) => {
        const { server, calls } = makeServer()

        const answer = await ask(
          server,
          message({
            id: 'a',
            method: 'tools/call',
            params: { name: 'echo', arguments: argumentsValue }
          })
        )

        expect(answer.status).toBe(200)
        expect(parse(answer)).toMatchObject({ id: 'a', error: { code: -32602 } })
        expect(calls).toEqual([])
      }
    )

    it('answers a tool that throws with -32603, keeps the exception out of the body and logs it (SCTX-05)', async () => {
      const { server } = makeServer(async () => {
        throw new Error('secret detail')
      })
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const answer = await ask(
          server,
          message({ id: 'a', method: 'tools/call', params: { name: 'echo', arguments: {} } })
        )

        expect(answer.status).toBe(200)
        expect(parse(answer)).toMatchObject({ id: 'a', error: { code: -32603 } })
        expect(answer.body).not.toContain('secret detail')
        expect(spy).toHaveBeenCalledWith(expect.stringContaining('echo'), expect.any(Error))
      } finally {
        spy.mockRestore()
      }
    })

    it('echoes the id as sent, including 0 and the empty string (SCTX-05)', async () => {
      const { server } = makeServer()

      const zero = await ask(server, message({ id: 0, method: 'ping' }))
      const empty = await ask(server, message({ id: '', method: 'ping' }))

      expect(parse(zero)).toEqual({ jsonrpc: '2.0', id: 0, result: {} })
      expect(parse(empty)).toEqual({ jsonrpc: '2.0', id: '', result: {} })
    })

    it.each<[string, string]>([
      ['broken JSON', '{'],
      ['a list', '[]'],
      [
        'a list holding a valid request',
        JSON.stringify([{ jsonrpc: '2.0', id: 7, method: 'ping' }])
      ],
      ['null', 'null'],
      ['jsonrpc 1.0', message({ jsonrpc: '1.0', method: 'ping' })],
      ['no jsonrpc', JSON.stringify({ id: 7, method: 'ping' })],
      ['no method', message({ method: undefined })],
      ['a method that is not text', message({ method: 5 })],
      ['id null', message({ id: null, method: 'ping' })],
      ['id true', message({ id: true, method: 'ping' })],
      ['id an object', message({ id: {}, method: 'ping' })]
    ])('turns away %s with an empty 400 (SCTX-05)', async (_label, body) => {
      const { server } = makeServer()

      const answer = await ask(server, body)

      expect(answer).toEqual({ status: 400, body: null })
    })
  })
})

describe('mcp-protocol.ts source', () => {
  it('imports nothing from outside the project (SCTX-01)', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./mcp-protocol.ts', import.meta.url)),
      'utf8'
    )

    const imported = preProcessFile(source, true, true)
      .importedFiles.map((file) => file.fileName)
      .filter((name) => !name.startsWith('.') && !name.startsWith('node:'))

    expect(imported).toEqual([])
  })

  it('adds no MCP package to package.json (SCTX-01)', () => {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    const names = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {})
    ]

    expect(names.filter((name) => name.startsWith('@modelcontextprotocol/'))).toEqual([])
  })
})
