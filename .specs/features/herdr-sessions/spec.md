# Herdr Sessions Specification

**Approved**: 2026-12-23, by the owner in chat ("a spec ta aprovado")
**Amended**: 2026-12-23, scope change: Linux is in scope and comes first (see [Linux](#linux-scope-change-2026-12-23))

## Problem Statement

Every terminal the Playground opens lives in its PTY host, a child of the Electron app (AD-053), so anything that ends the app ends every agent in the middle of its turn: a crash, the app killed, an update applied. Because an update applies only on Quit and the app stays resident in the tray (AD-067), people put off quitting, and a resident app stays on an old version for days. The cost lands on whoever runs several long agent sessions: one crash or one update loses all of them at once. Issue #197 gives no crash count. It names the cost and the revisit triggers AD-067 itself set, and the spike on it (comments 8010226968 and 8012299225, 2026-12-23) showed herdr-core holding PowerShell and Claude Code terminals on native Windows across a killed client.

When this ships, a crash, a killed app or "Restart to update" leaves every agent running. The app comes back to the same sessions, with their screen, history, status and hours, and a deliberate Quit still stops everything, so no agent runs without a row in the rail.

## Goals

- [ ] After the app process is killed with N sessions running, reopening it shows the same N sessions running, each terminal with its earlier output, and no agent restarted
- [ ] "Restart to update" installs a downloaded update with every session still running afterwards
- [ ] After a confirmed Quit, no agent and no herdr-core process of the app's profile is left running

## Out of Scope

| Feature | Reason |
| --- | --- |
| Sessions surviving a deliberate Quit | Q9: sessions outlive the app only when nobody chose to end them |
| Connecting from a phone | Q11: a later feature. It adds what it loses to the fallback notice (HCS-27) when it exists |
| ~~Linux~~ | ~~#199 covers Linux as a second platform. This feature is Windows, like the app~~ Reversed by the owner on 2026-12-23: see [Linux](#linux-scope-change-2026-12-23) |
| Resuming an agent after a logoff or reboot (`claude --resume`) | A new capability. After a reboot a session is stopped with Respawn, as today (HCS-06) |
| hc downloading its own updates (`hc update` from the network) | Q4: the app ships a pinned hc and switches to it from the bundle (HCS-23) |
| The Herdr TUI (`herdr`) as the host | The spike recommends herdr-core: raw stream, native xterm scrollback, history on reattach |
| One PTY host per session (#156) | The PTY host remains only as the fallback (HCS-26) |
| `set_context` (#196) | Independent of where terminals live |

---

## Must never

| # | Must never | Criterion |
| --- | --- | --- |
| N1 | An agent keeps running after the user confirmed Quit | HCS-17 |
| N2 | An agent runs that no row in the rail shows (Q5: "dezenas de sessões abertas sem conhecimento") | HCS-18 |
| N3 | "Restart to update" stops a running session while herdr-core is available | HCS-22 |
| N4 | A failed herdr-core start leaves the user unable to start a session | HCS-26 |
| N5 | A notification fires for something that happened while the app was closed | HCS-12 |
| N6 | A dev run and the installed app share terminals, a hook port or a hook settings file, so one's agents post to the other (#159) | HCS-08 |

## External behavior

| Behavior relied on | Verified by | Evidence |
| --- | --- | --- |
| hc `terminal.run` with `argv`, `env` and `cwd` starts the app's launch line (`pwsh -NoExit -Command ... & claude --settings <file> -- $p`) with the prompt byte-exact | sandbox | 2026-12-23, Windows 11 VM, hc 0.1.23 + Claude Code 2.1.357: #197 comment 8012299225 |
| hc `terminal.attach` with `history` returns the terminal's earlier output (274 KB in the run) and then the live stream; input, resize, mouse, alternate screen and wide characters pass | sandbox | 2026-12-23, #197 comment 8010226968 |
| An hc terminal keeps running when its client and the process that started the core are killed | sandbox | 2026-12-23, #197 comment 8010226968 (force-killed launcher) and 8012299225 (reconnect with the same Claude `session_id`) |
| `hc update --from <FILE>` swaps the running core for that build, and holder processes keep the terminals running. Updates only move saved state forward | doc | herdr-core `docs/commands.md` ("Swap this hc for another build and restart (terminals keep running)") and `docs/security.md` ("Updates restart the core while holders keep the terminals running"), read 2026-12-23. Not yet run on Windows: S4's first check runs it |
| `HC_SESSION=<name>` selects a separate core, terminals and state directory. On Windows the pipe name carries the account and the session, and only the current account and SYSTEM may connect | doc | herdr-core `docs/security.md`, read 2026-12-23 |
| Claude Code reads `--settings` once: a session keeps the hook URL and token it started with, and a rewritten file is not re-read | sandbox | 2026-12-23, #159 comment 8013857776 (rewrite to port 47302, no event there over two turns) |
| A hook POST to a closed port does not block Claude: the turn completes and later hooks reach a listener that is back on the same port | sandbox | 2026-12-23, #197 comment 8012299225 (turn 1.8 s with the port moved, hooks resumed on the original port) |
| Every hook payload carries `session_id` and `transcript_path` | doc | https://code.claude.com/docs/en/hooks (common input fields). `session_id` also seen in the 2026-12-23 sandbox runs |
| The transcript is JSONL. A finished turn ends with an `assistant` entry whose `message.stop_reason` is `end_turn`, followed by a `system` entry with `subtype` `turn_duration`. A turn in progress ends with an `assistant` entry with `stop_reason` `tool_use` or a `user` entry holding a `tool_result`. Other entry types (`attachment`, `api-request`, ...) appear between them | production | 2026-12-23, read-only look at a local transcript, Claude Code 2.1.357. The format is not documented, so the parser ignores entry types it does not know (HCS-11) |
| electron-updater `quitAndInstall(isSilent, isForceRunAfter)` installs the downloaded update and starts the app again. `update-downloaded` fires when an update is ready | doc | https://www.electron.build/auto-update (`quitAndInstall`, events) |

## Assumptions & Open Questions

None - every decision was asked and answered (see Answers).

**Open questions:** none - all resolved or logged above.

## Answers

- Q1 What Quit does with running sessions: "Perguntar (Recomendado)" - replaced by Q9; criteria HCS-16, HCS-17
- Q2 Whether hours count while the app is closed: "Pausa" - criteria HCS-13, HCS-14
- Q3 Status shown on reopen: "Reconstruir (Recomendado)" - criteria HCS-10, HCS-11
- Q4 How hc.exe reaches the machine: "Junto do app (Recomendado)" - criteria HCS-07, HCS-23
- Q5 Old hc after an app update: "pq sugeriu manter o antigo. vc entendeu bem a natureza do playground? acho que devemos avaliar essas questões de sessão aberta. antes de decidir, o mal uso pode levar a dezenas de sessões abertas sem conhecimento de que ta usando o playground" - criteria HCS-17, HCS-18, HCS-23 (switch to the bundled hc, never stay on the old one); reopened as Q9-Q12
- Q6 When hc does not start: "volta o PTY mas com aviso. A pessoa precisa saber que o recurso de conectar pelo celular vai ficar fora do ar por exemplo" - criteria HCS-26, HCS-27, HCS-28; the phone, Out of Scope (Q11)
- Q7 Notification on reopen for what happened while closed: "Não (Recomendado)" - criterion HCS-12
- Q8 Ad-hoc shells also in hc: "Sim, todas (Recomendado)" - criterion HCS-01
- Q9 When a session outlives the app: "Só sem escolha (Recomendado)" - criteria HCS-02, HCS-17, HCS-22; Out of Scope (Quit)
- Q10 Terminals the app made but no longer knows: "Mostrar no rail (Recomendado)" - criteria HCS-18, HCS-19
- Q11 Connecting from a phone in this work: "Não, é posterior (Recomendado)" - Out of Scope
- Q12 A way to restart for an update without Quit: "Sim, na bandeja (Recomendado)" - criteria HCS-21, HCS-22, HCS-25
- Q13 A session waiting for a permission when the app reopens: "Como working (Recomendado)" - criterion HCS-10
- Q14 The profile's hook port taken by another program at start: "existe outra alternativa?", then, after the options (wait + transcript, a command-hook relay, block until free): "Esperar + transcript (Recomendado)" - criterion HCS-32
- Q15 What must never happen: "Manter os seis (Recomendado)" - Must never N1-N6, criteria HCS-17, HCS-18, HCS-22, HCS-26, HCS-12, HCS-08

## User Stories

### P1: Sessions outlive an app that ended without a choice ⭐ MVP

**User Story**: As someone running several agents, I want them to keep running when the Playground crashes or is killed, so that reopening it finds the same sessions mid-work.

**Why P1**: This is #197's reason to exist. Every later story builds on terminals living outside the app.

**Acceptance Criteria**:

1. **HCS-01** WHILE herdr-core is available the system SHALL start every session, agent or ad-hoc, as a terminal of the herdr-core session reserved for the app's profile, and SHALL start none in the PTY host
2. **HCS-02** WHEN the app process ends without the user choosing Quit (a crash, or the process killed) THEN every session's agent process SHALL still be running 10 s later
3. **HCS-03** WHEN the app starts and herdr-core has a live terminal for a session config.json lists THEN the rail SHALL show that session as running, with the same id, title, task and followed worktree, and SHALL NOT start a new agent for it
4. **HCS-04** WHEN the user opens a recovered session THEN its terminal SHALL show the agent's current screen, with the output written before the app ended in the scrollback above it
   - 200 numbered lines printed, app killed, 3 more printed, app reopened → lines 1-203 readable in order, none twice; the agent in its alternate screen (Claude's UI) → the same screen, not the shell beneath it
5. **HCS-05** WHEN the user types into or resizes a recovered session's terminal THEN the agent SHALL receive the keys and the new size
6. **HCS-06** IF the app starts and a session config.json lists has no terminal in herdr-core (logoff, reboot, program ended) THEN the rail SHALL show it stopped with Respawn, as before this feature
7. **HCS-07** The system SHALL run herdr-core from `%LOCALAPPDATA%\Playground\hc\<version>\hc.exe`, copied from the hc build the installer ships, and never from the install folder or `PATH`
8. **HCS-08** The system SHALL give each app profile its own herdr-core session, hook port and hook settings file, so a dev run and the installed app never share any of the three
   - today a dev run resolves userData from the package name `playground` and the installed app from `Playground`, the same folder on Windows' case-insensitive file system, which is how #159 happens. A dev run (`app.isPackaged` false) uses `%APPDATA%\Playground-dev` → installed app and dev run at once: two hc sessions, two ports, two settings files, two config.json; an agent of each posts only to its own app

**Independent Test**: start two sessions, kill the app's process from Task Manager, reopen it: both rows running, each terminal showing its earlier output, typing reaches the agent.

---

### P1: Status, hours and names carry across the restart ⭐ MVP

**User Story**: As someone watching agents in the rail, I want a recovered session to show its real status and keep its hours, name and fork, so that a restart is invisible apart from the gap.

**Why P1**: A recovered session with no status or wrong hours is worse than a stopped one: the rail would lie.

**Acceptance Criteria**:

1. **HCS-09** WHEN a recovered Claude session fires a hook after the app restarted THEN the rail SHALL show the activity that hook sets for that session
   - app restarted between two prompts → the second prompt's `UserPromptSubmit` shows `working` on the recovered row
2. **HCS-10** WHEN the app recovers a Claude session THEN the rail SHALL show the status read from the end of its transcript: `waiting` when the last turn ended (`stop_reason` `end_turn` or a `turn_duration` entry after the last `user` entry), `working` when it did not
   - transcript ending `assistant`(`end_turn`), `system`(`turn_duration`), `attachment` → `waiting`; ending `assistant`(`tool_use`), `user`(`tool_result`) → `working`; ending in a `tool_use` that waits for a permission → `working` (the transcript cannot tell it from a running tool; the next hook corrects it)
3. **HCS-11** IF a recovered Claude session's transcript is missing, unreadable or ends in no entry HCS-10 recognises THEN the rail SHALL show the session running with no activity state until its next hook
4. **HCS-12** WHEN the app sets a status from a transcript at recovery THEN the system SHALL fire no notification for it
5. **HCS-13** WHEN the app ends with sessions running THEN each session's open hours period SHALL end when the app ended: at shutdown for "Restart to update", at the last heartbeat for a crash or kill
6. **HCS-14** WHEN the app recovers a running session THEN the system SHALL open a new hours period for it at the moment of recovery, so the time the app was closed is not counted
   - heartbeat 09:59:30, app killed 10:00, reopened 10:20 → one period ending 09:59:30 and one starting 10:20; the 20 minutes are in neither
7. **HCS-15** WHEN the app recovers a Claude session THEN its name SHALL show again and Fork SHALL be available, as before the restart
8. **HCS-32** IF the profile's hook port is taken by another program when the app starts THEN the system SHALL wait up to 10 s for it, then listen on a new port for new sessions and re-read each recovered Claude session's transcript every 5 s to set its status as HCS-10 does
   - port free after 4 s (the previous instance closing) → same port, hooks resume; port still taken at 10 s → new sessions on the new port, a recovered session's status follows its transcript within 5 s of each turn

**Independent Test**: with one Claude session mid-turn and one idle, kill and reopen the app: rows show `working` and `waiting`, Hours shows the gap uncounted, and the next prompt updates the row.

---

### P1: Nothing runs unseen ⭐ MVP

**User Story**: As the person who owns the machine, I want every agent the app started to be visible in the rail or gone, so that no session runs that I cannot see.

**Why P1**: Q5. Sessions that outlive the app must never pile up out of sight.

**Acceptance Criteria**:

1. **HCS-16** WHEN the user uses "Quit" with sessions running THEN the system SHALL ask with the dialog it shows today: "<n> running session(s) will be stopped. Quit anyway?", with `Quit` and `Cancel`
2. **HCS-17** WHEN the user confirms Quit THEN the system SHALL stop every session, and 5 s after the app exits no terminal and no herdr-core process of the app's profile SHALL be running
3. **HCS-18** WHEN the app starts and finds a live terminal in its herdr-core session that no config.json session names THEN the rail SHALL show it as a running session, titled from its herdr-core record, or "Recovered session" when the record has no title
4. **HCS-19** WHEN the user uses Stop on a session HCS-18 recovered THEN its terminal and every process it started SHALL end, and Remove SHALL then take its row out of the rail
5. **HCS-20** WHEN Windows ends the user's session (logoff or shutdown) THEN the app SHALL quit without asking and stop every session, as it does today

**Independent Test**: start two sessions, confirm Quit, list processes: no agent, no `hc.exe`. Then delete one session from config.json while it runs, reopen: the row is back.

---

### P2: Restart to update keeps the sessions

**User Story**: As someone with agents mid-work, I want to install a downloaded update without stopping them, so that I stop putting updates off.

**Why P2**: It removes the reason the resident app stays old (AD-067's revisit trigger). It needs P1 first.

**Acceptance Criteria**:

1. **HCS-21** WHILE an update is downloaded the tray menu SHALL show "Restart to update" between "Open Playground" and "Quit"; WHILE none is downloaded it SHALL NOT show it
2. **HCS-22** WHEN the user uses "Restart to update" THEN the app SHALL install the update and start again without asking, and every session running before SHALL be running after, recovered as HCS-03 to HCS-05 describe
3. **HCS-23** WHEN the app starts and the running herdr-core core is an older version than the one the app ships THEN the system SHALL switch the core to the shipped build with every terminal still running
4. **HCS-24** IF that switch fails THEN the system SHALL keep the running core and its sessions, log the failure with hc's message, and try the switch again at the next start
5. **HCS-25** WHEN the user confirms Quit with an update downloaded THEN the update SHALL install on exit, as it does today

**Independent Test**: with a newer build published to the local feed and two sessions running, use "Restart to update": the new version opens with both sessions running and `hc --version` reports the shipped build.

---

### P2: The PTY host takes over when herdr-core cannot start

**User Story**: As someone whose machine blocks herdr-core, I want sessions to still start, and to know what I lose, so that the app keeps working.

**Why P2**: N4. Without it, an antivirus that blocks `hc.exe` makes the app unusable.

**Acceptance Criteria**:

1. **HCS-26** IF herdr-core cannot start (binary missing, blocked, pipe refused, or no answer to `hello` within 10 s) THEN the system SHALL start sessions in the PTY host, as before this feature
2. **HCS-27** WHILE sessions start in the PTY host because herdr-core could not start the app SHALL show, until it restarts with herdr-core, the notice "herdr-core is unavailable: sessions will stop if Playground closes, crashes or restarts to update." with the reason on the line below it
3. **HCS-28** WHILE in that fallback, WHEN the user uses "Restart to update" with sessions running THEN the app SHALL first ask with the dialog HCS-16 describes
4. **HCS-29** WHEN the app falls back to the PTY host THEN the system SHALL write one log line with the reason and hc's message

**Independent Test**: rename the copied `hc.exe` and start the app: a session starts, the notice shows with "binary missing", and the log has the line.

---

### P3: A herdr-core restart while the app runs

**User Story**: As someone using the app, I want a herdr-core core restart to go unnoticed, so that a hiccup in it does not stop my agents.

**Why P3**: Holders keep the terminals running through a core restart, so the only work is the app reconnecting.

**Acceptance Criteria**:

1. **HCS-30** IF the herdr-core core stops while the app runs THEN the system SHALL start it again and reattach every session within 10 s, each terminal streaming again with no output lost
2. **HCS-31** IF herdr-core reports that a session's terminal was lost THEN that session SHALL end as stopped, and its terminal SHALL show "[herdr-core lost this terminal]"

**Independent Test**: with a session printing a counter, run `hc server restart` for the app's hc session: the counter continues in the pane with no gap.

## Linux (scope change, 2026-12-23)

The owner asked for this feature to run on Linux first ("mas preciso que vc rode isso até funcionar no linux") and confirmed the change of scope the same day: asked "Linux no escopo: [...] Eu incluiria o suporte a Linux e faria rodar nele primeiro", answered "Sim, pode começar". The answers Q1-Q15 above stand as recorded. Every criterion holds on both platforms; where one names something only Windows has, this table gives the Linux equivalent.

| Criterion | On Windows | On Linux |
| --- | --- | --- |
| HCS-01, External behavior row 1 | `pwsh -NoExit -Command <line>` or `cmd /K <line>` | HCS-33: the line runs in the user's own shell, which stays open at a prompt afterwards |
| HCS-02 | the process killed from Task Manager | the process killed by any signal: `SIGKILL`, and also `SIGTERM`, `SIGINT` and `SIGHUP`, which nobody chose in the app (HCS-34) |
| HCS-07 | `%LOCALAPPDATA%\Playground\hc\<version>\hc.exe` | `${XDG_DATA_HOME:-~/.local/share}/playground/hc/<version>/hc` (`playground` is the name Electron gives the packaged app's profile on Linux) |
| HCS-08 | dev run in `%APPDATA%\Playground-dev` | dev run in `${XDG_CONFIG_HOME:-~/.config}/Playground-dev` |
| HCS-08 | named pipe carrying the account and the session | Unix socket in a directory only the user can enter |
| HCS-17, HCS-19 | the terminal's job object ends every process it started | hc ends the terminal's own processes; the app then ends the ones that left it (`setsid`, `nohup`), found by the hc variables they inherited |
| HCS-20 | the window's `session-end` event | the system shutting down (`powerMonitor` `shutdown`), or a signal that arrives while the login session is closing |
| HCS-21 to HCS-25 | the NSIS installer | the AppImage |

**Criteria**

1. **HCS-33** WHEN a session starts on Linux THEN its command SHALL run in the user's login shell (`$SHELL` when it is bash, zsh, ksh, dash or sh, else bash) with that shell's interactive start-up files, and WHEN the command ends, by itself or by Ctrl+C, THEN the terminal SHALL stay at a prompt of that shell
   - a launch prompt with line breaks, quotes, `$` and a leading `-` reaches the agent as one byte-exact argument
2. **HCS-34** WHEN the app gets `SIGTERM`, `SIGINT` or `SIGHUP` and the login session is not closing THEN the app SHALL exit leaving every herdr-core session running, with its hours closed at that moment
3. **HCS-35** WHILE on Linux the tree, the worktree actions and the sessions SHALL use paths as Linux spells them, and a session SHALL start in a worktree the tree lists

**Not settled by this change:** publishing a Linux build (release workflow, update feed) belongs to #199 and to the owner of the upstream repository.

---

## Sources

- Issue #197, "Spike: can Herdr own the agent terminals, with Playground as the UI?" (obogoni/playground): the question, the reasons, and AD-067's revisit triggers
- #197 comments 8008314828 (herdr-core), 8010226968 (PowerShell on native Windows) and 8012299225 (Claude Code on native Windows), 2026-12-23: the evidence in External behavior
- Issue #159 and its comment 8013857776: hooks keep the URL they started with. Options: a fixed port per profile, persisted tokens, transcript catch-up
- Otávio (obogoni) approved going ahead with #197 on WhatsApp, as the owner relayed on 2026-12-23 ("o otávio aprovou seguirmos na 197", "ele aprovou no chat do whatsapp"). That approves the direction, not this spec
- `.specs/STATE.md` AD-053 (PTY host), AD-019 (activity from hooks), AD-066 (followed worktree), AD-067 (no session daemon), which this feature supersedes
