# Markdown View

**Approved**: 2026-12-23 - user: "sim aprovado pode prosseguir"

> Build this with **tlc-implement**. Every criterion becomes a check with a proof; nothing under
> the open questions is settled while building.

## Problem

In the Files direction every `.md` opens as Monaco source. The plans, specs and reviews agents
write - dozens a day, per Mauro (owner of the `mrpaiva/playground` fork) - are read as raw
markdown: tables as pipes, `- [ ]` as brackets, and every ` ```mermaid ` fence as text, so a
diagram is never seen. Reading one rendered means leaving the app (`.design/painel-de-arquivos.md`,
Context and problem). The source gives no measured number beyond "dozens a day".

When this ships, a `.md` opened in a Files tab reads rendered like the Orca capture - headings,
bordered tables, task boxes, drawn diagrams that open into a pan and zoom viewer - with one button
back to the source. The same view is what the side panel (slice `FilePanel`, a later plan) will
host.

## Shape

This reuses `FileTabs`' text tab, the inert rules of `src/renderer/src/lib/markdown.ts`, Monaco's
own colorizer and the existing open channels (`openFile`, `links:openPath`, `links:openUrl`)
instead of a second renderer, highlighter or launcher. Every rule that changes what a reader sees
- what renders, what a link resolves to, what a diagram becomes - runs in `src/renderer/src/lib/`
pure functions, the layer `TESTING.md` unit-tests; the components are hand-verified by convention.

1. a Files tab whose path ends in `.md` or `.markdown` and whose content is `text` -> `FileTabs` (exists) - mounts `MarkdownView` instead of `CodeViewer`
2. `MarkdownView` (new) - holds the per-tab rendered/source switch; source mode mounts `CodeViewer` (exists)
3. `markdown` lib (exists) - gains a document renderer beside `renderMarkdown`: front matter block, heading anchors, task boxes, code fences colorized by Monaco (exists), and each `mermaid` fence left as a placeholder carrying its source
4. `diagram` lib (new) - draws a placeholder's source with `pele` (door 1) through `pele/lazy`, sanitizes the SVG with `DOMPurify` (door 2), or returns the error message
5. a click inside the view -> `markdown-links` lib (new) - classifies the target: same-file anchor, file inside the worktree, file outside, missing, `https`, or nothing
6. out: anchor scrolls; a file target is first checked with `links:probe` (exists); inside -> `use-files` `openFile` (exists) opens a Files tab; outside, or a folder -> `links:openPath` (exists); `https` -> `links:openUrl` (exists); missing -> toast
7. a click on a drawn diagram -> `DiagramViewer` (new) - full-window pan and zoom over the same sanitized SVG

```mermaid
flowchart LR
    T["1. FileTabs (exists)"] --> V["2. MarkdownView (new)"]
    V -- source --> C["2. CodeViewer (exists)"]
    V -- rendered --> M["3. markdown lib (exists)"]
    M -- mermaid fence --> D["4. diagram lib (new), pele (door 1), DOMPurify (door 2)"]
    V -- click --> L["5. markdown-links lib (new)"]
    L --> O["6. links:probe (exists), use-files openFile (exists), links:openPath (exists), links:openUrl (exists)"]
    D -- click on diagram --> Z["7. DiagramViewer (new)"]
```

**Changes underneath**

| Front | What changes |
| --- | --- |
| domain | a Files tab of a `.md` path no longer means "Monaco source"; `FileTabs`' `FileBody` is the only branch on it today |
| stored data | nothing to migrate - the rendered/source switch lives in memory per tab |
| readers | PR descriptions and review comments keep `renderMarkdown` exactly as today (criterion 14); diff tabs of a `.md` keep `DiffViewer` (criterion 15) |

Data: none - renderer-only, nothing stored or persisted.

## Surface

None - nothing consumed outside the renderer. `MarkdownView` takes the document text, its path
relative to the worktree, and the worktree path; the later `FilePanel` plan reuses it.

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| 1. New dependency for diagrams | `"pele": "1.13.0"` (exact pin, as `markdown-it` is), loaded only through `pele/lazy` `renderAsync`, so a document without a `mermaid` fence never loads it | `mermaid` - asynchronous, larger, and a run of XSS advisories including 2026; wins only if diagrams must look exactly like GitHub's |
| 2. New dependency for sanitizing | `"dompurify": "3.5.2"`; every diagram SVG passes `DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } })` with `foreignObject`, `script`, `style` and event-handler attributes forbidden before it touches the DOM | trusting pele's own escaping - `.design/painel-de-arquivos.md` D1 requires a sanitizer in front of every SVG |

- Nothing else in this change is hard to reverse

## Criteria

### S1: A `.md` tab reads rendered (P1)

A markdown file opened in the Files direction shows the rendered document, with a way back to the source.

**Acceptance Criteria**

1. WHEN the user opens a file whose path ends in `.md` or `.markdown` from the Files tree THEN the tab SHALL show it rendered, matching the document area of `.specs/features/markdown-view/captures/orca-review-6.png` (the right-hand pane below its path line): headings, bordered tables, inline code as tinted chips
2. WHEN the user presses the tab's "Show source" button THEN the tab SHALL show the file in Monaco, and the button SHALL read "Show rendered"; pressing it again SHALL return to the rendered view
   - each tab keeps its own choice; closing and reopening the tab starts rendered again
3. WHILE a `.md` tab is rendered the view SHALL offer no way to edit, and no editing toolbar
4. The renderer SHALL show raw HTML in a document as escaped text
   - `<details><summary>x</summary></details>` → the literal characters are visible; `<script>alert(1)</script>` → visible text, nothing runs
5. WHEN a document starts with a YAML front matter block (`---` on line 1 up to the next `---`) THEN the view SHALL show it as one block labelled "Front matter", expanded, that a click on the label collapses and expands
   - `---\nverified_sha: ae2c70e\n---\n# Review` → block with `verified_sha: ae2c70e`, then the heading; a `---` that is not on line 1 → an ordinary horizontal rule
6. The renderer SHALL draw `- [ ]` and `- [x]` list items as unchecked and checked boxes that a click does not toggle
7. The renderer SHALL colour fenced code blocks with a known language through Monaco's colorizer, and show other fences as plain monospace
   - ` ```ts ` → coloured; ` ```foo ` → plain
8. IF a `.md` file is binary, too large or missing THEN the tab SHALL show the placeholder it shows today, not the rendered view

### S2: Diagrams draw, and errors stay local (P1)

A `mermaid` fence becomes a drawn diagram in the app's colours, and a broken one never breaks the page.

**Acceptance Criteria**

9. WHEN a document contains a ` ```mermaid ` fence with valid syntax THEN the view SHALL show the drawn diagram in its place, in the colours of the current theme
   - a `flowchart LR` and a `sequenceDiagram` in one document → both drawn
10. WHEN the user toggles the app theme with a diagram on screen THEN the diagram SHALL take the new theme's colours
11. IF a `mermaid` fence has a syntax error THEN the view SHALL show "Diagram error: " followed by the renderer's message, then the fence's source as plain text, and the rest of the document SHALL render
12. WHILE a diagram is wider than the column the view SHALL scale it down to the column's width, with no horizontal scroll bar
13. IF a document has no `mermaid` fence THEN opening it SHALL not load the diagram renderer
14. The PR descriptions and review comments SHALL render exactly as before this change (`renderMarkdown` output unchanged for the same input)
15. WHEN the user opens a `.md` in a diff mode THEN the tab SHALL show the diff, as today

### S3: Links go where they point (P1)

A click on a link in the document opens its target the way a click in the tree would, or tells the user why not.

**Acceptance Criteria**

16. WHEN the user clicks a link `#<anchor>` THEN the view SHALL scroll to the heading whose slug is `<anchor>`
    - `[x](#problem)` → scrolls to `## Problem`; `#nao-existe` → stays put
17. WHEN the user clicks a relative link to a file inside the worktree THEN the system SHALL open it in a Files tab, as a click in the tree does, for any file type
    - from `docs/a.md`, `[spec](../spec.md)` → `spec.md` tab; `[code](src/foo.ts)` → `docs/src/foo.ts` tab; `[s](spec.md#problem)` → `docs/spec.md` tab, rendered
18. WHEN the user clicks a relative link whose target resolves outside the worktree THEN the system SHALL open it with the OS default app, as a terminal Ctrl+click does
19. IF a relative link's target does not exist THEN the system SHALL show a toast naming the target and open nothing
20. WHEN the user clicks an `https:` link THEN the system SHALL open it in the default browser
21. IF a link has any other scheme (`http:`, `javascript:`, `file:`, `mailto:`) THEN a click SHALL do nothing
22. The renderer SHALL show an image as a link to its source and never load it

### S4: A diagram opens into a pan and zoom viewer (P1)

A click on a drawn diagram opens it over the whole window, where it can be zoomed and moved.

**Acceptance Criteria**

23. WHEN the user clicks a drawn diagram THEN the system SHALL show it in a full-window viewer, fitted to the window, with the buttons "Zoom out", "Zoom in", "Fit to screen" and "Close"
24. WHILE the viewer is open, WHEN the user turns the mouse wheel THEN the diagram SHALL zoom in or out around the pointer, between 25% and 800%
25. WHILE the viewer is open, WHEN the user drags the diagram THEN it SHALL move with the pointer
26. WHEN the user presses "Zoom in" or "Zoom out" THEN the zoom SHALL change by a factor of 1.25, and the button SHALL be disabled at 800% or 25% respectively
27. WHEN the user presses "Fit to screen" THEN the diagram SHALL return to the fitted size and position
28. WHEN the user presses "Close" or Escape THEN the viewer SHALL close and the document SHALL be at the scroll position it had before
29. IF a fence failed with "Diagram error" THEN a click on it SHALL open nothing

## Out of scope

| Excluded | Why |
| --- | --- |
| The side panel beside the terminal | slice `FilePanel`, its own plan |
| Editing or saving a `.md` | owner decision: read-only (AD-068) |
| Local images inside markdown | needs the CSP `img-src` widened; next round in the design |
| Sanitized raw HTML (`<details>`) | next round in the design; escaped for now (D1) |
| Copying a diagram as PNG from the viewer | Orca has it; not asked |
| Remembering rendered/source across tab reopen or restart | owner accepted the default: in memory per tab |
| Live reload and keeping the reading position across rewrites | slice `FilePanelWatch`; the Files tab refreshes as it does today |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| Which files render | paths ending in `.md` or `.markdown` | the two extensions agents and GitHub use | y |
| Default view | rendered on every open | the point of the feature; owner agreed | y |
| Rendered/source memory | per tab, in memory, starts rendered on reopen | owner agreed | y |
| Diff tabs of a `.md` | keep `DiffViewer` | owner agreed | y |
| Code fence colouring | Monaco's colorizer, already bundled | no second highlighter; owner agreed | y |
| Task lists | drawn boxes, not clickable | owner: "concordo com a recomendação" | y |
| Wide diagrams | scaled to the column width, no horizontal scroll | owner: concordo (Q2), with zoom brought in now | y |
| Relative links in the Files direction | any file type inside the worktree opens a Files tab; outside → OS default app; missing → toast | owner: "concordo com a sugestão" | y |
| Pan and zoom viewer controls | as Orca's diagram viewer: full window, starts fitted, wheel zooms around the pointer, drag pans, 25%–800%, step ×1.25, Zoom out / Zoom in / Fit to screen / Close, Escape closes | Orca `pan-zoom-view.ts` (0.25, 8), `image-viewer-zoom.ts` (1.25), `PanZoomImageDialog.tsx` labels || y |
| UI copy language | English, like the rest of the app ("Show source", "Diagram error: ", "Front matter") | every existing label is English || y |
| Heading slugs | lowercase, accents stripped, spaces to `-`, punctuation dropped, `-1`, `-2` for repeats (GitHub's rule) | links written by agents assume GitHub's slugs || y |

**Open questions:** none - all resolved or logged above.

## Differences from the source

| Source shows | Product shows | Confirmed |
| --- | --- | --- |
| The editing toolbar (¶, H1–H3, bold, italic, strike, lists, quote, link, image) and the edit pencil | nothing - the view is read-only | y - AD-068 |
| `verified_sha: …` as a plain first line | a collapsible "Front matter" block | y - AD-068 |
| The side split, its path line and its header icons | not in this plan - slice `FilePanel` | y - AD-068 |
| A floating square layout/panel button at the bottom right of the document pane | nothing - no button floats over the document | y - AD-069 |

## Sources

- Issue: `mrpaiva/playground#1` - feature issue; the PR closes it
- `.design/painel-de-arquivos.md` - binding - slice `MarkdownView`, decisions D1 (inert markdown) and D6 (thin seam in upstream files)
- ![Orca review-6.md](captures/orca-review-6.png) - binding - user: "quero que plyground abra arquivos na lateral assim como neste exemplo do orca" - the rendered document's look (right-hand pane)
- Orca source `stablyai/orca` commit `0e485ac6`, read 2026-12-23 - diagram viewer limits and labels
- [pele 1.13.0 README](https://cdn.jsdelivr.net/npm/pele@1.13.0/README.md) and [pele security](https://pele.run/security), read 2026-12-23 - `pele/lazy`, CSS-variable theming, output without scripts, `sanitize` hook
