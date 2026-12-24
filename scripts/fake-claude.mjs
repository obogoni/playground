#!/usr/bin/env node
/* Stands in for Claude Code in the herdr-sessions smoke: same launch (`claude
 * --settings <file>`), same hooks (HTTP posts to the url in that file, with the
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
 *   exit <c>    end with that code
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

const commands = {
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
