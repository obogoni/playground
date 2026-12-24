# Herdr Sessions Design

**Spec**: `.specs/features/herdr-sessions/spec.md`
**Status**: Implemented, run on Linux and Windows (see `validation.md`)

---

## Overview

Main keeps `SessionManager`, the ring buffers, the hook server and the hours. What changes is who owns the terminals: `SessionHost` stands where `PtyHostClient` stood and serves the same `PtyPort`, from herdr-core (hc) when it is available and from the PTY host (AD-053) when it is not.

```mermaid
graph LR
  SM[SessionManager] -- PtyPort --> SH[SessionHost]
  SH -- normally --> HP[HcPort]
  SH -- fallback, HCS-26 --> PC[PtyHostClient] --> PH[pty-host.ts<br/>utilityProcess]
  HP -- frames over stdio --> CN["hc connect --session S<br/>(child of the app)"]
  CN -- socket / named pipe --> CORE["hc serve<br/>(core, outlives the app)"]
  CORE --> HOLD["hc hold<br/>(holder, owns the PTYs)"] --> AG[shell → agent]
  IN[hc-install] -. copies the bundled build .-> CORE
```

The app never links to hc or derives its endpoint: it runs `hc server start`, then talks through `hc connect`, hc's own stdio bridge. The same code therefore works over a Unix socket and a Windows named pipe, and the bridge dies with the app without touching the core.

## What was measured first (hc 0.1.23, Linux, 2026-12-23)

| Question | Result |
| --- | --- |
| Cold start (`connect` to `hello`) | 37 ms |
| First paint of `terminal.attach` with `history` | soft reset, history lines, then the screen; no line twice |
| Exit code | CLOSE frame `{"reason":"exited","exit_code":7}` |
| `terminal.kill` on a program that ignores HUP and TERM | 1.2 s (hc escalates HUP, TERM, KILL) |
| `server.stop` | 0.25 s, core and holder gone |
| A `setsid` child after `terminal.kill` and `server.stop` | still running, so the app needs its own sweep (D6) |
| Labels | free-form text, JSON with quotes and accents comes back byte-exact |
| Where hc keeps `env` | `terminals.json`, mode 0600, while the terminal exists (D8) |

## Decisions

**D1. One hc session per profile (HCS-08).** The profile is the userData folder (`src/main/profile.ts`). Its path gives the hc session name, `playground-<8 hex of sha256(path)>`; the hook port and settings stay inside it. A dev run (`!app.isPackaged`) moves to `<appData>/Playground-dev` before the single-instance lock is taken; an explicit `--user-data-dir` still wins. A dev run therefore starts with an empty profile the first time.

**D2. The terminal carries its own record.** Everything recovery needs and `config.json` may not have is one hc label, `playground`, holding JSON: session `id`, `agent`, `title`, `cwd`, `command`, `task`, `followedPath`, hook `token`, `hookPort`, Claude `session_id` and `transcript_path`. It is written at `terminal.run` and rewritten when one of them changes. A terminal no config session names (HCS-18) is rebuilt from it.

**D3. Always attached, repainted once.** Each live terminal has one attach stream feeding the session's ring buffer, as the PTY host's data events did. The first paint of a recovered terminal is made at the size hc has on record; the pane then opens at its own size. So the first resize of a recovered or reattached terminal re-attaches with full history and replaces the ring buffer, and the pane gets a terminal reset before it. `onData(data, reset)` carries that flag.

**D4. Finished terminals are removed by the app, not by hc's `rm`.** With `rm`, a program that ends while the core restarts leaves no exit code behind. The app reads the record, reports the exit and then calls `terminal.rm`; at start it removes the ones that ended while it was closed (HCS-06).

**D5. Three ways to end the app.**

| How | Terminals | Hours |
| --- | --- | --- |
| `stop`: confirmed Quit, OS logoff or shutdown | killed, core stopped, leftovers swept | closed now |
| `leave`: Restart to update, a signal nobody chose (HCS-34) | left running, bridge closed | closed now |
| crash or `SIGKILL` | left running | closed at the last heartbeat on the next start (TIME-05) |

`before-quit` that nobody authorised (the default menu's Quit) goes through the same dialog as the tray's Quit.

**D6. Sweep on Linux.** hc puts `HC_SESSION` and `HC_TERMINAL_ID` in every program's environment and children inherit them. After a stop, processes of the same user carrying that session (and terminal, for one session's Stop) get `SIGTERM`, then `SIGKILL` after 500 ms. This is what "every process it started" (HCS-19) and N1 ask for, and what the job object does on Windows. Consequence: a program the agent opened, such as a browser it started, closes with the session.

**D7. hc runs outside systemd's user services on Linux.** By default hc starts as a systemd user service and turns on lingering for the account, so its terminals outlive a logout. That breaks HCS-20 and changes a system setting nobody asked to change. With a runtime directory of its own (`$XDG_RUNTIME_DIR/playground`) hc starts as a plain detached process, and a logout that ends the user's processes ends it too. Agents still get the user's own `XDG_RUNTIME_DIR`.

**D8. Agents get the app's environment**, as they did from the PTY host (PTYH-09): `terminal.run` receives `buildPtyEnv` whole, with `TERM_PROGRAM` blank because Claude Code changes its key handling when it sees a terminal it knows. hc keeps that environment in its private state while the terminal exists, readable by the account only, like `/proc/<pid>/environ`.

**D9. Switching to the shipped build (HCS-23).** The binary that started the running core sits in `hc/<its version>/`. Running it as `hc update --from <shipped binary>` replaces that file and restarts the core from it, with the holders keeping the terminals. Replacing the file matters: a holder that loses its core starts a new one from the path it knows, which must not be the old build over newer state. If the old file is gone, the shipped binary's `server restart` does the switch. A core newer than the shipped build is left alone.

**D10. A fixed hook port per profile (HCS-08, HCS-32).** `agent-hooks/port.json` keeps the port of the last run. At start the server binds it, retrying for up to 10 s, then takes a new one. A recovered session whose `hookPort` is not the port in use gets its status from its transcript every 5 s.

**D11. Nothing starts before the host is known.** `sessions:list` and every session action wait for `SessionHost.ready` (hc up, or the fallback chosen, 10 s at most) and for recovery, so the rail never shows a running session as stopped and Respawn can never start a second agent beside a live one. New sessions also wait for the hook port.

**D12. Linux launch line (HCS-33).** `/bin/sh -c 'trap : INT; "$0" -i -c "$1\n:"; exec "$0" -i' <shell> <line>`: the user's shell runs the line with its interactive files, and the outer `sh` puts a fresh prompt in its place when it ends. The line travels as an argument, so nothing quotes it twice. The last `:` keeps bash from replacing itself with the agent, which breaks Ctrl+C; the trap keeps `sh` alive when Ctrl+C reaches it too, as under fish. Checked in a terminal with bash, zsh, dash and fish.

**D13. Restart to update closes down first (HCS-22).** electron-updater starts the new AppImage before the old process is gone, and the new one needs the instance lock and the hook port. So the app lets go of herdr-core, closes the hours and the hook server, releases the lock, and only then calls `quitAndInstall`. If nothing was installed 10 s later it starts itself again.

**D14. Old builds go when nothing can run from them.** `hc/<old version>/` is removed only after a Quit has stopped the core and its holders. When herdr-core is unavailable, a Quit still sweeps what an earlier run left in it (N1).

**D15. A terminal keeps its size when the app goes (HCS-04).** hc resizes a terminal nobody shows, to 200x120 by default, and Claude Code, outside its full-screen mode, writes its screen again at every new size: each end of the app and each reopening left one more copy in the history. The size is a setting (`headless`) that hc reads at that moment, so the app keeps it equal to the pane's in a settings file of the profile, `<local data>/hc-config/herdr-core/config.toml`, which hc finds through `XDG_CONFIG_HOME`. A user's own hc settings therefore do not reach these sessions. Programs get `XDG_CONFIG_HOME` as the app has it, or blank, which means unset. New terminals start at that size too.

**D16. The page waits for the terminal's web font.** xterm measures its cell once, when it opens, and a recovered session opens with the app. Without Cascadia Mono and Consolas the font is a web font, and measured before it arrives the rows came out shorter, so the last ones ended below the pane. The wait has a limit of 3 s.

**D17. A hook that comes before its session is kept (HCS-10).** hc starts the agent before the app has attached to its terminal, so on a slow machine the first hooks arrive while `spawn` is still under way. They used to be dropped, and with them the transcript's path: if the app died before the next hook, the session came back with no state. `SessionManager` now holds them and applies them once the session is there and saved.

## Failure handling

| Failure | Result |
| --- | --- |
| No bundled hc, copy fails, `server start` fails, no `hello` in 10 s | PTY host, notice with the reason, one log line (HCS-26, 27, 29) |
| Bridge or core lost while running | start and reattach, retrying for 10 s; keys typed meanwhile are kept and sent (HCS-30) |
| hc reports the terminal lost, or it is gone after a restart | session stops, "[herdr-core lost this terminal]" (HCS-31) |
| hc cannot be brought back | every session is lost as above; new ones use the PTY host, with the notice |
| Switch to the shipped build fails | the running core stays, logged, tried again next start (HCS-24) |

## Shipping hc

`resources/hc/<platform>-<arch>/` holds the build (`herdr-core[.exe]`, plus `conpty/` on Windows) and `hc.json` with its version. It is not committed. `npm run hc:fetch` downloads the version pinned in `scripts/hc-version.json` from the official release service and checks its SHA-256 against the release manifest; `-- --from <file>` takes a build made from source instead. electron-builder copies it as an extra resource. In the data folder the Windows build keeps `herdr-core.exe` with `hc.exe` as a hard link to it, as hc's installer does: `hc update` replaces the first, and the second only while they are one file.
