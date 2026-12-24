/* herdr-sessions smoke: sessions that outlive the app (spec
 * `.specs/features/herdr-sessions/`), on Linux and Windows. Launches the BUILT app on a
 * temporary home, kills it, opens it again and compares what came back with
 * what the agents themselves wrote down. The agent is `fake-claude.mjs`; no
 * Claude account is used. Hand-run, never in CI (TESTING.md).
 *
 * Run: npx electron-vite build
 *      xvfb-run -a node scripts/smoke-herdr-sessions.mjs [scenario...]
 *      node scripts/smoke-herdr-sessions.mjs [scenario...]                on Windows
 * Scenarios (all of them without arguments, one after the other):
 *      crash early reopen quit profiles fallback port core lost switch refused
 *      signal (Linux only)  logoff (Windows only)  update updatequit (SMOKE_UPDATE)
 * Env: SMOKE_EXE=<packaged app> runs that instead of the dev build;
 *      SMOKE_OLD_HC=<dir with herdr-core and hc.json> is needed by `switch`;
 *      SMOKE_UPDATE=<dir with playground-0.1.0.AppImage>:<dir with a newer one and its
 *      latest-linux.yml>, both built with a generic publish url of http://127.0.0.1:8766,
 *      is needed by `update` and `updatequit`;
 *      SMOKE_HOURS=1 lets `crash` run past the first time log save (65 s more);
 *      SMOKE_SHOTS=<dir> saves screenshots; SMOKE_KEEP=1 keeps the home.
 */
import { spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const HERE = dirname(fileURLToPath(import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
let scenario = ''
function check(name, ok, detail = '') {
  checks.push({ scenario, name, ok })
  const n = String(checks.length).padStart(2)
  console.log(`${n}. ${ok ? 'PASS' : 'FAIL'}  [${scenario}] ${name}${detail ? ` — ${detail}` : ''}`)
}
async function until(pred, ms = 10_000, step = 50) {
  const start = Date.now()
  for (;;) {
    const value = await pred()
    if (value) return value
    if (Date.now() - start > ms) return null
    await sleep(step)
  }
}

const WIN = process.platform === 'win32'

const alive = (pid) => {
  if (WIN) {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  try {
    // A zombie answers a signal; its command line is empty.
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8') !== ''
  } catch {
    return false
  }
}

/** Folders outside the home that an installed app uses (the update scenarios on Windows). */
let installedIn = []

/**
 * Every process whose environment or command line names this run's home. On
 * Windows only the command line can be read; everything a scenario starts has
 * the home in it.
 */
function processesOf(home) {
  if (WIN) {
    const { stdout } = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process |' +
          ' Where-Object CommandLine | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress'
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    )
    return JSON.parse(stdout)
      .filter((p) => p.ProcessId !== process.pid)
      .filter((p) =>
        [home, ...installedIn].some((dir) =>
          p.CommandLine.toLowerCase().includes(dir.toLowerCase())
        )
      )
      .map((p) => ({ pid: p.ProcessId, cmdline: p.CommandLine }))
  }
  const found = []
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue
    try {
      const cmdline = readFileSync(`/proc/${entry}/cmdline`, 'utf8').replaceAll('\0', ' ').trim()
      const environ = readFileSync(`/proc/${entry}/environ`, 'utf8')
      if (cmdline && `${cmdline}\0${environ}`.includes(home))
        found.push({ pid: Number(entry), cmdline })
    } catch {
      /* gone */
    }
  }
  return found
}

/**
 * `claude.exe` for Windows. The app starts it without a shell, as it does the
 * real one, so a `.cmd` would not do; the .NET compiler every Windows has makes
 * one that hands its command line to the fake agent.
 */
function makeClaudeExe(bin) {
  const source = join(bin, 'claude.cs')
  const literal = (text) => `@"${text.replaceAll('"', '""')}"`
  writeFileSync(
    source,
    `using System; using System.Diagnostics;
class Claude {
  static int Main() {
    Console.CancelKeyPress += (s, e) => { e.Cancel = true; };
    string line = Environment.CommandLine;
    int end = line.StartsWith("\\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
    string rest = end <= 0 || end >= line.Length ? "" : line.Substring(end);
    var start = new ProcessStartInfo(${literal(process.execPath)},
      "\\"" + ${literal(join(HERE, 'fake-claude.mjs'))} + "\\"" + rest);
    start.UseShellExecute = false;
    var agent = Process.Start(start);
    agent.WaitForExit();
    return agent.ExitCode;
  }
}
`
  )
  const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const built = spawnSync(csc, ['/nologo', `/out:${join(bin, 'claude.exe')}`, source], {
    encoding: 'utf8'
  })
  if (built.status !== 0) throw new Error(`csc: ${built.error ?? built.stdout}`)
}

/** A home of its own: config, hc's data and state, the fake agent, a repo with a worktree. */
function makeHome({ hcDir } = {}) {
  // Spelled in full: a Windows runner's temp folder is an 8.3 name.
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'herdr-smoke-')))
  const bin = join(home, 'bin')
  const agents = join(home, 'agents')
  const userData = join(home, '.config', 'Playground-smoke')
  const repo = join(home, 'work', 'demo')
  for (const dir of [bin, agents, userData, repo, join(home, 'run')]) {
    mkdirSync(dir, { recursive: true })
  }
  chmodSync(join(home, 'run'), 0o700)
  if (WIN) makeClaudeExe(bin)
  else symlinkSync(join(HERE, 'fake-claude.mjs'), join(bin, 'claude'))
  writeFileSync(join(home, '.bashrc'), "PS1='smoke$ '\nalias from-bashrc='echo alias-works'\n")
  const git = (...args) =>
    spawnSync('git', ['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.com', ...args], {
      cwd: repo
    })
  git('init', '-b', 'main')
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  git('add', '.')
  git('commit', '-m', 'first')
  const worktree = join(home, 'work', 'demo-feature')
  git('worktree', 'add', '-b', 'feature/one', worktree)
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify({
      ui: { direction: 'agents' },
      workspaces: [{ id: 'w1', path: join(home, 'work') }]
    })
  )
  const env = {
    ...process.env,
    ...(WIN
      ? {
          LOCALAPPDATA: join(home, 'local'),
          APPDATA: join(home, 'roaming')
        }
      : {
          HOME: home,
          SHELL: '/bin/bash',
          XDG_RUNTIME_DIR: join(home, 'run'),
          XDG_CONFIG_HOME: join(home, '.config'),
          XDG_DATA_HOME: join(home, '.local', 'share'),
          XDG_STATE_HOME: join(home, '.local', 'state')
        }),
    FAKE_CLAUDE_DIR: agents,
    ...(hcDir ? { PLAYGROUND_HC_DIR: hcDir } : {})
  }
  // Windows spells it `Path`, and a second spelling would hide this one.
  const path = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
  env[path] = `${bin}${delimiter}${env[path]}`
  if (WIN) for (const dir of ['local', 'roaming']) mkdirSync(join(home, dir))
  delete env.ELECTRON_RUN_AS_NODE
  return { home, agents, userData, repo, worktree, env }
}

/** One CDP connection: the page's, or the main process's through the inspector. */
async function connect(port, pick) {
  const target = await until(async () => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      return list.find(pick)
    } catch {
      return null
    }
  }, 30_000)
  if (!target) throw new Error(`nothing to talk to on port ${port}`)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', reject)
  })
  let nextId = 1
  const answered = new Set()
  let onClose = []
  ws.addEventListener('close', () => {
    for (let i = 0; i < nextId; i++) answered.add(i)
    onClose.forEach((tell) => tell())
  })
  const send = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      const onMessage = (event) => {
        const msg = JSON.parse(event.data)
        if (msg.id !== id) return
        answered.add(id)
        ws.removeEventListener('message', onMessage)
        if (msg.error) reject(new Error(msg.error.message))
        else resolve(msg.result)
      }
      ws.addEventListener('message', onMessage)
      onClose = [...onClose, () => reject(new Error('closed'))].slice(-50)
      ws.send(JSON.stringify({ id, method, params }))
      setTimeout(async () => {
        if (answered.has(id)) return
        console.log(`DIAG FAIL no answer in 20 s: port ${port} ${target.type} ${target.url} :: ${JSON.stringify(params).slice(0, 160)}`)
        for (const q of [port, port + 1, port - 1]) {
          try {
            const list = await (await fetch(`http://127.0.0.1:${q}/json`, { signal: AbortSignal.timeout(3000) })).json()
            for (const t of list) {
              const w = new WebSocket(t.webSocketDebuggerUrl)
              const got = await Promise.race([
                new Promise((r) => {
                  w.addEventListener('message', (e) => r(e.data))
                  w.addEventListener('error', () => r('ws error'))
                  w.addEventListener('open', () => w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: "typeof document === 'undefined' ? 'main ' + process.uptime() : location.href + ' ' + document.readyState + ' ' + document.getElementById('root')?.childElementCount", returnByValue: true } })))
                }),
                sleep(4000).then(() => 'NO ANSWER')
              ])
              w.close()
              console.log(`DIAG FAIL ${q} ${t.type} ${t.id === target.id ? 'same' : 'other'} ${t.url}: ${String(got).slice(0, 200)}`)
            }
          } catch (err) {
            console.log(`DIAG FAIL ${q}: ${err.message}`)
          }
        }
        console.log('DIAG FAIL ' + spawnSync('ps', ['-eo', 'pid,ppid,stat,etimes,args', '--cols', '150'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => /electron|hc /.test(l)).join('\nDIAG FAIL '))
        try {
          const m = await connect(globalThis.__app.inspect, () => true)
          console.log('DIAG FAIL wc ' + (await m.evaluate(`JSON.stringify(${MAIN}.webContents.getAllWebContents().map((w) => [w.getURL(), w.isCrashed(), w.getOSProcessId(), w.isLoading()]))`)))
          console.log('DIAG FAIL metrics ' + (await m.evaluate(`JSON.stringify(${MAIN}.app.getAppMetrics().map((x) => [x.type, x.pid, x.name]))`)))
        } catch (err) { console.log('DIAG FAIL main ' + err.message) }
        try {
          const m = await connect(globalThis.__app.inspect, () => true)
          const metrics = JSON.parse(await m.evaluate(`JSON.stringify(${MAIN}.app.getAppMetrics().map((x) => [x.type, x.pid]))`))
          for (const [type, pid] of metrics) {
            const cpu = () => readFileSync(`/proc/${pid}/stat`, 'utf8').split(' ').slice(13, 15).join('+')
            const a = cpu()
            await sleep(1000)
            const threads = spawnSync('sh', ['-c', `for t in /proc/${pid}/task/*; do echo "$(cat $t/comm):$(cut -d' ' -f3 $t/stat):$(sudo cat $t/wchan)"; done | sort | uniq -c | tr '\\n' ' '`], { encoding: 'utf8' }).stdout
            console.log(`DIAG FAIL ${type} ${pid} cpu ${a} then ${cpu()} :: ${threads.slice(0, 700)}`)
          }
          const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
          const w = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl)
          w.addEventListener('message', (e) => {
            const x = JSON.parse(e.data)
            if (x.method === 'Debugger.scriptParsed') return
            console.log('DIAG FAIL dbg ' + (x.method === 'Debugger.paused' ? x.params.callFrames.map((f) => `${f.functionName}@${f.url.split('/').pop()}:${f.location.lineNumber}:${f.location.columnNumber}`).join(' < ') : e.data.slice(0, 200)))
          })
          await new Promise((r) => w.addEventListener('open', r))
          w.send('{"id":1,"method":"Debugger.enable"}')
          w.send('{"id":2,"method":"Debugger.pause"}')
          await sleep(4000)
        } catch (err) { console.log('DIAG FAIL extra ' + err.message) }
        process.exit(3)
      }, 20_000).unref()
    })
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      includeCommandLineAPI: true
    })
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    }
    return result.value
  }
  return { send, evaluate, close: () => ws.close() }
}

/** Electron's own modules, from an expression evaluated in the main process. */
const MAIN = `process.getBuiltinModule('module').createRequire(${JSON.stringify(ROOT + '/')})('electron')`

// Clear of 10080, which fetch refuses.
let nextPort = Number(process.env.SMOKE_PORT) || 11000 + (process.pid % 400) * 20

async function launch(place, extraEnv = {}, exe = process.env.SMOKE_EXE) {
  const port = nextPort++
  const inspect = nextPort++
  const flags = [
    `--inspect=${inspect}`,
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    ...(place.ownProfile ? [] : [`--user-data-dir=${place.userData}`]),
    `--remote-debugging-port=${port}`,
    ...(process.env.SMOKE_FLAGS ? process.env.SMOKE_FLAGS.split(' ') : []),
    '--disable-component-update',
    '--disable-background-networking'
  ]
  const started = Date.now()
  const child = spawn(exe ?? electron, exe ? flags : [ROOT, ...flags], {
    cwd: place.home,
    env: { ...place.env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  const keep = (raw) => {
    globalThis.__raw = ((globalThis.__raw ?? '') + raw).slice(-6000)
    // What Chromium says of a display with no D-Bus and no GPU.
    const chunk = String(raw).replace(/^\[\d+:.*\n?/gm, '')
    output += chunk
    appendFileSync(join(place.home, 'app.log'), chunk)
  }
  child.stdout.on('data', keep)
  child.stderr.on('data', keep)
  const exited = new Promise((resolve) => child.on('exit', (code, sig) => resolve(sig ?? code)))
  globalThis.__app = { child, inspect, home: place.home }
  const page = await connect(port, (t) => t.type === 'page')
  // Rendered, so not the blank page a window starts with.
  await until(() =>
    page.evaluate('!!window.api && document.getElementById("root")?.childElementCount > 0')
  )
  await page.evaluate(`(() => {
    window.__ev = []
    for (const ch of ['session:data', 'session:exit', 'session:status', 'session:notice',
      'session:activity', 'host:status'])
      window.api.on(ch, (p) => window.__ev.push({ at: Date.now(), ch, p }))
  })()`)
  const invoke = (channel, payload) =>
    page.evaluate(`window.api.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload)})`)
  const app = {
    child,
    page,
    invoke,
    started,
    exited,
    output: () => output,
    main: () => connect(inspect, () => true),
    list: () => invoke('sessions:list'),
    one: async (id) => (await invoke('sessions:list')).find((s) => s.id === id),
    type: (id, data) =>
      page.evaluate(
        `window.api.send('session:input', ${JSON.stringify({ id, data: `${data}\r` })})`
      ),
    /**
     * Click the session's row in the rail, as a person does, and give the pane
     * time to lay out. A row does not say which session it is; the terminal it
     * opens does.
     */
    open: async (id) => {
      // The page lists what it started itself; a push makes it read the list again.
      const { task } = await app.one(id)
      await invoke('sessions:set-task', { id, task: task ?? null })
      await sleep(200)
      const opened = await page.evaluate(`(async () => {
        const id = ${JSON.stringify(id)}
        const wait = (ms) => new Promise((r) => setTimeout(r, ms))
        const has = () => window.__ev.some((e) => e.ch === 'session:data' && e.p.id === id)
        const rail = () => [...document.querySelectorAll('.session-rail-list [role=option]')]
        for (let i = 0; i < 200 && !rail().length; i++) await wait(50)
        let rows = rail()
        const first = !window.__filled
        window.__filled = true
        if (!first && rows.some((r) => r.getAttribute('aria-selected') === 'true') && has()) return true
        // The pane that opens with the app is filled before anyone listens here:
        // leave the view and come back, and it is filled again.
        const view = (name) =>
          [...document.querySelectorAll('header button')].find((b) => b.innerText.trim() === name)
        view('Tree').click()
        await wait(300)
        window.__ev = window.__ev.filter((e) => e.ch !== 'session:data')
        view('Agents').click()
        await wait(300)
        rows = rail()
        for (let i = 0; i < 10 && !has(); i++) await wait(50)
        if (rows.some((r) => r.getAttribute('aria-selected') === 'true') && has()) return true
        // A pane can take long to lay out on a busy machine, hence the second, slower round.
        for (const tries of [20, 100]) {
          rows = rail()
          for (const row of rows) {
            window.__ev = window.__ev.filter((e) => e.ch !== 'session:data')
            row.click()
            for (let i = 0; i < tries && !has(); i++) await wait(50)
            if (has()) return true
          }
        }
        return false
      })()`)
      if (!opened) {
        await app.shot('no-row')
        throw new Error(`no row opens session ${id}`)
      }
      await sleep(700)
    },
    /** What the open pane holds: everything since its last reset, without escapes. */
    shown: async (id) => {
      const data = await page.evaluate(
        `window.__ev.filter((e) => e.ch === 'session:data' && e.p.id === ${JSON.stringify(id)})
          .map((e) => e.p.data).join('')`
      )
      return plain(data.slice(data.lastIndexOf('\x1bc') + 1))
    },
    shot: async (name) => {
      if (!process.env.SMOKE_SHOTS) return
      mkdirSync(process.env.SMOKE_SHOTS, { recursive: true })
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(
        join(process.env.SMOKE_SHOTS, `${scenario}-${name}.png`),
        Buffer.from(data, 'base64')
      )
    }
  }
  return app
}

const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const ESCAPES = new RegExp(
  `${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|${ESC}\\[[0-?]*[ -/]*[@-~]|${ESC}[ -/]*[0-~]`,
  'g'
)
const plain = (text) => text.replace(ESCAPES, '')

const numbers = (text) => [...text.matchAll(/L(\d{5})/g)].map((m) => Number(m[1]))
/** The agent's numbered lines, each once and in order, from its first to its last. */
function complete(text, last) {
  const seen = numbers(text)
  const wrong = seen.findIndex((n, i) => n !== i + 1)
  if (wrong !== -1) return `line ${wrong + 1} reads ${seen[wrong]}`
  return seen.length >= last ? null : `ends at ${seen.length} of ${last}`
}

/** The fake agents of this home, oldest first. */
const agentsOf = (place) =>
  readdirSync(place.agents)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(place.agents, f), 'utf8')))
    .sort((a, b) => a.pid - b.pid)
const written = (place, pid) =>
  readFileSync(join(place.agents, `${pid}.out`), 'utf8')
    .trim()
    .split('\n').length
const order = (place, pid, text) => writeFileSync(join(place.agents, `${pid}.do`), text)
const hooksOf = (place, pid) => {
  const file = join(place.agents, `${pid}.hooks`)
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []
}

/** Start a Claude session and answer it with its agent's process. */
async function startClaude(place, app, cwd = place.repo, extra = {}) {
  const before = new Set(agentsOf(place).map((a) => a.pid))
  const view = await app.invoke('sessions:spawn', { agentName: 'Claude', cwd, ...extra })
  const agent = await until(() => agentsOf(place).find((a) => !before.has(a.pid)), 15_000)
  if (!agent) throw new Error('no agent started')
  await until(() => hooksOf(place, agent.pid).length > 0)
  return { view, agent }
}

const hc = (place, role) =>
  processesOf(place.home).filter((p) =>
    new RegExp(`[\\\\/]hc(\\.exe)?"?\\s+(.*\\s)?${role}\\b`).test(p.cmdline)
  )
const core = (place) => hc(place, 'serve')
const holders = (place) => hc(place, 'hold')

async function crash(app) {
  app.child.kill('SIGKILL')
  await app.exited
  app.page.close()
}

/** Quit as the tray's item does, answering the dialog; says what the dialog asked. */
async function quit(app) {
  const main = await app.main()
  await main.evaluate(`(() => {
    const { app, dialog } = ${MAIN}
    globalThis.__asked = []
    dialog.showMessageBox = async (o) => { globalThis.__asked.push(o.message); return { response: 0 } }
    globalThis.__asked
  })()`)
  main.evaluate(`${MAIN}.app.quit()`).catch(() => {})
  const asked = await main.evaluate('globalThis.__asked[0] ?? null').catch(() => null)
  // Node waits for an attached debugger before it exits.
  main.close()
  const code = await Promise.race([app.exited, sleep(15_000).then(() => 'still running')])
  return { asked, code }
}

async function nothingLeft(place, name, ms = 5000) {
  const left = await until(() => processesOf(place.home).length === 0, ms)
  check(
    name,
    left !== null,
    left
      ? ''
      : processesOf(place.home)
          .map((p) => `${p.pid} ${p.cmdline.slice(0, 80)}`)
          .join('; ')
  )
}

const periods = (place) => {
  const dir = place.userData
  const file = readdirSync(dir).find((f) => f === 'time-log.jsonl')
  return file
    ? readFileSync(join(dir, file), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []
}

/** The built page over HTTP, as `npm run dev` serves it, with fonts that take `ms`. */
function slowFonts(ms) {
  let served = 0
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
  const server = createHttpServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname
    const file = join(ROOT, 'out', 'renderer', path === '/' ? 'index.html' : path)
    if (!existsSync(file)) return void res.writeHead(404).end()
    if (/\.woff2?$/.test(file)) {
      await sleep(ms)
      served++
    }
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
    createReadStream(file).pipe(res)
  })
  return {
    url: new Promise((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/`))
    ),
    served: () => served,
    close: () => {
      server.close()
      server.closeAllConnections()
    }
  }
}

const SCENARIOS = {
  /** The app is killed with sessions running and opened again. */
  async crash(place) {
    let app = await launch(place)
    const a = await startClaude(place, app)
    await app.invoke('sessions:rename', { id: a.view.id, title: 'First session' })
    await app.invoke('sessions:set-task', {
      id: a.view.id,
      task: { id: 4321, title: 'A task' }
    })
    const b = await startClaude(place, app, place.worktree)
    await app.invoke('sessions:rename', { id: b.view.id, title: 'Second session' })
    const c = await startClaude(place, app)
    await app.invoke('sessions:rename', { id: c.view.id, title: 'Ends while closed' })
    const adhoc = await app.invoke('sessions:spawn', {
      agentName: 'Ad-hoc',
      cwd: place.repo,
      adhocCommand: WIN ? 'Write-Output alias-works' : 'from-bashrc; echo pid-of-shell $$'
    })
    await app.open(a.view.id)
    await app.type(a.view.id, 'burst 200')
    await until(() => written(place, a.agent.pid) >= 201)
    await app.type(a.view.id, 'tick')
    await sleep(500)
    await app.shot('1-before-kill')
    check(
      'every session is a terminal of herdr-core (HCS-01)',
      holders(place).length > 0 && !app.output().includes('PTY host'),
      `${holders(place).length} holder(s)`
    )
    await app.open(adhoc.id)
    const adhocText = await app.shown(adhoc.id)
    check(
      WIN
        ? 'a command runs in pwsh, then leaves a prompt'
        : 'a command runs in bash with its start-up files, then leaves a prompt (HCS-33)',
      adhocText.includes('alias-works') && adhocText.includes(WIN ? 'PS ' : 'smoke$'),
      JSON.stringify(adhocText.slice(0, 80))
    )
    // The hours are saved every 60 s, so a crash before that has none to keep.
    if (process.env.SMOKE_HOURS) await sleep(65_000)
    await crash(app)
    const killedAt = Date.now()
    check('the app process is gone', !alive(app.child.pid), 'killed with SIGKILL')

    await sleep(1000)
    order(place, b.agent.pid, 'end')
    order(place, c.agent.pid, 'exit 7')
    await sleep(9500)
    const pids = [a.agent.pid, b.agent.pid]
    check(
      'the agents still run 10 s after the app was killed (HCS-02)',
      pids.every(alive),
      `${((Date.now() - killedAt) / 1000).toFixed(1)} s, pids ${pids.join(', ')}`
    )
    const whileClosed = written(place, a.agent.pid)

    app = await launch(place)
    const back = await app.list()
    const first = back.find((s) => s.id === a.view.id)
    const second = back.find((s) => s.id === b.view.id)
    check(
      'they are back running, with the same id, title and task (HCS-03)',
      first?.status === 'running' &&
        first.title === 'First session' &&
        first.task?.id === 4321 &&
        second?.status === 'running' &&
        second.title === 'Second session' &&
        second.cwd === place.worktree,
      `${back.filter((s) => s.status === 'running').length} running`
    )
    check(
      'no agent was started again',
      agentsOf(place).length === 3 && pids.every(alive),
      `${agentsOf(place).length} agents in all`
    )
    const ended = back.find((s) => s.id === c.view.id)
    // Its shell stays at a prompt after the agent ends, as in any session.
    check('the one whose agent ended is still there with its prompt', ended?.status === 'running')
    await sleep(500)
    check(
      'status comes from the transcript: ended turn is waiting (HCS-10)',
      (await app.one(b.view.id)).activity?.state === 'waiting',
      (await app.one(b.view.id)).activity?.state
    )
    check(
      'no state without a readable transcript (HCS-11)',
      (await app.one(a.view.id)).activity === null ||
        (await app.one(a.view.id)).activity === undefined,
      JSON.stringify((await app.one(a.view.id)).activity)
    )
    check(
      'no notification for what happened while closed (HCS-12)',
      (await app.page.evaluate(`window.__ev.filter((e) => e.ch === 'session:notice').length`)) === 0
    )

    await app.open(a.view.id)
    await sleep(500)
    const text = await app.shown(a.view.id)
    const wrong = complete(text, whileClosed)
    check(
      'the pane holds every line, in order and once: before, during and after (HCS-04)',
      wrong === null,
      wrong ?? `${numbers(text).length} lines, ${whileClosed} of them written before reopening`
    )
    await app.shot('2-after-reopen')
    await app.type(a.view.id, 'hello again')
    await app.type(a.view.id, 'size')
    const answered = await until(async () =>
      (await app.shown(a.view.id)).includes('typed hello again')
    )
    check('keys reach the agent (HCS-05)', answered)
    const sizeLine = () =>
      /size (\d+)x(\d+)/.exec(readFileSync(join(place.agents, `${a.agent.pid}.out`), 'utf8'))
    await until(sizeLine)
    const before = sizeLine()?.[0]
    const main = await app.main()
    await main.evaluate(`${MAIN}.BrowserWindow.getAllWindows()[0].setSize(1500, 900)`)
    const resized = await until(() =>
      readFileSync(join(place.agents, `${a.agent.pid}.out`), 'utf8')
        .split('\n')
        .filter((l) => l.includes('resized'))
        .pop()
    )
    main.close()
    check('a new size reaches the agent (HCS-05)', resized, `${before} then ${resized?.slice(7)}`)

    order(place, a.agent.pid, 'tool')
    const working = await until(
      async () => (await app.one(a.view.id)).activity?.state === 'working'
    )
    check(
      'a hook after the restart changes the status (HCS-09)',
      working,
      hooksOf(place, a.agent.pid).slice(-1)[0]
    )
    const named = await until(async () => (await app.one(a.view.id)).name === a.agent.name)
    check(
      "Claude's name and Fork are back (HCS-15)",
      named && (await app.one(a.view.id)).forkable === true
    )
    const mine = periods(place).filter((p) => p.sessionId === a.view.id)
    const lastEnd = Math.max(0, ...mine.map((p) => Date.parse(p.end)))
    check(
      'the hours stop with the app: the closed time is not counted (HCS-13)',
      lastEnd <= killedAt && (process.env.SMOKE_HOURS ? mine.length === 1 : mine.length <= 1), // a slow run saves too
      mine.length
        ? `they end ${((killedAt - lastEnd) / 1000).toFixed(1)} s before the kill`
        : 'closed before the first 60 s were saved'
    )
    const snapshot = await app.invoke('time:snapshot')
    const open = JSON.stringify(snapshot).includes(a.view.id)
    check('and start again with the recovered session (HCS-14)', open)

    // HCS-18, HCS-19: config.json loses the session while the app is closed.
    order(place, b.agent.pid, 'child')
    const childPid = Number(
      await until(() => {
        const file = join(place.agents, `${b.agent.pid}.child`)
        return existsSync(file) ? readFileSync(file, 'utf8') : null
      })
    )
    await crash(app)
    const configFile = join(place.userData, 'config.json')
    const config = JSON.parse(readFileSync(configFile, 'utf8'))
    config.sessions = config.sessions.filter((s) => s.id !== b.view.id)
    writeFileSync(configFile, JSON.stringify(config))
    app = await launch(place)
    const unknown = (await app.list()).find((s) => s.title === 'Second session')
    check(
      'a terminal config.json does not name shows in the rail (HCS-18)',
      unknown?.status === 'running',
      unknown?.title
    )
    await app.shot('3-unknown-terminal')
    await app.invoke('sessions:stop', { id: unknown.id })
    await until(() => !alive(b.agent.pid) && !alive(childPid), 3000)
    check(
      'Stop ends its agent and the process it had detached (HCS-19)',
      !alive(b.agent.pid) && !alive(childPid),
      `agent ${b.agent.pid}, detached ${childPid}`
    )
    await app.invoke('sessions:remove', { id: unknown.id })
    check('Remove takes the row away', !(await app.one(unknown.id)))
    return app
  },

  /** SIGTERM is not a Quit. */
  async signal(place) {
    if (WIN) return void console.log('    skipped: Windows has no signals')
    let app = await launch(place)
    const a = await startClaude(place, app)
    await sleep(1500)
    app.child.kill('SIGTERM')
    const at = Date.now()
    const code = await Promise.race([app.exited, sleep(10_000).then(() => 'still running')])
    check('SIGTERM ends the app by itself (HCS-34)', code === 0, `exit ${code}`)
    app.page.close()
    await sleep(1000)
    check('its agent goes on (HCS-34)', alive(a.agent.pid))
    const last = periods(place)
      .filter((p) => p.sessionId === a.view.id)
      .pop()
    check(
      'the hours end at that moment (HCS-13, HCS-34)',
      last && Math.abs(Date.parse(last.end) - at) < 1000,
      last && `${Date.parse(last.end) - at} ms after the signal`
    )
    app = await launch(place)
    check(
      'and it is back in the rail',
      (await app.one(a.view.id))?.status === 'running' && agentsOf(place).length === 1
    )
    return app
  },

  /** A slow machine: the agent reports before the app has its terminal, then the app dies. */
  async early(place) {
    let app = await launch(place)
    const main = await app.main()
    await main.evaluate(`(() => {
      const { Socket } = process.getBuiltinModule('net')
      const { write } = Socket.prototype
      Socket.prototype.write = function (data, ...rest) {
        if (!String(data).includes('terminal.attach')) return write.call(this, data, ...rest)
        setTimeout(() => write.call(this, data, ...rest), 3000)
        return true
      }
    })()`)
    main.close()
    let there = false
    const starting = app
      .invoke('sessions:spawn', { agentName: 'Claude', cwd: place.repo })
      .finally(() => (there = true))
    const agent = await until(() => agentsOf(place)[0], 15_000)
    await until(() => hooksOf(place, agent.pid).length > 0)
    check(
      'the agent reports before the app has its terminal',
      !there && hooksOf(place, agent.pid).join() === 'SessionStart 204'
    )
    const { id } = await starting
    await sleep(200)
    await crash(app)
    order(place, agent.pid, 'end')
    await sleep(1000)
    app = await launch(place)
    const back = await app.one(id)
    check(
      'and it comes back with its state all the same (HCS-10)',
      back.activity?.state === 'waiting' && back.forkable === true,
      `${back.status}, ${JSON.stringify(back.activity ?? null)}`
    )
    return app
  },

  /**
   * What a full-screen agent shows after a reopen. Claude Code writes its screen
   * again at every new size, so a size nobody asked for repeats its history, and
   * a pane measured before its font arrives hides its prompt.
   */
  async reopen(place) {
    let app = await launch(place)
    const a = await startClaude(place, app)
    await app.open(a.view.id)
    await app.type(a.view.id, 'burst 100')
    await until(() => written(place, a.agent.pid) >= 101)
    const sizes = () =>
      readFileSync(join(place.agents, `${a.agent.pid}.out`), 'utf8')
        .split('\n')
        .filter((l) => l.includes('resized'))
        .map((l) => l.slice(15))
    const before = sizes()
    // In a narrow window the session's header wraps, which takes a row or gives
    // it back. No other size may show up.
    const [cols, rows] = before.at(-1).split('x').map(Number)
    const other = (size) => {
      const [c, r] = size.split('x').map(Number)
      return c !== cols || Math.abs(r - rows) > 1
    }
    await crash(app)
    await sleep(1500)
    const closed = sizes().slice(before.length)
    check('losing the app gives the agent no new size (HCS-04)', !closed.length, closed.join())
    app = await launch(place)
    await app.open(a.view.id)
    const after = sizes().slice(before.length)
    check('and neither does opening it again (HCS-04)', !after.some(other), after.join())
    // Its own first size is the pane's too, so nothing it prints first is written twice.
    const b = await startClaude(place, app)
    await app.open(b.view.id)
    await app.type(b.view.id, 'size')
    const out = () => readFileSync(join(place.agents, `${b.agent.pid}.out`), 'utf8')
    await until(() => out().includes(' size '))
    const told = [...out().matchAll(/(?:in|resized|size) (\S+)/g)].map((m) => m[1])
    check('a new session starts at the size of the pane', !told.some(other), told.join())
    await crash(app)

    const slow = slowFonts(1500)
    try {
      app = await launch(place, { ELECTRON_RENDERER_URL: await slow.url })
      await app.open(a.view.id)
      await sleep(2500)
      const [pane, used] = await app.page
        .evaluate(`['.terminal-host', '.terminal-host .xterm-screen']
        .map((s) => document.querySelector(s).getBoundingClientRect().height)`)
      const late = sizes().slice(before.length + closed.length + after.length)
      check(
        'a font that arrives late changes no size, and every row fits the pane',
        slow.served() > 0 && !late.some(other) && used <= pane && used > pane - 40,
        `${used} px of rows in ${pane} px${late.length ? `, told ${late.join()}` : ''}`
      )
      await app.shot('late-font')
      return app
    } finally {
      slow.close()
    }
  },

  /** Windows tells the window that the user is logging off (HCS-20). */
  async logoff(place) {
    if (!WIN) return void console.log('    skipped: Windows only')
    let app = await launch(place)
    const a = await startClaude(place, app)
    // WM_QUERYENDSESSION, then WM_ENDSESSION, as the system sends them.
    const sent = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);';
        $h = (Get-Process -Id ${app.child.pid}).MainWindowHandle; $r = [IntPtr]::Zero;
        [void][W.U]::SendMessageTimeout($h, 0x11, [IntPtr]::Zero, [IntPtr]::new(0x80000000L), 0, 5000, [ref]$r);
        [void][W.U]::SendMessageTimeout($h, 0x16, [IntPtr]::new(1), [IntPtr]::new(0x80000000L), 0, 5000, [ref]$r);
        "window $h"`
      ],
      { encoding: 'utf8' }
    )
    const code = await Promise.race([app.exited, sleep(10_000).then(() => 'still running')])
    app.page.close()
    check(
      'a logoff ends the app without asking (HCS-20)',
      code === 0,
      `exit ${code}, ${sent.stdout.trim()} ${sent.stderr.trim().slice(0, 200)}`
    )
    await nothingLeft(place, 'and every session with it (HCS-20)')
    app = await launch(place)
    check('the session is stopped, with Respawn', (await app.one(a.view.id)).status === 'stopped')
    return app
  },

  /** A Quit the user confirmed ends everything. */
  async quit(place) {
    const app = await launch(place)
    const a = await startClaude(place, app)
    await startClaude(place, app, place.worktree)
    order(place, a.agent.pid, 'child')
    await sleep(700)
    check('something is running to be ended', processesOf(place.home).length > 5)
    return app
  },

  /** A dev run and the installed app, side by side on one account. */
  async profiles(place) {
    const other = { ...place, userData: join(place.home, '.config', 'Playground-other') }
    mkdirSync(other.userData)
    const app = await launch(place)
    const second = await launch(other)
    const a = await startClaude(place, app)
    const b = await startClaude(other, second)
    check(
      'each has its own hook port, and its own sessions (HCS-08)',
      a.agent.url !== b.agent.url &&
        (await app.list()).length === 1 &&
        (await second.list()).length === 1 &&
        core(place).length === 2,
      `${new URL(a.agent.url).port} and ${new URL(b.agent.url).port}, ${core(place).length} cores`
    )
    const { code } = await quit(second)
    second.page.close()
    check(
      'quitting one leaves the other alone',
      code === 0 && !alive(b.agent.pid) && alive(a.agent.pid) && core(place).length === 1
    )
    return app
  },

  /** Without herdr-core sessions run in the PTY host, and the app says so. */
  async fallback(place) {
    place.env.PLAYGROUND_HC_DIR = join(place.home, 'nothing-here')
    const app = await launch(place)
    const notice = await until(() =>
      page(app, `document.querySelector('.host-notice')?.innerText ?? null`)
    )
    check(
      'the notice says it, with the reason (HCS-27)',
      notice ===
        'herdr-core is unavailable: sessions will stop if Playground closes, crashes or restarts to update.\nbinary missing',
      JSON.stringify(notice)
    )
    const logged = app
      .output()
      .split('\n')
      .filter((l) => l.includes('herdr-core is unavailable'))
    check('one log line has the reason (HCS-29)', logged.length === 1, logged[0])
    const { view, agent } = await startClaude(place, app)
    await app.open(view.id)
    await app.type(view.id, 'hello')
    check(
      'a session starts and answers in the PTY host (HCS-26)',
      await until(async () => (await app.shown(view.id)).includes('typed hello')),
      `agent ${agent.pid}`
    )
    check('no herdr-core process runs', core(place).length === 0)
    await app.shot('1-notice')
    return app
  },

  /** Another program holds the profile's hook port when the app starts. */
  async port(place) {
    let app = await launch(place)
    const a = await startClaude(place, app)
    const file = join(place.userData, 'agent-hooks', 'port.json')
    const old = JSON.parse(readFileSync(file, 'utf8')).port
    order(place, a.agent.pid, 'tool')
    await until(async () => (await app.one(a.view.id)).activity?.state === 'working')
    await crash(app)
    const squatter = createServer((s) => s.destroy()).listen(old, '127.0.0.1')
    await sleep(300)
    app = await launch(place)
    check(
      'the recovered session shows the status of its transcript',
      (await app.one(a.view.id)).activity?.state === 'working'
    )
    const b = await startClaude(place, app)
    const now = JSON.parse(readFileSync(file, 'utf8')).port
    check(
      'after 10 s a new port serves the new sessions (HCS-32)',
      now !== old &&
        b.agent.url.includes(`:${now}/`) &&
        hooksOf(place, b.agent.pid)[0].endsWith('204'),
      `${old} then ${now}, first hook ${hooksOf(place, b.agent.pid)[0]}`
    )
    order(place, a.agent.pid, 'end')
    const started = Date.now()
    const waiting = await until(
      async () => (await app.one(a.view.id)).activity?.state === 'waiting',
      8000
    )
    check(
      'the old session follows its transcript (HCS-32)',
      waiting,
      `${((Date.now() - started) / 1000).toFixed(1)} s, its hook got ${hooksOf(place, a.agent.pid).pop()}`
    )
    squatter.close()
    return app
  },

  /** herdr-core's core dies under the running app. */
  async core(place) {
    const app = await launch(place)
    const a = await startClaude(place, app)
    await app.open(a.view.id)
    await app.type(a.view.id, 'tick')
    await sleep(500)
    const [serve] = core(place)
    process.kill(serve.pid, 'SIGKILL')
    const at = Date.now()
    await until(() => app.output().includes('connection lost'), 5000, 5)
    await app.type(a.view.id, 'typed while away')
    const answered = await until(
      async () => (await app.shown(a.view.id)).includes('typed typed while away'),
      12_000
    )
    check(
      'the session streams again within 10 s, keys typed meanwhile included (HCS-30)',
      answered && Date.now() - at < 10_000,
      `${((Date.now() - at) / 1000).toFixed(1)} s, core ${serve.pid} then ${core(place)[0]?.pid}`
    )
    await sleep(500)
    const upTo = written(place, a.agent.pid)
    await sleep(500)
    const text = await app.shown(a.view.id)
    const wrong = complete(text, upTo)
    check('no line is lost or shown twice (HCS-30)', wrong === null, wrong ?? `${upTo} lines`)
    check('the agent is the same one', alive(a.agent.pid) && agentsOf(place).length === 1)
    return app
  },

  /** The process that holds a terminal dies. */
  async lost(place) {
    const app = await launch(place)
    const a = await startClaude(place, app)
    await app.open(a.view.id)
    for (const { pid } of holders(place)) process.kill(pid, 'SIGKILL')
    const stopped = await until(async () => (await app.one(a.view.id)).status === 'stopped', 15_000)
    check('its session ends as stopped (HCS-31)', stopped)
    const exit = await page(
      app,
      `window.__ev.filter((e) => e.ch === 'session:exit').map((e) => e.p)[0] ?? null`
    )
    check('and the pane is told it was lost (HCS-31)', exit?.lost === true, JSON.stringify(exit))
    await app.shot('1-lost')
    await app.invoke('sessions:respawn', { id: a.view.id })
    check(
      'Respawn starts it again',
      await until(() => agentsOf(place).filter((x) => alive(x.pid)).length === 1)
    )
    return app
  },

  /** The app ships a newer herdr-core than the one its sessions run in. */
  async switch(place) {
    const old = process.env.SMOKE_OLD_HC
    if (!old) return void console.log('    skipped: SMOKE_OLD_HC is not set')
    const oldVersion = JSON.parse(readFileSync(join(old, 'hc.json'), 'utf8')).version
    let app = await launch(place, { PLAYGROUND_HC_DIR: old })
    const a = await startClaude(place, app)
    await app.open(a.view.id)
    await app.type(a.view.id, 'burst 100')
    await until(() => written(place, a.agent.pid) >= 101)
    const [before] = core(place)
    await crash(app)
    app = await launch(place)
    const running = (await app.one(a.view.id))?.status
    const [after] = core(place)
    const version = /running (\S+)/.exec(app.output())?.[1]
    check(
      'the core is switched to the shipped build (HCS-23)',
      version && version !== oldVersion && after.pid !== before.pid,
      `${oldVersion} then ${version}`
    )
    check(
      'with the session still running in it',
      running === 'running' && alive(a.agent.pid) && agentsOf(place).length === 1
    )
    await app.open(a.view.id)
    await app.type(a.view.id, 'hello')
    check(
      'and answering, with its earlier lines',
      (await until(async () => (await app.shown(a.view.id)).includes('typed hello'))) &&
        complete(await app.shown(a.view.id), 102) === null
    )
    return app
  },

  /**
   * A switch that fails (HCS-24): the build that says it is newer is an older
   * one, which `hc update` refuses.
   */
  async refused(place) {
    const old = process.env.SMOKE_OLD_HC
    if (!old) return void console.log('    skipped: SMOKE_OLD_HC is not set')
    const wrong = join(place.home, 'wrong-hc')
    cpSync(old, wrong, { recursive: true })
    writeFileSync(join(wrong, 'hc.json'), JSON.stringify({ version: '99.0.0' }))
    let app = await launch(place)
    const a = await startClaude(place, app)
    await app.open(a.view.id)
    await app.type(a.view.id, 'burst 100')
    await until(() => written(place, a.agent.pid) >= 101)
    const [before] = core(place)
    await crash(app)
    app = await launch(place, { PLAYGROUND_HC_DIR: wrong })
    const status = (await app.one(a.view.id))?.status
    const failed = /could not switch.*/.exec(app.output())?.[0]
    check(
      'the switch fails and the log says it (HCS-24)',
      /older than this/.test(failed ?? ''),
      failed
    )
    check(
      'the core that was running stays, alone, with its session',
      core(place).length === 1 &&
        core(place)[0].pid === before.pid &&
        status === 'running' &&
        alive(a.agent.pid)
    )
    await app.open(a.view.id)
    await app.type(a.view.id, 'hello')
    check(
      'and answering, with its earlier lines',
      (await until(async () => (await app.shown(a.view.id)).includes('typed hello'))) &&
        complete(await app.shown(a.view.id), 102) === null
    )
    const b = await startClaude(place, app, place.worktree)
    check('a new session starts in it too', alive(b.agent.pid) && core(place).length === 1)
    return app
  }
}
function oldImage(place, dir) {
  place.userData = join(place.home, '.config', 'playground')
  place.env.ELECTRON_DISABLE_SANDBOX = '1'
  place.env.APPIMAGE_EXTRACT_AND_RUN = '1'
  const image = join(place.home, 'Playground.AppImage')
  cpSync(join(dir, 'playground-0.1.0.AppImage'), image)
  return image
}

/**
 * The installer asks Windows, not the environment, where to install, and starts
 * the new version with the user's own environment. So this uses the account's
 * real folders, and runs only on a machine made for it that never had Playground.
 */
function installOld(place, dir) {
  const { LOCALAPPDATA, APPDATA } = process.env
  const program = join(LOCALAPPDATA, 'Programs', 'playground')
  const data = join(LOCALAPPDATA, 'Playground')
  place.userData = join(APPDATA, 'playground')
  if (!process.env.CI || [program, data, place.userData].some((path) => existsSync(path))) {
    throw new Error('update runs on a clean CI machine only: it installs Playground')
  }
  Object.assign(place.env, { LOCALAPPDATA, APPDATA })
  installedIn = [program, data, join(LOCALAPPDATA, 'playground-updater')]
  const done = spawnSync(join(dir, 'playground-0.1.0-setup.exe'), ['/S'])
  if (done.status !== 0) throw new Error(`installer: ${done.error ?? done.status}`)
  return join(program, 'playground.exe')
}

/**
 * Two packaged builds and a feed of our own: SMOKE_UPDATE is the folder of 0.1.0,
 * the path separator, and the folder of the later one, both built with a generic
 * feed at 127.0.0.1:8766.
 */
async function update(place, onQuit = false) {
  const dirs = process.env.SMOKE_UPDATE?.split(delimiter)
  if (!dirs) return void console.log('    skipped: SMOKE_UPDATE is not set')
  // The updater starts the new version with no arguments, so nothing may depend on one.
  place.ownProfile = true
  const seeded = join(place.userData, 'config.json')
  const image = WIN ? installOld(place, dirs[0]) : oldImage(place, dirs[0])
  mkdirSync(place.userData)
  cpSync(seeded, join(place.userData, 'config.json'))
  let release = () => {}
  const released = new Promise((resolve) => (release = resolve))
  const feed = createHttpServer(async (req, res) => {
    await released
    const file = join(dirs[1], basename(new URL(req.url, 'http://x').pathname))
    if (!existsSync(file)) return void res.writeHead(404).end()
    res.writeHead(200, { 'content-length': statSync(file).size })
    createReadStream(file).pipe(res)
  }).listen(8766, '127.0.0.1')
  try {
    let app = await launch(place, {}, image)
    check('the old version runs', (await app.invoke('app:version')) === '0.1.0')
    const a = await startClaude(place, app)
    await app.open(a.view.id)
    await app.type(a.view.id, 'tick')
    const main = await app.main()
    await main.evaluate(`(() => {
      const { Menu } = ${MAIN}
      const build = Menu.buildFromTemplate
      Menu.buildFromTemplate = (t) => { globalThis.__tray = t; return build.call(Menu, t) }
    })()`)
    release()
    const labels = await until(
      () => main.evaluate('globalThis.__tray?.map((i) => i.label) ?? null'),
      60_000
    )
    check(
      'once it is downloaded the tray offers it, between the other two (HCS-21)',
      labels?.join() === 'Open Playground,Restart to update,Quit',
      labels?.join(', ')
    )
    if (onQuit) {
      main.close()
      const { code } = await quit(app)
      app.page.close()
      check('Quit ends the app with an update downloaded', code === 0, `exit ${code}`)
      await nothingLeft(
        place,
        'and everything it started, the new version included (HCS-17)',
        WIN ? 120_000 : 5000 // the installer works after the app is gone
      )
      app = await launch(place, {}, image)
      const now = await app.invoke('app:version')
      check('the update was installed on exit (HCS-25)', now !== '0.1.0', now)
      check('the session is stopped, with Respawn', (await app.one(a.view.id)).status === 'stopped')
      return app
    }
    const at = Date.now()
    main.evaluate('globalThis.__tray[1].click()').catch(() => {})
    await sleep(200)
    main.close()
    app.page.close()
    check('it restarts without asking (HCS-22)', (await app.exited) === 0)
    const hooks = hooksOf(place, a.agent.pid).length
    // The new version is up when it answers the agent on the same port.
    const answered = await until(
      async () => {
        order(place, a.agent.pid, 'tool')
        await sleep(300)
        return hooksOf(place, a.agent.pid)
          .slice(hooks)
          .some((l) => l.endsWith('204'))
      },
      WIN ? 120_000 : 30_000,
      200
    )
    check(
      'the new version answers the same agent (HCS-09, HCS-22)',
      answered && alive(a.agent.pid) && agentsOf(place).length === 1,
      `${((Date.now() - at) / 1000).toFixed(1)} s after the click`
    )
    // Started by the updater, it has no debugging port: open it again to look inside.
    for (const { pid, cmdline } of processesOf(place.home)) {
      const program = basename(cmdline.split(' ')[0].replaceAll('"', ''))
      if (/^playground(\.exe)?$/.test(program) && !cmdline.includes('--type=')) {
        process.kill(pid, 'SIGKILL')
      }
    }
    await sleep(1500)
    app = await launch(place, {}, image)
    const version = await app.invoke('app:version')
    check('it is the new version', version !== '0.1.0', version)
    const back = await app.one(a.view.id)
    await app.open(a.view.id)
    await sleep(500)
    const upTo = written(place, a.agent.pid)
    await sleep(500)
    const wrong = complete(await app.shown(a.view.id), upTo)
    check(
      'with the session running and every line of it (HCS-22)',
      back?.status === 'running' && wrong === null,
      wrong ?? `${upTo} lines`
    )
    return app
  } finally {
    feed.close()
    feed.closeAllConnections()
  }
}
SCENARIOS.update = (place) => update(place)
SCENARIOS.updatequit = (place) => update(place, true)

const page = (app, expression) => app.page.evaluate(expression)

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENARIOS)
for (const name of wanted) {
  scenario = name
  const place = makeHome()
  try {
    const app = await SCENARIOS[name](place)
    if (app) {
      // Every scenario ends the same way, so each proves the Quit too.
      const running = (await app.list()).filter((s) => s.status === 'running').length
      const { asked, code } = await quit(app)
      check(
        running ? 'Quit asks with the number of sessions (HCS-16)' : 'Quit has nothing to ask',
        asked === (running ? `${running} running session(s) will be stopped. Quit anyway?` : null),
        asked ?? ''
      )
      check('the app ends', code === 0, `exit ${code}`)
      await nothingLeft(place, 'nothing it started is left (HCS-17)')
    }
  } catch (err) {
    check('the scenario ran to its end', false, err.stack)
  } finally {
    const log = join(place.home, 'app.log')
    if (checks.some((c) => !c.ok && c.scenario === name) && existsSync(log)) {
      console.log(readFileSync(log, 'utf8').slice(-1500))
    }
    for (const { pid } of processesOf(place.home)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        /* gone */
      }
    }
    if (process.env.SMOKE_KEEP) console.log(`    kept ${place.home}`)
    else rmSync(place.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

const passed = checks.filter((c) => c.ok).length
console.log(`\n${passed}/${checks.length} checks passed`)
process.exit(passed === checks.length ? 0 : 1)
