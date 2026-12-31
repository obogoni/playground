import { randomUUID } from 'node:crypto'
import { basename, normalize } from 'node:path'
import { commandKey } from '../shared/command-key'
import type { PersistedSession, SessionStatus, SessionView } from '../shared/config'
import type { IpcEvent, IpcEvents } from '../shared/ipc-contract'
import type { SessionTask } from '../shared/tasks'
import { workCwdOf } from '../shared/worktree-match'
import {
  applyHookEvent,
  applyInterrupt,
  applyKeystroke,
  recoveredState,
  sameView,
  type MachineState
} from './activity-machine'
import type { ActivityChange } from './activity-notification'
import { ACTIVITY_TOKEN_ENV, TASK_URL_ENV } from './claude-hook-settings'
import type { ConfigStore } from './config-store'
import { diagnostics } from './diagnostics'
import { editedPathOf } from './edited-path'
import { isInterruptKey, isKeystroke } from './keystroke'
import type { KnownWorktrees } from './known-worktrees'
import type { ToolAnswer } from './mcp-protocol'
import type { PtyExit, PtyHandle, PtyPort, RecoveredTerminal } from './pty-port'
import {
  LISTING_FAILED,
  NOT_RUNNING,
  missingPath,
  readContext,
  refusal,
  unknownWorktree,
  updated
} from './session-context'
import { SessionRingBuffer } from './session-ring-buffer'
import { PROMPT_MAX_CHARS } from '../shared/prompt-template'
import type { TerminalRecord } from './terminal-record'
import type { TurnState } from './transcript-status'
import {
  PROMPT_ENV,
  buildPromptSpawnPlan,
  buildRawSpawnPlan,
  buildSpawnPlan,
  type AgentDef,
  type HostShell
} from './spawn-plan'

/** Typed main→renderer push, bound to the live window's webContents by index.ts. */
export type EmitFn = <E extends IpcEvent>(channel: E, payload: IpcEvents[E]) => void

/** The activity hook server, as this module needs it (AD-019). */
export interface ActivityHooks {
  /** Generated `--settings` file; `null` when the server never started, which
   *  degrades every session to the pre-feature rendering (ACTV-29). */
  settingsPath: string | null
  /** Generated `--mcp-config` file, published together with `settingsPath`; `null` until then (SCTX-06). */
  mcpConfigPath: string | null
  /** The server's task link url, published with `settingsPath`; `null` until then (ATSK-01). */
  taskUrl: string | null
  /** The port the settings file points at; `null` until the server listens (HCS-32). */
  port: number | null
  register(token: string, sessionId: string): void
  revoke(token: string): void
}

/**
 * The session-name poller, as this module needs it (AD-040). The manager says
 * which app sessions hold a Claude `session_id`; the poller reads the listing
 * and hands the names back through `applyNames`.
 */
export interface SessionNames {
  watch(id: string, claudeSessionId: string): void
  unwatch(id: string): void
  /** A hook event for a watched session that still has no name. */
  nudge(id: string): void
}

/** The only agent command that publishes lifecycle hooks the app consumes. */
const HOOKED_COMMAND = 'claude'

export interface SessionManagerDeps {
  port: PtyPort
  config: ConfigStore
  emit: EmitFn
  /** Injectable for reconcile tests (fs.existsSync in production). */
  fsExists: (path: string) => boolean
  /** Absent means no session reports activity — the pre-feature behaviour. */
  hooks?: ActivityHooks
  /** Told about every activity transition that changed the view; the notifier (NOTF). */
  onActivityChange?: (change: ActivityChange) => void
  /** Absent means no session is named — the pre-feature rendering. */
  names?: SessionNames
  /** Told when a session's PTY starts and ends (the time tracker, AD-021); absent = no observer. */
  lifecycle?: SessionLifecycle
  /**
   * Resolves an edited file, or a worktree the agent reports, to a known worktree (SFWT-01,
   * SCTX-20); absent = no session follows one.
   */
  worktrees?: Pick<KnownWorktrees, 'match' | 'resolve' | 'resolveFresh' | 'resolveAnywhere'>
  /** What sessions are hosted in; absent = the shell chosen in Settings. */
  shell?: () => HostShell
  /** What the end of a Claude transcript says about its turn (HCS-10); absent = never read. */
  readTurn?: (transcriptPath: string) => Promise<TurnState | null>
  /**
   * Called with the task an agent reported, once the session is linked to it: the app pins it.
   * Not awaited; a throw is logged. Absent = nobody is told (SCTX-18).
   */
  onTaskReported?: (task: SessionTask) => void
}

/** Observer of PTY runs: `started` once per spawn/duplicate/respawn, `ended` once per run. */
export interface SessionLifecycle {
  started(meta: PersistedSession): void
  ended(id: string): void
  /** The session's hand-set task changed, `null` = From branch (HTSK-12, HTSK-13). */
  taskChanged(id: string, task: SessionTask | null): void
  /** The worktree the session follows changed, `null` = back to its launch folder (SFWT-08, SFWT-15). */
  followedChanged(id: string, path: string | null): void
}

/** A copy of `meta` carrying `task`, or without the `task` key for `null`. */
function withTask<T extends PersistedSession>(meta: T, task: SessionTask | null): T {
  const next = { ...meta }
  if (task) next.task = task
  else delete next.task
  return next
}

/** A copy of `meta` following `path`, or without the `followedPath` key for `null`. */
function withFollowed<T extends PersistedSession>(meta: T, path: string | null): T {
  const next = { ...meta }
  if (path !== null) next.followedPath = path
  else delete next.followedPath
  return next
}

/** What a terminal carries about the session it runs (design D2). */
function recordOf(
  run: Pick<RunningSession, 'meta' | 'token' | 'hookPort' | 'claudeSessionId' | 'transcriptPath'>
): TerminalRecord {
  const { status: _status, ...session } = run.meta
  void _status
  return {
    session,
    ...(run.token !== null ? { token: run.token } : {}),
    ...(run.hookPort !== null ? { hookPort: run.hookPort } : {}),
    ...(run.claudeSessionId !== null ? { claudeSessionId: run.claudeSessionId } : {}),
    ...(run.transcriptPath !== null ? { transcriptPath: run.transcriptPath } : {})
  }
}

/** Stored on ad-hoc sessions in place of a registry agent name. */
const ADHOC_AGENT = 'Ad-hoc'

/** Main's backstop for the dialog's prompt rules (APR-10, APR-23, APR-26). */
function assertPrompt(prompt: string, adhocCommand: string | undefined): void {
  if (adhocCommand) throw new Error('An ad-hoc command cannot take a prompt')
  if (prompt.trim() === '') throw new Error('The prompt is empty')
  if (prompt.length > PROMPT_MAX_CHARS) {
    throw new Error(`Prompt too long (${prompt.length} / ${PROMPT_MAX_CHARS} characters)`)
  }
}

/**
 * How long `stop` waits for the PTY's *real* exit before giving up and letting
 * the caller proceed (WRFT-05 AC 1/2). A wedged child must not block a worktree
 * removal forever — the deleter's own retry loop and leftover report cover the
 * residue.
 */
export const SESSION_EXIT_WAIT_MS = 3000

/**
 * When to look in the transcript for the interruption after an Esc, each wait
 * after the one before. Claude Code writes it at once (measured); the later
 * looks are for a machine that is busy.
 */
export const INTERRUPT_LOOKS_MS = [200, 500, 1000, 2000, 4000]

/** Title of a recovered terminal that carries none (HCS-18). */
export const RECOVERED_TITLE = 'Recovered session'

/** Clears a terminal and its scrollback, before a repaint that replaces them. */
const TERMINAL_RESET = '\x1bc'

/** A session with a live PTY. Stopped/restored sessions live only in config. */
interface RunningSession {
  meta: PersistedSession
  handle: PtyHandle
  buffer: SessionRingBuffer
  /** Resolves when the PTY's own onExit fires — what `stop` actually waits on. */
  exited: Promise<void>
  /** Hook token for this run; `null` when the session reports no activity. */
  token: string | null
  /** What the agent is doing, folded from its hooks; `null` until the first event. */
  activity: MachineState | null
  /** Claude's `session_id`, from the latest hook payload; `null` until one arrives. */
  claudeSessionId: string | null
  /** Last name the listing reported for `claudeSessionId`; `null` when none. */
  name: string | null
  /**
   * The follow decisions and the agent's reports of this run, chained so each
   * applies in arrival order (SFWT-13, SCTX-17). A failed one does not stop the rest.
   */
  follow: Promise<void>
  /** Claude's transcript, from the latest hook payload; `null` until one arrives. */
  transcriptPath: string | null
  /** The hook port the agent was started with; `null` when it reports no activity. */
  hookPort: number | null
  /** The next look for an interruption in the transcript; `null` when none is due (ACTV-28). */
  interruptLook: ReturnType<typeof setTimeout> | null
}

/**
 * Owns every agent session's lifecycle, persistence, and stream routing — the
 * single caller of `PtyPort`/`buildSpawnPlan`/`ConfigStore` for sessions
 * (PRD §Modules). DI'd like `TaskBoard` so the orchestration logic — the risky
 * part — is unit-tested without Electron or a real PTY.
 *
 * Config (`AppConfig.sessions`) is the source of truth for *which* sessions
 * exist; the `running` Map is the subset with a live PTY. Status is derived
 * from Map membership so it can never drift. Only the **attached** session
 * streams `session:data`; the rest keep buffering in main (AD-004).
 */
export class SessionManager {
  readonly #running = new Map<string, RunningSession>()
  /** A stopped session's last scrollback, kept so its card can show a 2-line
   * preview. Cleared on respawn/remove; absent for sessions restored from disk
   * (the PTY — and its buffer — never survive a restart). */
  readonly #retained = new Map<string, SessionRingBuffer>()
  #activeId: string | null = null
  /**
   * Sessions whose PTY the host is still creating; a respawn of one is a no-op
   * (PTYH-28). Each holds the hooks its agent sent meanwhile: herdr-core starts
   * the agent before the app has its terminal, and what it says first carries
   * the transcript a later run of the app reads its state from (HCS-10).
   */
  readonly #starting = new Map<string, Record<string, unknown>[]>()
  /** Bumped by `killAll`; a spawn that started before the bump is killed on arrival (PTYH-19). */
  // SPEC_DEVIATION: design.md names a `#disposed` flag set by killAll.
  // Reason: a counter kills the same in-flight spawns but does not refuse every
  // later spawn, which a sticky flag would after a killAll that is not a quit.
  #generation = 0

  constructor(private readonly deps: SessionManagerDeps) {
    // Every session starts out stopped, whatever the last run left in the file,
    // so its card is respawnable; `recover` then marks the ones herdr-core still
    // runs (HCS-03, HCS-06).
    // A followed worktree deleted outside the app returns the session to its
    // launch folder (SFWT-15).
    const sessions = deps.config.get().sessions
    const normalized = sessions.map((s) => {
      const stopped = s.status === 'stopped' ? s : { ...s, status: 'stopped' as const }
      return stopped.followedPath !== undefined && !deps.fsExists(stopped.followedPath)
        ? withFollowed(stopped, null)
        : stopped
    })
    if (normalized.some((s, i) => s !== sessions[i])) deps.config.patch({ sessions: normalized })
  }

  /**
   * Take back the terminals an earlier run of the app left running (HCS-03,
   * HCS-18). Each becomes the running session config.json names, or a new row
   * built from what the terminal says about itself. No agent is started.
   */
  async recover(terminals: RecoveredTerminal[]): Promise<void> {
    const turns = await Promise.all(
      terminals.map(({ record }) => this.#readTurn(record?.transcriptPath))
    )
    terminals.forEach(({ handle, record, cwd }, i) => {
      const saved = this.deps.config.get().sessions.find((s) => s.id === record?.session.id)
      const known = saved !== undefined && !this.#running.has(saved.id)
      const meta: PersistedSession = known
        ? { ...saved, status: 'running' }
        : {
            id: saved === undefined ? (record?.session.id ?? randomUUID()) : randomUUID(),
            agent: record?.session.agent ?? ADHOC_AGENT,
            cwd: record?.session.cwd ?? cwd,
            title: record?.session.title ?? RECOVERED_TITLE,
            status: 'running',
            ...(record?.session.command ? { command: record.session.command } : {}),
            ...(record?.session.task ? { task: record.session.task } : {}),
            ...(record?.session.followedPath ? { followedPath: record.session.followedPath } : {})
          }
      this.#persistUpsert(meta)
      const token = record?.token ?? null
      if (token !== null) this.deps.hooks?.register(token, meta.id)
      const session = this.#run(meta, handle, token, record?.hookPort ?? null)
      session.transcriptPath = record?.transcriptPath ?? null
      const claudeId = record?.claudeSessionId ?? null
      if (claudeId !== null) {
        session.claudeSessionId = claudeId
        this.deps.names?.watch(meta.id, claudeId)
      }
      // Set, not announced: what happened while the app was closed is not news (HCS-12).
      const turn = turns[i]
      if (turn !== null) session.activity = recoveredState(turn)
      if (!known) this.#record(session)
      this.deps.emit('session:status', {
        id: meta.id,
        status: 'running',
        pathMissing: !this.deps.fsExists(meta.cwd)
      })
    })
  }

  /**
   * Re-read the transcript of every session whose hooks go to a port this run
   * does not have, the only way left to follow its status (HCS-32).
   */
  async followTranscripts(): Promise<void> {
    const port = this.deps.hooks?.port ?? null
    if (port === null) return
    for (const session of [...this.#running.values()]) {
      if (session.hookPort === null || session.hookPort === port) continue
      const turn = await this.#readTurn(session.transcriptPath ?? undefined)
      if (turn === null || this.#running.get(session.meta.id) !== session) continue
      if (session.activity?.view.state !== turn) this.#setActivity(session, recoveredState(turn))
    }
  }

  /** Persisted ∪ running, reconciled: status from Map membership, pathMissing from fs. */
  list(): SessionView[] {
    return this.deps.config.get().sessions.map((s) => this.#toView(s))
  }

  async spawn(
    agentName: string,
    cwd: string,
    adhocCommand?: string,
    task?: SessionTask,
    prompt?: string
  ): Promise<SessionView> {
    if (prompt !== undefined) assertPrompt(prompt, adhocCommand)
    const leaf = basename(cwd) || cwd
    const meta: PersistedSession = adhocCommand
      ? {
          id: randomUUID(),
          agent: ADHOC_AGENT,
          cwd,
          title: `${ADHOC_AGENT} · ${leaf}`,
          status: 'running',
          command: adhocCommand,
          ...(task ? { task } : {})
        }
      : {
          id: randomUUID(),
          agent: this.#resolve(agentName).name,
          cwd,
          title: `${this.#resolve(agentName).name} · ${leaf}`,
          status: 'running',
          ...(task ? { task } : {})
        }
    // The prompt goes to this launch only: it is never persisted, so Respawn and
    // Duplicate start without it (APR-33, APR-34).
    await this.#launch(meta, prompt)
    return this.#toView(meta)
  }

  /** Rename a session's title; trimmed empty input keeps the prior title. */
  rename(id: string, title: string): SessionView {
    const meta = this.deps.config.get().sessions.find((s) => s.id === id)
    if (!meta) throw new Error(`Unknown session: ${id}`)
    const trimmed = title.trim()
    if (trimmed === '' || trimmed === meta.title) return this.#toView(meta)
    const renamed: PersistedSession = { ...meta, title: trimmed }
    this.#persistUpsert(renamed)
    const live = this.#running.get(id)
    if (live) {
      live.meta = { ...live.meta, title: trimmed }
      this.#record(live)
    }
    return this.#toView(renamed)
  }

  /**
   * Link a session to a task by hand, or back to its branch with `null`. Saved
   * whatever the session's state; the tracker decides what a running, paused or
   * stopped session does with it (HTSK-12, HTSK-13, HTSK-15, HTSK-16, HTSK-17).
   */
  setTask(id: string, task: SessionTask | null): SessionView {
    const meta = this.deps.config.get().sessions.find((s) => s.id === id)
    if (!meta) throw new Error(`Unknown session: ${id}`)
    const next = withTask(meta, task)
    this.#persistUpsert(next)
    const live = this.#running.get(id)
    if (live) {
      live.meta = withTask(live.meta, task)
      this.#record(live)
    }
    this.deps.lifecycle?.taskChanged(id, task)
    this.deps.emit('session:task', { id, task })
    return this.#toView(next)
  }

  /**
   * Apply what the session's agent reports through `set_context`. The call joins
   * the session's chain on arrival (SCTX-17), so it is checked and applied after
   * every edit and report that came before it. A refused call changes nothing; a
   * call that throws rejects here, and the chain carries on.
   */
  reportContext(id: string, args: unknown): Promise<ToolAnswer> {
    const session = this.#running.get(id)
    if (!session) return Promise.resolve({ text: NOT_RUNNING, isError: true })
    const answer = session.follow.then(() => this.#applyReport(session, args))
    session.follow = answer.then(
      () => {},
      () => {}
    )
    return answer
  }

  /**
   * The checks and the change of one report, run in the session's chain (SCTX-14, SCTX-15).
   * A report that names a worktree lists the worktrees again here, inside the chain, so
   * a report, unlike an edit, can move a session back to its launch folder (SCTX-20, SCTX-21).
   * A report with a pull request may list the worktrees too, to find the launch folder's own one
   * (SCTX-23), before the last check that the session still runs.
   */
  async #applyReport(session: RunningSession, args: unknown): Promise<ToolAnswer> {
    const { id } = session.meta
    // Checked first: a run that ended, or was replaced, takes no report (SCTX-15).
    if (this.#running.get(id) !== session) return { text: NOT_RUNNING, isError: true }
    const read = readContext(args)
    const sent = read.report.worktree
    const { cwd, followedPath } = session.meta
    const found = sent === undefined ? null : await this.#findReported(sent, cwd)
    // A pull request notice names the worktree of the launch folder when nothing else says where
    // the session is (SCTX-23). It is found before the last check, like the worktree above.
    const needsHome =
      read.report.pr !== undefined &&
      sent === undefined &&
      followedPath === undefined &&
      read.problems.length === 0
    const home = needsHome ? await this.#launchWorktree(cwd) : cwd
    // The session may have stopped or been replaced while it listed: then nothing changes (SCTX-15).
    // From here to the end of this method there is no await.
    if (this.#running.get(id) !== session) return { text: NOT_RUNNING, isError: true }
    if (found !== null) {
      if ('path' in found) read.report.worktree = found.path
      else read.problems.push({ field: 'worktree', reason: found.reason })
    }
    const refused = refusal(read)
    if (refused !== null) return { text: refused, isError: true }
    const { taskId, worktree, pr } = read.report
    // The same task the session already has changes nothing and tells nobody (SCTX-19).
    if (taskId !== undefined && taskId !== session.meta.task?.id) {
      this.#linkReported(id, { id: taskId, title: null })
    }
    // The launch folder's own worktree sends the session back there (SCTX-21). The match is
    // read after the listing, because the cache may have been empty before it (SCTX-29).
    // A worktree the session already follows changes nothing and tells nobody (SCTX-22).
    if (worktree !== undefined) {
      const target = worktree === this.deps.worktrees?.match(session.meta.cwd) ? null : worktree
      if (target !== (session.meta.followedPath ?? null)) this.#setFollowed(id, target)
    }
    // Read after the task and the worktree were applied, so the notice carries what came in the same
    // call and leaves after `session:followed` (SCTX-23, SCTX-26). A session that follows no worktree
    // names its task; the window finds that task's worktree itself.
    if (pr !== undefined) {
      const { followedPath: followed, task } = session.meta
      this.deps.emit('session:pr-reported', {
        id,
        worktreePath: followed ?? worktree ?? home,
        taskId: followed === undefined ? (task?.id ?? null) : null,
        pr
      })
    }
    return { text: updated(read.report), isError: false }
  }

  /**
   * The worktree of a session's launch folder, for a pull request notice that names no other one
   * (SCTX-23). It is the folder's worktree in the memory, or in a listing made now when the memory
   * does not hold it yet; the folder itself when it is in none.
   */
  async #launchWorktree(cwd: string): Promise<string> {
    const worktrees = this.deps.worktrees
    if (!worktrees) return cwd
    const known = worktrees.match(cwd)
    if (known !== null) return known
    const fresh = await worktrees.resolveFresh(cwd, cwd)
    return fresh.kind === 'found' ? fresh.path : cwd
  }

  /**
   * Finds the worktree a report names, listing the workspaces again (SCTX-13, SCTX-20). The
   * comparison is textual, so the path is normalized; the refusal names the path as sent.
   */
  async #findReported(
    sent: string,
    launchFolder: string
  ): Promise<{ path: string } | { reason: string }> {
    const path = normalize(sent)
    if (!this.deps.fsExists(path)) return { reason: missingPath(sent) }
    const worktrees = this.deps.worktrees
    if (!worktrees) return { reason: LISTING_FAILED }
    let fresh = await worktrees.resolveFresh(path, launchFolder)
    // The launch folder may itself be a worktree outside every workspace: then the first listing
    // holds nothing for it, so list every workspace before refusing (SCTX-20, SCTX-21).
    if (fresh.kind === 'unknown') fresh = await worktrees.resolveAnywhere(path)
    if (fresh.kind === 'found') return { path: fresh.path }
    return { reason: fresh.kind === 'unknown' ? unknownWorktree(sent) : LISTING_FAILED }
  }

  /** Link a reported task the way the picker does, then tell the background listener. */
  #linkReported(id: string, task: SessionTask): void {
    // Outside any try: a failure of the link rejects the report (SCTX-18).
    this.setTask(id, task)
    try {
      this.deps.onTaskReported?.(task)
    } catch (err) {
      console.error('[sessions] reported task listener failed', err)
    }
  }

  /** Clone a session's agent + cwd (+ ad-hoc command, + task link) into a new running one. */
  async duplicate(id: string): Promise<SessionView> {
    const src = this.deps.config.get().sessions.find((s) => s.id === id)
    if (!src) throw new Error(`Unknown session: ${id}`)
    const leaf = basename(src.cwd) || src.cwd
    const meta: PersistedSession = {
      id: randomUUID(),
      agent: src.agent,
      cwd: src.cwd,
      title: `${src.agent} · ${leaf}`,
      status: 'running',
      ...(src.command ? { command: src.command } : {}),
      ...(src.task ? { task: src.task } : {})
    }
    await this.#launch(meta)
    return this.#toView(meta)
  }

  /**
   * Branch a running Claude session's conversation into a new running session:
   * the source's agent resumes the source's Claude id as a new Claude session
   * (`--resume <id> --fork-session`), so the two tabs never share a transcript.
   * The source keeps its PTY and its id (FORK-01..FORK-04). The fork runs in the
   * launch `cwd`, where Claude Code keeps the transcript, never the followed
   * worktree (FORK-02). The resume flags apply to this launch only, like a
   * launch prompt: Respawn and Duplicate of the fork start fresh (FORK-05).
   */
  async fork(id: string): Promise<SessionView> {
    const live = this.#running.get(id)
    if (!live) throw new Error(`Only a running session can be forked: ${id}`)
    const claudeId = live.claudeSessionId
    if (claudeId === null)
      throw new Error(`This session has no Claude conversation to fork yet: ${id}`)
    const src = live.meta
    const meta: PersistedSession = {
      id: randomUUID(),
      agent: src.agent,
      cwd: src.cwd,
      title: `${src.title} (fork)`,
      status: 'running',
      ...(src.task ? { task: src.task } : {})
    }
    await this.#launch(meta, undefined, ['--resume', claudeId, '--fork-session'])
    return this.#toView(meta)
  }

  /**
   * Kill the PTY and resolve once it has **really exited** (WRFT-05). Killing a
   * shell does not kill its children, so a caller that deletes files the moment
   * `stop` returns used to race handles that were still open — the removal then
   * failed on a lock the app itself was holding.
   *
   * The status flip stays synchronous: `#finalize` runs before the first await,
   * so every existing caller that reads `list()` right after `stop` still sees
   * `stopped`. Only the returned promise is new, and it means "really gone".
   */
  async stop(id: string): Promise<void> {
    const session = this.#running.get(id)
    if (!session) return
    // Captured before #finalize drops the Map entry.
    const exited = session.exited
    session.handle.kill()
    this.#finalize(id)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, SESSION_EXIT_WAIT_MS)
          // Unlike lesson L-003's grace timer — whose unref let real work be
          // skipped when the process was free to exit — this timer only races a
          // promise a live caller is already awaiting, so unref cannot skip
          // anything. It just stops a PTY that never exits from pinning the
          // event loop open.
          timer.unref?.()
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  async respawn(id: string): Promise<SessionView> {
    const meta = this.deps.config.get().sessions.find((s) => s.id === id)
    if (!meta) throw new Error(`Unknown session: ${id}`)
    if (this.#running.has(id) || this.#starting.has(id)) return this.#toView(meta)
    this.#retained.delete(id) // fresh PTY → drop the stale preview buffer
    const live: PersistedSession = { ...meta, status: 'running' }
    await this.#launch(live)
    this.deps.emit('session:status', {
      id,
      status: 'running',
      pathMissing: !this.deps.fsExists(live.cwd)
    })
    return this.#toView(live)
  }

  remove(id: string): void {
    if (this.#running.has(id)) throw new Error(`Cannot remove a running session: ${id}`)
    this.#retained.delete(id)
    const sessions = this.deps.config.get().sessions.filter((s) => s.id !== id)
    this.deps.config.patch({ sessions })
  }

  attach(id: string): void {
    this.#activeId = id
    const session = this.#running.get(id)
    // Replay rides the same ordered data channel as live deltas → no seam race.
    if (session) this.deps.emit('session:data', { id, data: session.buffer.snapshot() })
  }

  detach(id: string): void {
    if (this.#activeId === id) this.#activeId = null
  }

  input(id: string, data: string): void {
    const session = this.#running.get(id)
    if (!session) return
    session.handle.write(data)
    // The keystroke that answers a permission dialog is the only signal that
    // work resumed: no hook fires between the approval and the tool's end
    // (ACTV-12). Mouse and focus reports ride this same channel, so they must
    // not answer for the user (ACTV-33).
    if (isKeystroke(data)) this.#setActivity(session, applyKeystroke(session.activity))
    if (isInterruptKey(data)) this.#lookForInterrupt(session)
  }

  /**
   * An interrupted turn fires no hook, not even `idle_prompt` later (measured on
   * Claude Code 2.1.358), but it is written in the transcript. The key alone
   * proves nothing, since Esc also closes a menu, so the transcript decides.
   */
  #lookForInterrupt(session: RunningSession, look = 0): void {
    this.#dropInterruptLook(session)
    if (look >= INTERRUPT_LOOKS_MS.length || session.activity?.view.state !== 'working') return
    const timer = setTimeout(() => {
      void this.#readTurn(session.transcriptPath ?? undefined).then((turn) => {
        // A prompt, another Esc or the end of the run came meanwhile.
        if (session.interruptLook !== timer) return
        if (turn !== 'waiting') return this.#lookForInterrupt(session, look + 1)
        session.interruptLook = null
        this.#setActivity(session, applyInterrupt(session.activity))
      })
    }, INTERRUPT_LOOKS_MS[look])
    timer.unref?.()
    session.interruptLook = timer
  }

  #dropInterruptLook(session: RunningSession): void {
    if (session.interruptLook !== null) clearTimeout(session.interruptLook)
    session.interruptLook = null
  }

  /** A hook event for one session, routed here by the activity hook server. */
  handleHookEvent(sessionId: string, payload: Record<string, unknown>): void {
    const session = this.#running.get(sessionId)
    if (!session) {
      this.#starting.get(sessionId)?.push(payload)
      return
    }
    // A new turn: the interruption being looked for is no longer the last word.
    if (payload.hook_event_name === 'UserPromptSubmit') this.#dropInterruptLook(session)
    this.#setActivity(session, applyHookEvent(session.activity, payload))
    this.#follow(session, editedPathOf(payload))
    const transcript = payload.transcript_path
    if (typeof transcript === 'string' && transcript !== '') {
      const moved = transcript !== session.transcriptPath
      session.transcriptPath = transcript
      // A changed Claude id is recorded below, together with it.
      if (moved && payload.session_id === session.claudeSessionId) this.#record(session)
    }
    // The most recent id wins: `/clear` and `/resume` change it mid-session, and
    // the listing keys on it (SNAME-08). A first or changed id needs a listing;
    // a repeat id only matters while the session is still unnamed (SNAME-09).
    const claudeId = payload.session_id
    if (typeof claudeId !== 'string' || claudeId === '') return
    if (claudeId !== session.claudeSessionId) {
      // The first id of a run is what makes the session forkable (FORK-11).
      const first = session.claudeSessionId === null
      session.claudeSessionId = claudeId
      this.#record(session)
      this.deps.names?.watch(sessionId, claudeId)
      if (first) this.deps.emit('session:forkable', { id: sessionId })
    } else if (session.name === null) {
      this.deps.names?.nudge(sessionId)
    }
  }

  /**
   * One successful listing, `sessionId → name`. Every running session with an
   * id takes the entry's name or loses its own when the entry is gone — the
   * listing is the source of truth for "live"; a failed call never reaches
   * here, so a hiccup cannot drop a name (SNAME-11, SNAME-12).
   */
  applyNames(names: Map<string, string>): void {
    for (const session of this.#running.values()) {
      if (session.claudeSessionId === null) continue
      this.#setName(session, names.get(session.claudeSessionId) ?? null)
    }
  }

  /**
   * Return every session following `worktreePath` to its launch folder, after
   * that worktree was removed. The sessions keep running: their PTY lives in
   * the launch folder (SFWT-15).
   */
  clearFollowed(worktreePath: string): void {
    for (const s of this.deps.config.get().sessions) {
      if (s.followedPath === worktreePath) this.#setFollowed(s.id, null)
    }
  }

  resize(id: string, cols: number, rows: number): void {
    // node-pty throws on zero/negative dims (a fit() before layout).
    if (cols > 0 && rows > 0) this.#running.get(id)?.handle.resize(cols, rows)
  }

  /** window-all-closed: leave no orphaned shell/agent process. */
  killAll(): void {
    // stop() each session (not Map.clear()) so every status is finalized,
    // persisted, and emitted — otherwise config stays stale until the next
    // restart, observable on macOS where closing the last window doesn't quit.
    //
    // Deliberately fire-and-forget: stop() now waits up to SESSION_EXIT_WAIT_MS
    // for a real exit, and quit must not stall 3 s per session. Nothing is lost
    // by not awaiting — the kill is issued and #finalize has already persisted
    // every status synchronously before stop() suspends. Only the *removal*
    // path needs the exit guarantee; quit does not.
    for (const id of [...this.#running.keys()]) void this.stop(id)
    this.#activeId = null
    // Spawns still in flight resolve after this point; #start kills them on arrival.
    this.#generation++
  }

  #resolve(agentName: string): AgentDef {
    const agent = this.deps.config.get().agents.find((a) => a.name === agentName)
    if (!agent) throw new Error(`Unknown agent: ${agentName}`)
    return agent
  }

  /**
   * Start a session, persist it and hand it the hooks that came before it was
   * there. A spawn that fails persists nothing, so a respawned session stays
   * stopped (PTYH-14).
   */
  async #launch(meta: PersistedSession, prompt?: string, extraArgs?: string[]): Promise<void> {
    const early: Record<string, unknown>[] = []
    this.#starting.set(meta.id, early)
    try {
      await this.#start(meta, prompt, extraArgs)
    } finally {
      this.#starting.delete(meta.id)
    }
    this.#persistUpsert(meta)
    for (const payload of early) this.handleHookEvent(meta.id, payload)
  }

  /** Spawn the PTY for a meta and wire its streams; registers the Map entry. */
  async #start(meta: PersistedSession, prompt?: string, extraArgs: string[] = []): Promise<void> {
    const shell = this.deps.shell?.() ?? this.deps.config.get().ui.defaultShell
    // Resolved here, once, so a registry edit mid-session cannot change how a
    // running session was launched (ACTV-30).
    const agent = meta.command ? null : this.#resolve(meta.agent)
    const token = agent && this.#hookable(agent) ? randomUUID() : null
    if (token !== null) this.deps.hooks?.register(token, meta.id)
    const withHooks = agent && (token === null ? agent : this.#withHookSettings(agent))
    // Launch-only flags (a fork's resume) go last and are never persisted (FORK-05).
    const hooked = withHooks && { ...withHooks, args: [...withHooks.args, ...extraArgs] }
    // A prompted launch is always hosted in pwsh: cmd cannot carry a line break
    // or `"` in one argument (APR-36).
    const plan = meta.command
      ? buildRawSpawnPlan(meta.command, meta.cwd, shell)
      : prompt !== undefined
        ? buildPromptSpawnPlan(hooked!, meta.cwd, shell === 'cmd' ? 'pwsh' : shell)
        : buildSpawnPlan(hooked!, meta.cwd, shell)
    const taskUrl = this.deps.hooks?.taskUrl
    const tokenEnv =
      token === null
        ? undefined
        : { [ACTIVITY_TOKEN_ENV]: token, ...(taskUrl ? { [TASK_URL_ENV]: taskUrl } : {}) }
    const hookPort = token === null ? null : (this.deps.hooks?.port ?? null)
    const generation = this.#generation
    let handle: PtyHandle
    try {
      handle = await this.deps.port.spawn(
        plan,
        prompt === undefined ? tokenEnv : { ...tokenEnv, [PROMPT_ENV]: prompt },
        recordOf({ meta, token, hookPort, claudeSessionId: null, transcriptPath: null })
      )
    } catch (err) {
      // The run never existed, so its token must not be accepted (PTYH-16).
      if (token !== null) this.deps.hooks?.revoke(token)
      throw err
    }
    if (generation !== this.#generation) {
      // killAll ran while the host was creating this PTY: leave nothing running (PTYH-19).
      handle.kill()
      if (token !== null) this.deps.hooks?.revoke(token)
      throw new Error('Sessions were stopped while this one was starting')
    }
    this.#run(meta, handle, token, hookPort)
  }

  /** Register a live terminal as the session's run and wire its streams. */
  #run(
    meta: PersistedSession,
    handle: PtyHandle,
    token: string | null,
    hookPort: number | null
  ): RunningSession {
    let markExited = (): void => {}
    const exited = new Promise<void>((resolve) => {
      markExited = resolve
    })
    const session: RunningSession = {
      meta: { ...meta, status: 'running' },
      handle,
      buffer: new SessionRingBuffer(),
      exited,
      token,
      activity: null,
      claudeSessionId: null,
      name: null,
      follow: Promise.resolve(),
      transcriptPath: null,
      hookPort,
      interruptLook: null
    }
    handle.onData((data, reset) => {
      if (reset) session.buffer = new SessionRingBuffer()
      diagnostics().measureAppend(meta.id, data, () => session.buffer.append(data))
      if (this.#activeId === meta.id) {
        this.deps.emit('session:data', { id: meta.id, data: reset ? TERMINAL_RESET + data : data })
      }
    })
    handle.onExit((e) => {
      markExited()
      this.#finalize(meta.id, e)
    })
    this.#running.set(meta.id, session)
    this.deps.lifecycle?.started(meta)
    return session
  }

  /** Rewrite what the terminal says about its session, where terminals keep it (D2). */
  #record(session: RunningSession): void {
    session.handle.setRecord?.(recordOf(session))
  }

  #readTurn(transcriptPath: string | undefined): Promise<TurnState | null> {
    if (transcriptPath === undefined || !this.deps.readTurn) return Promise.resolve(null)
    // Missing or unreadable means no state until the next hook (HCS-11).
    return this.deps.readTurn(transcriptPath).catch(() => null)
  }

  /**
   * Whether this agent's launch carries the app's hook settings. Only Claude
   * Code publishes the lifecycle hooks the app reads, and only when the server
   * is up (ACTV-01, ACTV-02, ACTV-29). An agent the user already launches with
   * its own `--settings` is left alone: two flags have no documented precedence.
   */
  #hookable(agent: AgentDef): boolean {
    return (
      this.deps.hooks?.settingsPath != null &&
      this.deps.hooks?.mcpConfigPath != null &&
      commandKey(agent.command) === HOOKED_COMMAND &&
      !agent.args.includes('--settings')
    )
  }

  #withHookSettings(agent: AgentDef): AgentDef {
    const hooks = this.deps.hooks!
    // `--mcp-config` takes several values, so it comes before `--settings` and is
    // never last. `--strict-mcp-config` is never passed: the user's own servers keep working.
    return {
      ...agent,
      args: [...agent.args, '--mcp-config', hooks.mcpConfigPath!, '--settings', hooks.settingsPath!]
    }
  }

  /**
   * Idempotent transition to stopped: drop the Map entry, persist, push status.
   * `hostExited` marks a run the PTY host took down with it (PTYH-22) and `lost`
   * one herdr-core lost (HCS-31), so the terminal can say so instead of printing
   * an exit code (PTYH-23).
   */
  #finalize(id: string, exit?: PtyExit): void {
    // wasRunning is false when an explicit stop() already dropped the entry. We
    // still emit session:exit on the real onExit so listeners (TerminalPane's
    // "[shell exited with code …]") fire even after a stop() — only the
    // redundant persist/status push is skipped.
    const session = this.#running.get(id)
    if (session) {
      this.#retained.set(id, session.buffer) // keep scrollback for the preview
      // Stop wins: the token is dead, so a late hook from the dying agent is
      // rejected, and the activity goes with the PTY (ACTV-08, ACTV-31).
      if (session.token !== null) this.deps.hooks?.revoke(session.token)
      session.activity = null
      this.#dropInterruptLook(session)
      // No `session:name` push: the `session:status` refetch already renders
      // the stopped row without a name (SNAME-04).
      session.name = null
      session.claudeSessionId = null
      this.deps.names?.unwatch(id)
    }
    const wasRunning = this.#running.delete(id)
    if (wasRunning) this.#setStatus(id, 'stopped')
    if (wasRunning) this.deps.lifecycle?.ended(id)
    if (exit !== undefined) this.deps.emit('session:exit', { id, ...exit })
  }

  /**
   * The follow rule (SFWT-01, SFWT-04..06): an edit inside a known worktree
   * that is neither the launch folder's worktree nor the one already followed
   * moves the session there. Never back on its own. Decisions are chained per
   * run so a slow re-read never undoes a later move (SFWT-13), and an answer
   * for a run that has ended is dropped.
   */
  #follow(session: RunningSession, editedPath: string | null): void {
    const worktrees = this.deps.worktrees
    if (editedPath === null || !worktrees) return
    session.follow = session.follow
      .then(async () => {
        const target = await worktrees.resolve(editedPath)
        if (target === null || this.#running.get(session.meta.id) !== session) return
        if (target === worktrees.match(session.meta.cwd)) return
        if (target === session.meta.followedPath) return
        this.#setFollowed(session.meta.id, target)
      })
      .catch((err) => console.error('[sessions] following a worktree failed', err))
  }

  /** Persist, tell the tracker and announce a session's followed path (SFWT-07). */
  #setFollowed(id: string, path: string | null): void {
    const meta = this.deps.config.get().sessions.find((s) => s.id === id)
    if (!meta) return
    this.#persistUpsert(withFollowed(meta, path))
    const live = this.#running.get(id)
    if (live) {
      live.meta = withFollowed(live.meta, path)
      this.#record(live)
    }
    this.deps.lifecycle?.followedChanged(id, path)
    this.deps.emit('session:followed', { id, followedPath: path })
  }

  /** Adopt a name and push it only when it changed (SNAME-11). */
  #setName(session: RunningSession, next: string | null): void {
    if (session.name === next) return
    session.name = next
    this.deps.emit('session:name', { id: session.meta.id, name: next })
  }

  /** Adopt a folded state and push it only when the rendering would change (ACTV-06). */
  #setActivity(session: RunningSession, next: MachineState | null): void {
    const before = session.activity?.view ?? null
    const after = next?.view ?? null
    session.activity = next
    if (sameView(before, after)) return
    const { id, agent, title } = session.meta
    // The followed worktree names the branch a notification reads (design: Notifications).
    const cwd = workCwdOf(session.meta)
    this.deps.emit('session:activity', { id, activity: after })
    // Only transitions reach the listener: #finalize drops the activity without
    // coming through here, so a stopping PTY never notifies (NOTF-26).
    try {
      this.deps.onActivityChange?.({
        id,
        agent,
        title,
        cwd,
        before,
        after,
        attached: this.#activeId === id,
        task: session.meta.task ?? null
      })
    } catch (err) {
      console.error('[notifications] activity listener failed', err)
    }
  }

  #setStatus(id: string, status: SessionStatus): void {
    const sessions = this.deps.config
      .get()
      .sessions.map((s) => (s.id === id ? { ...s, status } : s))
    this.deps.config.patch({ sessions })
    const session = sessions.find((s) => s.id === id)
    if (session) {
      this.deps.emit('session:status', {
        id,
        status,
        pathMissing: !this.deps.fsExists(session.cwd)
      })
    }
  }

  #persistUpsert(meta: PersistedSession): void {
    const sessions = this.deps.config.get().sessions
    const exists = sessions.some((s) => s.id === meta.id)
    const next = exists ? sessions.map((s) => (s.id === meta.id ? meta : s)) : [...sessions, meta]
    this.deps.config.patch({ sessions: next })
  }

  #toView(meta: PersistedSession): SessionView {
    const preview = this.#retained.get(meta.id)?.tail(2)
    const live = this.#running.get(meta.id)
    return {
      ...meta,
      status: live ? 'running' : 'stopped',
      pathMissing: !this.deps.fsExists(meta.cwd),
      ...(preview ? { lastOutput: preview } : {}),
      ...(live?.activity ? { activity: live.activity.view } : {}),
      ...(live?.name ? { name: live.name } : {}),
      ...(live?.claudeSessionId ? { forkable: true as const } : {})
    }
  }
}
