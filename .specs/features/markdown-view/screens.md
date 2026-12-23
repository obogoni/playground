# Markdown View screens

**Verifier**: independent sub-agent (author != verifier)
**Round**: 1
**HEAD**: 360d5ff

| Screen | Compared with | Verdict | Finding |
| --- | --- | --- | --- |
| `captures/orca-review-6.running.png` | `captures/orca-review-6.png` (right-hand document pane below its path line) | diverges | 3 rows differ |

### `captures/orca-review-6.running.png`

Scope: only the capture's right-hand document pane binds (AC 1). The picture's left column (dev harness) and its tab strip and `File Explorer / VS Code / VS 2022 / VS 2026` row are app chrome outside the document area and are not judged. Size check: the capture is scale 1 with a pane about 1076 CSS px wide; the picture is 1288×710 CSS at scale 2 with a document area about 1058 CSS px wide. Body line height is 24 CSS px in both, so the picture is not a resized wider layout. The fixture reproduces only the capture's front matter, title, Scope paragraph and Verdict paragraph. Past that the document text is test content, so the rows below judge how each kind of element is drawn, not its words.

| Element | Result | Picture draws |
| --- | --- | --- |
| pane arrangement: one left-aligned text column (about 30 px left padding, about 190 px right margin) on a flat dark background, scrolling vertically | same | same single column, about 32 CSS px left padding and about 200 CSS px right margin. Note: the background is a warm near-black (`#1a1815`) where the capture's is neutral gray (`#232323`), a shade note |
| editing toolbar row under the path line (¶, H1-H3, B, I, S, lists, task list, quote, link, image, `...`) | same | nothing, as `## Differences from the source` row 1 approves (read-only) |
| text caret in the document (the capture's caret sits before `verified_sha`) | same | no caret. The view is read-only, approved by Differences row 1 |
| strip between the toolbar's place and the document | differs | a full-width bar holding a `Show source` button at the right. The capture's document pane draws no such bar: its source switch is the `<>` icon in the path line, which Differences row 3 places out of scope. AC 2 requires the button, so this probably needs a row in `## Differences from the source` (plan owner's call) rather than a code change |
| front matter: `verified_sha: ae2c70e09f04124b3f92e38c35d71a4c399736f6` as a plain first line | same | an expanded block labelled `▼ Front matter` holding the same value in monospace, as Differences row 2 approves |
| H1 `Review 6 - Gestão de Contratos, Módulo 1`: large bold sans, white, no rule under it | same | same text, weight and size (cap height about 25 CSS px in both), no rule. Note: more space above it (about 60 CSS px after the front matter block) |
| Scope paragraph: copy `Scope: every commit after 9a5ea09 (898cb5a, ae2c70e). Nothing was uncommitted. 898cb5a touches only …`, light gray sans body, 24 px line height | same | same copy and line height. The line breaks after `the test` where the capture breaks after `the test file.`, because the column is slightly narrower (about 815 vs 846 px), a spacing note |
| inline code as tinted chips: monospace on a rounded, slightly lighter background (`hello`, `tipos.ts`, `motivoParaNaoSalvar`, `ROTULO_PRAZO`, `formulario.tsx`, `components/Prazo.tsx`, `auth`) | same | same seven chips, monospace on a rounded tinted background. Note: the picture's code text is about the size of the body text, while the capture's is visibly smaller than the body, and the chip tint is warm brown, not gray |
| second paragraph: body text with inline code chips (`**Settled mid-build:**`, `## Must never`) | same | a body paragraph with the same font and line height. Its text is fixture content: links in purple, underlined, and no chips. The capture draws no links, so it fixes no link style |
| Verdict paragraph: bold lead `Verdict: PASS.` then regular body text and a `## Must never` chip | same | the same bold lead, body text and chip. The copy is shortened (fixture) |
| H2 `Findings` / `Screens`: medium-weight sans, between H1 and body in size, space above | same | H2 `Findings` with the same weight, size and spacing |
| paragraph opening with an inline code chip (`.specs/features/gestao-contratos-modulo1/captures/ does not exist…`) | same | no matching paragraph (fixture content). Chips are already judged in the Scope row, so nothing new is missing |
| bulleted list: filled round bullets, indented, wrapped lines aligned under the item text | same | `• A plain item`, a filled round bullet with the same indent. No item wraps, so wrapped-line alignment is not visible. The picture also draws task boxes above it (AC 6), which the capture does not show |
| bordered table: grid of cell borders on every side, header row on a tinted background with bold labels (`Request / plan clause`, `Running screen`, empty third), generous cell padding, top-aligned cells, inline code chips inside cells | differs | no table in view. The picture ends at a fenced code block with another block cut off at the bottom edge. AC 1 names "bordered tables", so the picture must be retaken with a table on screen (or the fixture changed so one shows in the first screen) |
| floating square button with a layout/panel icon at the bottom right of the document pane | differs | no floating button. The capture's control is not listed in `## Differences from the source`. Either draw it or add a Differences row approving its absence |
| vertical scrollbar at the pane's right edge: thin gray thumb with small arrows at the top and bottom | same | a scrollbar with arrows at the top and bottom. Note: its track is wider and drawn as a visible gutter, and its thumb is a much lighter gray, a shade and width note |
