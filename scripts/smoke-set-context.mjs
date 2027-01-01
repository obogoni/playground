/* set_context smoke (spec `.specs/features/session-set-context/`, SCTX-31): a session's
 * agent tells the BUILT app its task, worktree and pull request, and the panel follows.
 * The agent is `fake-claude.mjs`, which speaks MCP in the order Claude Code does; the
 * searches of both pull request providers are answered by this script inside the main
 * process. No account and no model is used. Hand-run, never in CI (TESTING.md).
 *
 * Run: npx electron-vite build
 *      xvfb-run -a node scripts/smoke-set-context.mjs [scenario...]
 *      node scripts/smoke-set-context.mjs [scenario...]                   on Windows
 * Scenarios (all of them without arguments): context pr closed
 * `closed` keeps the app closed for a real 61 s, twice. Its sessions must outlive the app,
 * so it needs herdr-core in resources/hc (`npm run hc:fetch`).
 * Env: SMOKE_SHOTS=<dir> saves screenshots; SMOKE_KEEP=1 keeps the home.
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { delimiter, join, normalize } from 'node:path'
import {
  checklist,
  clickText,
  launch,
  makeHome,
  REQUIRE,
  ROOT,
  sleep,
  until,
  WINDOWS
} from './smoke-app.mjs'

const J = JSON.stringify
const { check, finish } = checklist()

/** A home with the fake agent first on PATH; `env` is what the app is started with. */
function makePlace() {
  const place = makeHome({ 'a.txt': 'a\n' }, { direction: 'agents' })
  const bin = join(place.home, 'bin')
  const agents = join(place.home, 'agents')
  mkdirSync(bin)
  mkdirSync(agents)
  const fake = join(ROOT, 'scripts', 'fake-claude.mjs')
  if (WINDOWS) {
    writeFileSync(join(bin, 'claude.cmd'), `@"${process.execPath}" "${fake}" %*\r\n`)
  } else symlinkSync(fake, join(bin, 'claude'))
  // Windows spells it `Path`, and a second spelling would hide this one.
  const path = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
  const env = { FAKE_CLAUDE_DIR: agents, [path]: `${bin}${delimiter}${process.env[path]}` }
  const git = (...args) => {
    const ran = spawnSync('git', args, { cwd: place.repo, windowsHide: true, encoding: 'utf8' })
    if (ran.status !== 0) throw new Error(`git ${args.join(' ')}: ${ran.stderr}`)
  }
  /** A worktree on a new branch, as git lists it and spelled as the app keeps it. */
  const worktree = (branch, ...at) => {
    git('worktree', 'add', '-q', '-b', branch, join(place.home, ...at))
    const listed = spawnSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: place.repo,
      encoding: 'utf8'
    })
      .stdout.split(/\r?\n\r?\n/)
      .find((entry) => entry.includes(`branch refs/heads/${branch}`))
      .match(/^worktree (.*)$/m)[1]
    // On Windows git lists it with `/`.
    return normalize(listed)
  }
  return { ...place, agents, env, worktree }
}

const linesOf = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []

/** The app on `place`, with what the scenarios ask of it. */
async function open(place) {
  const app = await launch(place, place.env)
  const invoke = (channel, payload) =>
    app.page.evaluate(`window.api.invoke(${J(channel)}, ${J(payload)})`)
  const session = async (id) => (await invoke('sessions:list')).find((s) => s.id === id)
  const text = (selector) =>
    app.page.evaluate(`document.querySelector(${J(selector)})?.textContent?.trim() ?? null`)
  const click = async (selector, label) => {
    await until(() => app.page.evaluate(clickText(selector, label)), `"${label}" in ${selector}`)
    await sleep(200)
  }
  const agentsOf = () =>
    readdirSync(place.agents)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(join(place.agents, f), 'utf8')))
  return {
    ...app,
    invoke,
    session,
    text,
    click,
    /** A Claude session in `cwd`, once its agent has listed the tools. */
    start: async (title, cwd = place.repo) => {
      const before = new Set(agentsOf().map((a) => a.pid))
      const { id } = await invoke('sessions:spawn', { agentName: 'Claude', cwd })
      const agent = await until(() => agentsOf().find((a) => !before.has(a.pid)), 'the agent')
      const handshake = join(place.agents, `${agent.pid}.mcp`)
      await until(
        () => linesOf(handshake).some((l) => l.method === 'tools/list' || l.status === null),
        'the tool list'
      )
      await invoke('sessions:rename', { id, title })
      // The page lists what it started itself; a push makes it read the list again.
      await invoke('sessions:set-task', { id, task: null })
      return { id, title, pid: agent.pid, args: agent.args, handshake: linesOf(handshake) }
    },
    select: async (who) => {
      await click('.topbar-segment', 'Agents')
      await until(
        () =>
          app.page.evaluate(`(() => {
            const row = ${rowOf(who)}
            row?.click()
            return !!row
          })()`),
        `the rail row of ${who.title}`
      )
      await sleep(300)
    },
    shot: async (name) => {
      if (!process.env.SMOKE_SHOTS) return
      mkdirSync(process.env.SMOKE_SHOTS, { recursive: true })
      const { data } = await app.page.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(join(process.env.SMOKE_SHOTS, `${name}.png`), Buffer.from(data, 'base64'))
    }
  }
}

/** The session's rail row: by its title, or by the name its agent gave it since. */
const rowOf = ({ title, pid }) =>
  `[...document.querySelectorAll('.rail-row')]
    .find((r) => ${J([title, `fake-${pid}`])}.some((name) => r.title.includes(name)))`

/** Has the agent call `set_context`, and answers with what it got back. */
async function call(place, { pid }, sent) {
  // An agent sends a worktree as git lists it: with `/`, on Windows too.
  const args =
    WINDOWS && sent.worktree ? { ...sent, worktree: sent.worktree.replaceAll('\\', '/') } : sent
  const file = join(place.agents, `${pid}.context`)
  const before = linesOf(file).length
  writeFileSync(join(place.agents, `${pid}.do`), `context ${J(args)}`)
  const answer = await until(() => linesOf(file)[before], `the answer to ${J(args)}`)
  const result = answer.body?.result
  return {
    status: answer.status,
    error: answer.error,
    text: result?.content?.[0]?.text,
    isError: result?.isError
  }
}

const openPeriod = async (app, id) =>
  (await app.invoke('time:snapshot')).open.find((p) => p.sessionId === id)

const SCENARIOS = {
  /** The first call, a worktree the tree has not read, and two sessions (S2 to S5). */
  async context(place) {
    const app = await open(place)
    try {
      const a = await app.start('Session A')
      const b = await app.start('Session B')
      check(
        'the agent gets --mcp-config before --settings (SCTX-06)',
        a.args[0] === '--mcp-config' && a.args[2] === '--settings',
        a.args.filter((arg) => arg.startsWith('--')).join(' ')
      )
      check(
        'discover gets an empty 400, and the handshake lists set_context (SCTX-02, SCTX-04)',
        J(a.handshake.map((l) => l.status)) === '[400,200,202,200]' &&
          a.handshake[0].body === null &&
          J(a.handshake[3].body.result.tools.map((t) => t.name)) === '["set_context"]',
        a.handshake.map((l) => `${l.method} ${l.status}`).join(', ')
      )

      await app.select(a)
      const none = await app.text('.agents-strip-no-task')
      const task = await call(place, a, { taskId: 4321 })
      check(
        'the first call links the task (SCTX-18)',
        none === 'No task' && task.text === 'Playground updated: task #4321.',
        task.text
      )
      await until(async () => (await app.text('.agents-strip-task')) === '#4321', 'the strip')
      const rail = await until(
        () =>
          app.page.evaluate(
            `${rowOf(a)}?.closest('.rail-group')?.querySelector('.rail-group-id')?.textContent ?? null`
          ),
        'the rail group'
      )
      const hours = await openPeriod(app, a.id)
      check(
        'the strip, the rail and Hours show it with no restart (SCTX-18)',
        rail === '#4321' && hours?.taskId === 4321,
        `rail ${rail}, Hours ${hours?.taskId}`
      )
      await app.shot('context-task')
      check('the other session has no task (SCTX-10)', !(await app.session(b.id)).task)

      const inner = place.worktree('feature/inner', 'work', 'demo', '.claude', 'worktrees', 'x')
      const moved = await call(place, a, { worktree: inner })
      check(
        'a worktree made a moment ago inside the repository is followed before any edit (SCTX-20)',
        moved.text === `Playground updated: worktree ${inner}.` &&
          (await app.session(a.id)).followedPath === inner,
        moved.text
      )
      const branch = await until(
        async () => (await app.text('.status-bar-branch')) === 'feature/inner',
        'the bar to show the new worktree'
      )
      check(
        'the bar shows it, and Hours counts there',
        branch && (await openPeriod(app, a.id))?.cwd === inner
      )
      await app.shot('context-worktree')
      check('the other session stays (SCTX-10)', !(await app.session(b.id)).followedPath)

      const wrong = await call(place, a, { taskId: 9, worktree: join(place.home, 'nowhere') })
      check(
        'one wrong field changes nothing (SCTX-14)',
        wrong.isError === true &&
          (await app.session(a.id)).task.id === 4321 &&
          (await app.session(a.id)).followedPath === inner,
        wrong.text
      )
      const home = await call(place, a, { worktree: place.repo })
      check(
        'the launch folder takes the session back (SCTX-21)',
        home.isError === false && !(await app.session(a.id)).followedPath,
        home.text
      )
      await call(place, b, { taskId: 77 })
      check(
        'a call of the second session changes only that one (SCTX-10)',
        (await app.session(b.id)).task?.id === 77 && (await app.session(a.id)).task.id === 4321
      )
    } finally {
      await app.close()
    }
  },

  /** A reported pull request, searched at once and picked by its number (S6). */
  async pr(place) {
    const bar = place.worktree('feature/one', 'work', 'demo-one')
    const other = place.worktree('feature/two', 'work', 'demo-two')
    const forTask = place.worktree('feature/12345-login', 'work', 'demo-12345')
    const app = await open(place)
    try {
      // The searches, answered here: `prs` is what GitHub lists; a held one waits for `release`.
      await app.main.evaluate(`(() => {
        const { ipcMain } = ${REQUIRE}('electron')
        const target = { provider: 'github', owner: 'acme', repo: 'demo' }
        const gh = (globalThis.__gh = { prs: [], asked: [], hold: false, held: [] })
        const answer = (handler) => (channel) => {
          ipcMain.removeHandler(channel)
          ipcMain.handle(channel, handler)
        }
        answer(async (_e, { worktreePath }) => {
          const prs = gh.prs.map((id) =>
            ({ target, id, title: 'Pull request ' + id, targetBranch: 'main', isDraft: false }))
          gh.asked.push(worktreePath)
          if (gh.hold) await new Promise((r) => gh.held.push(r))
          return prs.length ? { kind: 'found', prs } : { kind: 'none', createUrlAvailable: false }
        })('github-pr:find')
        answer(async () => ({ kind: 'no-remote' }))('ado-pr:find')
        answer(async () => ({ kind: 'error', message: 'not read in this smoke' }))('github-pr:get')
        return true
      })()`)
      const set = (state) =>
        app.main.evaluate(`(Object.assign(globalThis.__gh, ${J(state)}), true)`)
      const asked = () => app.main.evaluate('globalThis.__gh.asked')
      const release = () =>
        app.main.evaluate(`(globalThis.__gh.held.splice(0).forEach((go) => go()), true)`)
      /** Reports, and waits for the search that follows; the worktrees asked since. */
      const report = async (who, args) => {
        const before = (await asked()).length
        const answer = await call(place, who, args)
        await until(async () => (await asked()).length > before, 'a search')
        await sleep(500)
        return { answer, searched: (await asked()).slice(before) }
      }
      /** What the Pull request mode has picked, with every later search held back. */
      const picked = async (branch) => {
        await set({ hold: true })
        await app.click('.topbar-segment', 'Tree')
        await app.click('.sidebar-worktree-branch', branch)
        await app.click('.topbar-segment', 'Files')
        await app.click('.file-tree-mode', 'Pull request')
        await until(
          () => app.page.evaluate(`!!document.querySelector('.pr-picker-select')`),
          'the picker'
        )
        const value = await app.page.evaluate(`(() => {
          const select = document.querySelector('.pr-picker-select')
          return select.value === '' ? null : select.selectedOptions[0].textContent
        })()`)
        await set({ hold: false })
        await release()
        await sleep(300)
        return value
      }

      const a = await app.start('Session A', bar)
      const b = await app.start('Session B', other)
      await app.select(b)
      await app.main.evaluate(
        `(${REQUIRE}('electron').BrowserWindow.getAllWindows()[0].blur(), true)`
      )
      await sleep(300)
      await set({ prs: [41, 42] })
      const one = await report(a, { pr: 42 })
      check(
        'a reported pull request is searched at once, in its own worktree, with no focus (SCTX-23)',
        J(one.searched) === J([bar]) &&
          one.answer.text === 'Playground updated: looking up pull request 42.',
        `${one.answer.text} ${one.searched.length} search(es)`
      )
      let now = await picked('feature/one')
      check('the number is the one picked between two (SCTX-24)', !!now?.includes('42'), now)
      await app.shot('pr-picked')

      await report(a, { pr: 43 })
      now = await picked('feature/one')
      check(
        'a number the search does not list changes no pick (SCTX-24)',
        !!now?.includes('42'),
        now
      )
      await set({ prs: [41, 42, 43] })
      await app.select(b)
      await app.select(a)
      await sleep(500)
      now = await picked('feature/one')
      check('the next search that lists it picks it (SCTX-24)', !!now?.includes('43'), now)

      // An old search is held; the report's own starts beside it and lands first.
      await app.select(b)
      await set({ prs: [41, 42, 43], hold: true })
      await app.select(a)
      const running = await until(
        () => app.main.evaluate('globalThis.__gh.held.length'),
        'a search to be running'
      )
      await set({ prs: [41, 42, 43, 44], hold: false })
      const late = await report(a, { pr: 44 })
      await release()
      await sleep(500)
      const chip = await app.text('.status-bar-pr')
      check(
        'a report starts its own search beside a running one, whose late answer is dropped (SCTX-23)',
        running > 0 && late.searched.length === 1 && chip === '4 PRs',
        `${running} running, ${late.searched.length} new, the bar says ${chip}`
      )
      now = await picked('feature/one')
      check('and its number is the one picked', !!now?.includes('44'), now)

      await set({ prs: [41, 42, 43, 44] })
      await report(a, { pr: 45 })
      await app.page.evaluate(`(() => {
        const select = document.querySelector('.pr-picker-select')
        const option = [...select.options].find((o) => o.textContent.includes('41'))
        const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
        set.call(select, option.value)
        select.dispatchEvent(new Event('change', { bubbles: true }))
        return true
      })()`)
      await set({ prs: [41, 42, 43, 44, 45] })
      await app.select(b)
      await app.select(a)
      await sleep(500)
      now = await picked('feature/one')
      check(
        'a pick by hand after the report wins over later searches (SCTX-25)',
        !!now?.includes('41'),
        now
      )

      const both = await report(b, { worktree: bar, pr: 42 })
      check(
        'worktree and pr in one call search the new worktree (SCTX-26)',
        both.searched.length > 0 && both.searched.every((path) => path === bar),
        both.answer.text
      )
      const c = await app.start('Session C')
      const linked = await report(c, { taskId: 12345, pr: 42 })
      check(
        "taskId and pr search the task's only worktree, the one the bar shows (SCTX-23)",
        linked.searched.length > 0 && linked.searched.every((path) => path === forTask),
        linked.searched.join(', ')
      )
    } finally {
      await app.close()
    }
  },

  /** The app closed for a real 61 s, twice (S7). */
  async closed(place) {
    // Without it the PTY host runs the terminals, and they end with the app.
    if (!existsSync(join(ROOT, 'resources', 'hc', `${process.platform}-${process.arch}`)))
      throw new Error('no herdr-core in resources/hc: run `npm run hc:fetch`')
    let app = await open(place)
    try {
      const a = await app.start('Session A')
      await app.kill()
      await sleep(61_000)
      const made = place.worktree('feature/late', 'work', 'demo-late')
      app = await open(place)
      const first = await call(place, a, { worktree: made })
      check(
        'after 61 s closed, a quiet session reports a worktree and is served (SCTX-28, SCTX-29)',
        first.status === 200 && (await app.session(a.id)).followedPath === made,
        first.text ?? first.error
      )
      await app.kill()
      const lost = await call(place, a, { taskId: 1 })
      await sleep(61_000)
      app = await open(place)
      const again = await call(place, a, { taskId: 4321 })
      check(
        'and so is one whose call failed meanwhile (SCTX-28)',
        lost.status === null && (await app.session(a.id)).task?.id === 4321,
        `${lost.error}, then ${again.text ?? again.error}`
      )
      check(
        'with the same agent, not respawned',
        readdirSync(place.agents).filter((f) => f.endsWith('.json')).length === 1
      )
    } finally {
      await app.close()
    }
  }
}

const asked = process.argv.slice(2)
for (const name of asked.length ? asked : Object.keys(SCENARIOS)) {
  if (!SCENARIOS[name]) throw new Error(`no scenario ${name}; one of ${Object.keys(SCENARIOS)}`)
  console.log(`\n${name}`)
  try {
    await SCENARIOS[name](makePlace())
  } catch (err) {
    check(`${name} ran to its end`, false, err.message)
  }
}
finish()
