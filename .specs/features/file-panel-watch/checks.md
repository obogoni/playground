# File Panel Watch checks

Build: `npm run typecheck`; `npm run lint`
Run unit: `npx vitest run src/main/panel-watcher.test.ts src/renderer/src/lib/file-panel.test.ts src/renderer/src/lib/reading-point.test.ts src/renderer/src/lib/session-header.test.ts src/renderer/src/lib/markdown.test.ts --reporter=verbose`
Run app: `npx electron-vite build && node scripts/smoke-file-panel.mjs` (`xvfb-run -a` before `node` on a headless Linux, where the script stands in for `pwsh.exe` and for `links:probe` and `links:target`)
Plan: `.specs/features/file-panel-watch/plan.md`

17 checks in 4 slices · 1 one-way door · 0 open

The checks are numbered `W1..W17`, one per criterion of the plan, because `scripts/smoke-file-panel.mjs` and `file-panel.test.ts` also hold `file-panel`'s `C` rows.

## Checks

### S1 - The active tab follows the disk

**W1** - A write, and a temporary file renamed over the watched one, each show the new text within 1 s, in the same tab and view, with no flash and no toast; the watch is on the file's folder, not recursive (AC 1, door 1)
Proof: run unit | ✓ W1 watches the folder of the file, not recursively, and emits one change
Proof: run unit | ✓ W1 keeps the separator of a file in a drive root
Proof: run unit | ✓ W1 W9 W10 follows a write, a rename over the file, a delete and a return
Proof: run unit | ✓ W1 puts the new text in the same tab and view, with no flash
Proof: run unit | ✓ W1 gives the same panel back when nothing changed
Proof: run app | PASS  W1 a rename over the file shows its new text within 1 s
Proof: run app | PASS  W1 the update has no flash, no toast and no second tab

**W2** - 5 writes 50 ms apart → 1 read, after the last; 2 writes 300 ms apart → 2 reads (AC 2)
Proof: run unit | ✓ W2 reads five writes 50 ms apart once, after the last
Proof: run unit | ✓ W2 reads two writes 300 ms apart twice
Proof: run app | PASS  W2 five writes 50 ms apart are read once

**W3** - `plan.md` watched: `plan.md.tmp` written → no read; `PLAN.MD` written → a read (AC 3)
Proof: run unit | ✓ W3 ignores another file of the folder and matches the name in any case
Proof: run app | PASS  W3 a write to another file of the folder reads nothing

**W4** - In `Preview` the block at the top stays at the top when text is added above it; a block that is gone keeps the scroll offset; a shorter document shows its end; a heading, a paragraph, a table, a code block and a diagram are each found again; what did not change is not drawn again (AC 4)
Proof: run unit | ✓ W4 keeps the block at the top when a paragraph is added above it
Proof: run unit | ✓ W4 answers null for a block the new version removed
Proof: run unit | ✓ W4 follows a block that moved, and picks the right one of equal blocks
Proof: run unit | ✓ W4 finds a diagram, a table and a code block by what they say
Proof: run unit | ✓ W4 keeps every block a rewrite left alone, in order
Proof: run unit | ✓ W4 lists one block per top-level element of the page
Proof: run app | PASS  W4 the block at the top stays at the top when text is added above it
Proof: run app | PASS  W4 the offset stays when the block at the top is gone
Proof: run app | PASS  W4 a version shorter than the offset shows its end
Proof: run app | PASS  W4 the reading point holds while a new diagram is drawn above it
Proof: run app | PASS  W4 what the reader folded stays folded
Proof: run unit | ✓ W4 stays in its section when every section repeats the same headings
Proof: run unit | ✓ W4 does not guess for a repeated block whose section is gone
Proof: run app | PASS  W4 a heading that every section repeats keeps its section, and anchors are renumbered
Proof: run app | PASS  W4 the reading point holds when the panel changes width

**W5** - In a code tab the first visible line stays when lines are added at the end; a version with fewer lines shows its last ones (AC 5)
Proof: run app | PASS  W5 the first line in view stays when lines are added at the end
Proof: run app | PASS  W5 a version with fewer lines shows its last ones

**W6** - Text → binary → text: the placeholder, then the document (AC 6)
Proof: run unit | ✓ W6 shows a placeholder when the file stops being text, and the text when it is back
Proof: run app | PASS  W6 a file that turns binary shows the placeholder, and the document when it is text again

**W7** - A tab opened through an 8.3 short name is watched by its long path, updates arrive and the main process stays up (AC 7)
Proof: run app on Windows | PASS  W7 a file opened by its 8.3 short name is followed by its long one

**W8** - One file is watched at most: the watch moves with the active tab and stops when the last tab closes or Agents is left; a tab that is not shown is not read (AC 8)
Proof: run unit | ✓ W8 watches at most one file: the last request wins and null stops
Proof: run unit | ✓ W8 drops an answer that arrives after the watch moved on
Proof: run unit | ✓ W8 watches the active tab, and nothing when the panel closed
Proof: run app | PASS  W8 the watch moves to the new active tab
Proof: run app | PASS  W8 a tab that is not shown is not read
Proof: run app | PASS  W8 leaving Agents stops the watch
Proof: run app | PASS  W8 closing the last tab stops the watch
Proof: run app | PASS  W8 the watch lets go of the folder when the tab closes

### S2 - A deleted file stays readable

**W9** - A deleted file strikes its tab's name within 1 s and keeps the text at the same reading point (AC 9)
Proof: run unit | ✓ W9 says a deleted file does not exist, and that it does when it is back
Proof: run unit | ✓ W9 strikes a missing file and keeps its last content
Proof: run unit | ✓ W9 looks at the file when its folder is the one that was renamed
Proof: run unit | ✓ W9 keeps the last content of a file that cannot be read
Proof: run app | PASS  W9 a deleted file strikes its tab within 1 s and keeps the text and the reading point

**W10** - A file back at the path lifts the strike and shows its content within 1 s, the same text included (AC 10)
Proof: run unit | ✓ W10 lifts the strike when the file is back, the same text included
Proof: run app | PASS  W10 a file that is back lifts the strike and shows its content within 1 s

**W11** - `Reload from Disk` on a struck tab keeps the text and the strike; the toast reads `<path> no longer exists` (AC 11)
Proof: run app | PASS  W11 Reload from Disk on it keeps the text and the strike, and says so

**W12** - The tab menu of a struck tab is the one of any tab; `Reveal in File Explorer` shows `<path> no longer exists` (AC 12)
Proof: run unit | ✓ W12 keeps the tab menu of a struck tab
Proof: run app | PASS  W12 Reveal on a struck tab says the file is gone

### S3 - Inactive tabs catch up when shown

**W13** - A tab made active again, and a return to Agents, read the file again and land at the same reading point, in `Preview` and in a code tab (AC 13)
Proof: run unit | ✓ W13 follows a click once, and later mounts return to the reading point
Proof: run app | PASS  W13 a tab shown again catches up at its reading point
Proof: run app | PASS  W13 a change read after the tab was left lands at the reading point too
Proof: run app | PASS  W13 coming back to Agents catches up at the reading point too
Proof: run app | PASS  W13 a code tab comes back at the line it was read at

### S4 - The session header stays on one line beside the panel

**W14** - The header is as tall as with no panel at every terminal width, 420 px with four buttons included; the title is cut and still shows (AC 14)
Proof: run app | PASS  W14 the header keeps one line and its height at the narrowest terminal
Proof: run app | PASS  W14 the header keeps its height at the widths in between

**W15** - With no room for the labels each button is its icon, with its label as tooltip and `aria-label`; `Stop` has the square; the labels are back when there is room (AC 15)
Proof: run unit | ✓ W15 drops the labels only when they do not fit with the title cut short
Proof: run app | PASS  W15 the buttons keep their labels while they fit
Proof: run app | PASS  W15 without room each button is its icon, with the label as tooltip and name
Proof: run app | PASS  W15 the labels come back with the buttons of another session

**W16** - 1200 → 600; 756 → 336; a drag to 1000 in 1200 → 780; a drag to 100 → 320 (AC 16)
Proof: run unit | ✓ C5 starts at half the area and stops a drag at 320 px for the panel and 420 px for the terminal
Proof: run app | PASS  W16 a drag stops where the terminal keeps 420 px
Proof: run app | PASS  W16 a drag stops where the panel keeps 320 px
Proof: run app | PASS  W16 the smallest window still fits both

**W17** - The terminal's top edge is at the same height with the panel open and closed (AC 17)
Proof: run app | PASS  W17 closing the panel leaves the terminal at the same height

## Not covered

- The packaged app and a real agent session on Windows: the app rows ran there on a `windows-latest` GitHub runner, on the built app, with PowerShell sessions started by the script.
- A real agent writing the file: the script writes, renames and deletes it.
- AC 13 for another session's folder selected: it goes through the same effect as the return to Agents (`FilePanel`'s `show`), not driven on its own.
- AC 6 `Too large`: the placeholder is the same code path as `Binary file`; the size rule itself is `file-panel` C2 and C9.

## Behaviour worth knowing

- **Known limit on Windows:** while a file is on screen, a folder above its own folder cannot be renamed (`EPERM`): Windows refuses it for as long as the folder below is watched. Closing the tab, or showing another, lets it go. Seen on the runner: `notes\deep\x.md` shown, `notes` refused; tab closed, renamed. Looking at the file on a timer instead of watching its folder would lift it, but two writes 300 ms apart could be read as one, against AC 2 as approved.
- A file written without a pause of 250 ms (a log, for example) is read only when the writes pause: AC 2 as written, "read it once, after the last".
- When the whole folder is deleted or renamed the watch has nothing to stand on: on Linux the tab is struck, on Windows no event says so; a file created there again shows when the tab is shown again, or on `Reload from Disk`.
- A file that cannot be read (locked by the program writing it) keeps the text on screen and is read once more after 500 ms; `Reload from Disk` shows the error as a toast.
- `MarkdownView` is shared: a rendered `.md` in the Files direction now keeps its reading point too when its text changes.

## Handoff

- **Dispatched:** one code review with fresh eyes over d747cea..372ce0e, 7 findings. Six are fixed after it, each with its check: repeated headings (W4), the reading point on a width change (W4), a renamed folder (W9, Linux), a file that cannot be read (W9), the labels after another session (W15), a change read after the tab was left (W13). The seventh, a folder rename refused on Windows, was confirmed there and is under `## Behaviour worth knowing`. No Verifier round ran on this feature.
- **Walked:** -
