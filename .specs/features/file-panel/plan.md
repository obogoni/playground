# File panel

**Approved**: 2026-12-23 - user: "sim aprovo o plano. pode criar"

> Build this with **tlc-implement**. Every criterion becomes a check with a proof; nothing under
> the open questions is settled while building.

## Problem

A Ctrl+click on a file path an agent printed in its terminal opens the file outside Playground: the Windows default app, or, for a `.md` with no association, the "Open with" chooser (`src/main/link-opener.ts:124`). Mauro, the fork's owner and only user, reads agent-written plans, specs and reviews dozens of times a day, many outside the worktree (`~/.claude/plans`, the scratchpad). He now avoids the click, because each one sends him to another program, and skips reading what the agent wrote. The Files direction cannot stand in: it hides the terminal, reads only inside the selected worktree (`src/main/file-reader.ts:19`), and needs the file found in its tree. The source gives no number beyond his own "dezenas de vezes".

When this ships, a Ctrl+click on a text file in an agent's terminal opens it in a read-only panel beside that terminal, in Playground, with markdown rendered and its diagrams drawn, and the agent keeps running in view.

## Shape

This reuses the terminal's link detection and gesture (`terminal-link-provider`, `terminal-link-gesture`), `LinkOpener`'s resolution of printed paths and `file://` URLs, the Files direction's `FileContent` and its 1 MB and NUL-byte rules, `CodeViewer`, `MarkdownView` and `FilePlaceholder`; nothing of the Files direction changes. The rules that change what a user sees — what counts as text, the real path that identifies a tab, line and column parsing, the tab list (open, reuse, close, close others, order, per work folder) and the width bounds — run as pure functions in `src/main` and `src/renderer/src/lib`, where vitest reaches them; the components stay thin, as `.specs/codebase/TESTING.md` sets.

1. Ctrl+click over a link -> `TerminalPane` (exists) asks `terminal-link-gesture` (exists): a bare Ctrl press intercepts as today, and a Shift+Ctrl press over a link now intercepts too, marked `external`
2. `TerminalPane` (exists) -> `links:target` (door 1) -> `LinkOpener` (exists) - resolves the printed text against the session's `cwd`, or the `file:` URL, keeps `:line[:col]`, stats it, takes its real path (door 2) and classifies it `text`, `external` or `missing`
3. `external`, or any Shift+Ctrl press -> `links:openPath` or `links:openFileUrl` (exists) - Explorer, the default app or "Open with", exactly as today; `missing` -> the toast `<path> no longer exists`
4. `text` -> `AgentsView` (exists) - hands `{ path, line, col }` to the panel of the session's work folder (`workCwdOf`)
5. `FilePanel` (new) - opens or reuses the tab (door 2), flashes a reused one, and draws the tab strip, the path line and the body
6. `FilePanel` (new) -> `panel:read` (door 1) -> `file-reader` (exists) - reads the absolute path into a `FileContent`; the body is `MarkdownView`, `CodeViewer` or `FilePlaceholder` (exist)
7. out: the panel at the right of the terminal; nothing persists (restoring is `FilePanelRestore`)

```mermaid
flowchart LR
    T["TerminalPane (exists)"] -->|"1. Ctrl / Shift+Ctrl click"| G["terminal-link-gesture (exists)"]
    G -->|"2. links:target"| L["LinkOpener (exists)"]
    L -->|"3. external or Shift+Ctrl"| O["links:openPath / links:openFileUrl (exists)"]
    L -->|"3. missing"| X["Toast (exists)"]
    L -->|"4. text, path, line, col"| A["AgentsView (exists)"]
    A -->|"5. tab of workCwdOf"| P["FilePanel (new)"]
    P -->|"6. panel:read"| R["file-reader (exists)"]
    R -->|"7. FileContent"| P
```

**Changes underneath**

| Front | What changes |
| --- | --- |
| domain | A Ctrl+click on a text file meant "open with the system" (`terminal-links` LINK-09..13); now it means "open in the panel". Folders, binaries, images, PDFs and files over 1 MB keep the old meaning. Read by `TerminalPane` only |
| domain | Shift+Ctrl+click over a link went to the agent; now it opens the link with the system. Over no link it still goes to the agent |
| stored data | nothing - the tabs live in memory until `FilePanelRestore` |
| readers | `AgentsView` gains the panel; the Files direction, `files:read` (still refuses outside the worktree) and the PR comments' `renderMarkdown` do not change |

```mermaid
erDiagram
    WorkFolder ||--o{ PanelTab : "holds"
    Session }o--|| WorkFolder : "workCwdOf"
    PanelTab ||--|| FileContent : "panel:read"
```

New: `PanelTab` (a real path, an optional line and column, a rendered or source view) held per work folder in memory. One-way constraints: a tab's identity is its real path (door 2).

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open : Ctrl+click a text file
    Open --> Open : Ctrl+click another file, or the same one (flash)
    Open --> Open : close a tab while others remain
    Open --> Closed : close the last tab, or Close All
    Open --> Closed : switch to a session whose work folder has no tabs
```

## Surface

None - nothing consumed outside the app. Three IPC channels are added, each with one caller in this repo, and none rejects:

- `links:target` `{ cwd, pathText }` or `{ fileUrl }` → `{ kind: 'text', path, line?, col? }`, `{ kind: 'external' }` or `{ kind: 'missing' }` - the terminal pane; a URL that is not a local `file:` URL is `external`
- `panel:read` `{ path }` (absolute) → `FileContent` (`text`, `binary`, `too-large`, `missing`, `error`) - the file panel; a relative path is `{ kind: 'error' }`
- `panel:reveal` `{ path }` (absolute) → `LaunchResult`, `{ ok: false, error }` when Explorer cannot open - the tab menu

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| 1. A read surface for any absolute path, beside the worktree-bound `files:read` | `panel:read { path } -> FileContent`, same `MAX_VIEW_BYTES` (1 MB) and `BINARY_SNIFF_BYTES` (8000) as `files:read`; `links:target` classifies before anything is read | widening `files:read` to absolute paths: the Files direction relies on it refusing paths outside the worktree (design D2) |
| 2. A tab is identified by its real path | `fs.realpath.native` of the resolved path (long form, no 8.3 names), compared lowercase with `/` separators; the tab shows and copies the real path as `realpath` returns it | the clicked text as identity: `C:\Users\MAUROP~1\x.md` and `C:\Users\mauropaiva\x.md` would be two tabs, and `FilePanelWatch` cannot watch a short-name path (#121) |

- Nothing else in this change is hard to reverse: no stored data, and the IPC channels have one caller each, in this repo.

## Criteria

### S1: A Ctrl+click on a text file opens it beside the agent (P1)

The panel exists, opens from the terminal and reads any text file.

**Acceptance Criteria**

1. WHEN Mauro Ctrl+clicks a printed path or an OSC 8 `file:` URL link to a text file in an agent's terminal THEN the system SHALL show the panel at the right of the terminal, in the Agents direction, with one tab for that file active and its content shown, while the terminal stays visible at the left
   - a file inside the session's worktree → opens; `C:\Users\<user>\.claude\plans\x.md` outside every worktree → opens; `docs\x.md` printed relative → resolved against the session's launch folder, as today
2. The system SHALL count a file as text when it is at most 1,048,576 bytes, its first 8,000 bytes hold no NUL byte, and its extension is none of `.png .jpg .jpeg .gif .webp .bmp .ico .svg .pdf` (case-insensitive)
   - 1,048,576 bytes → text; 1,048,577 → not text; `diagram.SVG` with no NUL → not text; `notes` with no extension → text; a `.ts` with a NUL at byte 7,999 → not text
3. IF the target is a folder or is not text (AC 2) THEN the system SHALL open it as today: a folder in Explorer, a file in its default app or the "Open with" chooser, and open no tab
4. IF the target does not exist THEN the system SHALL show the toast `<path> no longer exists` and open no tab
5. WHEN the panel first opens in a work folder THEN its width SHALL be half of the area beside the session rail (the agents detail area), and dragging its left edge SHALL change it within bounds that keep the terminal and the panel each at least 320 px wide
6. WHEN a tab opens from a click THEN keyboard focus SHALL move to the panel, and a click in the terminal SHALL give the focus back to the terminal
7. WHEN the clicked text ends in `:42` or `:42:7` (or a `file:` URL ends so) THEN a code tab SHALL scroll to line 42 and select it (column 7 placing the cursor), and a `.md` tab SHALL open in Source and do the same
   - `a.ts:42` → line 42; `a.ts:42:7` → line 42, column 7; `a.md:3` → Source, line 3; `a.ts:0` and `a.ts:99999` past the end → the file opens at the top
8. WHEN Mauro Shift+Ctrl+clicks a link THEN the system SHALL open it with the system app exactly as a Ctrl+click did before this feature, text files included, and open no tab; a Shift+Ctrl press over no link SHALL still reach the agent
9. IF a file stops being text between the click and the read (grew past 1 MB, became binary, was deleted) THEN its tab SHALL show the same placeholder the Files direction shows for that `FileContent`
10. WHILE the Files direction is shown, the system SHALL behave exactly as before this feature: its tabs, its `files:read` refusal of paths outside the worktree, and its rendered `.md` tabs
11. WHEN Mauro opens the panel from the terminal THEN the system SHALL show the panel in `captures/orca-review-6.png` (the right-hand pane: tab strip, path line and document), apart from what `## Differences from the source` lists

### S2: Tabs, one per file (P1)

Each file has one tab, and the tabs can be closed the way Orca closes them.

**Acceptance Criteria**

12. WHEN Mauro Ctrl+clicks a file whose tab is already open, spelled the same or differently THEN the system SHALL activate that tab, open no second one, and flash the document: a tint over it that fades out in 1.2 s
    - `C:\Repo\a.md` and `c:/repo/A.md` → one tab; `C:\Users\MAUROP~1\x.md` and `C:\Users\mauropaiva\x.md` → one tab; a printed path and a `file:` URL to the same file → one tab
13. WHEN a new tab opens THEN it SHALL be added at the right end of the strip and become active; the strip SHALL scroll horizontally when the tabs do not fit, and there is no limit on how many tabs are open
14. The panel SHALL give each tab the file's name, its `FileIcon` and the full real path as its tooltip, and SHALL close a tab on its × (aria-label `Close tab`) or a middle-click
15. WHEN Mauro right-clicks a tab THEN the system SHALL show the menu `Close`, `Close Others`, `Close All`, `Copy Path`, `Copy Relative Path`, `Reveal in File Explorer`, in that order
    - `Close Others` is disabled with one tab; `Copy Relative Path` is shown only when the file is inside the session's work folder and copies the path relative to it with `\`; `Copy Path` copies the real path; `Reveal in File Explorer` opens Explorer with the file selected
16. WHEN the active tab closes THEN the tab to its right SHALL become active, or the one to its left when it was last
17. WHEN the last tab closes, by its ×, `Close`, `Close All` or `Close Others` leaving none THEN the panel SHALL disappear and the terminal SHALL take the whole width again

### S3: The path line reads, reloads and switches views (P1)

The line above the document shows where the file is and holds the panel's only buttons.

**Acceptance Criteria**

18. The path line SHALL show the active tab's absolute real path in a monospace font; when it does not fit, the folder part SHALL be cut with `…` and the file name SHALL stay whole
19. WHEN Mauro clicks the path THEN the system SHALL copy the real path and show `File path copied`
20. WHEN Mauro uses `Reload from Disk` (↻, aria-label `Reload from Disk`) THEN the system SHALL read the file again and show its current content, keeping the tab and its view
21. WHILE the active tab is a `.md` or `.markdown`, the path line SHALL show the toggle `Source` (`<>`) and `Preview` (an eye), with the current one pressed; the tab SHALL open in `Preview` (rendered) unless AC 7 applies, and keep its choice until it closes; other files SHALL show no toggle
22. WHEN Mauro uses a link in a rendered `.md` in the panel THEN the system SHALL follow `MarkdownView`'s rules with the file's own folder as the base: an anchor scrolls, a `.md` or text file opens as a panel tab (scrolled to its anchor), `https` opens the browser, a folder or non-text file opens with the system, and a missing one shows `Link target not found: <path>`

### S4: Tabs belong to the work folder (P2)

The panel shows the files of the folder the selected session works in.

**Acceptance Criteria**

23. WHEN Mauro selects a session THEN the panel SHALL show the tabs of that session's work folder (`workCwdOf`: the worktree it follows, else its launch folder), with that folder's active tab and width, or no panel when that folder has no tabs
    - two sessions in one worktree → the same tabs; a session in another worktree → its own tabs, the first set kept for when Mauro comes back
24. IF the selected session is stopped THEN the system SHALL keep its work folder's panel beside the stopped notice
25. WHEN the app restarts THEN the panel SHALL start closed in every work folder (restoring is the `FilePanelRestore` slice)

## Out of scope

| Excluded | Why |
| --- | --- |
| Editing or saving | AD-068: the agent writes, the panel reads |
| The strip's "+" and "…", the right-sidebar toggle, "Changes", "Table of Contents", "Share as artifact", "File actions", Pin Tab, Rename, Move Tab to Split | AD-070: the panel is files only, "nada diferente disso deve ser adicionado no playground" |
| A plain click with a menu of actions (Orca's default) | `terminal-links` gives the plain click to the agent's own interface; the design keeps it |
| Updating a tab when the agent rewrites the file, and striking a deleted one | slice `FilePanelWatch`; until then `Reload from Disk` or reopening reads it again |
| Restoring tabs, views and width on restart | slice `FilePanelRestore` |
| Image, PDF and binary viewers | they open with the system app (design scope) |
| Running Playground on Linux | the owner uses it on Windows; it is tested in the Windows VM |
| A pull request to the upstream (`obogoni/playground`) | owner: only once all four slices work the way he wants; this slice is committed on the fork's branch `feature/file-panel` |
| Opening files into the panel from a tree or a search | not asked; files open from the terminal and from links in a `.md` |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| First width, focus, tab limit | half the detail area; focus to the panel; no limit | as Orca; owner: "Igual ao Orca (Recomendado)" | y |
| Where it is used and verified | Windows; built and unit-tested here, walked in the Windows VM on `127.0.0.1:2222` | owner: "No Windows (Recomendado)"; and "ja tem uma vm windows rodando. poe testar la se for o caso" | y |
| Path line buttons | `Reload from Disk` and the `Source`/`Preview` toggle only | owner: "Reload from Disk" and "Ícones como o Orca (Recomendado)" (AD-070) | y |
| Tab menu | `Close`, `Close Others`, `Close All`, `Copy Path`, `Copy Relative Path`, `Reveal in File Explorer` | owner: "Design + Relative e Reveal (Recomendado)" (AD-070) | y |
| Copy language | English, Orca's labels character for character | the app's copy is English; same as `markdown-view` | y |
| Image and PDF extensions | `.png .jpg .jpeg .gif .webp .bmp .ico .svg .pdf` count as not text | design D2 names images, PDF and `.svg`; the list is the formats a browser shows as images | n |
| Minimum widths | 320 px for the panel and for the terminal | keeps an 80-column terminal readable at 13 px; Orca's split has no stated minimum | n |
| Which tab activates after closing the active one | the one to its right, else the left | the common browser and Orca behaviour | n |
| Reused-tab flash | a 6% tint of the accent over the document, fading in 1.2 s | Orca's `editor-reveal-flash` (`--terminal-pane-locate`, 1.2 s) | n |

**Open questions:** none - all resolved or logged above.

## Differences from the source

| Source shows | Product shows | Confirmed |
| --- | --- | --- |
| The editing toolbar (¶, H1–H3, bold, italic, strike, lists, quote, link, image) and the Rich Editor pencil | nothing for the toolbar; an eye `Preview` in the pencil's place - the view is read-only | y - AD-068, AD-070 |
| `verified_sha: …` as a plain first line | a collapsible "Front matter" block | y - AD-068 |
| The tab strip's "+" (New tab) and "…" (Pane Actions), and the right-sidebar toggle at its end | nothing | y - AD-070 |
| The path line's "Changes", "Table of Contents", "Share as artifact" and "File actions" buttons | nothing | y - AD-070 |
| A floating square layout/panel button at the bottom right of the document pane | nothing | y - AD-069 |
| Orca's window: its sidebar, session list, terminal tabs and status bar | Playground's own Agents direction at the left; only the right-hand pane binds | y - AD-070 |

## Sources

- `.design/painel-de-arquivos.md` - binding - slice `FilePanel`, decisions D2 to D6
- ![orca-review-6](captures/orca-review-6.png) - binding - the right-hand pane: tab strip, path line, document (Orca on this Linux machine, sent by the owner at discovery, 2026-12-23)
- Orca source, `stablyai/orca` commit `821e017c`, read 2026-12-24: labels and behaviour of the strip, the path line, the tab menu, the reuse flash and the split at half width
- `.specs/features/terminal-links/spec.md` - how Ctrl+click and "Open with" work today
- Issue: mrpaiva/playground#2
