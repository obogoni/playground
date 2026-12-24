/* Markdown diagrams smoke (markdown-view C11, C18, C34, C39): what reaches the
 * page when a `.md` with mermaid fences opens in a Files tab of the real app.
 * DOMPurify needs a browser, so its proof lives here and not in vitest
 * (AD-074). Hand-run, never in CI (TESTING.md).
 *
 * Run: npx electron-vite build
 *      node scripts/smoke-markdown-diagrams.mjs          (xvfb-run -a on a headless Linux)
 * It launches the BUILT app on a userData and a git repo of its own, in the
 * temp folder, and removes them at the end: no real workspace is touched.
 * Env: SMOKE_KEEP=1 keeps that folder.
 *
 * Two rounds, the same document path both times (MarkdownView -> diagramDrawer
 * -> loadDiagramRenderer -> the page):
 *   1. `pele` as shipped. One fence carries `click A href`, which `pele` draws
 *      as an `<a href>`: the page must not hold it.
 *   2. `pele`'s chunk answered with a module that draws a hostile SVG, through
 *      Electron's own `protocol.handle`. Nothing else is replaced: DOMPurify,
 *      its config and the drawer are the app's.
 */
import { spawn, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ASSETS = join(ROOT, 'out', 'renderer', 'assets')
const WINDOWS = process.platform === 'win32'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
function check(name, ok, detail = '') {
  checks.push({ name, ok })
  console.log(
    `${String(checks.length).padStart(2)}. ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`
  )
}
async function until(pred, what, ms = 20_000) {
  const start = Date.now()
  for (;;) {
    const value = await pred()
    if (value) return value
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`)
    await sleep(100)
  }
}

/* ------------------------------------------------------------ the document -- */

const DOC = [
  '# Diagrams',
  '',
  '```mermaid',
  'flowchart LR',
  '  A[Start] --> B{Ok?}',
  '  click A href "https://evil.example/click"',
  '```',
  '',
  '```mermaid',
  'sequenceDiagram',
  '  Alice->>Bob: hi',
  '```',
  '',
  '```mermaid',
  'flowchart LR',
  '  A --> ',
  '```',
  '',
  'The end',
  ''
].join('\n')

const HOSTILE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="20" onload="window.__pwned=1" style="--pele-bg:#fff;color:var(--pele-fg)">' +
  '<script>window.__pwned=2</script>' +
  '<style>* { background: url(https://evil.example/style) }</style>' +
  '<foreignObject><div>html</div><img src="x" onerror="window.__pwned=3"/></foreignObject>' +
  '<a href="https://evil.example/a"><text x="1" y="2">label</text></a>' +
  '<rect x="0" y="0" width="5" height="5" onclick="window.__pwned=4" fill="var(--_bg)"/>' +
  '<path d="M0,0L5,5" onmouseover="window.__pwned=5"/>' +
  '</svg>'

/**
 * `pele/lazy`'s chunk as the built app imports it: the file, and the export
 * that holds the module when the bundler gave it a name of its own.
 */
function peleChunk() {
  const index = readdirSync(ASSETS).find((f) => /^index-.*\.js$/.test(f))
  const imported =
    index &&
    /import\("\.\/(lazy-[^"]+\.js)"\)(?:\.then\(\((\w+)\) => \2\.([\w$]+)\))?/.exec(
      readFileSync(join(ASSETS, index), 'utf8')
    )
  if (!imported) throw new Error(`no import of the pele chunk in ${ASSETS}: build the app first`)
  return { file: imported[1], name: imported[3] ?? null }
}

/* ------------------------------------------------------------------ the app -- */

function makeHome() {
  // The long form: Windows' TEMP may be spelled with an 8.3 short name.
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'md-smoke-')))
  const repo = join(home, 'work', 'demo')
  const userData = join(home, 'userData')
  mkdirSync(join(repo, 'docs'), { recursive: true })
  mkdirSync(userData, { recursive: true })
  const git = (...args) => {
    const ran = spawnSync(
      'git',
      ['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', ...args],
      { cwd: repo, windowsHide: true, encoding: 'utf8' }
    )
    if (ran.status !== 0) throw new Error(`git ${args[0]}: ${ran.stderr}`)
  }
  git('init', '-b', 'main')
  writeFileSync(join(repo, 'docs', 'diagrams.md'), DOC)
  git('add', '-A')
  git('commit', '-m', 'docs')
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify({
      ui: { direction: 'tree' },
      workspaces: [{ id: join(home, 'work').toLowerCase(), path: join(home, 'work') }]
    })
  )
  return { home, userData }
}

/** One CDP connection: the page's, or the main process's through the inspector. */
async function connect(port, pick) {
  const target = await until(async () => {
    try {
      return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(pick)
    } catch {
      return null
    }
  }, `port ${port}`)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', () => reject(new Error('CDP socket failed')), { once: true })
  })
  const pending = new Map()
  let nextId = 1
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data)
    const waiting = pending.get(msg.id)
    if (!waiting) return
    pending.delete(msg.id)
    if (msg.error) waiting.reject(new Error(msg.error.message))
    else waiting.resolve(msg.result)
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    })
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    }
    return result.value
  }
  return { send, evaluate, close: () => ws.close() }
}

/** Electron's own modules, from an expression evaluated in the main process. */
const REQUIRE = `process.getBuiltinModule('module').createRequire(${JSON.stringify(join(ROOT, 'package.json'))})`

/**
 * Off Windows only: main reports worktree paths with `\`, which no Linux call
 * finds. The Files handlers get them back with `/`; the renderer is untouched.
 */
const FIX_PATHS = `(() => {
  const { ipcMain } = ${REQUIRE}('electron')
  for (const [channel, handler] of ipcMain._invokeHandlers) {
    if (!channel.startsWith('files:')) continue
    ipcMain._invokeHandlers.set(channel, (event, req, ...rest) =>
      handler(event, req?.worktreePath ? { ...req, worktreePath: req.worktreePath.replaceAll('\\\\', '/') } : req, ...rest))
  }
  return true
})()`

const serveHostile = (chunk) => `(() => {
  const { net, protocol } = ${REQUIRE}('electron')
  protocol.handle('file', (request) =>
    request.url.endsWith(${JSON.stringify(`/${chunk.file}`)})
      ? new Response(${JSON.stringify(
        `export const renderAsync = async () => ({ svg: ${JSON.stringify(HOSTILE)} })\n` +
          (chunk.name ? `const lazy = { renderAsync }\nexport { lazy as ${chunk.name} }\n` : '')
      )}, { headers: { 'content-type': 'text/javascript' } })
      : net.fetch(request.url, { bypassCustomProtocolHandlers: true }))
  return true
})()`

const click = (selector, text) => `(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((e) => (e.textContent ?? '').trim() === ${JSON.stringify(text)})
  el?.click()
  return !!el
})()`

/** Tree -> the worktree -> Files -> docs/diagrams.md, then every fence settled. */
async function openDocument(page) {
  await until(() => page.evaluate(click('.sidebar-worktree-branch', 'main')), 'the worktree row')
  await until(() => page.evaluate(click('.topbar-segment', 'Files')), 'the Files segment')
  await until(() => page.evaluate(click('.file-tree-mode', 'Folder')), 'the Folder lens')
  await until(() => page.evaluate(click('.file-tree-name', 'docs')), 'the docs folder')
  await until(() => page.evaluate(click('.file-tree-name', 'diagrams.md')), 'diagrams.md')
  await until(
    () =>
      page.evaluate(`(() => {
        const all = [...document.querySelectorAll('.markdown-doc .md-diagram')]
        return all.length === 3 && all.every((d) => ['drawn', 'error'].includes(d.dataset.state))
      })()`),
    'the diagrams'
  )
  return page.evaluate(`[...document.querySelectorAll('.markdown-doc .md-diagram')].map((d) => ({
    state: d.dataset.state,
    text: d.textContent,
    html: d.innerHTML,
    tags: [...d.querySelectorAll('*')].map((e) => e.tagName.toLowerCase()),
    handlers: [...d.querySelectorAll('*')].flatMap((e) =>
      e.getAttributeNames().filter((n) => /^on/i.test(n))),
    style: d.querySelector('svg')?.getAttribute('style') ?? null
  }))`)
}

const FORBIDDEN = ['script', 'style', 'foreignobject', 'a', 'div', 'img']

async function run() {
  const chunk = peleChunk()
  const place = makeHome()
  const port = Number(process.env.SMOKE_PORT) || 9500 + (process.pid % 400) * 2
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(
    electron,
    [
      ROOT,
      `--inspect=${port + 1}`,
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${place.userData}`,
      ...(!WINDOWS && process.getuid() === 0 ? ['--no-sandbox'] : [])
    ],
    { env, stdio: 'ignore' }
  )
  const exited = new Promise((resolve) => child.once('exit', resolve))
  try {
    const page = await connect(port, (t) => t.type === 'page')
    const main = await connect(port + 1, () => true)
    if (!WINDOWS) await main.evaluate(FIX_PATHS)

    const raw = await page.evaluate(
      `import(new URL('assets/${chunk.file}', location.href).href)
         .then((chunk) => chunk${chunk.name ? `.${chunk.name}` : ''}.renderAsync(${JSON.stringify(DOC.split('```mermaid\n')[1].split('```')[0])}))
         .then((drawn) => drawn.svg)`
    )
    check(
      'C34 pele itself draws the click link the page must not get',
      raw.includes('<a ') && raw.includes('evil.example')
    )

    const [flow, sequence, broken] = await openDocument(page)
    check(
      'C11 a flowchart and a sequence diagram are drawn in the document',
      flow.state === 'drawn' &&
        sequence.state === 'drawn' &&
        flow.text.includes('Start') &&
        sequence.text.includes('Alice') &&
        flow.tags.includes('text'),
      `${flow.tags.length} and ${sequence.tags.length} elements`
    )
    check(
      'C34 a drawn diagram reaches the page through the sanitizer',
      !flow.tags.includes('a') && !flow.html.includes('evil.example') && flow.text.includes('Start')
    )
    check(
      'C39 a broken fence shows its message, then its source',
      broken.state === 'error' &&
        /^Diagram error: Parse error on line 2/.test(broken.text) &&
        broken.text.endsWith('flowchart LR\n  A --> \n')
    )

    await main.evaluate(serveHostile(chunk))
    await page.evaluate('window.__before = true')
    await page.send('Page.reload', { ignoreCache: true })
    await until(
      () =>
        page
          .evaluate(`!window.__before && document.querySelector('.topbar') !== null`)
          .catch(() => false),
      'the page after the reload'
    )
    await page.evaluate(click('.topbar-segment', 'Tree'))
    const hostile = (await openDocument(page))[0]
    check(
      'C18 the hostile diagram is the one drawn',
      hostile.state === 'drawn' && hostile.text.includes('label'),
      hostile.text.slice(0, 80)
    )
    const left = FORBIDDEN.filter((tag) => hostile.tags.includes(tag))
    check(
      'C18 no script, style, foreign content, link or image is left',
      left.length === 0,
      left.join(', ')
    )
    check(
      'C18 no event handler is left',
      hostile.handlers.length === 0,
      hostile.handlers.join(', ')
    )
    check(
      'C18 no address of the hostile diagram is left',
      !hostile.html.includes('evil.example') && !hostile.html.includes('__pwned')
    )
    check(
      'C18 the drawing and its theme variables stay',
      ['svg', 'rect', 'path', 'text'].every((tag) => hostile.tags.includes(tag)) &&
        hostile.style === '--pele-bg:#fff;color:var(--pele-fg)',
      hostile.style ?? 'no style'
    )
    check(
      'C18 nothing of the hostile diagram ran',
      (await page.evaluate('window.__pwned ?? null')) === null
    )
    await main.evaluate(`setTimeout(() => ${REQUIRE}('electron').app.exit(0), 50), true`)
    page.close()
    main.close()
  } finally {
    await Promise.race([exited, sleep(5000)])
    if (child.exitCode === null) child.kill()
    await Promise.race([exited, sleep(5000)])
    if (process.env.SMOKE_KEEP) console.log(`kept ${place.home}`)
    // Windows holds a watched folder for a moment after its process ends.
    else rmSync(place.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
}

await run()
const failed = checks.filter((c) => !c.ok)
console.log(`\n${checks.length - failed.length} pass, ${failed.length} fail`)
process.exit(failed.length === 0 ? 0 : 1)
