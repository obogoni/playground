# Markdown View verification

**Verdict**: FAIL
**Proofs**: `proofs.md` at 360d5ff
**Verifier**: independent sub-agent (author != verifier)

## Checks

| Check | Test | Holds |
| --- | --- | --- |
| C1 | `markdown.test.ts` `C1 draws headings with an anchor, a table and inline code` | yes - exact `<h1 data-anchor>`, `<h2 data-anchor>`, `<table>` with `<td><code>` and inline `<code>`; the borders and chips are C3's |
| C2 | `markdown-view.test.ts` `C2 picks the markdown viewer for .md and .markdown only` | yes - `.md`, `.markdown`, `.MD` and `a.ts`, `a.txt`, `README`, `a.md.bak`; `FileBody` takes its text branch from `viewerFor` |
| C3 | browser - open a `.md` in a Files tab, save `captures/orca-review-6.running.png` | judged in `screens.md`, not here |
| C4 | `markdown-view.test.ts` `C4 keeps a view choice per open tab and forgets it on close` | yes - per-key toggle, label both ways, kept across a tab switch, dropped on close; `FileTabs` uses `toggleSource` and `forgetClosed`; walk covers the button |
| C5 | `markdown.test.ts` `C5 emits nothing editable` | yes - scans every real tag for `input`, `textarea`, `button`, `select`, `contenteditable` on input that tries each; the toolbar is the walk |
| C6 | `markdown.test.ts` `C6 shows raw HTML as escaped text` | yes - both literals asserted escaped and no such tag |
| C7 | `markdown.test.ts` `C7 renders line-1 front matter as a Front matter block` | yes - anchored regex fixes `<details ... open>`, the label, the content and the heading after; a later `---` is `<hr>`; collapse is the walk |
| C8 | `markdown.test.ts` `C8 draws task items as read-only boxes` | yes - exact `role`, `aria-checked` false/true, `aria-disabled`, `[X]`, a plain item, no `<input>` |
| C9 | `markdown-view.test.ts` `C9 resolves a fence language against Monaco's languages`; `markdown.test.ts` `C9 marks fenced code with its info language` | yes - `ts` to `typescript`, `foo` to null, `data-lang` kept; the language list is a hand copy of Monaco's, so the walk carries the real list |
| C10 | `markdown-view.test.ts` `C10 keeps the placeholders for a .md that is not text` | no - it tests `viewerFor`'s non-text branches, which production never calls: `FileBody` consults `viewerFor` only inside `case 'text'`. Correct today, but a `FileBody` that sent every `.md` to `MarkdownView` would leave this test green |
| C11 | `diagram.test.ts` `C11 draws a flowchart and a sequence diagram` | yes for "both draw" - two results, each `<svg` with `<text>`, `Start` and `Alice`; it does not show the SVG was sanitized (see C18) |
| C12 | `diagram.test.ts` `C12 keeps the diagram colours as theme variables` | yes - `var(--pele-bg/fg/line)` present and every `fill`/`stroke` attribute is `none` or `var(`; the mapping to app tokens is `MarkdownView.css` and the walk |
| C13 | `diagram.test.ts` `C13 reports a broken fence and draws the others` | yes for the message and the other fences - `Parse error on line 2` and the `Diagram error: ` prefix; AC 11's "then the fence's source as plain text" is in no check (finding) |
| C14 | walk - a 30-node `flowchart LR` in a narrow Files column | yes - CSS (`.md-diagram svg { max-width: 100% }`, scroller `overflow-x: hidden`); a walk is the right level for layout |
| C15 | `diagram.test.ts` `C15 loads the diagram renderer only for a mermaid fence` | yes - counted loader: 0 for no fence, 1 for two; `grep` finds no static `pele`/`dompurify` import (only `import type`) |
| C16 | `markdown.test.ts` `renders an https link with its address in data-href and no href`; `never emits an event attribute or an href, and gives data-href to https only` | yes - exact output asserted, and the diff leaves the `md` instance and its rules byte-identical (only imports added) |
| C17 | walk - in Uncommitted mode, open the diff of a changed `.md` | yes - the diff branch of `FileTabs` is untouched; a walk is the right level |
| C18 | `diagram.test.ts` `C18 strips scripts, foreign content, links and handlers from a diagram` | no - it calls `purify.sanitize(hostile, SANITIZE_CONFIG)` itself, so it proves the config, not that drawn SVG passes through it: drop `renderer.sanitize(...)` from `createDiagramDrawer` or from `loadDiagramRenderer` and every test stays green (C15's fake sanitize is the identity) |
| C19 | `markdown-links.test.ts` `C19 slugs headings as GitHub does, accents stripped`; `C19 classifies a same-file anchor` | partly - the named cases hold, but repeats are proven only for identical texts; `Notes`, `Notes 1`, `Notes` gives `notes`, `notes-1`, `notes-1`, where GitHub's rule gives `notes-2` (own example) |
| C20 | `markdown-links.test.ts` `C20 opens a file inside the worktree in a Files tab` | yes - the three plan examples through `classifyLink` and `linkAction`, exact paths and anchor |
| C21 | `markdown-links.test.ts` `C21 sends a file outside the worktree to the OS` | yes - `../../x.md` from `docs/a.md` to `open-path` `../x.md`; the view sends it with `cwd: worktreePath` |
| C22 | `markdown-links.test.ts` `C22 toasts a missing target and opens nothing` | yes - exact message for inside and outside targets; an absent probe row is treated as `missing` in the view |
| C23 | `markdown-links.test.ts` `C23 sends an https link to the browser` | yes - exact URL with query and fragment |
| C24 | `markdown.test.ts` `C24 gives other schemes no target` | yes - the four schemes plus a drive path and `//host` get no `data-target` and no `href`; the view returns on a missing `data-target` |
| C25 | `markdown.test.ts` `C25 renders an image as a link, never an img` | yes - exact HTML for remote, local and `http:` images, no `<img>` |
| C26 | `pan-zoom.test.ts` `C26 fits the diagram inside the window margin` | yes - fit scale for wide and tall, zoom 1, edges at 16 and 984 px; the four buttons are the walk |
| C27 | `pan-zoom.test.ts` `C27 zooms around the pointer within 25% and 800%` | partly - the anchor is proven on one zoom-in step from the fitted view; on zoom-out the `keepReachable` clamp moves the point under the pointer (own example), and no check states the clamp |
| C28 | `pan-zoom.test.ts` `C28 pans by the drag distance` | yes - screen delta equals the drag (30, -12) away from the clamp |
| C29 | `pan-zoom.test.ts` `C29 steps by 1.25 and stops at the bounds` | yes - ×1.25 in and out, exact 8 and 0.25 after repeated steps, `canZoomIn`/`canZoomOut` at both bounds and at 100%; the buttons read those |
| C30 | `pan-zoom.test.ts` `C30 fit returns to the fitted view` | no - the `wandered` view is built and never used: the test asserts `fittedView(content)` is a constant, which C26 already does, so a "Fit to screen" that did nothing passes; C30 has no walk |
| C31 | walk - scroll a document, open a diagram, press Escape; reopen, press Close | yes - overlay portal, focus returned with `preventScroll`; nothing at the lib layer to test |
| C32 | walk - click a broken diagram's error block | yes - `openDiagram` returns unless `data-state` is `drawn`; a walk fits the component |
| C33 | `diagram.test.ts` `C33 reports every fence when the renderer fails to load` | yes - exact result per fence with the load error |
| C34 | `diagram.test.ts` `C34 every drawn diagram passes through the sanitizer` | builder's row, appended after the round (verify.md step 3: no second Verifier) - fails if the drawer skips `sanitize` (a marking fake) or the real config keeps a forbidden tag |
| C35 | `markdown.test.ts` `C35 never gives two headings one anchor` | builder's row - the Verifier's own example, asserted exactly, plus every anchor unique; red at `3550851`'s parent before `73ed268` |
| C36 | `pan-zoom.test.ts` `C36 zooming out keeps the point under the pointer` | builder's row - the Verifier's example shape, twelve notches to the 25% floor, the screen point held to 6 places; red before `73ed268` |
| C37 | walk - zoom in twice, drag, press Fit to screen | builder's row - walk in `checks.md`: 156% dragged, back to 100% with 16 px each side |
| C38 | walk - open a binary, a too-large and a missing `.md` | builder's row - walk in `checks.md`: three placeholders, no markdown view, no switch |
| C39 | walk - read the broken fence's error block | builder's row - walk in `checks.md`: message, then the source as text in a `pre` |

## Findings

| Finding | Evidence | Fix | Closed |
| --- | --- | --- | --- |
| No test fails if a drawn diagram skips DOMPurify (Landing door 2) | C18's test sanitizes the hostile SVG itself with `SANITIZE_CONFIG`; C11-C13 use pele output, which has nothing to strip; C15's fake `sanitize` is the identity, so `createDiagramDrawer` calling `renderer.sanitize` and `loadDiagramRenderer` passing `SANITIZE_CONFIG` are both unproven (`diagram.ts:66`, `diagram.ts:81`) | assert the drawer returns `sanitize(render(source))` with a fake whose `render` returns a `<script>` and whose `sanitize` marks its output, and assert `(await loadDiagramRenderer()).sanitize(hostile)` strips `script`, `foreignObject`, `style`, `a`, `on*` | `73ed268` - C34: a marking fake proves the drawer returns `sanitize(render(source))`, and the real `loadDiagramRenderer().sanitize` strips `script`, `style`, `foreignObject`, `a` and `on*` |
| Repeated slugs collide with a heading that already ends in `-1` | own example at HEAD: `renderDocument('## Notes\n\n## Notes 1\n\n## Notes\n')` gives `notes`, `notes-1`, `notes-1`; GitHub's rule (the plan's Heading slugs assumption) gives `notes-2` for the third, so `#notes-2` scrolls nowhere and two headings share an anchor. `uniqueSlug` counts per base text, not per used slug (`markdown-links.ts:38`) | track every slug handed out and skip taken ones, as github-slugger does; add `Notes`, `Notes 1`, `Notes` to C19 | `73ed268` - C35: `uniqueSlug` skips every slug already handed out; `Notes`, `Notes 1`, `Notes` gives `notes`, `notes-1`, `notes-2` |
| Wheel zoom-out stops keeping the point under the pointer | own example at HEAD: content 400×100, window 1000×600, pointer (700, 200) on the diagram point (282.6, 8.7); after 4 notches out (zoom 0.41) the point under the pointer is (282.6, -0.9), after 6 (0.26) (315.3, -57.6): `zoomAt` clamps the centre with `keepReachable` (`pan-zoom.ts:69`). C27 proves the anchor only on one zoom-in step from the fit | decide which wins: either `zoomAt` keeps the anchor and only `panBy` clamps, or the clamp becomes a stated rule in C27 with a test at a clamped zoom-out | `73ed268` - C36: `zoomAt` no longer clamps the centre, so the anchor holds down to 25%; only a drag keeps the diagram reachable |
| C30's test passes with a "Fit to screen" that does nothing | `pan-zoom.test.ts` `C30`: `wandered` is only compared to `fittedView`, then the test asserts `fittedView(content)` equals a constant; the button's `setView(fittedView(content))` is unproven and C30 has no walk | add a walk to C30 (zoom and drag, press Fit to screen, back at 100% centred), or extract a `fitTo(view)`-style reset the test drives from `wandered` | `73ed268` - C37: walk zooms to 156%, drags, presses Fit to screen and reads 100% with 16 px each side |
| C10's test runs code production does not use for that decision | `FileTabs.tsx:87` calls `viewerFor` only inside `case 'text'`; `binary`, `too-large`, `missing` and `error` reach their placeholders through `FileBody`'s own switch, so `viewerFor`'s `placeholder`/`error` branches are dead and the test would stay green if `FileBody` sent every `.md` to `MarkdownView` | make `FileBody` branch on `viewerFor(tab.path, content)` for every kind, or drop the dead branches and prove C10 with a walk opening a binary and a too-large `.md` | `73ed268` - C38: `FileBody` decides every kind through `viewerFor`; walk opens a binary, a too-large and a missing `.md` |
| AC 11's "then the fence's source as plain text" has no check | C13's claim and test stop at the message; `MarkdownView.tsx` writes the source into `pre.md-diagram-source`, which nothing proves (C32's walk is about the click) | add the source to C13's claim and a walk step (or a pure helper for the error block with a unit test) | `73ed268` - C39: walk reads the error message, then the fence's source as plain monospace text |

## After this round

The verdict above is the round's own and is kept as it was given; verify.md step 3 has no second
Verifier. On 2026-12-24, on Linux, the author's side checked each finding against the code again:

- **All six findings are closed.** C34, C35 and C36 hold in vitest and C39 in the real app; `FileBody`
  still decides every kind through `viewerFor` (C38), and "Fit to screen" sets the fitted view (C37).
- **C34 is now stronger.** With `loadDiagramRenderer` changed to return the diagram without cleaning
  it, `scripts/smoke-markdown-diagrams.mjs` fails 4 of its 10 checks; the change was thrown away.
- **C18 moved** from vitest to that script, because `jsdom` is out (AD-074).
- **Two defects the round did not find** are fixed in `c2f4974`: a byte order mark hid the first
  heading and the front matter (C40), and an empty front matter took in the document (C41).
