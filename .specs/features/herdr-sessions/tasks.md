# Herdr Sessions Tasks

**Spec / design**: `spec.md`, `design.md` in this folder
**Status**: Done on Linux. Windows has not been run (`validation.md`)

| Task | Where | Criteria | Status |
| --- | --- | --- | --- |
| T1 Linux paths and program lookup | `worktree-manager.ts`, `path-lookup.ts` | HCS-35 | Done |
| T2 Launch line in the user's own shell | `spawn-plan.ts` | HCS-33 | Done |
| T3 hc protocol: frames, connection, versions | `hc/hc-frames.ts`, `hc-connection.ts`, `hc-version.ts` | HCS-01 | Done |
| T4 `HcPort`: spawn, recover, reconnect, switch, stop | `hc/hc-port.ts` | HCS-01 to 06, 17, 19, 23, 24, 30, 31 | Done |
| T5 hc on disk and its processes: copy, start, sweep | `hc/hc-install.ts`, `hc-process.ts`, `process-sweep.ts` | HCS-07, 08, 17, 19 | Done |
| T6 `SessionHost`: herdr-core or the PTY host | `session-host.ts` | HCS-26, 29 | Done |
| T7 Profile, hook port | `profile.ts`, `hook-port.ts` | HCS-08, 32 | Done |
| T8 Recovery, status from the transcript, terminal record | `session-manager.ts`, `transcript-status.ts`, `terminal-record.ts` | HCS-03, 09 to 15, 18, 32 | Done |
| T9 How the app ends: Quit, Restart to update, signals | `residency-controller.ts`, `update-service.ts`, `login-session.ts` | HCS-13, 16, 17, 20 to 22, 25, 28, 34 | Done |
| T10 Wiring, fallback notice, lost-terminal line | `index.ts`, `HostNotice.tsx`, `TerminalPane.tsx` | HCS-27, 31 | Done |
| T11 Shipping hc: fetch script, extra resource, AppImage | `scripts/hc-fetch.mjs`, `electron-builder.yml`, workflows | HCS-07, 23 | Done; the download itself not run (`validation.md`) |
| T12 Smoke on the real app | `scripts/smoke-herdr-sessions.mjs`, `scripts/fake-claude.mjs` | all | Done on Linux |
| T13 Run on Windows | - | all, Windows column | **Open** |
| T14 Run with a real Claude Code sign-in | owner | HCS-09 to 11, 15 | **Open** |
