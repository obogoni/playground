# file-panel proofs

**HEAD**: 9933553
**Tree**: clean
**Shell**: /bin/sh
**Result**: 53 pass, 1 fail

| Check | Proof | Result |
| --- | --- | --- |
| C1 | `run unit / ✓ C1 targets a printed path, an outside path, a home path and a file URL as text` | pass |
| C1 | `run unit / ✓ C1 answers external for a non-local file URL and another scheme` | pass |
| C2 | `run unit / ✓ C2 counts a file as text only under 1 MB, with no NUL in 8000 bytes and no image or pdf extension` | pass |
| C3 | `run unit / ✓ C3 answers external for a folder and never reads it` | pass |
| C3 | `run unit / ✓ C3 sends text to the panel and everything else to the system` | pass |
| C4 | `run unit / ✓ C4 answers missing for a path that does not exist and for a stat failure` | pass |
| C4 | `walk - Ctrl+click a printed path, delete the file, Ctrl+click it again: the toast reads <path> no longer exist` | pass (Walked) |
| C5 | `run unit / ✓ C5 starts at half the area and clamps a drag to 320 px on each side` | pass |
| C5 | `walk - open a file, read the panel's width against the detail area, drag the left edge both ways to the stops` | pass (Walked) |
| C6 | `walk - Ctrl+click a file, press Ctrl+End (the panel's document scrolls, the agent gets no keys), click the ter` | pass (Walked) |
| C7 | `run unit / ✓ C7 carries the printed line and column on a path hit` | pass |
| C7 | `run unit / ✓ C7 reads a line and column from a file URL suffix or fragment` | pass |
| C7 | `run unit / ✓ C7 reveals a line only inside the file and opens a markdown tab with a line in source` | pass |
| C7 | `walk - Ctrl+click src\a.ts:42:7 printed in the terminal: the code tab shows line 42 with the cursor at column ` | pass (Walked) |
| C8 | `run unit / ✓ C8 intercepts Shift+Ctrl over a link as external` | pass |
| C8 | `run unit / ✓ C8 passes Shift+Ctrl over nothing to the agent` | pass |
| C8 | `run unit / ✓ C3 sends text to the panel and everything else to the system` | pass |
| C9 | `run unit / ✓ C9 reads an absolute path into the same FileContent kinds as the Files direction` | pass |
| C9 | `run unit / ✓ C9 refuses a relative path with an error` | pass |
| C10 | `run unit / ✓ C10 files:read still refuses a path outside the worktree` | pass |
| C10 | `walk - open the Files direction, open a .md and a .ts from the tree: rendered and Monaco tabs as before, no fi` | pass (Walked) |
| C11 | `browser - Ctrl+click review-6.md (the capture's document) in an agent's terminal, save captures/orca-review-6.` | **diverges** (screens.md) |
| C12 | `run unit / ✓ C12 keys a tab by its real path, case and separator blind` | pass |
| C12 | `run unit / ✓ C12 reuses an open tab and bumps its flash` | pass |
| C12 | `run unit / ✓ C12 answers the long real path for a short name and the same path for a printed path and a file U` | pass |
| C12 | `walk - Ctrl+click the same file twice: one tab, the document flashes and fades` | pass (Walked) |
| C13 | `run unit / ✓ C13 appends a new tab at the end, makes it active and has no limit` | pass |
| C13 | `walk - open more tabs than fit: the strip scrolls sideways` | pass (Walked) |
| C14 | `run unit / ✓ C14 names a tab by the last segment of its real path` | pass |
| C14 | `walk - hover a tab (tooltip is the path), close one with ×, another with a middle-click` | pass (Walked) |
| C15 | `run unit / ✓ C15 copies the path relative to the work folder with backslashes` | pass |
| C15 | `run unit / ✓ C15 lists the tab menu in order with its rules` | pass |
| C15 | `walk - right-click a tab, use Copy Path, Copy Relative Path and Reveal in File Explorer, paste the two copies` | pass (Walked) |
| C16 | `run unit / ✓ C16 activates the right neighbour, else the left, when the active tab closes` | pass |
| C17 | `run unit / ✓ C17 closes the panel when no tab is left` | pass |
| C17 | `walk - close the last tab: the panel disappears and the terminal fills the detail area` | pass (Walked) |
| C18 | `run unit / ✓ C18 splits a path into its folder and its file name` | pass |
| C18 | `walk - narrow the panel until the path does not fit: the folder ends in …, the file name stays whole` | pass (Walked) |
| C19 | `walk - click the path, read the toast, paste the clipboard` | pass (Walked) |
| C20 | `walk - change the open file on disk, press Reload from Disk: the new text shows, the tab and its view stay` | pass (Walked) |
| C21 | `run unit / ✓ C21 opens markdown in preview, keeps a toggled view, and gives other files no toggle` | pass |
| C21 | `walk - open a .md, press Source, switch tabs and back (Source kept), open a .ts (no toggle)` | pass (Walked) |
| C22 | `run unit / ✓ C22 bases a panel document's links on its own folder, the drive root included` | pass |
| C22 | `run unit / ✓ C22 resolves a panel link against the file's folder and decides its action` | pass |
| C22 | `walk - in a panel .md, click an anchor, a sibling .md#heading, a ../ file, an https link and a missing link` | pass (Walked) |
| C23 | `run unit / ✓ C23 keeps one panel per work folder and shares it between its sessions` | pass |
| C23 | `walk - open a file from session A, select session B in another worktree (no panel), select a third session in ` | pass (Walked) |
| C24 | `walk - open a file, stop the session: the stopped notice at the left, the panel unchanged at the right` | pass (Walked) |
| C25 | `walk - open files in two worktrees, quit Playground and start it again: no panel in either` | pass (Walked) |
| C26 | `walk - in the dark app, Ctrl+click src\a.ts: the code tab's background is dark` | pass (Walked) |
| C27 | `walk - Ctrl+click 20 files so the strip scrolls: the last one opened is visible; right-click the rightmost tab` | pass (Walked) |
| C28 | `walk - open a file, click the terminal, select another session of the same folder, go to Files and back to Age` | pass (Walked) |
| Build | `npm run typecheck` | pass |
| Build | `npm run lint` | pass |

## Output

`Run unit` - exit 0

```
 ✓ src/renderer/src/lib/terminal-link-provider.test.ts > hitTest (LINK-02, LINK-07, LINK-19, LINK-28) > C7 carries the printed line and column on a path hit 0ms
 ✓ src/renderer/src/lib/terminal-link-provider.test.ts > hitTest (LINK-02, LINK-07, LINK-19, LINK-28) > returns null for a path already known to be missing (LINK-07) 0ms
 ✓ src/renderer/src/lib/terminal-link-provider.test.ts > hitTest (LINK-02, LINK-07, LINK-19, LINK-28) > intercepts an unprobed path and settles to the existing hit (LINK-19) 0ms
 ✓ src/renderer/src/lib/terminal-link-provider.test.ts > hitTest (LINK-02, LINK-07, LINK-19, LINK-28) > settles an unprobed miss to null and remembers it 0ms
 ✓ src/renderer/src/lib/terminal-link-provider.test.ts > hitTest (LINK-02, LINK-07, LINK-19, LINK-28) > works on a scrollback row the same way (LINK-28) 0ms
 ✓ src/renderer/src/lib/terminal-link-provider.test.ts > hitTest (LINK-02, LINK-07, LINK-19, LINK-28) > returns null on an empty cell and outside the buffer 0ms
 ✓ src/renderer/src/lib/terminal-link-provider.test.ts > alternate screen (LINK-32) > follows the buffer that is active at call time, for the hover and the hit test alike 0ms
 ✓ src/renderer/src/lib/terminal-link-provider.test.ts > hitForOscTarget (LINK-20, LINK-21, LINK-22) > routes an http or https target to the browser 0ms
 ✓ src/renderer/src/lib/terminal-link-provider.test.ts > hitForOscTarget (LINK-20, LINK-21, LINK-22) > routes a file target to the file rules 0ms
 ✓ src/renderer/src/lib/terminal-link-provider.test.ts > hitForOscTarget (LINK-20, LINK-21, LINK-22) > opens nothing for any other scheme or for text that is not a url 0ms

 Test Files  5 passed (5)
      Tests  60 passed (60)
   Start at  21:49:16
   Duration  241ms (transform 286ms, setup 0ms, import 372ms, tests 33ms, environment 0ms)
```
