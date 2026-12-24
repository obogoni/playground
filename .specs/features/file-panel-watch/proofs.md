# file-panel-watch proofs

**HEAD**: f92e314
**Tree**: clean
**Shell**: /bin/sh
**Result**: 66 pass, 0 fail

Run on this HEAD, on Linux. W7 is open: it needs Windows (`checks.md`, `## Not covered`). The whole suite (`npm test`) has 3252 tests, 51 of them failing, the same 51 that fail on `main` on Linux.

| Check | Proof | Result |
| --- | --- | --- |
| W1 | `run unit / ✓ W1 watches the folder of the file, not recursively, and emits one change` | pass |
| W1 | `run unit / ✓ W1 keeps the separator of a file in a drive root` | pass |
| W1 | `run unit / ✓ W1 W9 W10 follows a write, a rename over the file, a delete and a return` | pass |
| W1 | `run unit / ✓ W1 puts the new text in the same tab and view, with no flash` | pass |
| W1 | `run unit / ✓ W1 gives the same panel back when nothing changed` | pass |
| W1 | `run app / PASS  W1 a rename over the file shows its new text within 1 s` | pass |
| W1 | `run app / PASS  W1 the update has no flash, no toast and no second tab` | pass |
| W2 | `run unit / ✓ W2 reads five writes 50 ms apart once, after the last` | pass |
| W2 | `run unit / ✓ W2 reads two writes 300 ms apart twice` | pass |
| W2 | `run app / PASS  W2 five writes 50 ms apart are read once` | pass |
| W3 | `run unit / ✓ W3 ignores another file of the folder and matches the name in any case` | pass |
| W3 | `run app / PASS  W3 a write to another file of the folder reads nothing` | pass |
| W4 | `run unit / ✓ W4 keeps the block at the top when a paragraph is added above it` | pass |
| W4 | `run unit / ✓ W4 answers null for a block the new version removed` | pass |
| W4 | `run unit / ✓ W4 follows a block that moved, and picks the right one of equal blocks` | pass |
| W4 | `run unit / ✓ W4 finds a diagram, a table and a code block by what they say` | pass |
| W4 | `run unit / ✓ W4 keeps every block a rewrite left alone, in order` | pass |
| W4 | `run unit / ✓ W4 lists one block per top-level element of the page` | pass |
| W4 | `run app / PASS  W4 the block at the top stays at the top when text is added above it` | pass |
| W4 | `run app / PASS  W4 the offset stays when the block at the top is gone` | pass |
| W4 | `run app / PASS  W4 a version shorter than the offset shows its end` | pass |
| W4 | `run app / PASS  W4 the reading point holds while a new diagram is drawn above it` | pass |
| W4 | `run app / PASS  W4 what the reader folded stays folded` | pass |
| W4 | `run unit / ✓ W4 stays in its section when every section repeats the same headings` | pass |
| W4 | `run unit / ✓ W4 does not guess for a repeated block whose section is gone` | pass |
| W4 | `run app / PASS  W4 a heading that every section repeats keeps its section, and anchors are renumbered` | pass |
| W4 | `run app / PASS  W4 the reading point holds when the panel changes width` | pass |
| W5 | `run app / PASS  W5 the first line in view stays when lines are added at the end` | pass |
| W5 | `run app / PASS  W5 a version with fewer lines shows its last ones` | pass |
| W6 | `run unit / ✓ W6 shows a placeholder when the file stops being text, and the text when it is back` | pass |
| W6 | `run app / PASS  W6 a file that turns binary shows the placeholder, and the document when it is text again` | pass |
| W7 | `open | on Windows, Ctrl+click `C:\Users\MAUROP~1\x.md`, change the file: the new text shows and Playground keeps running` | open |
| W8 | `run unit / ✓ W8 watches at most one file: the last request wins and null stops` | pass |
| W8 | `run unit / ✓ W8 drops an answer that arrives after the watch moved on` | pass |
| W8 | `run unit / ✓ W8 watches the active tab, and nothing when the panel closed` | pass |
| W8 | `run app / PASS  W8 the watch moves to the new active tab` | pass |
| W8 | `run app / PASS  W8 a tab that is not shown is not read` | pass |
| W8 | `run app / PASS  W8 leaving Agents stops the watch` | pass |
| W8 | `run app / PASS  W8 closing the last tab stops the watch` | pass |
| W9 | `run unit / ✓ W9 says a deleted file does not exist, and that it does when it is back` | pass |
| W9 | `run unit / ✓ W9 strikes a missing file and keeps its last content` | pass |
| W9 | `run unit / ✓ W9 looks at the file when its folder is the one that was renamed` | pass |
| W9 | `run unit / ✓ W9 keeps the last content of a file that cannot be read` | pass |
| W9 | `run app / PASS  W9 a deleted file strikes its tab within 1 s and keeps the text and the reading point` | pass |
| W10 | `run unit / ✓ W10 lifts the strike when the file is back, the same text included` | pass |
| W10 | `run app / PASS  W10 a file that is back lifts the strike and shows its content within 1 s` | pass |
| W11 | `run app / PASS  W11 Reload from Disk on it keeps the text and the strike, and says so` | pass |
| W12 | `run unit / ✓ W12 keeps the tab menu of a struck tab` | pass |
| W12 | `run app / PASS  W12 Reveal on a struck tab says the file is gone` | pass |
| W13 | `run unit / ✓ W13 follows a click once, and later mounts return to the reading point` | pass |
| W13 | `run app / PASS  W13 a tab shown again catches up at its reading point` | pass |
| W13 | `run app / PASS  W13 a change read after the tab was left lands at the reading point too` | pass |
| W13 | `run app / PASS  W13 coming back to Agents catches up at the reading point too` | pass |
| W13 | `run app / PASS  W13 a code tab comes back at the line it was read at` | pass |
| W14 | `run app / PASS  W14 the header keeps one line and its height at the narrowest terminal` | pass |
| W14 | `run app / PASS  W14 the header keeps its height at the widths in between` | pass |
| W15 | `run unit / ✓ W15 drops the labels only when they do not fit with the title cut short` | pass |
| W15 | `run app / PASS  W15 the buttons keep their labels while they fit` | pass |
| W15 | `run app / PASS  W15 without room each button is its icon, with the label as tooltip and name` | pass |
| W15 | `run app / PASS  W15 the labels come back with the buttons of another session` | pass |
| W16 | `run unit / ✓ C5 starts at half the area and stops a drag at 320 px for the panel and 420 px for the terminal` | pass |
| W16 | `run app / PASS  W16 a drag stops where the terminal keeps 420 px` | pass |
| W16 | `run app / PASS  W16 a drag stops where the panel keeps 320 px` | pass |
| W16 | `run app / PASS  W16 the smallest window still fits both` | pass |
| W17 | `run app / PASS  W17 closing the panel leaves the terminal at the same height` | pass |
| Build | `npm run typecheck` | pass |
| Build | `npm run lint` | pass |

## Output

`Run unit`

```
 ✓ src/main/panel-watcher.test.ts > PanelWatcher > W8 watches at most one file: the last request wins and null stops 0ms
 ✓ src/main/panel-watcher.test.ts > PanelWatcher > W8 drops an answer that arrives after the watch moved on 0ms
 ✓ src/main/panel-watcher.test.ts > PanelWatcher > W9 says a deleted file does not exist, and that it does when it is back 1ms
 ✓ src/renderer/src/lib/session-header.test.ts > headerIsCompact (AC 14, 15) > W15 drops the labels only when they do not fit with the title cut short 2ms
 ✓ src/renderer/src/lib/reading-point.test.ts > landingBlock (AC 4) > W4 keeps the block at the top when a paragraph is added above it 8ms
 ✓ src/renderer/src/lib/reading-point.test.ts > landingBlock (AC 4) > W4 answers null for a block the new version removed 1ms
 ✓ src/renderer/src/lib/reading-point.test.ts > landingBlock (AC 4) > W4 follows a block that moved, and picks the right one of equal blocks 0ms
 ✓ src/renderer/src/lib/reading-point.test.ts > landingBlock (AC 4) > W4 stays in its section when every section repeats the same headings 2ms
 ✓ src/renderer/src/lib/reading-point.test.ts > landingBlock (AC 4) > W4 does not guess for a repeated block whose section is gone 0ms
 ✓ src/renderer/src/lib/reading-point.test.ts > landingBlock (AC 4) > W4 finds a diagram, a table and a code block by what they say 1ms
 ✓ src/renderer/src/lib/reading-point.test.ts > alignBlocks > W4 keeps every block a rewrite left alone, in order 0ms
 ✓ src/renderer/src/lib/reading-point.test.ts > ReadingMemory (AC 13) > W13 follows a click once, and later mounts return to the reading point 2ms
 ✓ src/main/panel-watcher.test.ts > PanelWatcher over the real fs.watch > W1 W9 W10 follows a write, a rename over the file, a delete and a return 1042ms

 Test Files  5 passed (5)
      Tests  67 passed (67)
   Start at  03:18:57
   Duration  2.04s (transform 1.20s, setup 0ms, import 1.85s, tests 1.23s, environment 1ms)
```

`Run app`

```
1. PASS  C1 a Ctrl+click on a printed .md opens it rendered beside the terminal — ["plan.md"]
 2. PASS  C5 the panel opens at half the detail area — 488 of 976
 3. PASS  C6 the open moves the focus into the document
 4. PASS  C7 a printed :42:7 brings line 42 into view — lines 23 to 60
 5. PASS  C12 a second click reuses the tab and flashes it — ["plan.md","a.ts"]
 6. PASS  C28 coming back to Agents leaves the focus in the terminal — terminal
 7. PASS  C21 a tab keeps its Source view across a tab switch
 8. PASS  W1 a rename over the file shows its new text within 1 s — 265 ms
 9. PASS  W1 the update has no flash, no toast and no second tab
10. PASS  W4 the block at the top stays at the top when text is added above it — -4 then -4 px, scrolled 1220 then 1258
11. PASS  W4 the offset stays when the block at the top is gone — 1638 then 1638, at After 11
12. PASS  W4 a version shorter than the offset shows its end
13. PASS  W4 the reading point holds while a new diagram is drawn above it — -4 then -4 px
14. PASS  W4 what the reader folded stays folded
15. PASS  W4 a heading that every section repeats keeps its section, and anchors are renumbered — {"offset":-4,"after":"B line 1","anchors":"criteria criteria-1 criteria-2 criteria-3 criteria-4"}
16. PASS  W4 the reading point holds when the panel changes width — 488 then 331 px wide, at Findings
17. PASS  W2 five writes 50 ms apart are read once — 1 reads
18. PASS  W3 a write to another file of the folder reads nothing
19. PASS  W9 a deleted file strikes its tab within 1 s and keeps the text and the reading point — 268 ms
20. PASS  W11 Reload from Disk on it keeps the text and the strike, and says so — /tmp/pg-smoke-7I9nCY/work/demo/docs/plan.md no longer exists
21. PASS  W12 Reveal on a struck tab says the file is gone — /tmp/pg-smoke-7I9nCY/work/demo/docs/plan.md no longer exists
22. PASS  W10 a file that is back lifts the strike and shows its content within 1 s — 260 ms
23. PASS  W6 a file that turns binary shows the placeholder, and the document when it is text again — Findings
24. PASS  W8 the watch moves to the new active tab
25. PASS  W8 a tab that is not shown is not read
26. PASS  W13 a tab shown again catches up at its reading point — {"text":"Findings","offset":-4}
27. PASS  W13 a change read after the tab was left lands at the reading point too — {"text":"Findings","offset":-4}
28. PASS  W8 leaving Agents stops the watch
29. PASS  W13 coming back to Agents catches up at the reading point too — {"text":"Findings","offset":-4}
30. PASS  W5 the first line in view stays when lines are added at the end — opened at 23, scrolled to 49, then 49
31. PASS  W13 a code tab comes back at the line it was read at — 49, 49
32. PASS  W5 a version with fewer lines shows its last ones — lines 44 to 81
33. PASS  W15 the buttons keep their labels while they fit — terminal 1036 px, title 343
34. PASS  W16 a drag stops where the terminal keeps 420 px — 420 px
35. PASS  W14 the header keeps one line and its height at the narrowest terminal — 67 px high, title 27 px
36. PASS  W15 without room each button is its icon, with the label as tooltip and name — Open worktree, Duplicate, Fork, Stop
37. PASS  W16 the smallest window still fits both — 420 and 336 px
38. PASS  W15 the labels come back with the buttons of another session — 111 111 111 111 101 000 000 000 000 000 000 000 000
39. PASS  W16 a drag stops where the panel keeps 320 px — 320 px
40. PASS  W14 the header keeps its height at the widths in between
41. PASS  W17 closing the panel leaves the terminal at the same height — 159 then 159
42. PASS  W8 closing the last tab stops the watch

42 pass, 0 fail
```
