# Session set_context

**Approved**: 2026-12-31 - user, by voice in another conversation: "Eu aprovo o merge e aprovo a spec." Read as this spec, the only one waiting for him here; it covers the spec, not the build nor anything sent to Otávio
**Issue**: [#196](https://github.com/obogoni/playground/issues/196) - Otávio accepted Mauro's proposal of 2026-12-27 in his comment of 2026-12-30 ("please go ahead"). His answers are quoted where they apply.
**Code read at**: `14f0765` (`main`, with #200, #205, #206 and #207)
**Goes to**: `.specs/features/session-set-context/plan.md`

## Problem

A session's panel still needs manual steps. The user pastes a work item id into the agent, and then opens the picker to say the same thing to Playground. The worktree only follows from the first edit there (AD-066), and a pull request only shows after a window focus or a refresh. An agent can already link its task with `POST /task`, but nothing tells it that the call exists.

When this ships, every Claude session the app starts has one tool, `set_context`, and a standing instruction to use it. The agent reports the task, the worktree and the pull request when it learns them, and the panel follows with no click.

## Must never

| Must never | Mechanism | Criterion |
| --- | --- | --- |
| One session change another | the token in the request names the session; no field of the tool does | 9, 10 |
| A call apply half of itself | every field is checked before the first one is applied | 14 |
| A repeated report undo a task picked by hand | the instruction says when to send `taskId`; the server cannot tell a repeat from a change | 7 |
| A stray edit move a session back to its launch folder | only a report can; the edit rule does not change | 21 |
| A lifecycle hook get a body in its answer (AD-019) | `/mcp` has its own handler; `/hooks` keeps its empty `204` | 11 |
| A new dependency | the protocol is hand-written, in its own module | 1 |

## External behavior

"Probe" is the real Claude Code 2.1.358 on Linux, in the cloud, on 2026-12-31, against a stand-in MCP server and a stand-in model API. No model was called, so it proves the connection and not what a model decides. "Proposal" is what Mauro reported in the issue on 2026-12-27, also with 2.1.358 on Linux.

| Behavior relied on | Verified by | Evidence |
| --- | --- | --- |
| Claude Code first sends `server/discover` with `MCP-Protocol-Version: 2026-07-28`. After a `400` with no body it sends `initialize` with `2025-11-25`, and works | probe, spec | the order seen: `server/discover`, `initialize`, `notifications/initialized`, `GET` (answered `405`), `tools/list`, `tools/call`. [Transport, Backward Compatibility](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http#backward-compatibility): an empty body means "fall back to `initialize`" |
| The 2026-07-28 revision has no `initialize` and no `ping` | spec | [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog), major changes 2 and 5 |
| `${PLAYGROUND_ACTIVITY_TOKEN}` expands in the headers of a `--mcp-config` file | probe, proposal | every request carried the token |
| The user's own `--mcp-config` keeps working beside ours | probe, proposal | both servers connected |
| Our `playground` entry wins over a user-level server with the same name | probe | the user's one received no request |
| With `alwaysLoad: true` the tool is there from the start; without it, 2 of 6 runs sent an empty call first | proposal | - |
| `permissions.allow` with `mcp__playground__set_context` removes the prompt | probe, proposal | - |
| The `instructions` of `initialize` reach the model, as reliably as `--append-system-prompt-file` | proposal | 12 of 12 prompts with an id gave the right `taskId`; 4 of 4 with other numbers gave no call. The wording in criterion 7 is newer; the next row measures it |
| The wording of criterion 7 makes the model report what it should, and nothing else | measurement of 2027-01-01: Claude Code 2.1.358, `claude-opus-5-6`, Linux, one run per prompt, the real `mcp-protocol.ts` and `session-context.ts` behind a stand-in HTTP server | 12 of 12 prompts with a work item id called `set_context` first, with the right `taskId` alone; 4 of 4 with other numbers and 4 of 4 with a GitHub issue or pull request sent no `taskId` (one of them was cut at 8 actions); 4 of 4 reported a worktree or a pull request after a task and did not repeat the `taskId` |
| Claude Code sends no `Origin` header | probe | full headers of a call recorded |
| A session whose server was closed for 63 s calls the tool when it is back, with no reconnect | probe | true when it made no call meanwhile, and when it made one that failed |
| **After 3 calls in a row fail, Claude Code closes the connection, retries 5 times in about 15 s, and gives up** | probe | closed for 68 s and open again, the tool was still gone 4 minutes later: `No such tool available [...] Its MCP server 'playground' has disconnected`. [Claude Code's docs](https://code.claude.com/docs/en/mcp#automatic-reconnection) say to reconnect from `/mcp`; the probe did not try it |
| The session tells the app its task, worktree and pull request on Windows | Windows 11, built app, 2026-12-31 | the smoke passes its 23 checks; a real Claude session in `pwsh` and one in `cmd` made the right call in 3 of 3 prompts each (criterion 32). Losing the tool after 3 failed calls was not tried there |

## Shape

One tool on the loopback server that already exists. The rules are pure functions, so vitest reaches them; the server, the session manager and the renderer hook stay thin.

1. `mcp-protocol.ts` (new, main) - JSON-RPC and MCP only: version, `initialize`, `ping`, `tools/list`, `tools/call`. It knows nothing of sessions
2. `session-context.ts` (new, main) - the tool's name, schema and instruction; checks the arguments and writes the answers
3. `activity-hook-server.ts` (exists) - a third path, `/mcp`, behind the same token check
4. `claude-hook-settings.ts` (exists) - gains the allow rule, and a builder for the MCP config file
5. `SessionManager` (exists) - `reportContext(id, args)` checks and applies a report, in the same per-session queue the edits use
6. `KnownWorktrees` (exists) - `resolveFresh(path, launchFolder)` lists the worktrees again before it answers; `resolveAnywhere(path)` does it for every registered workspace, when the first one knows nothing of the path. One broken repository no longer fails the listing of its whole workspace
7. `use-pr-lookup.ts` and `pr-lookup.ts` (exist) - a lookup asked by a report, and the number it waits for

```mermaid
sequenceDiagram
    participant C as Claude Code
    participant S as activity-hook-server
    participant P as mcp-protocol
    participant X as session-context
    participant M as SessionManager
    participant R as renderer (PR lookup)
    C->>S: POST /mcp, Bearer token
    S->>S: token names the session, or 401
    S->>P: body and version
    P->>X: tools/call set_context
    X->>X: check every field
    X->>M: reportContext(session, report)
    M->>M: list worktrees again, then apply task and worktree
    M-->>R: session:pr-reported
    M-->>C: what was updated
    R->>R: fresh lookup, picks the number
```

**Changes underneath**

| Front | What changes |
| --- | --- |
| behaviour | AD-066: a report may move a session back to its launch worktree. Edits still never do |
| behaviour | a pull request lookup can start from an agent's report, besides a selection, a focus or a click. It only reads |
| stored data | nothing new. Task and followed worktree are saved where they are today; the pull request number is not saved |
| launch | sessions that get `--settings` also get `--mcp-config <file>`, placed before it |
| dependencies | none |

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| 1. the tool | server `playground`, tool `set_context`, `{ taskId?: integer, worktree?: string, pr?: integer }`, no other field | one tool per field: three calls where one is enough |
| 2. the protocol served | the handshake revisions `2025-11-25` and `2025-06-18`. Any other `MCP-Protocol-Version` gets `400` with no body | serving 2026-07-28 as well: Otávio asked for the fallback to be kept and tested, and two protocols are more code for the same tool. Revisit if Claude Code drops the handshake |
| 3. the files | `<userData>/agent-hooks/claude-mcp.json`, written with `claude-settings.json` at each start | passing the JSON on the command line: it would have to survive three shells' quoting |

## Criteria

### S1: The protocol, in its own module (P1)

1. The system SHALL serve MCP from `src/main/mcp-protocol.ts`, with no new entry in `package.json`
2. WHEN a request carries `MCP-Protocol-Version: 2026-07-28`, or any version other than `2025-11-25` and `2025-06-18`, THEN the system SHALL answer `400` with no body, so that Claude Code falls back to `initialize`
   - `server/discover` with `2026-07-28`, then `initialize` with no version header → `400` with no body, then `200` with a result
   - a request with no version header → served
3. WHEN `initialize` asks for a served revision THEN the answer SHALL carry that revision; WHEN it asks for any other THEN it SHALL carry `2025-11-25`. The answer SHALL also carry the `tools` capability, the server name `playground` and the instruction of criterion 7, and no session id
4. The system SHALL answer `ping` with an empty result, `tools/list` with the one tool, and a notification with `202` and no body
5. WHEN the method is unknown THEN the answer SHALL be the JSON-RPC error `-32601`; WHEN `tools/call` names another tool, `-32602`; both with the request's `id`. WHEN the body is not one JSON-RPC request or notification (invalid JSON, a list, no `method`) THEN `400` with no body

### S2: Every Claude session gets the tool (P1)

6. WHEN the app starts a session that receives an activity token THEN the launch SHALL carry `--mcp-config <claude-mcp.json>` before `--settings`, and never `--strict-mcp-config`. The file SHALL hold the server `playground`, of type `http`, with the `/mcp` url, the header `Authorization: Bearer ${PLAYGROUND_ACTIVITY_TOKEN}` and `alwaysLoad: true`; the settings SHALL allow `mcp__playground__set_context` and nothing else
   - an agent with its own `--mcp-config mine.json` → both flags in the line
   - Codex, Copilot, ad-hoc, or an agent with its own `--settings` → launched as today, without the tool
   - the path has a space, in `pwsh`, `cmd`, a POSIX shell and fish → one argument
7. The instruction SHALL be exactly:

   ```text
   Playground is the app this session runs in. set_context tells it what this session is working on, so its panel shows the right task, worktree and pull request. Send only what changed:
   - taskId: when the user gives or changes the Azure DevOps work item, before any other work. Do not send it at any other time, not even together with the other fields: the user may have picked another task by hand, and repeating the old one undoes that. A GitHub issue, a pull request, a port or an error code is not a work item.
   - worktree: right after you create or switch to a git worktree. Send its absolute path as "git worktree list" prints it.
   - pr: right after you open a pull request. Send its number.
   If a call cannot reach Playground, the app is closed. Go on with the work and do not repeat the call; send what is still true with your next report.
   ```

8. Sessions that never call the tool, and `POST /task`, SHALL behave as today

### S3: Only the session itself, and all or nothing (P1)

9. WHEN the token is missing, unknown or revoked THEN the answer SHALL be `401` with no body, and nothing SHALL change
10. WHEN two sessions are running THEN a call SHALL change only the one whose token it carries
11. WHEN a request to `/mcp` is not a `POST` THEN `405`; WHEN it has an `Origin` header THEN `403`; WHEN its body is over 64 KiB THEN `413`; all with no body and no change. A body of exactly 64 KiB SHALL be read. `/hooks` and `/task` SHALL answer as today
12. WHEN a call sends no field THEN the tool SHALL answer, as an error the agent can read, `Send at least one of taskId, worktree, pr. Nothing was changed.`
13. WHEN a field is wrong THEN the tool SHALL answer, as an error the agent can read, `<field>: <reason>. Nothing was changed.`, with these reasons. Several wrong fields SHALL all be named, in the order `taskId`, `worktree`, `pr`, others, separated by one space, with one `Nothing was changed.` at the end

    | Field | When | Reason |
    | --- | --- | --- |
    | `taskId`, `pr` | not an integer from 1 to 2^53-1; `null` and `"12345"` included | `must be a positive whole number` |
    | `worktree` | not text, empty, or not absolute | `must be an absolute path` |
    | `worktree` | the path is not on disk | `<path> does not exist` |
    | `worktree` | in no known worktree, after listing them again | `<path> is not in a worktree Playground knows. Send the path as "git worktree list" prints it` |
    | `worktree` | the listing failed | `Playground could not list the worktrees` |
    | any other name | always | `is not a field of set_context` |

14. WHEN one field is wrong THEN no field of that call SHALL be applied
    - `{ taskId: 12345, worktree: "/nowhere" }` → the task stays as it was
15. WHEN the session stopped while its call was being checked THEN nothing SHALL change, and the answer SHALL be `Playground is not running this session. Nothing was changed.`
16. WHEN a call is applied THEN the answer SHALL name only what was sent: `Playground updated: task #12345, worktree <path>, looking up pull request 42.` It SHALL never say that the pull request was found
17. WHEN two calls of one session arrive close together, or a call and an edit, THEN they SHALL apply in arrival order

### S4: The task (P1)

18. WHEN a valid `taskId` arrives THEN the system SHALL link the session to it and pin it in the background, as `POST /task` does. The rail, the detail strip and Hours SHALL show it with no restart. The answer SHALL not wait for Azure DevOps
19. WHEN `taskId` is the task the session already has THEN the link, its title and the open Hours period SHALL stay as they are
    - linked by hand to #12345 "Fix login", then `{ taskId: 12345 }` → the title stays, no new period

### S5: The worktree (P1)

20. WHEN a valid `worktree` arrives THEN the system SHALL list the worktrees again before it answers, and move the session to the deepest one that contains the path, before any edit. Hours SHALL open a period there
    - `<repo>/.claude/worktrees/x`, created a moment ago → that worktree, and not `<repo>`
    - created outside the workspace folder, by a repository of the launch folder's workspace → found
    - the session was born in a worktree outside every workspace folder, so nothing says which workspace lists it → every registered workspace is listed before the path is refused
    - created while another listing was already running → found: that listing is not trusted, and a new one starts after it
21. WHEN the reported worktree is the launch folder's THEN the session SHALL go back to it, and Hours SHALL open a period there. An edit alone SHALL still never move a session back, and an edit in a third worktree SHALL still move it, as today
22. WHEN the reported worktree is the one the session is already in THEN nothing SHALL be written, and no period SHALL open

### S6: The pull request (P1)

23. WHEN a valid `pr` arrives THEN the system SHALL start a new lookup for the worktree the status bar shows for that session, with no window focus, even when a lookup is already running there; the older one's answer SHALL be dropped
24. WHEN that lookup finds one pull request with the number THEN it SHALL be the one picked. WHEN it finds none, or one on each provider, THEN the panel SHALL show what the search found, as today, and the number SHALL wait in memory for the next lookup of that worktree
25. WHEN the user picks a pull request by hand after the report THEN the hand pick SHALL win and the waiting number SHALL be dropped
26. WHEN `worktree` and `pr` come in one call THEN the lookup SHALL be for the new worktree
27. A lookup started by a report SHALL not ask a provider that answered "rate limited", as on a window focus

### S7: Sessions that outlive the app (P1)

Otávio's first check before the merge: "A session that kept running while the app was closed for more than a minute can still call `set_context` after the app reopens."

28. WHEN the app was closed for more than 60 s and opens again on the same port THEN a session that kept running SHALL call `set_context` and be updated, with no respawn, both when it made no call meanwhile and when it made one that failed
29. WHEN the first call after reopening brings a worktree, before the window has read the tree, THEN it SHALL be resolved
30. The README SHALL say what to do when the tool is gone: after 3 failed calls in a row with the app closed, `/mcp` and **Reconnect** in that session, or a respawn; and that a session whose port was taken by another program meanwhile needs a respawn (HCS-32)

### S8: Proof before the merge (P1)

31. `scripts/smoke-set-context.mjs` SHALL walk S2 to S7 in the built app, with `fake-claude.mjs` speaking the exchange of criterion 2 and no model: the first call, a worktree created after the tree was read, two sessions, and a real 61 s with the app closed
32. The whole flow SHALL be walked on Windows, Otávio's second check: the smoke, and one real Claude session in `pwsh` and one in `cmd` that gets a work item, creates a worktree and opens a pull request in a scratch repository
33. The wording of criterion 7 SHALL be measured with a real model before the merge, on Linux: 12 prompts with a work item id, at least 11 right on the first action; 4 with other numbers, and 4 with a GitHub issue number, no `taskId` in any; 4 that report a worktree or a pull request after a task, no `taskId` repeated in any. These sessions spend tokens, and only run with Mauro's go-ahead

## Out of scope

| Excluded | Why |
| --- | --- |
| Recognising an id in the prompt with `UserPromptSubmit` | Otávio agreed to leave it out |
| Codex, Copilot, ad-hoc sessions | they receive no token today |
| Trackers other than Azure DevOps | issue #196 |
| Clearing the task from the agent | the picker does it, as with `POST /task` |
| Telling the agent whether the work item or the pull request exists | both are read in the background, and the panel shows them |
| Reconnecting a session that lost the tool | Claude Code offers no way for the app to do it |
| Giving the tool to sessions started before this version | they get it at the next respawn |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| SDK | none; own module | Otávio: "No SDK [...] keep the protocol code in its own module and cover that fallback with a test" | y |
| Picker or agent | the last one wins | Otávio: "The last one wins, yes. But the agent should only send what changed" | y |
| Going back to the launch worktree | only by a report | Otávio: "Yes, amend AD-066 [...] Edits alone should still never move a session back" | y |
| Base | `main` | Otávio: "you can build on `main`" | y |
| Only the handshake revisions are served | door 2 | the fallback is what Otávio asked to test, and the probe shows it works | y |
| A path inside a known worktree that is not on disk is refused | criterion 13 | otherwise a typo in `<repo>/.claude/worktrees/x` moves the session to `<repo>` without a word | y |
| A number the lookup did not find waits in memory | criterion 24 | a provider may take a moment to list a new pull request; the next lookup then picks it | y |
| Subagents | a report from one moves the whole session | as their edits do today | y |

**Open questions:** none.

## Decisions to record

- **AD-078** (check for a collision before the commit): the tool, doors 1 to 3. Amends AD-066 (a report may move a session back) and AD-023 (a report may start a pull request lookup). AD-065 stands: no SDK

## Tickets

One pull request to Otávio, with `Closes #196`, from ten small parts in order, each on the commit of the one before. They split the six tickets approved with this spec, one change each:

| Part | Criteria | Was |
| --- | --- | --- |
| 1. protocol module | 1 to 5 | A |
| 2. arguments, answers, instruction | 7, 12, 13, 16 | B |
| 3. `/mcp` on the loopback server | 9 to 11 | C |
| 4. the task | 14, 15, 17 to 19 | C |
| 5. a fresh worktree listing | 13, 20, 29 | D |
| 6. the worktree | 13 to 15, 20 to 22, 29 | D |
| 7. the pull request rules | 23 to 25, 27 | E |
| 8. the report to the window, and its lookup | 23, 26 | E |
| 9. the config file and the launch, README, AD-078 | 6, 8, 30 | C, F |
| 10. smoke in the built app, by hand | 28, 31 | F |

Criteria 32 and 33 are walked by hand, after part 10 and before the pull request leaves draft.
