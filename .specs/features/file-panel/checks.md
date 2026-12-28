# File Panel checks

Build: `npm run typecheck`; `npm run lint`
Run unit: `npx vitest run src/main/panel-target.test.ts src/main/panel-read.test.ts src/renderer/src/lib/file-panel.test.ts src/renderer/src/lib/terminal-link-gesture.test.ts src/renderer/src/lib/terminal-link-provider.test.ts --reporter=verbose`
Run app: `npx electron-vite build && node scripts/smoke-file-panel.mjs` (`xvfb-run -a` before `node` on a headless Linux, where the script stands in for `pwsh.exe` and for `links:probe` and `links:target`)
Plan: `.specs/features/file-panel/plan.md`

28 checks in 4 slices · 2 one-way doors · 0 open, of which 0 block

The walks and the picture run in the Windows VM (plan `## Assumptions`: "No Windows"), on a build of this branch; Playground does not start an agent on Linux.

## Checks

### S1 - A Ctrl+click on a text file opens it beside the agent

**C1** - `links:target` answers `{ kind: 'text', path }` with the real path for a printed path inside the worktree (`src\a.ts` against `C:\Repo` → `C:\Repo\src\a.ts`), for an absolute path outside every worktree (`C:\Users\dev\.claude\plans\x.md`), for `~\notes.md` (home) and for a local `file:` URL; a URL with a host other than `localhost`, or another scheme, is `external` (AC 1, door 1)
Proof: run unit | ✓ C1 targets a printed path, an outside path, a home path and a file URL as text
Proof: run unit | ✓ C1 answers external for a non-local file URL and another scheme
Proof: run app | PASS  C1 a Ctrl+click on a printed .md opens it rendered beside the terminal

**C2** - A file is text when it is at most 1,048,576 bytes, its first 8,000 bytes hold no NUL, and its extension is none of the 9 (`.png .jpg .jpeg .gif .webp .bmp .ico .svg .pdf`, any case): 1,048,576 → text; 1,048,577 → external; `diagram.SVG` → external; `notes` → text; NUL at byte 7,999 → external; NUL at byte 8,000 → text; each of the 9 extensions → external (AC 2)
Proof: run unit | ✓ C2 counts a file as text only under 1 MB, with no NUL in 8000 bytes and no image or pdf extension

**C3** - A folder, and a file that is not text, are `external`; an `external` or `missing` target goes to the system exactly as before (`links:openPath` / `links:openFileUrl`) and opens no tab (AC 3)
Proof: run unit | ✓ C3 answers external for a folder and never reads it
Proof: run unit | ✓ C3 sends text to the panel and everything else to the system

**C4** - A target that does not exist is `missing`, and the system path it is sent to shows `<path> no longer exists` (the existing `links:openPath` toast); no tab opens (AC 4)
Proof: run unit | ✓ C4 answers missing for a path that does not exist and for a stat failure
Proof: walk - Ctrl+click a printed path, delete the file, Ctrl+click it again: the toast reads `<path> no longer exists` and the strip is unchanged

**C5** - The panel's first width is half the detail area; at most the area minus 420 px, and a drag stops at 320 px for the panel and 420 px for the terminal: area 1200 → 600; area 756 → 336; drag to 100 → 320; drag to 1000 → 780 (AC 5 as AD-071 changed it, `file-panel-watch` AC 16)
Proof: run unit | ✓ C5 starts at half the area and stops a drag at 320 px for the panel and 420 px for the terminal
Proof: walk - open a file, read the panel's width against the detail area, drag the left edge both ways to the stops
Proof: run app | PASS  C5 the panel opens at half the detail area

**C6** - A tab opened from a click takes the keyboard focus into the panel; a click in the terminal gives it back to the terminal (AC 6)
Proof: walk - Ctrl+click a file, press Ctrl+End (the panel's document scrolls, the agent gets no keys), click the terminal and type (the agent gets the keys)
Proof: run app | PASS  C6 the open moves the focus into the document

**C7** - `a.ts:42` and `a.ts:42:7` printed, and `file:///C:/a.ts:42:7` or `#L42C7`, carry line 42 (column 7) to the tab; a line outside `1..lineCount` (`0`, `99999` past the end) opens at the top; a `.md` opened with a line opens in Source (AC 7)
Proof: run unit | ✓ C7 carries the printed line and column on a path hit
Proof: run unit | ✓ C7 reads a line and column from a file URL suffix or fragment
Proof: run unit | ✓ C7 reveals a line only inside the file and opens a markdown tab with a line in source
Proof: walk - Ctrl+click `src\a.ts:42:7` printed in the terminal: the code tab shows line 42 with the cursor at column 7
Proof: run app | PASS  C7 a printed :42:7 brings line 42 into view

**C8** - A Shift+Ctrl press over a link is intercepted as `external` and opens with the system even for a text file; a Shift+Ctrl press over no link, and every other chord, still reach the agent (AC 8)
Proof: run unit | ✓ C8 intercepts Shift+Ctrl over a link as external
Proof: run unit | ✓ C8 passes Shift+Ctrl over nothing to the agent
Proof: run unit | ✓ C3 sends text to the panel and everything else to the system

**C9** - `panel:read` of an absolute path gives the same `FileContent` the Files direction gives: a file grown past 1 MB → `too-large`, a NUL → `binary`, deleted → `missing`, a folder → `missing`; a relative path → `error` (AC 9)
Proof: run unit | ✓ C9 reads an absolute path into the same FileContent kinds as the Files direction
Proof: run unit | ✓ C9 refuses a relative path with an error

**C10** - The Files direction keeps refusing a path outside the worktree (`files:read` of `../outside.md` → `error` "is outside the worktree") and its tabs and rendered `.md` tabs are unchanged (AC 10)
Proof: run unit | ✓ C10 files:read still refuses a path outside the worktree
Proof: walk - open the Files direction, open a `.md` and a `.ts` from the tree: rendered and Monaco tabs as before, no file panel

**C11** - The panel opened from the terminal matches `captures/orca-review-6.png`'s right-hand pane (tab strip, path line, document), apart from `## Differences from the source` (AC 11)
Proof: browser - Ctrl+click `review-6.md` (the capture's document) in an agent's terminal, save `captures/orca-review-6.running.png`

### S2 - Tabs, one per file

**C12** - A second Ctrl+click on an open file, spelled the same or differently, activates its tab, adds none and bumps its flash: `C:\Repo\a.md` and `c:/repo/A.md` → one key; `C:\Users\MAUROP~1\x.md` (realpath → long form) and `C:\Users\mauropaiva\x.md` → one tab; a printed path and a `file:` URL to the same file → the same real path; the flash is a tint over the document that fades in 1.2 s (AC 12, door 2)
Proof: run unit | ✓ C12 keys a tab by its real path, case and separator blind
Proof: run unit | ✓ C12 reuses an open tab and bumps its flash
Proof: run unit | ✓ C12 answers the long real path for a short name and the same path for a printed path and a file URL
Proof: walk - Ctrl+click the same file twice: one tab, the document flashes and fades
Proof: run app | PASS  C12 a second click reuses the tab and flashes it

**C13** - A new tab is added at the right end and becomes active; 50 opens give 50 tabs in order; the strip scrolls horizontally when they do not fit (AC 13)
Proof: run unit | ✓ C13 appends a new tab at the end, makes it active and has no limit
Proof: walk - open more tabs than fit: the strip scrolls sideways

**C14** - A tab shows the file's name and `FileIcon`, has the real path as its tooltip, and closes on its × (`aria-label` `Close tab`) or a middle-click (AC 14)
Proof: run unit | ✓ C14 names a tab by the last segment of its real path
Proof: walk - hover a tab (tooltip is the path), close one with ×, another with a middle-click

**C15** - The tab menu is `Close`, `Close Others`, `Close All`, `Copy Path`, `Copy Relative Path`, `Reveal in File Explorer`, in that order; `Close Others` is disabled with one tab; `Copy Relative Path` is listed only for a file inside the work folder and copies `src\a.ts`; `Copy Path` copies the real path; `Reveal in File Explorer` opens Explorer with the file selected (AC 15)
Proof: run unit | ✓ C15 copies the path relative to the work folder with backslashes
Proof: run unit | ✓ C15 lists the tab menu in order with its rules
Proof: walk - right-click a tab, use Copy Path, Copy Relative Path and Reveal in File Explorer, paste the two copies

**C16** - Closing the active tab activates the tab to its right, or the one to its left when it was last; closing an inactive tab keeps the active one (AC 16)
Proof: run unit | ✓ C16 activates the right neighbour, else the left, when the active tab closes

**C17** - When the last tab closes - by ×, `Close`, `Close All`, or `Close Others` leaving none - the folder has no panel and the terminal takes the whole width (AC 17)
Proof: run unit | ✓ C17 closes the panel when no tab is left
Proof: walk - close the last tab: the panel disappears and the terminal fills the detail area

### S3 - The path line reads, reloads and switches views

**C18** - The path line splits the real path into its folder and its file name (`C:\a\b\c.md` → `C:\a\b\` + `c.md`), shows it in monospace, and when it does not fit cuts only the folder with `…` (AC 18)
Proof: run unit | ✓ C18 splits a path into its folder and its file name
Proof: walk - narrow the panel until the path does not fit: the folder ends in `…`, the file name stays whole

**C19** - A click on the path copies the real path and shows `File path copied` (AC 19)
Proof: walk - click the path, read the toast, paste the clipboard

**C20** - `Reload from Disk` (↻, `aria-label` `Reload from Disk`) reads the file again and shows its new content in the same tab and view; a file that is gone keeps its last content and shows a toast (AC 20 as `file-panel-watch` AC 11 changed it)
Proof: walk - change the open file on disk, press Reload from Disk: the new text shows, the tab and its view stay

**C21** - A `.md` or `.markdown` tab shows the `Source` (`<>`) / `Preview` (eye) toggle with the current one pressed, opens in `Preview` unless it was opened with a line, and keeps its choice while open; other files show no toggle (AC 21)
Proof: run unit | ✓ C21 opens markdown in preview, keeps a toggled view, and gives other files no toggle
Proof: walk - open a `.md`, press Source, switch tabs and back (Source kept), open a `.ts` (no toggle)
Proof: run app | PASS  C21 a tab keeps its Source view across a tab switch

**C22** - A link in a rendered `.md` in the panel resolves against the file's own folder: `#x` scrolls; `other.md#y`, `../up.md` and `../../x.ts` that are text open a panel tab (scrolled to `y`); `https` opens the browser; a folder or a non-text file opens with the system; a missing one shows `Link target not found: <path>` (AC 22)
Proof: run unit | ✓ C22 bases a panel document's links on its own folder, the drive root included
Proof: run unit | ✓ C22 resolves a panel link against the file's folder and decides its action
Proof: walk - in a panel `.md`, click an anchor, a sibling `.md#heading`, a `../` file, an `https` link and a missing link

### S4 - Tabs belong to the work folder

**C23** - The panels are keyed by `workCwdOf`: two sessions in one worktree share tabs, active tab and width; a session in another worktree has its own, and the first set is still there on return; a folder with no tabs shows no panel (AC 23)
Proof: run unit | ✓ C23 keeps one panel per work folder and shares it between its sessions
Proof: walk - open a file from session A, select session B in another worktree (no panel), select a third session in A's worktree (A's tabs), back to A

**C24** - A stopped session keeps its work folder's panel beside the stopped notice (AC 24)
Proof: walk - open a file, stop the session: the stopped notice at the left, the panel unchanged at the right

**C25** - After a restart every work folder starts with no panel (AC 25)
Proof: walk - open files in two worktrees, quit Playground and start it again: no panel in either

**C26** - A code or Source view in the panel uses the app's Monaco theme: in the dark app its background is the dark theme's, not the light one (found in the walk)
Proof: walk - in the dark app, Ctrl+click `src\a.ts`: the code tab's background is dark

**C27** - The active tab is always inside the strip's visible part, and a tab menu opened near the window's edge stays inside the window (found in the walk)
Proof: walk - Ctrl+click 20 files so the strip scrolls: the last one opened is visible; right-click the rightmost tab: the menu is inside the window

**C28** - Only an open moves the keyboard focus into the panel's document: selecting a session whose work folder has a panel and coming back to the Agents direction leave the focus in the agent's terminal, and Reload from Disk leaves it on the button (found by the Verifier)
Proof: walk - open a file, click the terminal, select another session of the same folder, go to Files and back to Agents, type each time (the keys reach the shell); press Reload from Disk (the focus is on the button, not in the document)
Proof: run app | PASS  C28 coming back to Agents leaves the focus in the terminal

## Coverage

| Set (size) | Member -> proof | Unproven |
| --- | --- | --- |
| `links:target` outcomes (3) | `text` C1 · `external` C1, C3 · `missing` C4 | - |
| `links:target` inputs (5) | printed relative C1 · printed absolute outside C1 · `~\` C1 · `file:` URL C1 · non-local URL C1 | - |
| `panel:read` results (5) | `text` C9 · `binary` C9 · `too-large` C9 · `missing` C9 · `error` (relative) C9 | - |
| `panel:reveal` outcomes (2) | Explorer opens C15 walk · `{ ok: false }` toast when it cannot - existing `LaunchResult` toast path, C15 walk | - |
| door 1: read any absolute path (1) | C9, and `files:read` unchanged C10 | - |
| door 2: tab identity = real path (4 examples) | case and separators C12 · 8.3 short name C12 · printed vs `file:` URL C12 · tooltip and copy show the real path C14, C15 | - |
| text rule, AC 2 (15) | C2, table-driven over all 15: 1,048,576 · 1,048,577 · `diagram.SVG` · `notes` · NUL 7,999 · NUL 8,000 · the 9 extensions `.png .jpg .jpeg .gif .webp .bmp .ico .svg .pdf` | - |
| line suffix, AC 7 (6 examples) | `:42` C7 · `:42:7` C7 · `file:` `:42:7` C7 · `#L42C7` C7 · `0` C7 · `99999` C7 | - |
| gesture chords (4) | Ctrl → panel C8, C3 · Shift+Ctrl over link → system C8 · Shift+Ctrl over nothing → agent C8 · other chords → agent C8 (existing `passes when …` rows) | - |
| width rule, AC 5 (4 examples) | area 1200 → 600 C5 · area 756 → 336 C5 · drag 100 → 320 C5 · drag 1000 → 780 C5 | - |
| tab menu, AC 15 (6 items) | `Close` C15 · `Close Others` C15 · `Close All` C15 · `Copy Path` C15 · `Copy Relative Path` C15 · `Reveal in File Explorer` C15 | - |
| ways the last tab closes, AC 17 (4) | × C17 · `Close` C17 · `Close All` C17 · `Close Others` C17 | - |
| next active tab, AC 16 (3) | right neighbour C16 · left when last C16 · inactive closed keeps active C16 | - |
| source controls: `orca-review-6.png` right-hand pane, after Differences (5) | tab with × C14 · path line copy C19 · `Reload from Disk` C20 · `Source` / `Preview` toggle C21 · document links C22 | - |
| panel link targets, AC 22 (6) | anchor C22 · sibling `.md#y` C22 · `../` text file C22 · `https` C22 · folder or non-text C22 · missing C22 | - |
| work-folder keying, AC 23 (3 examples) | same worktree shares C23 · other worktree own C23 · kept on return C23 | - |
| startup config: where the panel mounts (1 assembly) | `AgentsView` beside `SessionDetail` - C11, C23 walk | - |

## Swept

- validation: C2 (size, NUL and extension), C9 (relative path refused), C1 (non-local `file:` URL refused)
- failure modes: C9 (a file that changes between click and read shows its placeholder), C4
- idempotency: C12 (a second click reuses the tab)
- authorization: n/a - one local user; the panel reads only what the user clicked, as the OS lets them
- concurrency: C12 - two clicks on one file before the first read answers still give one tab, because the tab is added by key before the read; the read that answers last writes the content
- data lifecycle: C25 - nothing persists in this slice; a tab's content is dropped when it closes
- dependency failure: C4 (stat fails → missing), C15 walk (`panel:reveal` failure → toast)
- state transitions: C16, C17, C23 (Closed ↔ Open of the plan's state diagram)
- observability: n/a - no logging requirement in the plan; failures surface as toasts, as `terminal-links` does

## Handoff

- **Settled mid-build:** 2026-12-23 - C11's last screens row (round 2: no table in view, because the test copy of `review-6.md` has its table below the fold) is accepted without retaking the picture - user: "não vi necessidade. acho que podemos prosseguir"
- **Dispatched:** Verifier (round 1 at f69bb0c, returned) · screens sub-agent (round 1 at f69bb0c, round 2 at aacd3c7, returned)
- **Boundary:** -
- **Abandoned:** -
- **Changed since the walk:** `file-panel-watch` moved the terminal's minimum to 420 px (C5: the walk's "stops at 600 (terminal 320)" is now 500 of 920) and replaced the missing placeholder of a reload with the kept text and a toast (C20)
- **Walked:** Windows 11 VM, packaged build of this branch, sessions started from Agents > New session (Ad-hoc shell in a work folder). C4 delete then Ctrl+click: toast `C:\\Users\\dev\\fp\\walk\\repo\\temp.md no longer exists`, no tab. C5 first open 460 of 920; drag left stops at 600 (terminal 320), drag right stops at 320. C6 Ctrl+End scrolls the document; clicking the terminal and typing reaches the shell. C7 `src\\a.ts:42:7` centred on line 42; `docs\\other.md:3` opens in Source on line 3. C10 Files direction: `spec.md` rendered, `paths.txt` in Monaco, no panel. C12 absolute and `c:/.../SRC/A.TS` reuse the tab and flash; `LONGFO~1\\x.md` and the long name are one tab. C13 29 tabs, strip 3025 wide in 459. C14 tooltip is the real path; middle-click and × close. C15 menu in order, Close Others disabled with one tab, Copy Path the real path, Copy Relative Path `docs\\review-6.md` and absent outside the folder, Reveal opens Explorer with the file selected. C17 Close All and Close on the last tab: the panel goes and the terminal takes 920. C18 at 320 the folder ends in `…`, the name whole. C19 click the path: toast `File path copied`, clipboard is the real path. C20 Reload shows binary, too-large, new text, then the missing placeholder in one tab. C21 Source kept across a tab switch, no toggle on a `.ts`. C22 anchor scrolls (spec.md lengthened to scroll), sibling, `../`, `src/foo.ts`, outside, https (Edge), folder (Explorer), missing (toast `Link target not found: gone.md`). C23 session B (other folder) has its own panel, A2 shows A1's tabs. C24 stopped session keeps its panel. C25 quit and restart: no panel in either folder. C26 code tab background rgb(30, 30, 30) in the dark app after the fix. C27 20th tab visible after the fix; the last tab's menu ends at 1127 of 1264. C28 open moves the focus into the document, a re-open of an open `.md` too, a `.ts` into Monaco; selecting session A2 and back, and Files then Agents, leave it in the terminal (typed text reaches the shell); Reload from Disk leaves it on the button.
