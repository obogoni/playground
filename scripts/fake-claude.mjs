#!/usr/bin/env node
/* Stands in for Claude Code in the herdr-sessions and set-context smokes: same launch
 * (`claude --mcp-config <file> --settings <file>`), same hooks (HTTP posts to the url in that file, with the
 * token from the environment), a transcript of the same shape, and `claude agents
 * --json`. It never talks to Anthropic and needs no sign-in.
 *
 * Every line it prints is numbered, and each is also written to FAKE_CLAUDE_DIR,
 * so a reader can tell what reached the terminal from what was printed. Lines
 * typed at it are commands:
 *   burst <n>   print n numbered lines        size      print the terminal's size
 *   tool        a tool call starts            end       the turn ends
 *   child       start a process of its own session (setsid)
 *   tick        print a numbered line every 100 ms from now on
 *   context <json>  call `set_context` with these arguments (set-context smoke)
 *   exit <c>    end with that code
 * With `--mcp-config` it opens the `playground` server as Claude Code does, and writes
 * each answer, one JSON per line, to `<dir>/<pid>.mcp` and `<dir>/<pid>.context`.
 * `<dir>/<pid>.do` with one of them runs it without the terminal.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const dir = process.env.FAKE_CLAUDE_DIR
mkdirSync(dir, { recursive: true })
const args = process.argv.slice(2)
const running = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

if (args[0] === 'agents') {
  const live = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
    .filter((a) => running(a.pid))
  console.log(JSON.stringify(live.map(({ sessionId, name }) => ({ sessionId, name }))))
  process.exit(0)
}

const pid = process.pid
const sessionId = randomUUID()
const transcript = join(dir, `${pid}.jsonl`)
const at = args.indexOf('--settings')
const settings = at === -1 ? null : JSON.parse(readFileSync(args[at + 1], 'utf8'))
const url = settings?.hooks.Stop[0].hooks[0].url
const self = { pid, sessionId, name: `fake-${pid}`, url, args }
writeFileSync(join(dir, `${pid}.json`), JSON.stringify(self))

let line = 0
const print = (text) => {
  line++
  const numbered = `L${String(line).padStart(5, '0')} ${text}`
  appendFileSync(join(dir, `${pid}.out`), numbered + '\n')
  process.stdout.write(numbered + '\r\n')
}
const record = (entry) => appendFileSync(transcript, JSON.stringify(entry) + '\n')
const hook = async (event, extra = {}) => {
  if (!url) return
  const body = {
    hook_event_name: event,
    session_id: sessionId,
    transcript_path: transcript,
    ...extra
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${process.env.PLAYGROUND_ACTIVITY_TOKEN}`
      },
      body: JSON.stringify(body)
    })
    appendFileSync(join(dir, `${pid}.hooks`), `${event} ${res.status}\n`)
  } catch (err) {
    appendFileSync(join(dir, `${pid}.hooks`), `${event} ${err.cause?.code ?? err.message}\n`)
  }
}

/** The `playground` server of `--mcp-config`, with the token Claude Code would put in. */
const mcpAt = args.indexOf('--mcp-config')
const mcp =
  mcpAt === -1 ? null : JSON.parse(readFileSync(args[mcpAt + 1], 'utf8')).mcpServers.playground
let mcpId = 0
/** One request; without `id` it is a notification. The result says what came back, or why not. */
const mcpPost = async (method, params, { version, notify = false } = {}) => {
  try {
    const res = await fetch(mcp.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(version ? { 'mcp-protocol-version': version } : {}),
        ...Object.fromEntries(
          Object.entries(mcp.headers).map(([name, value]) => [
            name,
            value.replace(/\$\{(\w+)\}/g, (_, key) => process.env[key] ?? '')
          ])
        )
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...(notify ? {} : { id: ++mcpId }), method, params })
    })
    const text = await res.text()
    return { method, status: res.status, body: text === '' ? null : JSON.parse(text) }
  } catch (err) {
    return { method, status: null, error: err.cause?.code ?? err.message }
  }
}
const HANDSHAKE = '2025-11-25'
/** What Claude Code 2.1.358 sends: `server/discover`, and the handshake after its `400`. */
const mcpOpen = async () => {
  const log = (answer) => appendFileSync(join(dir, `${pid}.mcp`), JSON.stringify(answer) + '\n')
  const discover = await mcpPost('server/discover', {}, { version: '2026-07-28' })
  log(discover)
  if (discover.status !== 400) return
  const clientInfo = { name: 'fake-claude', version: '0' }
  log(await mcpPost('initialize', { protocolVersion: HANDSHAKE, capabilities: {}, clientInfo }, {}))
  log(await mcpPost('notifications/initialized', {}, { version: HANDSHAKE, notify: true }))
  log(await mcpPost('tools/list', {}, { version: HANDSHAKE }))
}

const commands = {
  context: async (...json) => {
    const params = { name: 'set_context', arguments: JSON.parse(json.join(' ')) }
    const answer = await mcpPost('tools/call', params, { version: HANDSHAKE })
    appendFileSync(join(dir, `${pid}.context`), JSON.stringify(answer) + '\n')
  },
  burst: (n) => {
    for (let i = 0; i < Number(n); i++) print('burst')
  },
  size: () => print(`size ${process.stdout.columns}x${process.stdout.rows}`),
  tool: async () => {
    record({ type: 'user', message: { role: 'user', content: 'do it' } })
    record({ type: 'assistant', message: { stop_reason: 'tool_use' } })
    print('tool')
    await hook('UserPromptSubmit', { prompt: 'do it' })
    await hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } })
  },
  end: async () => {
    record({ type: 'assistant', message: { stop_reason: 'end_turn' } })
    record({ type: 'system', subtype: 'turn_duration' })
    print('end')
    await hook('Stop')
  },
  child: () => {
    // On Windows a detached process gets a console of its own; its folder marks it.
    const child =
      process.platform === 'win32'
        ? spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', dir], {
            stdio: 'ignore',
            detached: true
          })
        : spawn('setsid', ['sleep', '600'], { stdio: 'ignore', detached: true })
    child.unref()
    print('child')
    setTimeout(() => writeFileSync(join(dir, `${pid}.child`), String(child.pid)), 200)
  },
  tick: () => setInterval(() => print('tick'), 100),
  exit: (code) => process.exit(Number(code))
}
const run = (text) => {
  const [name, ...rest] = text.trim().split(' ')
  if (commands[name]) void commands[name](...rest)
  else if (name) print(`typed ${text.trim()}`)
}

print(
  `agent ${pid} ${args.includes('--') ? args[args.indexOf('--') + 1] : 'ready'} in ${process.stdout.columns}x${process.stdout.rows}`
)
await hook('SessionStart', { source: 'startup' })
if (mcp) await mcpOpen()
createInterface({ input: process.stdin }).on('line', run)
process.stdout.on('resize', () => print(`resized ${process.stdout.columns}x${process.stdout.rows}`))
// Windows tells a program of a new size only while it reads raw keys.
if (process.platform === 'win32') setInterval(() => process.stdout._refreshSize?.(), 100)
setInterval(() => {
  const order = join(dir, `${pid}.do`)
  if (!existsSync(order)) return
  const text = readFileSync(order, 'utf8')
  rmSync(order)
  run(text)
}, 50)
