# markdown-view proofs

**HEAD**: 3550851
**Tree**: clean
**Shell**: /bin/sh
**Result**: 50 pass, 1 fail

| Check | Proof | Result |
| --- | --- | --- |
| C1 | `run unit / ✓ C1 draws headings with an anchor, a table and inline code` | pass |
| C2 | `run unit / ✓ C2 picks the markdown viewer for .md and .markdown only` | pass |
| C3 | `browser - open a .md with headings, a table, inline code, a task list and a mermaid fence in a Files tab, save` | **diverges** (screens.md) |
| C4 | `run unit / ✓ C4 keeps a view choice per open tab and forgets it on close` | pass |
| C4 | `walk - press Show source on a .md tab, switch to another .md tab and back, close and reopen` | pass (Walked) |
| C5 | `run unit / ✓ C5 emits nothing editable` | pass |
| C5 | `walk - a rendered tab shows no editing toolbar or pencil` | pass (Walked) |
| C6 | `run unit / ✓ C6 shows raw HTML as escaped text` | pass |
| C7 | `run unit / ✓ C7 renders line-1 front matter as a Front matter block` | pass |
| C7 | `walk - click the Front matter label, it collapses; click again, it expands` | pass (Walked) |
| C8 | `run unit / ✓ C8 draws task items as read-only boxes` | pass |
| C9 | `run unit / ✓ C9 resolves a fence language against Monaco's languages` | pass |
| C9 | `run unit / ✓ C9 marks fenced code with its info language` | pass |
| C9 | `walk - a  ts  block shows coloured tokens, a  foo  block plain text` | pass (Walked) |
| C10 | `run unit / ✓ C10 keeps the placeholders for a .md that is not text` | pass |
| C11 | `run unit / ✓ C11 draws a flowchart and a sequence diagram` | pass |
| C12 | `run unit / ✓ C12 keeps the diagram colours as theme variables` | pass |
| C12 | `walk - toggle the app theme with a diagram on screen; it takes the new colours` | pass (Walked) |
| C13 | `run unit / ✓ C13 reports a broken fence and draws the others` | pass |
| C14 | `walk - open a .md with a 30-node flowchart LR in a narrow Files column` | pass (Walked) |
| C15 | `run unit / ✓ C15 loads the diagram renderer only for a mermaid fence` | pass |
| C16 | `run unit / ✓ renders an https link with its address in data-href and no href` | pass |
| C16 | `run unit / ✓ never emits an event attribute or an href, and gives data-href to https only` | pass |
| C17 | `walk - in Uncommitted mode, open the diff of a changed .md` | pass (Walked) |
| C18 | `run unit / ✓ C18 strips scripts, foreign content, links and handlers from a diagram` | pass |
| C19 | `run unit / ✓ C19 slugs headings as GitHub does, accents stripped` | pass |
| C19 | `run unit / ✓ C19 classifies a same-file anchor` | pass |
| C19 | `walk - click [x](#problem) and it scrolls to the heading` | pass (Walked) |
| C20 | `run unit / ✓ C20 opens a file inside the worktree in a Files tab` | pass |
| C21 | `run unit / ✓ C21 sends a file outside the worktree to the OS` | pass |
| C22 | `run unit / ✓ C22 toasts a missing target and opens nothing` | pass |
| C23 | `run unit / ✓ C23 sends an https link to the browser` | pass |
| C24 | `run unit / ✓ C24 gives other schemes no target` | pass |
| C25 | `run unit / ✓ C25 renders an image as a link, never an img` | pass |
| C26 | `run unit / ✓ C26 fits the diagram inside the window margin` | pass |
| C26 | `walk - click a drawn diagram; the viewer covers the window with the four buttons` | pass (Walked) |
| C27 | `run unit / ✓ C27 zooms around the pointer within 25% and 800%` | pass |
| C28 | `run unit / ✓ C28 pans by the drag distance` | pass |
| C29 | `run unit / ✓ C29 steps by 1.25 and stops at the bounds` | pass |
| C30 | `run unit / ✓ C30 fit returns to the fitted view` | pass |
| C31 | `walk - scroll a document, open a diagram, press Escape; reopen, press Close` | pass (Walked) |
| C32 | `walk - click a broken diagram's error block` | pass (Walked) |
| C33 | `run unit / ✓ C33 reports every fence when the renderer fails to load` | pass |
| C34 | `run unit / ✓ C34 every drawn diagram passes through the sanitizer` | pass |
| C35 | `run unit / ✓ C35 never gives two headings one anchor` | pass |
| C36 | `run unit / ✓ C36 zooming out keeps the point under the pointer` | pass |
| C37 | `walk - zoom in twice, drag, press Fit to screen` | pass (Walked) |
| C38 | `walk - open a binary, a too-large and a missing .md` | pass (Walked) |
| C39 | `walk - read the broken fence's error block` | pass (Walked) |
| Build | `npm run typecheck` | pass |
| Build | `npm run lint` | pass |

## Output

`Run unit` - exit 0

```
 ✓ src/renderer/src/lib/diagram.test.ts > diagram drawing (AC 9–13) > C11 draws a flowchart and a sequence diagram 41ms
 ✓ src/renderer/src/lib/diagram.test.ts > diagram drawing (AC 9–13) > C12 keeps the diagram colours as theme variables 3ms
 ✓ src/renderer/src/lib/diagram.test.ts > diagram drawing (AC 9–13) > C13 reports a broken fence and draws the others 7ms
 ✓ src/renderer/src/lib/diagram.test.ts > diagram drawing (AC 9–13) > C15 loads the diagram renderer only for a mermaid fence 1ms
 ✓ src/renderer/src/lib/diagram.test.ts > diagram drawing (AC 9–13) > C33 reports every fence when the renderer fails to load 0ms
 ✓ src/renderer/src/lib/diagram.test.ts > diagram sanitizing (Landing 2) > C18 strips scripts, foreign content, links and handlers from a diagram 2ms
 ✓ src/renderer/src/lib/diagram.test.ts > svgNaturalSize > reads the size from width and height, else the viewBox 0ms
 ✓ src/renderer/src/lib/diagram.test.ts > the sanitizer on the drawing path (Landing 2) > C34 every drawn diagram passes through the sanitizer 1ms

 Test Files  5 passed (5)
      Tests  48 passed (48)
   Start at  18:56:10
   Duration  874ms (transform 188ms, setup 0ms, import 344ms, tests 84ms, environment 602ms)

Not implemented: HTMLCanvasElement's getContext() method: without installing the @napi-rs/canvas npm package
```
