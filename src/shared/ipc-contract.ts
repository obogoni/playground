import type {
  AppConfig,
  ConfigPatch,
  SessionActivity,
  SessionStatus,
  SessionView,
  WorkspaceTemplates
} from './config'
import type {
  AdoThreadStatus,
  BaseOptions,
  ChangedListing,
  ChangedPath,
  CommitDetail,
  CommitPage,
  DiffRequest,
  DiffSides,
  DirListing,
  DiscardResult,
  FileContent,
  FileStat,
  FilesChanged,
  FilesMode,
  GhStatus,
  PrDetailResult,
  PrRef,
  PrSearch,
  PrSelection,
  WriteResult
} from './files'
import type { CommitLists, GitOp, GitOpResult, SyncState } from './git'
import type { ProbeResult } from './links'
import type { HostStatus } from './session-host'
import type { PanelChanged, PanelTarget, PanelTargetRequest } from './panel'
import type { LoginItemResult, LoginItemState } from './login-item'
import type { PromptEntry } from './prompt-template'
import type { AgentPreset, AgentPresetChangeResult, AgentPresetListing } from './agent-presets'
import type { ClipboardPaste } from './paste'
import type { LaunchResult, ShortcutTool } from './shortcuts'
import type {
  LookupTaskResult,
  ParentOfResult,
  PinTaskResult,
  SessionTask,
  TasksSnapshot
} from './tasks'
import type { PeriodTaskChoice, TimeEditResult, TimeSnapshot } from './time'
import type { WorkspaceEntry, WorkspaceNode } from './tree'
import type {
  ChangedFile,
  CreateStep,
  CreateWorktreeResult,
  PathCheckRequest,
  RemoveWorktreeResult
} from './worktrees'

/**
 * Single request/response channel map shared by main, preload, and renderer.
 * Every feature adds its channels here; misspelled channels or wrong payload
 * shapes fail typecheck at the call site.
 */
export interface IpcContract {
  /** The running app's version (electron `app.getVersion()`), shown as the TopBar version tag. */
  'app:version': { req: void; res: string }
  /** Whether Windows starts the app hidden at login (TRAY-21, TRAY-25). */
  'login-item:get': { req: void; res: LoginItemState }
  /** Register or remove that login item; the state is read back (TRAY-22, TRAY-26). */
  'login-item:set': { req: { enabled: boolean }; res: LoginItemResult }
  /** Where sessions run; `host:status` pushes the changes (HCS-27). */
  'host:get-status': { req: void; res: HostStatus }
  'config:get': { req: void; res: AppConfig }
  'config:patch': { req: ConfigPatch; res: AppConfig }
  /** Opens a native folder picker in main; null when cancelled or already registered. */
  'workspaces:add': { req: void; res: WorkspaceEntry | null }
  'workspaces:remove': { req: { id: string }; res: void }
  /** .app/config.json template overrides; read fresh on every call, null per key when absent. */
  'workspaces:templates': { req: { workspacePath: string }; res: WorkspaceTemplates }
  /** Full disk-truth snapshot: registry → repos → worktrees with dirty status. */
  'tree:get': { req: void; res: WorkspaceNode[] }
  /** Opens the external tool rooted at the path; failures are returned, never thrown. */
  'shortcuts:launch': { req: { tool: ShortcutTool; path: string }; res: LaunchResult }
  /** Resolves each candidate against cwd and stats it; never throws, unresolvable → 'missing' (LINK-29). */
  'links:probe': { req: { cwd: string; paths: string[] }; res: ProbeResult[] }
  /** Opens an http/https URL in the default browser; any other scheme is refused (LINK-04). */
  'links:openUrl': { req: { url: string }; res: LaunchResult }
  /** Opens a file with its Windows default app (or the "Open with" chooser) and a directory in Explorer. */
  'links:openPath': { req: { cwd: string; pathText: string }; res: LaunchResult }
  /** Opens an OSC 8 `file://` target through the same rules as `links:openPath`; any other URL is refused (LINK-21). */
  'links:openFileUrl': { req: { url: string }; res: LaunchResult }
  /** What a Ctrl+click points at for the file panel: text (with its real path), external or missing (file-panel door 1). */
  'links:target': { req: PanelTargetRequest; res: PanelTarget }
  /** Reads any absolute path with the Files viewer's bounds; a relative path is `error` (file-panel door 1). */
  'panel:read': { req: { path: string }; res: FileContent }
  /** Opens Explorer with the file selected (the panel tab's "Reveal in File Explorer"). */
  'panel:reveal': { req: { path: string }; res: LaunchResult }
  /** Follows the file of the panel's active tab, one at a time; `null` stops (file-panel-watch door 1). */
  'panel:watch': { req: { path: string | null }; res: void }
  /** git worktree add at the flat-sibling path; failures are returned, never thrown. */
  'worktrees:create': {
    req: {
      repoPath: string
      branch: string
      baseBranch?: string
      worktreeTemplate?: string
      /** Fast-forward the local base from its remote upstream first (WBR-01); absent = off. */
      updateBase?: boolean
      /**
       * How to handle a pre-existing branch of the same name (EXB-05): absent =
       * detect and return `conflict: 'branch-exists'`; `reuse` = check it out
       * as-is; `recreate` = force-delete and recut from base.
       */
      onExisting?: 'reuse' | 'recreate'
      /** Pushes `worktrees:create-step` for this id while the create runs; absent = no steps (CRTO-11, CRTO-18). */
      requestId?: string
    }
    res: CreateWorktreeResult
  }
  /** The create's path check, asked by the dialogs as the name changes; null = no limit passed (BSLG-23). */
  'worktrees:check-paths': {
    req: Omit<PathCheckRequest, 'onExisting'>
    res: { problem: string | null }
  }
  /**
   * Delete-first worktree removal (WRFT-01): the app deletes the directory, then
   * git drops the bookkeeping. Failures are returned, never thrown — and a `res`
   * carrying `leftover` means nothing was deregistered, so the same call retries.
   */
  'worktrees:remove': {
    req: {
      repoPath: string
      worktreePath: string
      /** Skip the dirty guard (FRWT-01); absent = off. Never skips primary/registered/locked. */
      force?: boolean
    }
    res: RemoveWorktreeResult
  }
  /** Live `git status --porcelain` of a worktree, parsed for the remove confirm (FRWT-01); [] when clean/unreadable. */
  'worktrees:changes': { req: { worktreePath: string }; res: ChangedFile[] }
  /** One worktree's change count, recounted on demand; `null` when git could not answer, so the last count stays (SCRF-06/07). */
  'worktrees:status': {
    req: { worktreePath: string }
    res: { dirty: boolean; changes: number } | null
  }
  /** Branch, upstream, ahead/behind, remotes and fetch age from local refs — never the network; failures land in `error` (STBR-09/12/13/14/22). */
  'git:sync-state': { req: { worktreePath: string }; res: SyncState }
  /** Incoming and outgoing commits against the upstream, 20 each plus the "+N more" counts (STBR-15/16). */
  'git:commits': { req: { worktreePath: string }; res: CommitLists }
  /** Run one sync/pull/push/fetch/publish, 120 s ceiling, one per worktree; failures are returned, never thrown (STBR-17–21/24/28). */
  'git:run': { req: { worktreePath: string; op: GitOp; remote?: string }; res: GitOpResult }
  /** Pinned tasks merged with this session's cached details; no network. */
  'tasks:list': { req: void; res: TasksSnapshot }
  /** Parses ID/URL, validates against ADO, persists; failures are returned, never thrown. */
  'tasks:pin': { req: { input: string }; res: PinTaskResult }
  'tasks:unpin': { req: { id: number; org: string; project: string }; res: TasksSnapshot }
  /** Re-fetches live details for every pin (app focus + manual refresh). */
  'tasks:refresh': { req: void; res: TasksSnapshot }
  /** Resolves the first Hierarchy-Reverse parent (the US) of a pinned task; null when absent (PARENT-02). */
  'tasks:parent': { req: { id: number; org: string; project: string }; res: ParentOfResult }
  /** Fetches one work item for the task picker without pinning it; failures are returned (HTSK-02, HTSK-04, HTSK-05). */
  'tasks:lookup': { req: { input: string }; res: LookupTaskResult }
  /** Opens a pinned task's stored work item URL in the browser; main refuses anything not https on dev.azure.com (PTOP-01..07). */
  'tasks:open': { req: { id: number; org: string; project: string }; res: LaunchResult }
  /** Persisted ∪ running sessions, reconciled with pathMissing (no network/spawn). */
  'sessions:list': { req: void; res: SessionView[] }
  /** Resolve agent (or run `adhocCommand` raw) + cwd, shell-host the PTY, persist, return the view; `task` links it by hand (HTSK-09). */
  'sessions:spawn': {
    req: {
      agentName: string
      cwd: string
      adhocCommand?: string
      task?: SessionTask
      /** The resolved initial prompt, sent after `--`; registry agents only (APR-30). */
      prompt?: string
    }
    res: SessionView
  }
  /** Kill the hosting PTY → status stopped; no orphaned process survives. */
  'sessions:stop': { req: { id: string }; res: void }
  /** Re-run a stopped/path-missing session in the same agent + cwd. */
  'sessions:respawn': { req: { id: string }; res: SessionView }
  /** Rename a session's title; empty/whitespace keeps the prior title. */
  'sessions:rename': { req: { id: string; title: string }; res: SessionView }
  /** Link a session to a task by hand, or back to its branch with null (HTSK-12, HTSK-13, HTSK-16). */
  'sessions:set-task': { req: { id: string; task: SessionTask | null }; res: SessionView }
  /** Clone a session (agent + cwd + ad-hoc command) into a new running session. */
  'sessions:duplicate': { req: { id: string }; res: SessionView }
  /** Branch a running, forkable Claude session into a new running session; rejected otherwise (FORK-01, FORK-07). */
  'sessions:fork': { req: { id: string }; res: SessionView }
  /** Drop a stopped/path-missing session from config; rejected while running. */
  'sessions:remove': { req: { id: string }; res: void }
  /** Make this the active stream target; replays scrollback then live deltas. */
  'sessions:attach': { req: { id: string }; res: void }
  /** Stop streaming this session; its PTY + buffer keep running in main. */
  'sessions:detach': { req: { id: string }; res: void }
  /** Closed periods from the log, open periods and paused session ids. */
  'time:snapshot': { req: void; res: TimeSnapshot }
  /** Close the session's open period and mark it paused (TIME-16). */
  'time:pause': { req: { sessionId: string }; res: void }
  /** Open a new period for a paused session and clear the mark (TIME-18). */
  'time:resume': { req: { sessionId: string }; res: void }
  /** Remove a closed period from the log; stale or open ids are rejected (TIME-44, TIME-49). */
  'time:delete': { req: { id: string }; res: TimeEditResult }
  /** Replace a closed period's UTC ISO bounds; invalid bounds are rejected (TIME-45, TIME-46). */
  'time:adjust': { req: { id: string; start: string; end: string }; res: TimeEditResult }
  /** Set a closed period's task: a task, No task or From branch (HTSK-25, HTSK-26, HTSK-27). */
  'time:reassign': { req: { id: string; choice: PeriodTaskChoice }; res: TimeEditResult }
  /** Split a closed period in two at a UTC ISO instant inside it (HTSK-28..HTSK-31). */
  'time:split': { req: { id: string; at: string }; res: TimeEditResult }
  /** Native folder picker for a detached (ad-hoc) cwd; null when cancelled. */
  'dialog:pickFolder': { req: void; res: { path: string | null } }
  /**
   * What the OS clipboard holds, read in main because the renderer `clipboard`
   * is deprecated from Electron 40 and the Explorer file list needs a child
   * process. Text wins over files, files over an image; an image is written to
   * a temp PNG first and comes back as its path (TSP-12/13/14/15). A failed
   * read answers `{ kind: 'error' }` and never throws (TSP-16).
   */
  'clipboard:read-paste': { req: void; res: ClipboardPaste }
  /** Every `*.md` in `~/.playground/prompts`, valid (`{name,template}`) or broken (`{name,error}`) (APR-01/06). */
  'prompts:list': { req: void; res: PromptEntry[] }
  /** Create `~/.playground/prompts` when missing and open it in the OS file manager (APR-08). */
  'prompts:openFolder': { req: void; res: void }
  /** `~/.playground/presets.json` in file order, or why the file is invalid (PRST-01..05). */
  'agentPresets:list': { req: void; res: AgentPresetListing }
  /** Append a preset, or replace the one with its name in place when `replace` (PRST-13/16). */
  'agentPresets:save': {
    req: { preset: AgentPreset; replace: boolean }
    res: AgentPresetChangeResult
  }
  /** Change one preset's `name` only (PRST-38/39). */
  'agentPresets:rename': { req: { from: string; to: string }; res: AgentPresetChangeResult }
  /** Swap a preset with its neighbour in the file (PRST-40). */
  'agentPresets:move': {
    req: { name: string; direction: 'up' | 'down' }
    res: AgentPresetChangeResult
  }
  /** Remove one preset (PRST-41). */
  'agentPresets:delete': { req: { name: string }; res: AgentPresetChangeResult }
  /** Create the file as `[]` when missing and open it with the OS default app (PRST-42). */
  'agentPresets:openFile': { req: void; res: { error: string | null } }
  /** One folder's direct children, tracked plus untracked-not-ignored; a git failure lands in `error` (FXPL-02/04/05). */
  'files:list-dir': { req: { worktreePath: string; dir: string }; res: DirListing }
  /** The files the branch committed since `merge-base(HEAD, base)` (FXPL-08). */
  'files:changed-since': { req: { worktreePath: string; base: string }; res: ChangedListing }
  /** The base the diff mode defaults to plus every branch the picker can offer (FXPL-09/10/11). */
  'files:bases': { req: { worktreePath: string }; res: BaseOptions }
  /** One file read for the viewer, capped and sniffed in main (FXPL-16/17/20/24). */
  'files:read': { req: { worktreePath: string; relPath: string }; res: FileContent }
  /** Watch this worktree for disk changes, or `null` to stop watching (FXPL-21/22/23). */
  'files:watch': { req: { worktreePath: string | null }; res: void }
  /** Both sides of one diff, plus the lines whose terminator changed (FDIF-01..06, 15). */
  'files:diff-sides': {
    req: { worktreePath: string; request: DiffRequest }
    res: DiffSides
  }
  /** Added and removed line counts per file of the mode's list (FDIF-19/20/24). */
  'files:diff-stats': {
    req: { worktreePath: string; mode: FilesMode; base?: string }
    res: FileStat[]
  }
  /**
   * Discard the listed uncommitted entries: tracked files back to HEAD, the rest
   * to the Recycle Bin. No revision field: main restores to HEAD only (FDSC-42).
   */
  'files:discard': {
    req: { worktreePath: string; entries: ChangedPath[] }
    res: DiscardResult
  }
  /** One page of the branch's own commits since its base (FCMT-02/08/09/12/23). */
  'commits:list': {
    req: { worktreePath: string; base: string; cursor?: string }
    res: CommitPage
  }
  /** What one commit changed against its first parent (FCMT-16/17/18). */
  'commits:files': { req: { worktreePath: string; sha: string }; res: CommitDetail }
  /**
   * Open a pushed commit's page on its provider (FCMT-24/25). The request
   * carries a sha and nothing else: main resolves the remote and builds the
   * URL, so no URL the renderer holds can ever reach the OS shell (FCMT-28).
   */
  'commits:open': { req: { worktreePath: string; sha: string }; res: LaunchResult }
  /** Active pull requests whose source is the worktree's branch, across every Azure DevOps remote (FPRA-02..08). */
  'ado-pr:find': { req: { worktreePath: string }; res: PrSearch }
  /** One pull request in full: header, reviewers, latest iteration, files and threads (FPRA-09..15, 18, 19). */
  'ado-pr:get': { req: { worktreePath: string; pr: PrRef }; res: PrDetailResult }
  /** Both sides of one PR file at the latest iteration, read from Azure DevOps, never from disk (FPRA-16/17). */
  'ado-pr:file-sides': {
    req: { worktreePath: string; pr: PrRef; path: string; oldPath?: string }
    res: DiffSides
  }
  /**
   * The four writes (FPRA-25/26/27/29), each sent only on a user's click
   * (FPRA-32). Requests carry intent only — ids, a status, a selection, the
   * text — and main builds the URL and the body, so no URL, token or raw
   * Azure DevOps body crosses IPC.
   */
  'ado-pr:reply': {
    req: { pr: PrRef; threadId: number; rootCommentId: number; content: string }
    res: WriteResult
  }
  'ado-pr:status': {
    req: { pr: PrRef; threadId: number; status: Exclude<AdoThreadStatus, 'unknown'> }
    res: WriteResult
  }
  'ado-pr:thread': {
    req: {
      pr: PrRef
      /** The iteration on screen, which the selection was made against. */
      iteration: number
      changeTrackingId: number
      selection: PrSelection
      content: string
    }
    res: WriteResult
  }
  'ado-pr:comment': { req: { pr: PrRef; content: string }; res: WriteResult }
  /** Open the pull request's page, or the create page for the branch, in the browser; main builds the URL (FPRA-05/14). */
  'ado-pr:open': {
    req: { worktreePath: string; pr: PrRef } | { worktreePath: string; create: true }
    res: LaunchResult
  }
  /**
   * The `gh` CLI's state for the TopBar chip; `no-github-remote` when no
   * registered repository has a GitHub remote, decided in main (FPRG-01..05).
   * The token stays in main.
   */
  'github:status': { req: void; res: GhStatus }
  /** Open pull requests whose head is the branch on the GitHub remote it tracks, across every GitHub remote (FPRG-06, 07). */
  'github-pr:find': { req: { worktreePath: string }; res: PrSearch }
  /** One GitHub pull request in full: header, reviews, timeline, files with hunks, threads (FPRG-09..14). */
  'github-pr:get': { req: { worktreePath: string; pr: PrRef }; res: PrDetailResult }
  /** Base side at the merge base from the base repository, head side at the head commit from the head repository (FPRG-12). */
  'github-pr:file-sides': {
    req: { worktreePath: string; pr: PrRef; path: string; oldPath?: string }
    res: DiffSides
  }
  /**
   * The four writes (FPRG-16/17/19/21/23), each sent only on a user's click
   * (FPRG-24), mirroring F4's: intent only — ids, resolved or not, a
   * selection, the text. Main builds the URL and the body; no URL or token
   * crosses IPC.
   */
  'github-pr:reply': {
    req: { pr: PrRef; rootCommentId: number; content: string }
    res: WriteResult
  }
  'github-pr:resolve': {
    req: { pr: PrRef; threadId: string; resolved: boolean }
    res: WriteResult
  }
  /** An anchored thread: both ends of the selection lie in the file's hunks (FPRG-19). */
  'github-pr:thread': {
    req: {
      pr: PrRef
      /** The head commit on screen, which the selection was made against. */
      headSha: string
      selection: PrSelection
      content: string
    }
    res: WriteResult
  }
  /** A general PR comment; a selection outside the diff arrives here with its citation in `content` (FPRG-21, 23). */
  'github-pr:comment': { req: { pr: PrRef; content: string }; res: WriteResult }
  /** Open the pull request's page, or the compare page for the branch, in the browser; main builds the URL (FPRG-08). */
  'github-pr:open': {
    req: { worktreePath: string; pr: PrRef } | { worktreePath: string; create: true }
    res: LaunchResult
  }
  /**
   * Open a link from rendered markdown, whichever provider wrote it; main
   * re-checks it is https and refuses anything else (FPRA-23, FPRG-15).
   */
  'pr:open-link': { req: { href: string }; res: LaunchResult }
}

export type IpcChannel = keyof IpcContract
export type IpcRequest<C extends IpcChannel> = IpcContract[C]['req']
export type IpcResponse<C extends IpcChannel> = IpcContract[C]['res']

/**
 * Streaming IPC (AD-004) — the push/fire-and-forget peers of the request/
 * response IpcContract. PTY bytes are pushed main→renderer continuously
 * (IpcEvents); keystrokes and resizes are fired renderer→main without a reply
 * (IpcSends). Every payload carries the session `id` so one renderer can
 * fan out across sessions (AM2). First used by the agent spike (AM1).
 */
export interface IpcEvents {
  'session:data': { id: string; data: string }
  /** `hostExited`: the PTY host process died under the session (PTYH-22, PTYH-23).
   *  `lost`: herdr-core lost the session's terminal (HCS-31). */
  'session:exit': { id: string; exitCode: number; hostExited?: true; lost?: true }
  /** Where sessions run changed: herdr-core, or the fallback and why (HCS-27). */
  'host:status': HostStatus
  'session:status': { id: string; status: SessionStatus; pathMissing: boolean }
  /** What the session's agent is doing, folded from its lifecycle hooks; `null`
   *  clears it back to the plain `running` rendering (ACTV-05). */
  'session:activity': { id: string; activity: SessionActivity | null }
  /** The time log, the open periods or the paused set changed; refetch `time:snapshot`. */
  'time:changed': { at: string }
  /** An activity transition to show as an in-app notice: the window is focused
   *  but another session is on screen (NOTF-02). */
  'session:notice': { id: string; title: string; body: string }
  /** A session notification was clicked: open this session in the agents direction (NOTF-05). */
  'session:focus': { id: string }
  /** The agent's own session name changed; `null` clears it back to the agent
   *  display name (SNAME-02, SNAME-04). */
  'session:name': { id: string; name: string | null }
  /** A session's task link changed in main, e.g. set by its agent; `null` = From branch (ATSK-06). */
  'session:task': { id: string; task: SessionTask | null }
  /** The worktree a session follows changed; `null` = back to its launch folder (SFWT-07, SFWT-15). */
  'session:followed': { id: string; followedPath: string | null }
  /**
   * An agent reported the pull request it opened, for the worktree its session is in; `taskId` is
   * the linked task when the session follows no worktree, else `null` (SCTX-23, SCTX-26).
   */
  'session:pr-reported': { id: string; worktreePath: string; taskId: number | null; pr: number }
  /** A running session learned its first Claude `session_id` and can now be forked; refetch (FORK-11). */
  'session:forkable': { id: string }
  /** One batch of disk changes in the watched worktree (FXPL-21/22). */
  'files:changed': FilesChanged
  /** The file the panel watches was written or is gone (file-panel-watch door 1). */
  'panel:changed': PanelChanged
  /** A worktree's git state moved and its changes were recounted; patch them into the tree (SCRF-01/03). */
  'worktree:status': { worktreePath: string; dirty: boolean; changes: number }
  /** An auto-pin pass after `tree:get` pinned tasks derived from worktree branches (APIN-06). */
  'tasks:changed': { snapshot: TasksSnapshot }
  /** The step a `worktrees:create` call with this `requestId` has reached (CRTO-11). */
  'worktrees:create-step': { requestId: string; step: CreateStep }
}

export interface IpcSends {
  'session:input': { id: string; data: string }
  'session:resize': { id: string; cols: number; rows: number }
}

export type IpcEvent = keyof IpcEvents
export type IpcSend = keyof IpcSends

/** Shape of the bridge exposed to the renderer as window.api. */
export interface RendererApi {
  invoke<C extends IpcChannel>(
    channel: C,
    ...args: IpcRequest<C> extends void ? [] : [IpcRequest<C>]
  ): Promise<IpcResponse<C>>
  /** Subscribe to a main→renderer push event; returns an unsubscribe fn. */
  on<E extends IpcEvent>(channel: E, listener: (payload: IpcEvents[E]) => void): () => void
  /** Fire-and-forget a renderer→main message (no reply). */
  send<S extends IpcSend>(channel: S, payload: IpcSends[S]): void
  /**
   * Absolute path of a dropped `File`, via `webUtils.getPathForFile`; `''` when
   * the item carries no filesystem path, e.g. a dragged link (TSP-25, TSP-27).
   */
  pathForFile(file: File): string
}
