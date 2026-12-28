# File panel verification

**Verdict**: FAIL
**Proofs**: `proofs.md` at f69bb0c
**Verifier**: independent sub-agent (author != verifier)

## Checks

| Check | Test | Holds |
| --- | --- | --- |
| C1 | `panel-target.test.ts` `C1 targets a printed path, an outside path, a home path and a file URL as text`; `C1 answers external for a non-local file URL and another scheme` | yes - exact `{ kind, path, line, col }` for the four inputs; UNC host, `https` and `vscode:` are `external` with no read |
| C2 | `panel-target.test.ts` `C2 counts a file as text only under 1 MB, with no NUL in 8000 bytes and no image or pdf extension` | yes - table of all 15 cases with both sides of the 1 MB and 8,000-byte bounds |
| C3 | `panel-target.test.ts` `C3 answers external for a folder and never reads it`; `file-panel.test.ts` `C3 sends text to the panel and everything else to the system` | yes - at the decision layer (`panelActionFor`); the `TerminalPane` fall-through to `links:openPath`/`links:openFileUrl` is thin code no test reaches |
| C4 | `panel-target.test.ts` `C4 answers missing for a path that does not exist and for a stat failure`; walk | yes |
| C5 | `file-panel.test.ts` `C5 starts at half the area and clamps a drag to 320 px on each side`; walk | yes - all four examples plus an in-range drag and a too-small area |
| C6 | walk - Ctrl+click, Ctrl+End, click the terminal and type | yes for the click path the walk names; see the focus finding for the paths it does not |
| C7 | `terminal-link-provider.test.ts` `C7 carries the printed line and column on a path hit`; `panel-target.test.ts` `C7 reads a line and column from a file URL suffix or fragment`; `file-panel.test.ts` `C7 reveals a line only inside the file and opens a markdown tab with a line in source`; walk | yes - `0`, `99999` and the last line are asserted on `revealLine` |
| C8 | `terminal-link-gesture.test.ts` `C8 intercepts Shift+Ctrl over a link as external`; `C8 passes Shift+Ctrl over nothing to the agent`; the `passes when …` rows; `file-panel.test.ts` `C3 sends text to the panel …` | yes |
| C9 | `panel-read.test.ts` `C9 reads an absolute path into the same FileContent kinds as the Files direction`; `C9 refuses a relative path with an error` | yes - real files; each kind asserted with its size |
| C10 | `panel-read.test.ts` `C10 files:read still refuses a path outside the worktree`; walk | yes |
| C11 | browser - `captures/orca-review-6.running.png`, judged in `screens.md` | not judged here (screens sub-agent) |
| C12 | `file-panel.test.ts` `C12 keys a tab by its real path, case and separator blind`; `C12 reuses an open tab and bumps its flash`; `panel-target.test.ts` `C12 answers the long real path for a short name and the same path for a printed path and a file URL`; walk | yes - the fade itself is CSS, held by the walk |
| C13 | `file-panel.test.ts` `C13 appends a new tab at the end, makes it active and has no limit`; walk | yes |
| C14 | `file-panel.test.ts` `C14 names a tab by the last segment of its real path`; walk | yes - tooltip, × and middle-click by the walk |
| C15 | `file-panel.test.ts` `C15 lists the tab menu in order with its rules`; walk | partly - the selected test holds order, labels, the disabled `Close Others` and when `Copy Relative Path` shows, but not the copied value `src\a.ts`; that is asserted only in `C15 copies the path relative to the work folder with backslashes`, which no proof line names |
| C16 | `file-panel.test.ts` `C16 activates the right neighbour, else the left, when the active tab closes` | yes - right, left-when-last, inactive closed |
| C17 | `file-panel.test.ts` `C17 closes the panel when no tab is left`; walk | yes |
| C18 | `file-panel.test.ts` `C18 splits a path into its folder and its file name`; walk | yes - the `…` cut is CSS, held by the walk |
| C19 | walk - click the path, read the toast, paste | yes (walk only) |
| C20 | walk - change the file, Reload from Disk | yes (walk only) |
| C21 | `file-panel.test.ts` `C21 opens markdown in preview, keeps a toggled view, and gives other files no toggle`; walk | yes |
| C22 | `file-panel.test.ts` `C22 resolves a panel link against the file's folder and decides its action`; walk | partly - the test supplies the `links:target` answer itself (`text('C:\\Repo\\up.md')`), so it holds the action per answer but not the base folder; `FilePanel.tsx` `PanelDocument` computes `base` and passes it as `cwd`, and passing the work folder instead would leave the test green; only the walk holds it |
| C23 | `file-panel.test.ts` `C23 keeps one panel per work folder and shares it between its sessions`; walk | yes |
| C24 | walk - stop the session, panel unchanged | yes (walk only) |
| C25 | walk - restart, no panel | yes (walk only); `useFilePanels` holds state in memory only |
| C26 | walk - dark app, code tab background | yes (walk only) |
| C27 | walk - 20 tabs, rightmost tab menu | yes (walk only) |
| C28 | walk - appended after this round from the first finding; no unit test, the focus lives in the component (`FilePanel.tsx` focus effect) and is walked | n/a - walk check, judged by the author's walk, not by this Verifier |

Own examples (throwaway tests, run at `HEAD`, deleted; kept in `/tmp/claude-1000/s/281664123197/scratchpad/verifier/`):

- AC 22 at a drive root: a link `other.md` in `C:\README.md`. `base` becomes `C:` (the trailing `\` stripped), and `win32.join('C:', 'other.md')` gives `C:\other.md`, so `links:target` answers `text` `C:\other.md`. Holds.
- AC 2 on the empty set: a 0-byte `empty.md` is `text` from `panelTargetOf`, and `readAbsoluteForView` on a real empty file gives `{ kind: 'text', text: '', size: 0 }`. Holds.

Plan against the capture: no check or criterion contradicts the right-hand pane of `orca-review-6.png`. The path line cuts the folder with `…` and keeps `review-6.md` whole (AC 18), `↻` sits before `<>` (AC 20, 21), and the pencil-to-eye swap and the missing buttons are approved rows of `## Differences from the source`.

## Findings

| Finding | Evidence | Fix | Closed |
| --- | --- | --- | --- |
| Selecting a session whose work folder has a panel, or coming back to the Agents direction, moves the keyboard focus from the agent's terminal into the panel. No tab was opened, so what Mauro types next goes to the read-only document and not to the agent. AC 6 moves focus only when a tab opens from a click, and before this change selecting a session left the focus in its terminal (`TerminalPane` calls `term.focus()` on mount). No check covers it | `FilePanel.tsx:73-87`: the focus effect runs whenever `focusRequest` is non-zero and `[focusRequest, active?.content]` changes, and it does on every mount and on every change of folder (another `content` object). Probe: a jsdom render of `FilePanel` with `focusRequest: 3`, a tab with content, and a focused stand-in terminal `textarea`. After one frame `document.activeElement` is `.markdown-view-scroller`, not the terminal (assertion failed) | focus only on a new `focusRequest`: keep the last request the panel handled in a ref, and skip the effect on mount, on a folder switch and on a content change that no request caused (the read answering after an open still has to focus). Add a check, e.g. "selecting a session or returning to Agents leaves focus in the terminal", with a walk | 9f23d83, 54279f2 - C28 (walk) |
| C22's unit test does not hold "resolves against the file's own folder": it hands `panelLinkAction` the answer, so the folder `links:target` resolves against is in no test | `file-panel.test.ts` `C22 …` builds `text('C:\\Repo\\docs\\other.md')` and `text('C:\\Repo\\up.md')` itself; the base is `FilePanel.tsx` `PanelDocument` (`fileFolder.replace(/[\\/]+$/, '') ∣∣ fileFolder`), which nothing imports into a test | move the base into `lib/file-panel` (e.g. `linkBaseOf(path)`) and assert `C:\Repo\docs\plan.md` → `C:\Repo\docs`, `C:\README.md` → `C:\`/`C:`, then resolve `../up.md` through `panelTargetOf` with it | 9f23d83 - C22 `bases a panel document's links on its own folder, the drive root included` |
| C15's proof does not select the test that holds the copied relative path `src\a.ts` | proof line `✓ C15 lists the tab menu in order with its rules` asserts only labels, order and flags; `relativeInside` values (`src\a.ts`, a trailing `/` folder, the `C:\Repository` prefix) are in `C15 copies the path relative to the work folder with backslashes`, which is not on any `Proof:` line | add `Proof: run unit ∣ ✓ C15 copies the path relative to the work folder with backslashes` to C15 | 9f23d83 - C15 proof names `copies the path relative to the work folder with backslashes` |

## After this round

The verdict above is the round's own and is kept as it was given; verify.md step 3 has no second
Verifier. On 2026-12-24, on Linux, the author's side checked each finding against the code again:

- **All three findings are closed.** C28 now also runs in the real app
  (`scripts/smoke-file-panel.mjs`): back from Files, the focus stays in the terminal. C22 and C15
  name the tests that hold the base folder and the copied path.
- **The one failing row of `proofs.md` is C11**, the picture with no table in view. The owner accepted
  it without a new picture (`checks.md`, `**Settled mid-build:**`), so nothing is open here.
