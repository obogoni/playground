# File panel screens

**Verifier**: independent sub-agent (author != verifier)
**Round**: 2
**HEAD**: aacd3c7

| Screen | Compared with | Verdict | Finding |
| --- | --- | --- | --- |
| `captures/orca-review-6.running.png` | `captures/orca-review-6.png` | diverges | 1 row differs (round 2; 4 of round 1's 5 now same, no regression) |

Only the right-hand pane binds (plan `## Differences from the source`, last row). The editing
toolbar, the strip's `+`, `…` and sidebar toggle, the path line's Changes / Table of Contents /
Share / File actions, the floating layout button and Orca's window chrome are listed departures and
are not rows here.

### `captures/orca-review-6.running.png`

| Element | Result | Picture draws |
| --- | --- | --- |
| render: the page at the capture's size and scale | same | round 2: re-saved at 2576x1420, scale 1; labels read at the capture's size (tab label, path, body text, code chips), the H1 fits on one line and the front-matter sha shows whole. Round 1: differs - scale, every label about twice the capture's size |
| arrangement: terminal at the left, the panel at the right edge of the window, full height of the detail area, a vertical border between them | same | note: the panel is half the detail area in both (capture 1079 of 2158 px, picture 943 of 1889 px). Outside the binding pane: the session header's `Stop` button is clipped at the panel's left border, and the terminal's lines are clipped at the same edge |
| panel regions, top to bottom: tab strip, path line, document | same | |
| tab strip: one tab at the left, darker strip background, empty space to its right | same | |
| tab: active tab drawn as a filled, rounded chip (lighter grey, all four corners rounded) sitting inside the strip | same | round 2: a filled, lighter chip rounded on all four corners, inside the strip. Round 1: differs - browser-style outlined tab with a purple top bar |
| tab contents: file icon, name `review-6.md`, `×` on the right | same | note: the icon is a markdown `M↓` icon instead of the capture's generic document icon - AC 14 names the app's `FileIcon` |
| path line: absolute path in a monospace font, muted colour, at the left | same | note: the picture's path fits, so the `…` cut the capture shows is not in this state |
| path line: `Reload from Disk` ↻ at the right | same | |
| path line: a short vertical divider between ↻ and the view toggle | same | round 2: a thin vertical divider between ↻ and the toggle group. Round 1: differs - no divider |
| path line: view toggle as one bordered, rounded group, `<>` then the current view pressed with a filled background | same | the eye `Preview` in the pencil's place, pressed - a listed departure |
| path line: a border under it, separating it from the document | same | |
| document: `verified_sha: …` first line | same | a collapsible `▼ Front matter` block - a listed departure. note: its value scrolls horizontally under a native scrollbar with arrow buttons, and the sha is cut at the block's edge (see the scale row) |
| document: H1 `Review 6 - Gestão de Contratos, Módulo 1`, bold, large, left-aligned | same | note: wraps to two lines (see the scale row) |
| document: body paragraphs with inline code chips (monospace, dark rounded background) | same | note: the fixture's second paragraph has other words and links; the file's content is data, not copy the panel fixes |
| document: `Verdict: PASS.` bold lead-in inside a paragraph | same | |
| document: H2 section headings (`Findings`, `Screens`) | same | round 2: H2s `Findings`, `Flow` and `Wide` in view, bold, larger than body. Round 1: differs - not in view |
| document: bullet list and a bordered table with a header row | differs | round 2: the bullet list is in view (two task items with checkboxes and a plain bullet), but no table is in view: the picture ends at the `Wide` heading at the bottom edge, so the table, if the fixture has one, is below the fold. Round 1: differs - neither in view |
| document: vertical scrollbar at the right edge of the document pane | same | note: drawn as a native scrollbar with ▲/▼ arrow buttons; the capture's is a thin bar with no arrows |
| document: left padding of about 32 px | same | |
