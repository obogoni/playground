# Markdown View screens

**Verifier**: independent sub-agent (author != verifier)
**Round**: 2
**HEAD**: 3550851

| Screen | Compared with | Verdict | Finding |
| --- | --- | --- | --- |
| `captures/orca-review-6.running.png` | `captures/orca-review-6.png` (right-hand document pane below its path line) | matches | no row differs (round 2; the floating-button row was re-marked after AD-069) |

Note: after round 2, the floating-button row was re-marked `same` without a new picture, because the user approved AD-069 (`## Differences from the source`, commit 5a9d335): no button floats over the document.

### `captures/orca-review-6.running.png`

Scope: only the capture's right-hand document pane binds (AC 1). The picture's left column (dev harness) and its tab strip and `File Explorer / VS Code / VS 2022 / VS 2026` row are app chrome outside the document area and are not judged. Size check: the capture is scale 1 with a pane about 1076 CSS px wide; the picture is 1288×710 CSS at scale 2 with a document area about 1058 CSS px wide. Body line height is 24 CSS px in both, so the picture is not a resized wider layout. The fixture reproduces only the capture's front matter, title, Scope paragraph and Verdict paragraph. Past that the document text is test content, so the rows below judge how each kind of element is drawn, not its words.

| Element | Result | Picture draws |
| --- | --- | --- |
| pane arrangement: one left-aligned text column (about 30 px left padding, about 190 px right margin) on a flat dark background, scrolling vertically | same | same single column, about 32 CSS px left padding and about 200 CSS px right margin. Note: the background is a warm near-black (`#1a1815`) where the capture's is neutral gray (`#232323`), a shade note |
| editing toolbar row under the path line (¶, H1-H3, B, I, S, lists, task list, quote, link, image, `...`) | same | nothing, as `## Differences from the source` row 1 approves (read-only) |
| text caret in the document (the capture's caret sits before `verified_sha`) | same | no caret. The view is read-only, approved by Differences row 1 |
| strip between the toolbar's place and the document | same | round 2: no strip. The document starts right under the app's existing `File Explorer / VS Code / VS 2022 / VS 2026` row. The source switch is now a `<> Show source` button at the right end of that row, outside the document area, with the same `<>` glyph as the capture's header icon. Round 1 had a full-width bar holding the button |
| front matter: `verified_sha: ae2c70e09f04124b3f92e38c35d71a4c399736f6` as a plain first line | same | an expanded block labelled `▼ Front matter` holding the same value in monospace, as Differences row 2 approves |
| H1 `Review 6 - Gestão de Contratos, Módulo 1`: large bold sans, white, no rule under it | same | same text, weight and size (cap height about 25 CSS px in both), no rule. Note: more space above it (about 60 CSS px after the front matter block) |
| Scope paragraph: copy `Scope: every commit after 9a5ea09 (898cb5a, ae2c70e). Nothing was uncommitted. 898cb5a touches only …`, light gray sans body, 24 px line height | same | same copy and line height. The line breaks after `the test` where the capture breaks after `the test file.`, because the column is slightly narrower (about 815 vs 846 px), a spacing note |
| inline code as tinted chips: monospace on a rounded, slightly lighter background (`hello`, `tipos.ts`, `motivoParaNaoSalvar`, `ROTULO_PRAZO`, `formulario.tsx`, `components/Prazo.tsx`, `auth`) | same | same seven chips, monospace on a rounded tinted background. Note: the picture's code text is about the size of the body text, while the capture's is visibly smaller than the body, and the chip tint is warm brown, not gray |
| second paragraph: body text with inline code chips (`**Settled mid-build:**`, `## Must never`) | same | a body paragraph with the same font and line height. Its text is fixture content: links in purple, underlined, and no chips. The capture draws no links, so it fixes no link style |
| Verdict paragraph: bold lead `Verdict: PASS.` then regular body text and a `## Must never` chip | same | the same bold lead, body text and chip. The copy is shortened (fixture) |
| H2 `Findings` / `Screens`: medium-weight sans, between H1 and body in size, space above | same | H2 `Findings` with the same weight, size and spacing |
| paragraph opening with an inline code chip (`.specs/features/gestao-contratos-modulo1/captures/ does not exist…`) | same | no matching paragraph (fixture content). Chips are already judged in the Scope row, so nothing new is missing |
| bulleted list: filled round bullets, indented, wrapped lines aligned under the item text | same | `• A plain item`, a filled round bullet with the same indent. No item wraps, so wrapped-line alignment is not visible. The picture also draws task boxes above it (AC 6), which the capture does not show |
| bordered table: grid of cell borders on every side, header row on a tinted background with bold labels (`Request / plan clause`, `Running screen`, empty third), generous cell padding, top-aligned cells, inline code chips inside cells | same | round 2: the table is in view under H2 `Screens`. It has an outer border and a border between every row and column, a tinted header row (`#24201c` on a `#1a1815` page) and semibold labels `Request / plan clause`, `Running screen` and an empty third header. Cells have generous padding and top-aligned, wrapping text, with chips (`disabled`, `/contratos/novo`) inside them. Note: the columns are proportioned differently (first column wider), and the text in the third column reads `same` as in the capture |
| floating square button with a layout/panel icon at the bottom right of the document pane | same | no floating button. The bottom right of the document area is empty background beside the scrollbar, as Differences row 4 (AD-069) approves: no button floats over the document |
| vertical scrollbar at the pane's right edge: thin gray thumb with small arrows at the top and bottom | same | a scrollbar with arrows at the top and bottom. Note: its track is wider and drawn as a visible gutter, and its thumb is a much lighter gray, a shade and width note |
