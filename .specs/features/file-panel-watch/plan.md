# File panel watch

> Build this with **tlc-implement**. Every criterion becomes a check with a proof; nothing under
> the open questions is settled while building.

**Approved**: 2026-12-23 - user: "Aprovo o plano"
**Changed**: 2026-12-24 - the file is looked at every half second instead of its folder being watched, which changes AC 2 (AD-075) - user: "Trocar"

## Problem

A tab in the file panel beside the agent shows the file as it was when it was opened. Agents rewrite the plans, specs and reviews Mauro is reading while he reads them, so the tab goes stale without saying so: he has to remember to press `Reload from Disk`, and when he forgets he reads and answers an old version. A file the agent deletes or renames still shows as if it were there, until a reload replaces the page with a placeholder and the text he was reading disappears. With the panel open on a 1280 px screen the session header also wraps: the title shrinks to one letter, `Open worktree` breaks onto two lines and the terminal moves 11 px down (walked in the Windows VM, `file-panel` checks `**Walked:**`). The design gives no other evidence.

When this ships, the active tab follows the disk on its own, at the same reading point; a deleted file stays readable with its name struck through until it comes back; an inactive tab catches up when it is shown; and the session header stays on one line beside the panel.

## Shape

This reuses `FileWatcher`'s `Scheduler` and `BATCH_MS`, plus `panel:read`, `use-file-panels`, `FilePanel`, `MarkdownView` and `CodeViewer` from `file-panel`; `files:watch` and the Files direction do not change. The rules that change what a user sees - when a new version of the file counts, the tab's `deleted` mark, where the reading point lands after new content, the header's fit and the width bounds - run as pure functions in `src/main` and `src/renderer/src/lib`, where vitest reaches them; the components stay thin, as `.specs/codebase/TESTING.md` sets.

1. the shown panel's active tab changes, the panel closes, or the Agents direction is left -> `use-file-panels` (exists) sends `panel:watch` (door 1) with the tab's real path, or `null`
2. `panel:watch` -> `PanelWatcher` (new, main) - leaves the previous file and looks at this one (time, size and id) every 500 ms; when a look finds another version, looks again every `BATCH_MS` until two looks agree, and emits `panel:changed` (door 1) `{ path, exists }`
3. `panel:changed` -> `use-file-panels` (exists) - `exists` reads the file again through `panel:read` (exists); not `exists` marks the tab `deleted` and keeps its last content
4. a tab is shown again (made active, or its folder's panel shown) -> `use-file-panels` (exists) reads it through `panel:read`; a `missing` answer marks it `deleted` instead of replacing its content
5. `FilePanel` (exists) - draws the struck-through name; `MarkdownView` and `CodeViewer` (exist) keep the reading point across the new content
6. `AgentsView` (exists) - the session header keeps one line beside the panel; `panelWidthFor` (exists) keeps the terminal at 420 px or more
7. out: the active tab is current; nothing persists (restoring is `FilePanelRestore`)

```mermaid
sequenceDiagram
    participant P as use-file-panels (exists)
    participant W as PanelWatcher (new)
    participant F as the file's stat
    participant R as panel:read (exists)
    participant V as FilePanel / MarkdownView / CodeViewer (exist)
    participant A as AgentsView / panelWidthFor (exist)
    P->>W: 1. panel:watch { path } or null
    W->>F: 2. look every 500 ms
    F-->>W: 2. another version, the same 250 ms later
    W-->>P: 2. panel:changed { path, exists }
    P->>R: 3. exists - read again
    R-->>P: 3. FileContent
    P->>P: 3. not exists - mark deleted, keep content
    P->>R: 4. a tab shown again - read
    P->>V: 5. new content at the same reading point, or the struck name
    P->>A: 6. header on one line, terminal at 420 px or more
```

**Changes underneath**

| Front | What changes |
| --- | --- |
| domain | a panel tab gains `deleted`: true while its file is gone; only `FilePanel` reads it |
| behaviour | `file-panel` AC 20: `Reload from Disk` on a file that is gone keeps the last content and shows a toast instead of the `This file no longer exists` placeholder (AC 11 here) |
| behaviour | `file-panel` AC 5: the terminal's minimum beside the panel goes from 320 px to 420 px, and the first width is capped by it (AD-071, AC 16 here); its test `C5` changes with it |
| stored data | nothing - tabs stay in memory |
| readers | the session header in `AgentsView`, for every session, with or without a panel (AC 14, 15) |

```mermaid
erDiagram
    WorkFolder ||--o| FolderPanel : "shows"
    FolderPanel ||--|{ PanelTab : "holds"
    PanelTab ||--o| PanelWatch : "watched while active and shown"
```

New: `PanelTab.deleted`, and at most one `PanelWatch` in main at a time. One-way constraints: none - memory only.

```mermaid
stateDiagram-v2
    [*] --> Current : opened
    Current --> Current : the file is rewritten - read again
    Current --> Placeholder : the file becomes binary or over 1 MB
    Placeholder --> Current : it is text again
    Current --> Deleted : the file is deleted or renamed away
    Placeholder --> Deleted : the file is deleted
    Deleted --> Current : a file appears again at the path
    Deleted --> [*] : the tab closes
    Current --> [*] : the tab closes
```

## Surface

None - nothing consumed outside the app. One IPC channel and one event are added, each with one caller in this repo, and none rejects:

- `panel:watch` `{ path }` (a tab's real path) or `{ path: null }` → `void` - the file panel; a path that cannot be looked at counts as gone
- event `panel:changed` `{ path, exists }` - sent to the window that asked, at most once per 500 ms look

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| 1. the panel's watch contract | `'panel:watch': { req: { path: string \| null }; res: void }` and the event `'panel:changed': { path: string; exists: boolean }` in `src/shared/ipc-contract.ts`; one watched file at a time, the last request wins | reusing `files:watch` - it watches one worktree recursively and drops what git ignores, so a plan in `~/.claude/plans` or the scratchpad would never arrive, and moving it would change the Files direction |

- Nothing else in this change is hard to reverse

## Criteria

### S1: The active tab follows the disk (P1)

Mauro reads a file while the agent rewrites it, and the tab shows the new version where he was reading.

**Acceptance Criteria**

1. WHEN the file of the active tab of the shown panel is written on disk THEN the tab SHALL show its new content within 1 s of the last write, in the same tab and view, with no flash and no toast
   - the agent saves `plan.md` once → new text within 1 s; the agent writes a temporary file and renames it over `plan.md` → new text within 1 s
2. WHEN several writes to the watched file land less than 250 ms apart THEN the system SHALL read it once, after the last
   - 5 writes 50 ms apart → 1 read; 2 writes 1 s apart → 2 reads; 2 writes 300 ms apart → 1 or 2 reads, the last one always read (AD-075)
3. IF a write in the same folder names another file THEN the system SHALL not read the watched one
   - `plan.md` watched, `plan.md.tmp` written → no read; the file is looked at by its path, so the disk decides the case
4. WHEN new content arrives in `Preview` THEN the block that was at the top of the document's view (heading, paragraph, list, table, code block or diagram) SHALL stay at the top; IF that block is gone THEN the scroll offset SHALL stay as it was, capped at the new end
   - scrolled to `## Findings`, a paragraph added above it → `## Findings` still at the top; scrolled to a paragraph the new version removed → same offset; the new version is shorter than the offset → the end of the document
5. WHEN new content arrives in `Source` or in a code tab THEN the first visible line number SHALL stay the same, capped at the new line count
   - top line 120, 10 lines added at the end → top line 120; top line 120, the file now has 80 lines → the last lines in view
6. IF the file becomes binary or larger than 1 MB THEN the tab SHALL show the existing placeholder (`Binary file`, `Too large`) with its size, and IF it becomes text again THEN it SHALL show the document
7. WHEN the tab was opened through an 8.3 short name (`C:\Users\MAUROP~1\x.md`) THEN updates SHALL arrive, and the main process SHALL stay up (design D3)
8. WHEN the active tab changes, another session's folder is shown, the last tab closes, or the Agents direction is left THEN the system SHALL move the watch to the new active tab or stop it, so that at most one file is watched at any time

### S2: A deleted file stays readable (P1)

The agent deletes or renames the file Mauro is reading, and he keeps the text while the tab says the file is gone.

**Acceptance Criteria**

9. WHEN the file of the active tab is deleted or renamed away THEN within 1 s the tab's name SHALL be struck through and the document SHALL keep the last content it showed, at the same reading point
10. WHEN a file appears again at the path of a struck-through tab THEN within 1 s the strike SHALL go and the tab SHALL show the file's content
11. WHEN Mauro uses `Reload from Disk` on a struck-through tab THEN the tab SHALL keep its content and its strike and the toast SHALL read `<path> no longer exists`
12. WHEN Mauro uses the tab menu on a struck-through tab THEN `Close`, `Close Others`, `Close All`, `Copy Path` and `Copy Relative Path` SHALL work as on any tab, and `Reveal in File Explorer` SHALL show the toast `<path> no longer exists` (the existing `panel:reveal` answer)

### S3: Inactive tabs catch up when shown (P2)

A tab Mauro is not looking at is not watched; it is read again when it comes back.

**Acceptance Criteria**

13. WHEN a tab becomes active (a click on it, a Ctrl+click that reuses it, the next tab after a close) or its folder's panel is shown again (a session of that folder selected, a return to the Agents direction) THEN the system SHALL read it again: new content lands at the same reading point (AC 4, 5), and a missing file strikes the tab and keeps its content (AC 9)

### S4: The session header stays on one line beside the panel (P2)

With the panel open, the header above the terminal keeps its height and the terminal does not move.

**Acceptance Criteria**

14. WHILE a panel is shown THEN the session header SHALL keep one line, as tall as with no panel, at every terminal width the panel allows; the title and the folder SHALL be cut with `…` before any button changes
15. WHEN the header's buttons do not fit with their labels THEN each SHALL show only its icon, with its label as tooltip and `aria-label`, and SHALL show the label again when there is room; `Stop`, which has no icon today, SHALL get the square the session row's stop button draws
16. The panel's width SHALL be half the detail area, at most the area minus 420 px, and a drag of its edge SHALL stop at 320 px for the panel and at 420 px for the terminal (AD-071)
   - area 1200 → 600; area 756 (the window's 1100 px minimum) → 336; drag to 1000 in 1200 → 780; drag to 100 → 320
17. WHEN the panel opens or closes THEN the terminal's top edge SHALL stay at the same height

## Out of scope

| Excluded | Why |
| --- | --- |
| Watching inactive tabs, or several files at once | the design reads them again when they are shown (AC 13); one watch keeps the handle count at one |
| Marking what changed (a diff, a highlight, a badge) | owner: "Nada (Recomendado)" - the content swaps in place, as in Orca and VS Code |
| Live updates in the Files direction's tabs | they belong to `files:watch` and the Files direction, which this slice does not touch |
| Restoring tabs, view and width after a restart | the next slice, `FilePanelRestore` |
| Watching on Linux or macOS | owner: "No Windows (Recomendado)" (`file-panel` Assumptions) |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| A signal when the active tab updates | none: no flash, no toast | owner: "Nada (Recomendado)" | y |
| `Reload from Disk` on a deleted file | keeps the content and the strike, toast `<path> no longer exists` | owner: "Manter conteúdo (Recomendado)" | y |
| The narrow session header | fixed in this slice: one line, title and folder cut first, then icon-only buttons, terminal minimum 420 px | owner: "Sim, nesta fatia (Recomendado)", "Botões viram ícones (Recomendado)", "Mínimo do terminal 420 px (Recomendado)" (AD-071) | y |
| Only the active tab of the shown panel is watched | inactive tabs are read again when shown | design `FilePanelWatch`: "uma aba não ativa muda - é relida quando volta a aparecer" | y |
| Where it is used and verified | Windows; built and unit-tested here, walked in the Windows VM on `127.0.0.1:2222` | as `file-panel`; owner: "No Windows (Recomendado)" | y |
| What is watched | the file itself, looked at every 500 ms (AD-075); before, its folder through `fs.watch` | on Windows a watched folder keeps every folder above it from being renamed (`EPERM`), which stops the agent; owner: "Trocar" | y |
| Batching | two looks `BATCH_MS` (250 ms) apart that agree | inside the 1 s bound; one read for an agent's burst of writes | n |
| Where the strike shows | the tab's name only; the path line and the tooltip keep the real path | the tab is what Mauro scans; the path line stays copyable | n |
| The Agents direction is left | the watch stops; the active tab is read again on return (AC 13) | nothing watched that nobody sees | n |
| The `Stop` icon | the square the session row's stop button draws | the header's other buttons already carry icons; the row's square is the app's stop mark | n |

**Open questions:** none - all resolved or logged above.

## Differences from the source

None - the product matches the source

## Sources

- `.design/painel-de-arquivos.md` slice `FilePanelWatch` and decisions D2, D3, D6 - binding - what updates, what a deletion does, the long-form watch
- `.specs/features/file-panel/plan.md` and its walk (`checks.md` `**Walked:**`) - binding - the panel this extends, AC 5 and AC 20 that change here, the header measured at 1280 px
- `.specs/STATE.md` AD-071 - binding - the terminal minimum and the header's one line
