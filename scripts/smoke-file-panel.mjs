/* File panel smoke (`.specs/features/file-panel/`, C rows, and
 * `.specs/features/file-panel-watch/`, W rows): a real session in the real app,
 * Ctrl+clicks on paths printed in its terminal, what the panel beside it shows,
 * and what it does when those files change on disk. Hand-run, never in CI
 * (TESTING.md).
 *
 * Run: npx electron-vite build
 *      node scripts/smoke-file-panel.mjs          (xvfb-run -a on a headless Linux)
 * It launches the BUILT app on a home of its own (`smoke-app.mjs`). The session
 * is an ad-hoc shell that prints a list of paths: no agent, no Claude account.
 * Env: SMOKE_KEEP=1 keeps the home; SMOKE_SHOTS=<dir> saves screenshots.
 *
 * On Windows everything is the app's own. Off Windows main cannot resolve a path
 * or host `pwsh.exe`, so the script stands in for both: a `pwsh.exe` on PATH that
 * runs bash, and `links:probe` and `links:target` answered from the disk. The
 * panel, its reads and its watch are the app's on both.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { checklist, launch, makeHome, REQUIRE, sleep, until, WINDOWS } from './smoke-app.mjs'

const { check, finish } = checklist()

const lines = (count, word) => Array.from({ length: count }, (_, i) => `${word} ${i + 1}`)
const PLAN = [
  '# Plan',
  '',
  ...lines(30, 'Before').flatMap((l) => [l, '']),
  '## Findings',
  '',
  ...lines(60, 'After').flatMap((l) => [l, '']),
  '[other](other.md#target)',
  ''
].join('\n')
const FILES = {
  'docs/plan.md': PLAN,
  'docs/other.md': `# Other\n\n${lines(40, 'Row').join('\n\n')}\n\n## Target\n\n${lines(40, 'End').join('\n\n')}\n`,
  'src/a.ts': `${lines(200, 'const x = 1 //').join('\n')}\n`,
  'src/b.ts': 'export const b = 1\n',
  // What the session prints, one path a line, so a row of the terminal is a path.
  'paths.txt': ['docs/plan.md', 'src/a.ts:42:7', 'docs/other.md', 'src/b.ts', ''].join('\n'),
  'notes/deep/x.md': '# Deep\n'
}
const ROW = { plan: 0, a: 1, other: 2, b: 3, deep: 4, short: 5 }

const place = makeHome(FILES, { direction: 'agents' })
const at = (path) => join(place.repo, path)

/** The 8.3 spelling of `path`, or null off Windows and on a drive that keeps none. */
function shortName(path) {
  if (!WINDOWS) return null
  const ran = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${path}") do @echo %~sI`], {
    windowsHide: true,
    windowsVerbatimArguments: true,
    encoding: 'utf8'
  })
  const short = ran.stdout.trim()
  return short.includes('~') ? short : null
}
const shortPlan = shortName(at('docs/plan.md'))
writeFileSync(
  at('paths.txt'),
  `${FILES['paths.txt']}notes/deep/x.md\n${shortPlan === null ? '' : `${shortPlan}\n`}`
)

/** Off Windows: `links:*` answered from the disk, in the shapes main answers. */
const FIX_LINKS = `(() => {
  const { ipcMain } = ${REQUIRE}('electron')
  const { statSync, realpathSync } = process.getBuiltinModule('fs')
  const { resolve } = process.getBuiltinModule('path')
  const kindOf = (path) => {
    try { return statSync(path).isDirectory() ? 'dir' : 'file' } catch { return 'missing' }
  }
  ipcMain._invokeHandlers.set('links:probe', async (_event, { cwd, paths }) =>
    paths.map((pathText) => ({ pathText, absolutePath: resolve(cwd, pathText), kind: kindOf(resolve(cwd, pathText)) })))
  ipcMain._invokeHandlers.set('links:target', async (_event, { cwd, pathText, line, col }) => {
    const path = resolve(cwd, pathText)
    const kind = kindOf(path)
    if (kind !== 'file') return { kind: kind === 'dir' ? 'external' : 'missing' }
    return { kind: 'text', path: realpathSync.native(path), line: line ?? null, col: col ?? null }
  })
  return true
})()`

function shellEnv() {
  if (WINDOWS) return {}
  const bin = join(place.home, 'bin')
  mkdirSync(bin)
  // `pwsh.exe -NoExit -Command <line>`: run the line, then stay at a prompt.
  writeFileSync(join(bin, 'pwsh.exe'), '#!/bin/bash\neval "$3"\nPS1="$ " exec bash --norc -i\n')
  chmodSync(join(bin, 'pwsh.exe'), 0o755)
  return { PATH: `${bin}${delimiter}${process.env.PATH}` }
}

const hasPwsh = !WINDOWS || spawnSync('where', ['pwsh.exe'], { windowsHide: true }).status === 0
const { page, main, close } = await launch(place, shellEnv())
const q = (expression) => page.evaluate(expression)

async function shot(name) {
  if (!process.env.SMOKE_SHOTS) return
  mkdirSync(process.env.SMOKE_SHOTS, { recursive: true })
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(process.env.SMOKE_SHOTS, `${name}.png`), Buffer.from(data, 'base64'))
}

async function mouse(x, y, { modifiers = 0, button = 'left', to = null } = {}) {
  const send = (type, px, py, buttons) =>
    page.send('Input.dispatchMouseEvent', {
      type,
      x: px,
      y: py,
      button,
      buttons,
      clickCount: 1,
      modifiers
    })
  await send('mouseMoved', x, y, 0)
  await send('mousePressed', x, y, 1)
  if (to) await send('mouseMoved', to.x, to.y, 1)
  await send('mouseReleased', to?.x ?? x, to?.y ?? y, 0)
}

const CTRL = 2
/** A click on a printed row; xterm keeps its hidden textarea on the cursor's cell. */
async function clickRow(row, modifiers = CTRL) {
  const cell = await q(`(() => {
    const screen = document.querySelector('.terminal-pane .xterm-screen').getBoundingClientRect()
    const cursor = document.querySelector('.terminal-pane .xterm-helper-textarea')
    return { x: screen.left, y: screen.top, height: parseFloat(cursor.style.height) }
  })()`)
  await mouse(cell.x + 30, cell.y + cell.height * (row + 0.5), { modifiers })
}

const PANEL = `(() => {
  const panel = document.querySelector('.file-panel')
  if (!panel) return null
  const doc = panel.querySelector('.file-panel-doc:not([hidden])')
  const scroller = doc?.querySelector('.markdown-view-scroller')
  const top = scroller?.getBoundingClientRect().top
  const first = scroller && [...scroller.querySelectorAll('.markdown-doc > *')]
    .find((e) => e.getBoundingClientRect().bottom > top + 1)
  return {
    width: Math.round(panel.getBoundingClientRect().width),
    area: Math.round(document.querySelector('.agents-split').getBoundingClientRect().width),
    tabs: [...panel.querySelectorAll('.file-panel-tab')].map((t) => t.textContent.trim()),
    active: panel.querySelector('.file-panel-tab.active')?.textContent.trim() ?? null,
    path: panel.querySelector('.file-panel-path')?.title ?? null,
    text: doc?.textContent ?? '',
    code: doc?.querySelector('.monaco-editor') !== null && !!doc?.querySelector('.monaco-editor'),
    lines: [...(doc?.querySelectorAll('.monaco-editor .line-numbers') ?? [])]
      .map((e) => Number(e.textContent)).filter(Boolean).sort((a, b) => a - b),
    scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
    top: first ? { text: first.textContent.slice(0, 40), offset: Math.round(first.getBoundingClientRect().top - top) } : null,
    flash: doc?.querySelector('.file-panel-flash') !== null,
    focus: document.activeElement?.closest('.file-panel') ? 'panel'
      : document.activeElement?.closest('.terminal-pane') ? 'terminal' : 'other',
    toast: document.querySelector('.toast')?.textContent ?? null,
    struck: [...panel.querySelectorAll('.file-panel-tab-name')]
      .filter((e) => getComputedStyle(e).textDecorationLine === 'line-through')
      .map((e) => e.textContent),
    folded: doc?.querySelector('.md-front-matter')?.open === false,
    drawn: doc?.querySelectorAll('.md-diagram[data-state=drawn]').length ?? 0
  }
})()`
const panel = () => q(PANEL)
/** The panel once `pred` holds for it; the last one seen when it never does. */
async function panelWhen(pred, ms = 5000) {
  const start = Date.now()
  for (;;) {
    const seen = await panel()
    if (pred(seen) || Date.now() - start > ms) return seen
    await sleep(30)
  }
}
const button = (label) =>
  q(`(() => {
    const el = document.querySelector('.file-panel [aria-label="${label}"]')
    el?.click()
    return !!el
  })()`)
const tab = (name) =>
  q(`(() => {
    const el = [...document.querySelectorAll('.file-panel-tab-label')].find((e) => e.textContent.trim() === '${name}')
    el?.click()
    return !!el
  })()`)
const segment = (name) =>
  q(
    `[...document.querySelectorAll('.topbar-segment')].find((e) => e.textContent.trim() === '${name}').click()`
  )

/** Counts what the panel asks main for: its reads, and the path it watches. */
const COUNT = `(() => {
  const { ipcMain } = ${REQUIRE}('electron')
  globalThis.__asked = { reads: 0, at: [], watching: null, delay: 0 }
  for (const channel of ['panel:read', 'panel:watch']) {
    const handler = ipcMain._invokeHandlers.get(channel)
    ipcMain._invokeHandlers.set(channel, (event, req) => {
      if (channel === 'panel:watch') globalThis.__asked.watching = req.path
      else globalThis.__asked.at.push(Date.now()), globalThis.__asked.reads++
      if (channel === 'panel:watch' || !globalThis.__asked.delay) return handler(event, req)
      return new Promise((done) => setTimeout(done, globalThis.__asked.delay)).then(() => handler(event, req))
    })
  }
  return true
})()`
const asked = () => main.evaluate('globalThis.__asked')

/** Puts the block that starts with `text` at the top of the rendered document. */
const scrollTo = (text) =>
  q(`(() => {
    const scroller = document.querySelector('.file-panel-doc:not([hidden]) .markdown-view-scroller')
    const block = [...scroller.querySelectorAll('.markdown-doc > *')].find((e) => e.textContent.trim() === ${JSON.stringify(text)})
    scroller.scrollTop += block.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 4
    return true
  })()`)
const write = (path, text) => writeFileSync(at(path), text)
/** As agents write: a temporary file, renamed over the old one. */
const replace = (path, text) => {
  writeFileSync(at(`${path}.tmp`), text)
  renameSync(at(`${path}.tmp`), at(path))
}

/** The session header and the terminal under it. */
const header = () =>
  q(`(() => {
    const bar = document.querySelector('.agents-detail-bar')
    const pane = document.querySelector('.agents-detail .terminal-pane')
    const buttons = [...bar.querySelectorAll('.agents-detail-btn')]
    return {
      height: bar.getBoundingClientRect().height,
      terminal: Math.round(pane?.getBoundingClientRect().width),
      terminalTop: pane?.getBoundingClientRect().top,
      fits: bar.scrollWidth <= bar.clientWidth,
      title: Math.round(bar.querySelector('.agents-detail-title').getBoundingClientRect().width),
      labels: buttons.map((b) => b.querySelector('.agents-detail-btn-label').getBoundingClientRect().width > 0),
      icons: buttons.every((b) => b.querySelector('svg') !== null),
      names: buttons.map((b) => b.getAttribute('aria-label')),
      tips: buttons.map((b) => b.title)
    }
  })()`)

/** Makes the window this wide. */
const size = (width) =>
  main
    .evaluate(`${REQUIRE}('electron').BrowserWindow.getAllWindows()[0].setSize(${width}, 860)`)
    .then(() => sleep(400))

/** Drags the panel's left edge to `x`, in window pixels. */
async function dragEdge(x) {
  const from = await q(`(() => {
    const box = document.querySelector('.file-panel-resize').getBoundingClientRect()
    return { x: box.left + 3, y: box.top + 300 }
  })()`)
  await mouse(from.x, from.y, { to: { x, y: from.y } })
  await sleep(150)
}

/** Starts a shell that prints the paths, and shows it. */
async function startSession() {
  const view = await q(`window.api.invoke('sessions:spawn', {
    agentName: 'Ad-hoc',
    cwd: ${JSON.stringify(place.repo)},
    adhocCommand: ${JSON.stringify(hasPwsh ? 'clear; cat paths.txt' : 'cls & type paths.txt')}
  })`)
  // The page lists what it started itself; a push makes it read the list again.
  await q(`window.api.invoke('sessions:set-task', { id: '${view.id}', task: null })`)
  await until(
    () => q(`document.querySelector('.terminal-pane .xterm-screen') !== null`),
    'a terminal'
  )
  // The list is printed once the cursor waits on the row under it.
  await until(
    () =>
      q(`parseFloat(document.querySelector('.terminal-pane .xterm-helper-textarea')?.style.top) >=
         4.5 * parseFloat(document.querySelector('.terminal-pane .xterm-helper-textarea')?.style.height)`),
    'the printed paths'
  )
  return view.id
}

try {
  if (!WINDOWS) await main.evaluate(FIX_LINKS)
  if (!hasPwsh)
    await q(
      `window.api.invoke('config:patch', { ui: { direction: 'agents', defaultShell: 'cmd' } })`
    )
  await main.evaluate(COUNT)
  // The same on every screen: the window opens as large as the screen lets it.
  await size(1320)
  const sessionId = await startSession()
  const alone = await header()

  /* ------------------------------- what only a real disk says (W7, folders) -- */

  const closeAll = async () => {
    await q(`document.querySelectorAll('.file-panel-tab-close').forEach((e) => e.click())`)
    await until(async () => (await panel()) === null, 'the panel to close')
    await sleep(150)
  }
  let seen
  if (shortPlan !== null) {
    await clickRow(ROW.short)
    await panelWhen((p) => p?.active === 'plan.md' && p.text.includes('After 60'))
    write('docs/plan.md', `${PLAN}\nThrough the short name\n`)
    seen = await panelWhen((p) => p?.text.includes('Through the short name'), 3000)
    check(
      'W7 a file opened by its 8.3 short name is followed by its long one',
      seen?.text.includes('Through the short name') && seen.path === at('docs/plan.md'),
      `${shortPlan} is ${seen?.path}`
    )
    write('docs/plan.md', PLAN)
    await panelWhen((p) => !p?.text.includes('Through the short name'), 3000)
    await closeAll()
  } else console.log('    SKIP  W7: no 8.3 short names here')
  await clickRow(ROW.deep)
  await panelWhen((p) => p?.active === 'x.md' && p.text.includes('Deep'))
  await sleep(200)
  const held = (await asked()).watching
  const rename = (from, to) => {
    try {
      renameSync(at(from), at(to))
      return 'renamed'
    } catch (err) {
      return err.code
    }
  }
  // Windows refuses this for a folder something below it is watched in (AD-075).
  const away = rename('notes', 'notes-old')
  seen = await panelWhen((p) => p.struck.length > 0, 3000)
  check(
    'W9 a folder above the file on screen can be renamed, and the tab is struck',
    held === at('notes/deep/x.md') &&
      away === 'renamed' &&
      seen.struck.length === 1 &&
      seen.text.includes('Deep'),
    `${away}, struck: ${seen.struck.join()}`
  )
  const returned = rename('notes-old', 'notes')
  seen = await panelWhen((p) => p.struck.length === 0, 3000)
  check(
    'W10 the folder back in its place lifts the strike',
    returned === 'renamed' && seen.struck.length === 0,
    returned
  )
  await closeAll()

  await clickRow(ROW.plan)
  seen = await panelWhen((p) => p?.text.includes('After 60'))
  check(
    'C1 a Ctrl+click on a printed .md opens it rendered beside the terminal',
    seen?.active === 'plan.md' && seen.text.includes('After 60') && !seen.code,
    JSON.stringify(seen?.tabs)
  )
  check(
    'C5 the panel opens at half the detail area',
    Math.abs(seen.width * 2 - seen.area) <= 2,
    `${seen.width} of ${seen.area}`
  )
  seen = await panelWhen((p) => p.focus === 'panel')
  check('C6 the open moves the focus into the document', seen.focus === 'panel')
  await shot('panel')

  await clickRow(ROW.a)
  seen = await panelWhen((p) => p.active === 'a.ts' && p.lines.includes(42))
  check(
    'C7 a printed :42:7 brings line 42 into view',
    seen.code && seen.lines.includes(42) && !seen.lines.includes(1),
    `lines ${seen.lines[0]} to ${seen.lines.at(-1)}`
  )

  await clickRow(ROW.plan)
  seen = await panelWhen((p) => p.active === 'plan.md' && p.flash)
  check(
    'C12 a second click reuses the tab and flashes it',
    seen.tabs.length === 2 && seen.flash,
    JSON.stringify(seen.tabs)
  )

  await clickRow(ROW.plan, 0)
  seen = await panelWhen((p) => p.focus === 'terminal')
  await segment('Files')
  await sleep(300)
  await segment('Agents')
  seen = await panelWhen((p) => p !== null && p.focus !== 'other')
  await sleep(300)
  seen = await panel()
  check(
    'C28 coming back to Agents leaves the focus in the terminal',
    seen.focus === 'terminal' && seen.tabs.length === 2,
    seen.focus
  )

  await button('Source')
  seen = await panelWhen((p) => p.code)
  await tab('a.ts')
  await tab('plan.md')
  seen = await panelWhen((p) => p.active === 'plan.md' && p.code)
  check(
    'C21 a tab keeps its Source view across a tab switch',
    seen.code && seen.active === 'plan.md'
  )
  await button('Preview')
  await panelWhen((p) => p.top !== null)

  /* ------------------------------------------------- the watch (W rows) -- */

  const FINDINGS = 'Findings'
  const withNew = PLAN.replace('Before 30', 'Before 30\n\nAdded above')
  await scrollTo(FINDINGS)
  await sleep(100)
  const before = await panel()
  let started = Date.now()
  replace('docs/plan.md', withNew)
  seen = await panelWhen((p) => p.text.includes('Added above'), 3000)
  check(
    'W1 a rename over the file shows its new text within 1 s',
    seen.text.includes('Added above') && Date.now() - started < 1000,
    `${Date.now() - started} ms`
  )
  check(
    'W1 the update has no flash, no toast and no second tab',
    !seen.flash && seen.toast === null && seen.tabs.length === 2
  )
  check(
    'W4 the block at the top stays at the top when text is added above it',
    seen.top.text === FINDINGS &&
      Math.abs(seen.top.offset - before.top.offset) <= 1 &&
      seen.scrollTop > before.scrollTop,
    `${before.top.offset} then ${seen.top.offset} px, scrolled ${before.scrollTop} then ${seen.scrollTop}`
  )

  await scrollTo('After 10')
  await sleep(100)
  const onTen = await panel()
  write('docs/plan.md', withNew.replace('After 10\n\n', ''))
  seen = await panelWhen((p) => !p.text.includes('After 10'), 3000)
  check(
    'W4 the offset stays when the block at the top is gone',
    seen.scrollTop === onTen.scrollTop && seen.top.text === 'After 11',
    `${onTen.scrollTop} then ${seen.scrollTop}, at ${seen.top.text}`
  )

  write('docs/plan.md', '# Plan\n\nShort\n')
  seen = await panelWhen((p) => p.text.includes('Short'), 3000)
  check(
    'W4 a version shorter than the offset shows its end',
    seen.scrollTop === 0 && seen.text.includes('Short')
  )

  const fence = (id) => `\`\`\`mermaid\nflowchart TD\n  ${id} --> B --> C --> D\n\`\`\`\n\n`
  const rich = `---\nsha: 1\n---\n${PLAN.replace('## Findings', `${fence('A')}## Findings`)}`
  write('docs/plan.md', rich)
  await panelWhen((p) => p.drawn === 1, 4000)
  await q(`document.querySelector('.md-front-matter > summary').click()`)
  await scrollTo(FINDINGS)
  await sleep(100)
  const onRich = await panel()
  write('docs/plan.md', rich.replace('Before 3\n', `Before 3\n\n${fence('Z')}`))
  await panelWhen((p) => p.drawn === 2, 4000)
  await sleep(100)
  seen = await panel()
  check(
    'W4 the reading point holds while a new diagram is drawn above it',
    seen.drawn === 2 &&
      seen.top.text === FINDINGS &&
      Math.abs(seen.top.offset - onRich.top.offset) <= 1,
    `${onRich.top.offset} then ${seen.top.offset} px`
  )
  check('W4 what the reader folded stays folded', onRich.folded && seen.folded)

  // Every story has the same headings, numbered by their anchors.
  const story = (name) =>
    `## Story ${name}\n\n### Criteria\n\n${lines(20, `${name} line`).join('\n\n')}\n\n`
  const stories = (...names) => `# Spec\n\n${names.map(story).join('')}`
  write('docs/plan.md', stories('A', 'B', 'C'))
  await panelWhen((p) => p.text.includes('Story C'), 3000)
  await q(`(() => {
    const scroller = document.querySelector('.file-panel-doc:not([hidden]) .markdown-view-scroller')
    const body = scroller.querySelector('.markdown-doc')
    const at = [...body.children].filter((e) => e.textContent === 'Criteria')[1]
    at.dataset.mark = 'read'
    scroller.scrollTop += at.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 4
  })()`)
  await sleep(100)
  write('docs/plan.md', stories('New', 'A', 'B', 'C', 'D'))
  await panelWhen((p) => p.text.includes('Story D'), 3000)
  await sleep(100)
  const repeated = await q(`(() => {
    const scroller = document.querySelector('.file-panel-doc:not([hidden]) .markdown-view-scroller')
    const at = scroller.querySelector('[data-mark=read]')
    return {
      offset: Math.round(at.getBoundingClientRect().top - scroller.getBoundingClientRect().top),
      after: at.nextElementSibling.textContent,
      anchors: [...scroller.querySelectorAll('h3')].map((e) => e.dataset.anchor).join(' ')
    }
  })()`)
  check(
    'W4 a heading that every section repeats keeps its section, and anchors are renumbered',
    repeated.offset === -4 &&
      repeated.after.startsWith('B line') &&
      repeated.anchors === 'criteria criteria-1 criteria-2 criteria-3 criteria-4',
    JSON.stringify(repeated)
  )

  const prose = 'A paragraph that is long enough to wrap onto more lines when narrow. '.repeat(6)
  write(
    'docs/plan.md',
    PLAN.replaceAll(/^Before \d+$/gm, (line) => `${line} ${prose}`)
  )
  await panelWhen((p) => p.text.includes(prose), 3000)
  await sleep(200)
  await scrollTo(FINDINGS)
  await sleep(200)
  const wide = await panel()
  const right = await q(`document.querySelector('.agents-split').getBoundingClientRect().right`)
  await dragEdge(right - 330)
  await sleep(200)
  seen = await panel()
  check(
    'W4 the reading point holds when the panel changes width',
    seen.width < wide.width && seen.scrollTop > wide.scrollTop && seen.top.text === FINDINGS,
    `${wide.width} then ${seen.width} px wide, at ${seen.top.text}`
  )
  await dragEdge(right - wide.width)

  write('docs/plan.md', PLAN)
  await panelWhen((p) => !p.text.includes(prose), 3000)
  await sleep(400)
  // A slow machine may stop between two writes for longer than the criterion's 250 ms;
  // such a burst is no burst, and is written again.
  let burst
  for (let round = 1; ; round++) {
    const from = (await asked()).at.length
    const writes = []
    for (let i = 0; i < 5; i++) {
      write('docs/plan.md', `${PLAN}\nburst ${round}.${i}\n`)
      writes.push(Date.now())
      await sleep(50)
    }
    seen = await panelWhen((p) => p.text.includes(`burst ${round}.4`), 3000)
    await sleep(1000)
    burst = {
      gap: Math.max(...writes.slice(1).map((at, i) => at - writes[i])),
      reads: (await asked()).at.slice(from).map((at) => at - writes[0])
    }
    if (process.env.BURSTS) console.log(JSON.stringify(burst))
    if (process.env.BURSTS ? round > 25 : burst.gap < 200 || round === 5) break
  }
  check(
    'W2 five writes 50 ms apart are read once',
    burst.reads.length === 1 && seen.text.includes('.4'),
    `read ${burst.reads.join(' and ')} ms after the first, writes at most ${burst.gap} ms apart`
  )
  let reads = (await asked()).reads
  write('docs/plan.md.tmp', 'x')
  write('docs/other.md', FILES['docs/other.md'])
  await sleep(1000)
  check('W3 a write to another file of the folder reads nothing', (await asked()).reads === reads)

  await scrollTo(FINDINGS)
  await sleep(100)
  const onDelete = await panel()
  started = Date.now()
  rmSync(at('docs/plan.md'))
  seen = await panelWhen((p) => p.struck.length > 0, 3000)
  check(
    'W9 a deleted file strikes its tab within 1 s and keeps the text and the reading point',
    seen.struck.join() === 'plan.md' &&
      Date.now() - started < 1000 &&
      seen.text === onDelete.text &&
      seen.scrollTop === onDelete.scrollTop,
    `${Date.now() - started} ms`
  )
  await shot('struck')
  await button('Reload from Disk')
  seen = await panelWhen((p) => p.toast !== null)
  check(
    'W11 Reload from Disk on it keeps the text and the strike, and says so',
    seen.struck.length === 1 &&
      seen.text === onDelete.text &&
      seen.toast === `${seen.path} no longer exists`,
    seen.toast ?? 'no toast'
  )
  await panelWhen((p) => p.toast === null)
  await q(`(() => {
    const box = document.querySelector('.file-panel-tab.deleted').getBoundingClientRect()
    document.querySelector('.file-panel-tab.deleted').dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, clientX: box.left + 5, clientY: box.top + 5 }))
  })()`)
  await until(() => q(`document.querySelector('.file-tabs-menu') !== null`), 'the tab menu')
  await q(
    `[...document.querySelectorAll('.file-tabs-menu-item')].find((e) => e.textContent === 'Reveal in File Explorer').click()`
  )
  seen = await panelWhen((p) => p.toast !== null)
  check(
    'W12 Reveal on a struck tab says the file is gone',
    seen.toast === `${seen.path} no longer exists`,
    seen.toast ?? 'no toast'
  )
  started = Date.now()
  write('docs/plan.md', withNew)
  seen = await panelWhen((p) => p.struck.length === 0, 3000)
  check(
    'W10 a file that is back lifts the strike and shows its content within 1 s',
    seen.struck.length === 0 &&
      seen.text.includes('Added above') &&
      Date.now() - started < 1000 &&
      seen.top.text === FINDINGS,
    `${Date.now() - started} ms`
  )

  write('docs/plan.md', Buffer.from([0x50, 0, 0x51]))
  seen = await panelWhen((p) => p.text.includes('Binary file'), 3000)
  const binary = seen.text
  write('docs/plan.md', PLAN)
  seen = await panelWhen((p) => p.text.includes('After 60'), 3000)
  check(
    'W6 a file that turns binary shows the placeholder, and the document when it is text again',
    binary.includes('Binary file') && seen.text.includes('After 60') && seen.top.text === FINDINGS,
    seen.top?.text
  )

  await tab('a.ts')
  await panelWhen((p) => p.active === 'a.ts')
  await sleep(300)
  check('W8 the watch moves to the new active tab', (await asked()).watching.endsWith('a.ts'))
  reads = (await asked()).reads
  write('docs/plan.md', withNew)
  await sleep(1000)
  check('W8 a tab that is not shown is not read', (await asked()).reads === reads)
  await tab('plan.md')
  seen = await panelWhen((p) => p.active === 'plan.md' && p.text.includes('Added above'))
  check(
    'W13 a tab shown again catches up at its reading point',
    seen.text.includes('Added above') &&
      seen.top.text === FINDINGS &&
      Math.abs(seen.top.offset - before.top.offset) <= 1,
    JSON.stringify(seen.top)
  )
  // The change is found, and the reader leaves before it is read.
  await main.evaluate('globalThis.__asked.delay = 500')
  reads = (await asked()).reads
  write('docs/plan.md', PLAN.replace('Before 30', 'Before 30\n\nRead late\n\nand more'))
  await until(async () => (await asked()).reads > reads, 'the late read')
  await tab('a.ts')
  await sleep(800)
  await main.evaluate('globalThis.__asked.delay = 0')
  await tab('plan.md')
  await panelWhen((p) => p.active === 'plan.md' && p.text.includes('Read late'))
  await sleep(150)
  seen = await panel()
  check(
    'W13 a change read after the tab was left lands at the reading point too',
    seen.text.includes('Read late') &&
      seen.top.text === FINDINGS &&
      Math.abs(seen.top.offset - before.top.offset) <= 1,
    JSON.stringify(seen.top)
  )
  await segment('Files')
  await until(async () => (await asked()).watching === null, 'the watch to stop')
  check('W8 leaving Agents stops the watch', (await asked()).watching === null)
  write('docs/plan.md', PLAN.replace('Before 30', 'Before 30\n\nWhile away\n\nand more'))
  await segment('Agents')
  seen = await panelWhen((p) => p?.text.includes('While away'))
  check(
    'W13 coming back to Agents catches up at the reading point too',
    seen.text.includes('While away') &&
      seen.top.text === FINDINGS &&
      Math.abs(seen.top.offset - before.top.offset) <= 1,
    JSON.stringify(seen.top)
  )

  await tab('a.ts')
  await panelWhen((p) => p.active === 'a.ts' && p.lines.length > 0)
  const opened = await panel()
  const wheelAt = await q(
    `(() => { const b = document.querySelector('.file-panel-body').getBoundingClientRect(); return { x: b.left + 200, y: b.top + 200 } })()`
  )
  for (let i = 0; i < 10; i++) {
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      ...wheelAt,
      deltaX: 0,
      deltaY: 200
    })
    await sleep(30)
  }
  await sleep(300)
  const code = await panel()
  write('src/a.ts', FILES['src/a.ts'] + lines(10, '// added').join('\n') + '\n')
  await sleep(1000)
  seen = await panel()
  check(
    'W5 the first line in view stays when lines are added at the end',
    seen.lines[0] === code.lines[0] && code.lines[0] > opened.lines[0],
    `opened at ${opened.lines[0]}, scrolled to ${code.lines[0]}, then ${seen.lines[0]}`
  )
  await tab('plan.md')
  await panelWhen((p) => p.active === 'plan.md')
  await tab('a.ts')
  seen = await panelWhen((p) => p.active === 'a.ts' && p.lines.length > 0)
  await segment('Files')
  await sleep(200)
  await segment('Agents')
  await panelWhen((p) => p !== null && p.lines.length > 0)
  await sleep(300)
  const back = await panel()
  check(
    'W13 a code tab comes back at the line it was read at',
    seen.lines[0] === code.lines[0] && back.lines[0] === code.lines[0],
    `${seen.lines[0]}, ${back.lines[0]}`
  )
  write('src/a.ts', lines(80, 'const y = 2 //').join('\n') + '\n')
  seen = await panelWhen((p) => p.lines.length > 0 && p.lines.at(-1) <= 81, 3000)
  check(
    'W5 a version with fewer lines shows its last ones',
    seen.lines.includes(80),
    `lines ${seen.lines[0]} to ${seen.lines.at(-1)}`
  )

  /* ----------------------------------------------- the header (W14 to W17) -- */

  // The most a header holds: a session that can fork has a fourth button.
  await main.evaluate(`(() => {
    const { ipcMain } = ${REQUIRE}('electron')
    const list = ipcMain._invokeHandlers.get('sessions:list')
    ipcMain._invokeHandlers.set('sessions:list', async (...args) =>
      (await list(...args)).map((s) => ({ ...s, forkable: true, ...globalThis.__session, title: 'A session title that is longer than any header has room for' })))
  })()`)
  await q(
    `window.api.invoke('sessions:set-task', { id: ${JSON.stringify(sessionId)}, task: null })`
  )
  await until(async () => (await header()).names.includes('Fork'), 'the Fork button')
  const same = (h) => h.height === alone.height && h.terminalTop === alone.terminalTop && h.fits
  await size(1700)
  await dragEdge(5000)
  let bar = await header()
  check(
    'W15 the buttons keep their labels while they fit',
    bar.labels.every(Boolean) && same(bar),
    `terminal ${bar.terminal} px, title ${bar.title}`
  )
  await size(1320)
  await dragEdge(0)
  bar = await header()
  check(
    'W16 a drag stops where the terminal keeps 420 px',
    bar.terminal === 420,
    `${bar.terminal} px`
  )
  check(
    'W14 the header keeps one line and its height at the narrowest terminal',
    same(bar) && bar.title > 0,
    `${bar.height} px high, title ${bar.title} px`
  )
  check(
    'W15 without room each button is its icon, with the label as tooltip and name',
    bar.labels.every((l) => !l) &&
      bar.icons &&
      bar.names.every((name, i) => name && name === bar.tips[i]),
    bar.names.join(', ')
  )
  await shot('narrow')
  await size(1100)
  bar = await header()
  seen = await panel()
  check(
    'W16 the smallest window still fits both',
    bar.terminal >= 420 && seen.width >= 320 && same(bar),
    `${bar.terminal} and ${seen.width} px`
  )
  // Another session's buttons are as many icons, and longer names.
  await size(1700)
  const edge = await q(`document.querySelector('.agents-split').getBoundingClientRect().left`)
  const swap = async (session, name) => {
    await main.evaluate(`globalThis.__session = ${JSON.stringify(session)}`)
    await q(
      `window.api.invoke('sessions:set-task', { id: ${JSON.stringify(sessionId)}, task: null })`
    )
    await until(async () => (await header()).names.includes(name), name)
    await sleep(60)
    return (await header()).labels.every(Boolean)
  }
  const swaps = []
  for (let width = 760; width >= 640; width -= 10) {
    await dragEdge(edge + width)
    const running = (await header()).labels.every(Boolean)
    const stopped = await swap({ status: 'exited', forkable: false }, 'Remove')
    swaps.push([running, stopped, await swap({}, 'Fork')])
  }
  check(
    'W15 the labels come back with the buttons of another session',
    swaps.every(([running, , back]) => running === back) &&
      swaps.some(([running, stopped]) => running && !stopped),
    swaps.map((s) => s.map(Number).join('')).join(' ')
  )
  await size(1100)
  await dragEdge(5000)
  seen = await panel()
  check('W16 a drag stops where the panel keeps 320 px', seen.width === 320, `${seen.width} px`)
  let steady = true
  const area = await q(`document.querySelector('.agents-split').getBoundingClientRect().right`)
  for (let width = 336; width >= 320; width -= 4) {
    await dragEdge(area - width)
    steady &&= same(await header())
  }
  check('W14 the header keeps its height at the widths in between', steady)

  await closeAll()
  bar = await header()
  check(
    'W17 closing the panel leaves the terminal at the same height',
    same(bar),
    `${alone.terminalTop} then ${bar.terminalTop}`
  )
  check('W8 closing the last tab stops the watch', (await asked()).watching === null)
} finally {
  await shot('last')
  await close()
}
finish()
