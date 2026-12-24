# Herdr Sessions Validation

**Date**: 2026-12-24
**Where**: Linux x64 cloud machine (Ubuntu 24.04), app under a virtual display, herdr-core 0.1.23 and 0.1.22 built from source. The author ran this; no independent verifier.
**Result**: PASS on Linux for everything that could run there. Windows: not run.

## Gates

| Gate | Result | `main` (d069a21) on the same machine |
| --- | --- | --- |
| `npm run typecheck` | passes | passes |
| `npm run lint` | 0 errors, 17 warnings | 0 errors, the same 17 warnings |
| `npm test` | 3302 tests, 22 fail | 3155 tests, 51 fail |

All 22 failures are among the 51 that already fail on `main` on Linux; 29 of them now pass, because of HCS-35. The 22 use Windows commands, paths or limits (`cmd`, `pwsh`, `C:\`, junctions, `core.longpaths`).

## Smoke

`scripts/smoke-herdr-sessions.mjs` drives the built app, clicks the rail, and compares the terminal with what the agent wrote to its own file. The agent, `scripts/fake-claude.mjs`, takes the same launch as Claude Code (`--settings`, hooks over HTTP with the token, a transcript), so no Claude account was used.

| Scenario | Checks |
| --- | --- |
| `crash`: `SIGKILL` with 4 sessions, 10 s closed, open again; config.json loses a session | 23/23, also with the run past the first 60 s |
| `signal`: `SIGTERM` | 7/7 |
| `quit` | 4/4 |
| `profiles`: two profiles at once | 5/5 |
| `fallback`: no herdr-core | 7/7 |
| `port`: hook port taken | 6/6 |
| `core`: core killed under the app | 6/6 |
| `lost`: holder killed | 6/6 |
| `switch`: 0.1.22 to 0.1.23 with a live agent | 6/6 |
| `update`: "Restart to update" between two AppImages from a local feed | 9/9 |
| `updatequit`: Quit with an update downloaded | 9/9 |

By hand on the same display: Ctrl+Q opens the native dialog, Enter keeps the app and its sessions, `Quit` leaves no process.

## Criteria

| Criterion | Linux | Evidence |
| --- | --- | --- |
| HCS-01 to HCS-06 | Pass | `crash`; the terminal held all 300+ numbered lines once and in order, including those printed while the app was closed |
| HCS-07 | Pass | `hc-install.test.ts`; the AppImage runs its copy from local data |
| HCS-08 | Pass | `profiles`; a dev run used `Playground-dev` |
| HCS-09 to HCS-12 | Pass, simulated agent | `crash`, `update`, `session-manager.recover.test.ts` |
| HCS-13, HCS-14 | Pass | `crash` (last save 13 s before the kill), `signal` (closed within 0.1 s) |
| HCS-15 | Pass, simulated agent | `crash` |
| HCS-16, HCS-17 | Pass | every scenario ends in a confirmed Quit and finds no process left |
| HCS-18, HCS-19 | Pass | `crash`, with a `setsid` child |
| HCS-20 | **Not run** | The machine has no login manager. Unit tests cover the decision only. See Limits |
| HCS-21, HCS-22, HCS-25 | Pass | `update`, `updatequit` |
| HCS-23 | Pass | `switch` |
| HCS-24 | Unit tests only | `hc-port.test.ts` |
| HCS-26, HCS-27, HCS-29 | Pass | `fallback` |
| HCS-28 | Unit tests only | `residency-controller.test.ts` |
| HCS-30, HCS-31 | Pass | `core` (back in 0.1 s), `lost` |
| HCS-32 | Pass | `port` |
| HCS-33 | Pass | `crash`; real bash, zsh, dash and fish in `spawn-plan.test.ts` and in a terminal |
| HCS-34 | Pass for `SIGTERM` | `signal`; `SIGINT` and `SIGHUP` take the same path |
| HCS-35 | Pass | `crash` starts a session in a linked worktree; `worktree-manager.test.ts` |

## Not checked

- **Windows**: nothing was run there. `hc update --from`, which HCS-23 relies on, is documented for Windows but untested; if it fails, HCS-24 applies and the sessions stay in the old core.
- **A real Claude Code**: the transcript format is not documented and could change (spec, External behavior). An unknown format shows the session as running with no state (HCS-11).
- **`npm run hc:fetch` from releases.herdr.dev**: the cloud machine cannot reach that host. The script was run against a local release with the same layout, and with a wrong checksum.
- Issue #199 could not be read from the cloud machine.

## Limits

- On a Linux desktop, a logout that cuts the display connection ends the app like a crash. If the system lets the user's processes live after logout (systemd's default), the sessions go on and are back in the rail at the next login.
- Stop and Quit also end programs an agent opened, such as a browser (design D6).
- A dev run starts with a profile of its own, so it does not show the workspaces of earlier dev runs until they are added again.
- On Linux the launchers (Explorer, Windows Terminal, Visual Studio), opening links to files and pasting copied files are still Windows-only.
