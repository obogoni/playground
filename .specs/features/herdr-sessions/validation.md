# Herdr Sessions Validation

**Date**: 2026-12-24
**Where**: Linux x64 cloud machine (Ubuntu 24.04, virtual display), herdr-core 0.1.23 and 0.1.22 built from source; GitHub's `windows-latest`, herdr-core 0.1.23 and 0.1.22 as `npm run hc:fetch` downloads them. The author ran this; no independent verifier.
**Result**: PASS on Linux and Windows, with a simulated agent. A real Claude Code ran on both too, and found three defects, fixed since.

## Gates

| Gate | Windows (the repository's CI) | Linux | `main` (d069a21) on Linux |
| --- | --- | --- | --- |
| `npm run typecheck` | passes | passes | passes |
| `npm run lint` | 0 errors | 0 errors, 17 warnings | 0 errors, the same 17 warnings |
| `npm test` | passes | 3318 tests, 22 fail; now 3412 pass and those 22 are skipped | 3155 tests, 51 fail |

All 22 failures on Linux are among the 51 that already fail on `main` there; 29 of them now pass, because of HCS-35. The 22 use Windows commands, paths or limits (`cmd`, `pwsh`, `C:\`, junctions, `core.longpaths`).

## Smoke

`scripts/smoke-herdr-sessions.mjs` drives the built app, clicks the rail, and compares the terminal with what the agent wrote to its own file. The agent, `scripts/fake-claude.mjs`, takes the same launch as Claude Code (`--settings`, hooks over HTTP with the token, a transcript), so no Claude account was used.

| Scenario | Linux | Windows |
| --- | --- | --- |
| `crash`: the app killed with 4 sessions, 10 s closed, open again; config.json loses a session | 23/23, also with the run past the first 60 s | 23/23 |
| `early`: hooks sent before the app has the terminal, then a crash (design D17) | 5/5 | 5/5 |
| `reopen`: the sizes the agent is told, and a web font that takes 1.5 s | 7/7 | 7/7 |
| `signal`: `SIGTERM` | 7/7 | does not apply |
| `logoff`: the messages Windows sends a window at logoff | does not apply | 6/6 |
| `quit` | 4/4 | 4/4 |
| `profiles`: two profiles at once | 5/5 | 5/5 |
| `fallback`: no herdr-core | 7/7 | 7/7 |
| `port`: hook port taken | 6/6 | 6/6 |
| `core`: core killed under the app | 6/6 | 6/6 |
| `lost`: holder killed | 6/6 | 6/6 |
| `switch`: 0.1.22 to 0.1.23 with a live agent | 6/6 | 6/6 |
| `refused`: a switch that `hc update` refuses | 7/7 | 7/7 |
| `update`: "Restart to update" with a live agent, two real packages from a local feed | 9/9, AppImage | 9/9, installer, herdr-core switched too |
| `updatequit`: Quit with an update downloaded | 9/9, AppImage | 9/9, installer |

By hand on Linux: Ctrl+Q opens the native dialog, Enter keeps the app and its sessions, `Quit` leaves no process.

What Windows showed: `hc update --from` replaces `herdr-core.exe`, and `hc.exe` only while it is a hard link to it. The app had renamed the file, so the switch changed nothing (HCS-23). It now lays the folder out as hc's installer does.

## Criteria

| Criterion | Linux and Windows | Evidence |
| --- | --- | --- |
| HCS-01 to HCS-06 | Pass | `crash`; the terminal held all 300+ numbered lines once and in order, including those printed while the app was closed |
| HCS-07 | Pass | `hc-install.test.ts`; the installed app and the AppImage run their copy from local data |
| HCS-08 | Pass | `profiles`; a dev run used `Playground-dev` |
| HCS-09 to HCS-12 | Pass, simulated agent | `crash`, `update`, `session-manager.recover.test.ts` |
| HCS-13, HCS-14 | Pass | `crash` (last save 13 s before the kill), `signal` (closed within 0.1 s) |
| HCS-15 | Pass, simulated agent | `crash` |
| HCS-16, HCS-17 | Pass | every scenario ends in a confirmed Quit and finds no process left |
| HCS-18, HCS-19 | Pass | `crash`, with a `setsid` child |
| HCS-20 | Pass on Windows, **not run** on Linux | `logoff` sends the window what Windows sends, no account was logged off. The Linux machine has no login manager: unit tests cover the decision only. See Limits |
| HCS-21, HCS-22, HCS-25 | Pass | `update`, `updatequit` |
| HCS-23 | Pass | `switch` |
| HCS-24 | Pass | `refused`: the core that ran stays, alone, its session answers and a new one starts in it |
| HCS-26, HCS-27, HCS-29 | Pass | `fallback` |
| HCS-28 | Unit tests only | `residency-controller.test.ts` |
| HCS-30, HCS-31 | Pass | `core` (back in 0.1 s), `lost` |
| HCS-32 | Pass | `port` |
| HCS-33 | Pass, Linux only | `crash`; real bash, zsh, dash and fish in `spawn-plan.test.ts` and in a terminal |
| HCS-34 | Pass for `SIGTERM`, Linux only | `signal`; `SIGINT` and `SIGHUP` take the same path |
| HCS-35 | Pass, Linux only | `crash` starts a session in a linked worktree; `worktree-manager.test.ts` |

## Not checked

- The transcript format is not documented and could change (spec, External behavior). An unknown format shows the session as running with no state (HCS-11).
- An antivirus or SmartScreen that blocks the unsigned `herdr-core.exe`: the test machine has neither in the way. HCS-26 is what the app does then.
- A logoff of a real Windows account, and an install for all users.
- Issue #199 could not be read from the cloud machine.
- The AppImage on an Ubuntu that restricts unprivileged user namespaces. Its launcher tries `unshare -Ur true` and, when that is refused, as Ubuntu 24.04 does, adds `--no-sandbox`: the app should open, without Chromium's sandbox. Read in the launcher and tried with a stand-in for `unshare`, not on such a machine. Where `unshare` is allowed and the app is not, it would stop with the message below.

## On the owner's Ubuntu (2026-12-24)

From a new clone, `npm install`, the node-pty build and `npm run hc:fetch` (0.1.23, linux-x64) worked. `npm run dev` stopped with "The SUID sandbox helper binary was found, but is not configured correctly", Ubuntu's restriction on unprivileged user namespaces. Two ways past it: `npm run dev -- --noSandbox`, or `chrome-sandbox` owned by root with mode 4755, which each reinstall of Electron undoes.

## With a real Claude Code (2026-12-24)

On the owner's Ubuntu, Claude Code 2.1.358 signed in, app killed three times: the same process went on, its state came back right, before and after an Esc, and the tray's Quit ended everything in about 1 s. Two defects showed on reopening, neither seen by the simulated agent, which writes nothing again when its size changes:

- The history repeated: 60 lines became 156 (design D15).
- The last rows, with Claude's prompt, were below the pane: 44 rows where 38 fit (design D16).

Both were reproduced on the cloud machine, the first with Claude Code itself against a stand-in for its server, in its default (not full-screen) mode: 60 lines became 94 and then 128 over two kills, and stay 60 with the fix. `reopen` fails without either fix.

A third one came later: after an Esc the session stayed "working" (3 minutes watched, app open), because Claude Code sends no `idle_prompt` after an interrupt. The app now reads the interruption in the transcript (ACTV-28).

After the three fixes, driven with real keys on a hidden GNOME Wayland desktop of the same machine and in a Windows 11 VM (Claude Code 2.1.357), with the built app:

| Check | Linux | Windows 11 |
| --- | --- | --- |
| Killed and opened again: 60 numbered lines stay 60, every row fits the pane | 5 of 5 | 2 of 2 |
| Header leaves "working" after Esc, after Ctrl+C | 0.2 s, 0.2 s | 0.7 s, 0.3 s |
| Quit leaves nothing running | yes, 2.2 s | yes, 1.5 s |
| File panel: an edit, a renamed folder, a deleted file show in | 0.7 s, 0.5 s, 0.4 s | 0.5 s, 0.6 s, 0.7 s |

The Linux file panel row ran before the fixes, which do not touch the panel. In the VM, `npm test` had one failure in 3434, a test that wrote twice in one tick of the file clock (fixed), and the other scenarios of the smoke passed again, `switch` included.

## Limits

- Claude Code itself repeats part of its history when its size does change, with the app open as well. It still happens on reopening in a window of another size.
- A core that a build without D15 started keeps hc's default size until a Quit ends it.
- If the app dies before the agent has sent any hook, the session comes back with no state until its next one: nothing has said yet where its transcript is.

- On a Linux desktop, a logout that cuts the display connection ends the app like a crash. If the system lets the user's processes live after logout (systemd's default), the sessions go on and are back in the rail at the next login.
- Stop and Quit also end programs an agent opened, such as a browser (design D6).
- A dev run starts with a profile of its own, so it does not show the workspaces of earlier dev runs until they are added again.
- On Linux the launchers (Explorer, Windows Terminal, Visual Studio), opening links to files and pasting copied files are still Windows-only.
- A session taken back on another hook port reads its status from the transcript (HCS-32), where an approval waiting for the user looks the same as a tool that runs: it shows as working, not blocked.
- The transcript entries for commands Claude Code runs by itself were matched to the words Claude Code 2.1 carries, not to a transcript of a real session.
- On Windows, with PowerShell 7 from the **Microsoft Store**, a process the agent detached goes on after Stop and Quit (HCS-19, HCS-17): it is not ended with hc's job. The agent itself ends. With the same PowerShell 7.7.1 from its zip, `crash` passes 23/23.
