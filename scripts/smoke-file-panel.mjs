/* File panel smoke (`.specs/features/file-panel/`): a real session in the real
 * app, Ctrl+clicks on paths printed in its terminal, and what the panel beside
 * it shows. Hand-run, never in CI (TESTING.md).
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
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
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
  'paths.txt': ['docs/plan.md', 'src/a.ts:42:7', 'docs/other.md', 'src/b.ts', ''].join('\n')
}
const ROW = { plan: 0, a: 1, other: 2, b: 3 }

const place = makeHome(FILES, { direction: 'agents' })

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
    toast: document.querySelector('.toast')?.textContent ?? null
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
         3.5 * parseFloat(document.querySelector('.terminal-pane .xterm-helper-textarea')?.style.height)`),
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
  await startSession()

  await clickRow(ROW.plan)
  let seen = await panelWhen((p) => p?.text.includes('After 60'))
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
} finally {
  await shot('last')
  await close()
}
finish()
