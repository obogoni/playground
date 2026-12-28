# Markdown View checks

Build: `npm run typecheck`; `npm run lint`
Run unit: `npx vitest run src/renderer/src/lib/markdown.test.ts src/renderer/src/lib/markdown-links.test.ts src/renderer/src/lib/markdown-view.test.ts src/renderer/src/lib/diagram.test.ts src/renderer/src/lib/pan-zoom.test.ts --reporter=verbose`
Run app: `npx electron-vite build && node scripts/smoke-markdown-diagrams.mjs` (`xvfb-run -a` before `node` on a headless Linux)
Plan: `.specs/features/markdown-view/plan.md`

41 checks in 4 slices · 2 one-way doors · 0 open, of which 0 block

## Checks

### S1 - A `.md` tab reads rendered

**C1** - The document renderer draws headings with a `data-anchor`, a GFM table as `<table>`, and inline code as `<code>` (AC 1)
Proof: run unit | ✓ C1 draws headings with an anchor, a table and inline code

**C2** - A `text` file whose path ends in `.md` or `.markdown` (any case) gets the markdown viewer; `a.ts`, `a.txt` and `README` get Monaco (AC 1)
Proof: run unit | ✓ C2 picks the markdown viewer for .md and .markdown only

**C3** - A rendered `.md` in the Files direction matches the document area of `captures/orca-review-6.png` (AC 1)
Proof: browser - open a `.md` with headings, a table, inline code, a task list and a mermaid fence in a Files tab, save `captures/orca-review-6.running.png`

**C4** - "Show source" switches one tab to Monaco and its label to "Show rendered"; another tab keeps its own choice; a closed and reopened tab starts rendered (AC 2)
Proof: run unit | ✓ C4 keeps a view choice per open tab and forgets it on close
Proof: walk - press Show source on a `.md` tab, switch to another `.md` tab and back, close and reopen

**C5** - The rendered document carries no `contenteditable`, `<input>`, `<textarea>` or `<button>`, and the view offers only the source switch (AC 3)
Proof: run unit | ✓ C5 emits nothing editable
Proof: walk - a rendered tab shows no editing toolbar or pencil

**C6** - Raw HTML in a document is escaped text: `<details><summary>x</summary></details>` and `<script>alert(1)</script>` show as their literal characters, with no such tag (AC 4)
Proof: run unit | ✓ C6 shows raw HTML as escaped text

**C7** - Front matter from `---` on line 1 to the next `---` renders as one expanded `<details open>` labelled "Front matter" holding `verified_sha: ae2c70e`, before the heading; a `---` not on line 1 is an `<hr>` (AC 5)
Proof: run unit | ✓ C7 renders line-1 front matter as a Front matter block
Proof: walk - click the Front matter label, it collapses; click again, it expands

**C8** - `- [ ]` and `- [x]` items render as a box with `role="checkbox"`, `aria-checked` `false`/`true`, `aria-disabled="true"`, and no `<input>` (AC 6)
Proof: run unit | ✓ C8 draws task items as read-only boxes

**C9** - A fence with a language Monaco knows (` ```ts `) is marked for colouring with its Monaco id `typescript`; ` ```foo ` stays plain monospace (AC 7)
Proof: run unit | ✓ C9 resolves a fence language against Monaco's languages
Proof: run unit | ✓ C9 marks fenced code with its info language
Proof: walk - a ` ```ts ` block shows coloured tokens, a ` ```foo ` block plain text

**C10** - A `.md` whose content is `binary`, `too-large`, `missing` or `error` gets today's placeholder, not the markdown viewer (AC 8)
Proof: run unit | ✓ C10 keeps the placeholders for a .md that is not text

### S2 - Diagrams draw, and errors stay local

**C11** - A `flowchart LR` and a `sequenceDiagram` in one document both draw as sanitized `<svg>` (AC 9)
Proof: run unit | ✓ C11 draws a flowchart and a sequence diagram
Proof: run app | PASS  C11 a flowchart and a sequence diagram are drawn in the document

**C12** - A drawn diagram's colours are `var(--pele-*)` references, which the view maps to the app's theme tokens, so a theme toggle recolours it (AC 9, AC 10)
Proof: run unit | ✓ C12 keeps the diagram colours as theme variables
Proof: walk - toggle the app theme with a diagram on screen; it takes the new colours

**C13** - A fence with a syntax error yields `Diagram error: ` followed by the renderer's message (`Parse error on line 2…`), and the other fences of the document still draw (AC 11)
Proof: run unit | ✓ C13 reports a broken fence and draws the others

**C14** - A diagram wider than the column is scaled down to the column, with no horizontal scroll bar (AC 12)
Proof: walk - open a `.md` with a 30-node `flowchart LR` in a narrow Files column

**C15** - A document with no `mermaid` fence never calls the diagram renderer's loader; a document with two fences calls it once (AC 13)
Proof: run unit | ✓ C15 loads the diagram renderer only for a mermaid fence

**C16** - `renderMarkdown` output for PR descriptions and comments is unchanged (AC 14)
Proof: run unit | ✓ renders an https link with its address in data-href and no href
Proof: run unit | ✓ never emits an event attribute or an href, and gives data-href to https only

**C17** - A `.md` opened in a diff mode shows the diff, as today (AC 15)
Proof: walk - in Uncommitted mode, open the diff of a changed `.md`

**C18** - The sanitizer removes `<script>`, `<foreignObject>`, `<style>`, `<a>` and every `on*` attribute from a diagram SVG, and keeps `<rect>`, `<path>`, `<text>` and the `style` attribute (Landing 2)
Proof: run app | PASS  C18 the hostile diagram is the one drawn
Proof: run app | PASS  C18 no script, style, foreign content, link or image is left
Proof: run app | PASS  C18 no event handler is left
Proof: run app | PASS  C18 no address of the hostile diagram is left
Proof: run app | PASS  C18 the drawing and its theme variables stay
Proof: run app | PASS  C18 nothing of the hostile diagram ran

### S3 - Links go where they point

**C19** - `[x](#problem)` resolves to the anchor `problem`, which `## Problem` carries; `#nao-existe` matches no heading; slugs lowercase, strip accents and punctuation, turn spaces to `-` and number repeats `-1`, `-2` (AC 16)
Proof: run unit | ✓ C19 slugs headings as GitHub does, accents stripped
Proof: run unit | ✓ C19 classifies a same-file anchor
Proof: walk - click `[x](#problem)` and it scrolls to the heading

**C20** - From `docs/a.md`: `../spec.md` opens tab `spec.md`; `src/foo.ts` opens tab `docs/src/foo.ts`; `spec.md#problem` opens tab `docs/spec.md` at the anchor `problem` (AC 17)
Proof: run unit | ✓ C20 opens a file inside the worktree in a Files tab

**C21** - A relative link that resolves outside the worktree (`../../x.md` from `docs/a.md`) opens with the OS default app through `links:openPath`, with the path relative to the worktree (AC 18)
Proof: run unit | ✓ C21 sends a file outside the worktree to the OS

**C22** - A relative link whose target does not exist shows the toast `Link target not found: <path>` and opens nothing (AC 19)
Proof: run unit | ✓ C22 toasts a missing target and opens nothing

**C23** - An `https:` link opens through `links:openUrl` (AC 20)
Proof: run unit | ✓ C23 sends an https link to the browser

**C24** - `http:`, `javascript:`, `file:` and `mailto:` links carry no target and a click does nothing (AC 21)
Proof: run unit | ✓ C24 gives other schemes no target

**C25** - An image renders as a link to its source and never as `<img>` (AC 22)
Proof: run unit | ✓ C25 renders an image as a link, never an img

### S4 - A diagram opens into a pan and zoom viewer

**C26** - Opening fits the diagram to the window inside a 16 px margin, at zoom 100%; the viewer shows "Zoom out", "Zoom in", "Fit to screen" and "Close" (AC 23)
Proof: run unit | ✓ C26 fits the diagram inside the window margin
Proof: walk - click a drawn diagram; the viewer covers the window with the four buttons

**C27** - The wheel zooms around the pointer, keeping the point under it still, and stays between 25% and 800% (AC 24)
Proof: run unit | ✓ C27 zooms around the pointer within 25% and 800%

**C28** - A drag moves the diagram by the pointer's distance (AC 25)
Proof: run unit | ✓ C28 pans by the drag distance

**C29** - "Zoom in" and "Zoom out" change the zoom by ×1.25 and are disabled at 800% and 25% (AC 26)
Proof: run unit | ✓ C29 steps by 1.25 and stops at the bounds

**C30** - "Fit to screen" returns to zoom 100% centred on the diagram (AC 27)
Proof: run unit | ✓ C30 fit returns to the fitted view

**C31** - "Close" or Escape closes the viewer and the document keeps the scroll position it had (AC 28)
Proof: walk - scroll a document, open a diagram, press Escape; reopen, press Close

**C32** - A fence that failed with "Diagram error" opens nothing on click (AC 29)
Proof: walk - click a broken diagram's error block

**C33** - If the diagram renderer fails to load, every fence shows `Diagram error: ` with the load error and the rest of the document renders (failure mode)
Proof: run unit | ✓ C33 reports every fence when the renderer fails to load

### Appended by the Verifier's round

**C34** - Every drawn diagram is the sanitizer's output: the drawer returns `sanitize(render(source))`, and the real renderer's `sanitize` strips `<script>`, `<foreignObject>`, `<style>`, `<a>` and `on*` from a hostile SVG (Landing 2)
Proof: run unit | ✓ C34 every drawn diagram passes through the sanitizer
Proof: run app | PASS  C34 pele itself draws the click link the page must not get
Proof: run app | PASS  C34 a drawn diagram reaches the page through the sanitizer

**C35** - `## Notes`, `## Notes 1`, `## Notes` get the anchors `notes`, `notes-1`, `notes-2`: no two headings share one (AC 16)
Proof: run unit | ✓ C35 never gives two headings one anchor

**C36** - Zooming out with the wheel keeps the content point under the pointer where it is, down to 25% (AC 24)
Proof: run unit | ✓ C36 zooming out keeps the point under the pointer

**C37** - From a zoomed and dragged view, "Fit to screen" returns to 100% with the diagram 16 px from each side (AC 27)
Proof: walk - zoom in twice, drag, press Fit to screen

**C38** - A `.md` tab whose content is `binary`, `too-large` or `missing` shows today's placeholder, not the markdown view (AC 8)
Proof: walk - open a binary, a too-large and a missing `.md`

**C39** - A broken fence shows `Diagram error: ` with the message, then the fence's source as plain monospace text (AC 11)
Proof: walk - read the broken fence's error block
Proof: run app | PASS  C39 a broken fence shows its message, then its source

### Appended by the review of 2026-12-24

**C40** - A document that starts with a UTF-8 byte order mark renders as the same document without it: its line-1 heading is a heading and its front matter is a block (AC 1, AC 5)
Proof: run unit | ✓ C40 reads a document that starts with a byte order mark

**C41** - `---` right under a line-1 `---` closes an empty front matter; the rest is the document, a later `---` an `<hr>` (AC 5)
Proof: run unit | ✓ C41 closes an empty front matter at the next line

## Coverage

| Set (size) | Member -> proof | Unproven |
| --- | --- | --- |
| Landing doors (2) | `pele` via `pele/lazy` C11 C15 · `dompurify` sanitize C18 | - |
| `FileContent` kinds of a `.md` (5) | `text` C2 · `binary` C10 · `too-large` C10 · `missing` C10 · `error` C10 | - |
| markdown paths (3) | `.md` C2 · `.markdown` C2 · upper case `.MD` C2 | - |
| front matter examples, AC 5 (2) | line-1 block C7 · `---` later is a rule C7 | - |
| fence languages, AC 7 (2) | `ts` C9 · `foo` C9 | - |
| diagram outcomes (4) | drawn C11 · syntax error C13 · loader fails C33 · no fence, no load C15 | - |
| link targets (6) | anchor C19 · file inside C20 · file outside C21 · missing C22 · `https` C23 · other scheme C24 | - |
| other schemes, AC 21 (4) | `http:` C24 · `javascript:` C24 · `file:` C24 · `mailto:` C24 | - |
| AC 17 examples (3) | `../spec.md` C20 · `src/foo.ts` C20 · `spec.md#problem` C20 | - |
| AC 16 examples (2) | `#problem` C19 · `#nao-existe` C19 | - |
| sanitizer removes (5) | `script` C18 · `foreignObject` C18 · `style` element C18 · `a` C18 · `on*` C18 | - |
| viewer controls (7) | Zoom out C29 · Zoom in C29 · Fit to screen C30 · Close C31 · wheel C27 · drag C28 · Escape C31 | - |
| source controls: `orca-review-6.png` (0) | the toolbar and pencil are removed by `## Differences from the source`; the document is C3 | - |

## Swept

- validation: C6, C18, C24, C25
- failure modes: C13, C22, C33
- idempotency: existing - `openFile` focuses an already-open tab instead of opening a second (FXPL-16)
- authorization: existing - main refuses any scheme but http and https in `links:openUrl` (LINK-04), and `files:read` stays confined to the worktree
- concurrency: n/a - each draw writes only into the placeholders of the render it started from; a newer render discards older results
- data lifecycle: C4 - the view choice lives in memory per open tab and is dropped on close; nothing is stored
- dependency failure: C33
- state transitions: C4, C29
- observability: n/a - renderer-only reading view, no logging requirement in the plan

## Handoff

- **Settled mid-build:** 2026-12-23 - user, on the capture's floating layout button: "a gente não precisa desse botão flutuante. acho ele bem ruim até. isso é só mais uma das coisas que me incomodam no orca" - recorded as AD-069 and a `## Differences from the source` row
- **Dispatched:** Verifier round 1 at `360d5ff` - returned (6 findings); screens round 1 at `360d5ff` - returned (3 rows differ); screens round 2 at `3550851`
- **Settled 2026-12-24:** `jsdom` is out (AD-074); C18 and the DOMPurify half of C34 moved from vitest to `scripts/smoke-markdown-diagrams.mjs` - user: "Pode tirar"
- **Boundary:** C1-C33 built at `247eeda` (four commits from `15aa454`); the Verifier's six findings and the screens' bar row fixed at `73ed268`, with C34-C39 appended
- **Abandoned:** running the real Files direction on this Linux machine. Main reports worktree paths in Windows form (`\tmp\...`), so `files:list-dir` fails with `spawn git ENOENT` and `links:probe` (win32 paths) finds nothing. The walk instead used a dev-only harness, `src/renderer/mdv-harness.html` and `src/renderer/src/mdv-harness.tsx`, kept out of git by `.git/info/exclude`. It mounts the real `FileTabs` with a fake `UseFiles` and swaps `api.invoke` for a fake that answers `links:probe` from a fixed file list and records `links:openUrl` and `links:openPath`. It runs in the Electron window of `npm run dev` (renderer CSP included), driven over CDP at 1288×710, scale 2. The real `links:probe`, `links:openPath` and `links:openUrl` in main are unchanged and still need a Windows pass.
- **Walked:** In the harness, opening `docs/review-capture.md` (the capture's front matter, title, Scope paragraph, Verdict, Findings and Screens table, in its order) shows it rendered with the table in view (C3: `captures/orca-review-6.running.png`, 2576×1420, re-saved at `73ed268`). C4: "Show source", at the right end of the tab's File Explorer / VS Code row since `73ed268`, turns the tab into Monaco and the label into "Show rendered", `spec.md` stays rendered, switching back keeps the source, pressing again renders, and closing and reopening starts rendered. C5: the document holds 0 editable, input or button elements, and the bar holds only "Show source". C7: a click on "Front matter" collapses it and a second click expands it. C8: clicking a task box leaves `aria-checked` as it was. C9: the `ts` fence has 27 coloured spans and the `foo` fence has 0. C12: toggling the theme changes a node fill from `rgb(42, 38, 33)` to `rgb(250, 246, 239)`, and the diagrams stay drawn. The first walk found them wiped by React rewriting the document's innerHTML; fixed in `247eeda` before commit. C14: the 30-node flowchart scales to 816 px in an 880 px column, and the scroller's `scrollWidth` equals `clientWidth` (1043). C17: "diff docs/other.md" opens a Monaco diff editor, not the markdown view. C19: "Screens" scrolls the document from 0 to 1081, its maximum. C20: "code" opens `docs/src/foo.ts` in Monaco, "spec" opens `spec.md` rendered, and "spec problem" opens `spec.md` scrolled to `## Problem` (1152); a later visit starts at the top. C21: "outside" calls `links:openPath` with `../outside.md`. C22: "missing file" toasts `Link target not found: docs/gone.md` and opens no tab. C23: "the web" calls `links:openUrl` with `https://example.com/`. C24: the http link is not a link. C26: a click on the flowchart opens a 1288×710 overlay holding Zoom out, Zoom in, Fit to screen and Close, fitted at 100% with 16 px each side. C27: the wheel zooms with the content point under the pointer still (0.2949/0.5005 → 0.2947/0.4997), and stops at 800% with Zoom in disabled and at 25% with Zoom out disabled. C30: "Fit to screen" returns to 100%, 16 px. C29: one step in reads 125%, then two steps out read 80%. C28: an 80×30 px drag moves the diagram by 80×30. C31: Escape closes it and so does Close, with the document's scrollTop 608 before and after. C32: clicking the "Diagram error" block opens nothing. A user reaches all of this from the Files direction: open any `.md` from the tree, or follow a link in a rendered one. After `73ed268`: C4 again - the switch sits in the launcher row (`aria-pressed` false, then true), the document has no bar of its own, and a `.ts` tab has no switch. C36: eight wheel notches out from 100% read 80%, 64%, 51%, 41%, 33%, 26%, 25%, 25%, and the content point under the pointer stays at 0.2949/0.3970 within 0.0071 (under a pixel at 25%). CDP's `mouseWheel` stopped being acknowledged by this Electron window after the drag, so these notches are `WheelEvent`s dispatched on the stage, the same native listener. C37: zoomed to 156% and dragged by 120×80, "Fit to screen" returns to 100% with 16 px left and right, exactly the first fit. C38: `docs/bin.md`, `docs/big.md` and `docs/nope.md` show "Binary file", "Too large to display" and "This file no longer exists", with no markdown view and no switch. C39: the broken fence's block holds `.md-diagram-error` ("Diagram error: Parse error on line 2: ...") then a `<pre class="md-diagram-source">` reading `flowchart LR` / `  A -->` as text (no child elements) in JetBrains Mono.
