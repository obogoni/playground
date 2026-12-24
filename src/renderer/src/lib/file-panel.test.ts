import { describe, expect, it } from 'vitest'
import { win32 } from 'node:path'
import {
  activeTabOf,
  applyContent,
  closeOtherTabs,
  closeTabs,
  fileNameOf,
  linkBaseOf,
  openInPanel,
  panelActionFor,
  panelLinkAction,
  panelOf,
  panelWidthFor,
  relativeInside,
  revealLine,
  splitPath,
  tabKeyOf,
  tabMenuItems,
  updateTab,
  withPanel,
  type FolderPanel,
  type Panels
} from './file-panel'
import type { PanelTarget } from '../../../shared/panel'
import { classifyLink } from './markdown-links'

/** Opens each path in turn, as consecutive Ctrl+clicks do. */
function opened(...paths: string[]): FolderPanel {
  let panel: FolderPanel | undefined
  paths.forEach((path, index) => {
    panel = openInPanel(panel, { path }, index + 1).panel
  })
  if (!panel) throw new Error('no paths')
  return panel
}

const keys = (panel: FolderPanel | null): string[] => panel?.tabs.map((t) => t.key) ?? []

describe('panelActionFor: Ctrl+click and Shift+Ctrl+click (AC 1, 3, 4, 8)', () => {
  it('C3 sends text to the panel and everything else to the system', () => {
    const text = { kind: 'text' as const, path: 'C:\\r\\a.md', line: null, col: null }
    expect(panelActionFor(text, false)).toBe('panel')
    expect(panelActionFor({ kind: 'external' }, false)).toBe('system')
    expect(panelActionFor({ kind: 'missing' }, false)).toBe('system')
    // Shift+Ctrl: the system app, text included (AC 8).
    expect(panelActionFor(text, true)).toBe('system')
    expect(panelActionFor({ kind: 'external' }, true)).toBe('system')
  })
})

describe('panelWidthFor (file-panel-watch AC 16, AD-071)', () => {
  it('C5 starts at half the area and stops a drag at 320 px for the panel and 420 px for the terminal', () => {
    expect(panelWidthFor(null, 1200)).toBe(600)
    // The window's 1100 px minimum leaves 756: half would take the terminal under 420.
    expect(panelWidthFor(null, 756)).toBe(336)
    expect(panelWidthFor(1000, 1200)).toBe(780)
    expect(panelWidthFor(100, 1200)).toBe(320)
    expect(panelWidthFor(700, 1200)).toBe(700)
    // The narrowest area that fits both, and one that fits neither.
    expect(panelWidthFor(null, 740)).toBe(320)
    expect(panelWidthFor(500, 600)).toBe(300)
  })
})

describe('applyContent: what the disk says about a tab (file-panel-watch)', () => {
  const PLAN = 'C:\\r\\plan.md'
  const key = tabKeyOf(PLAN)
  const text = (value: string): { kind: 'text'; text: string; size: number } => ({
    kind: 'text',
    text: value,
    size: value.length
  })
  const shown = applyContent(opened(PLAN, 'C:\\r\\b.md'), key, text('one'))
  const tabOf = (panel: FolderPanel): FolderPanel['tabs'][number] => panel.tabs[0]

  it('W1 puts the new text in the same tab and view, with no flash', () => {
    const source = updateTab(shown, key, { view: 'source' })
    const next = applyContent(source, key, text('two'))
    expect(tabOf(next)).toMatchObject({ content: { text: 'two' }, view: 'source', flash: 0 })
    expect(next.tabs[1]).toBe(source.tabs[1])
    expect(next.active).toBe(source.active)
  })

  it('W1 gives the same panel back when nothing changed', () => {
    expect(applyContent(shown, key, text('one'))).toBe(shown)
    expect(applyContent(shown, tabKeyOf('C:\\r\\closed.md'), text('x'))).toBe(shown)
  })

  it('W6 shows a placeholder when the file stops being text, and the text when it is back', () => {
    const big = applyContent(shown, key, { kind: 'too-large', size: 2_000_000 })
    expect(tabOf(big)).toMatchObject({ content: { kind: 'too-large' }, deleted: false })
    expect(tabOf(applyContent(big, key, text('one'))).content).toEqual(text('one'))
  })

  it('W9 strikes a missing file and keeps its last content', () => {
    const gone = applyContent(shown, key, { kind: 'missing' })
    expect(tabOf(gone)).toMatchObject({ deleted: true, content: { text: 'one' } })
    expect(applyContent(gone, key, { kind: 'missing' })).toBe(gone)
    // Never read before it went: the placeholder says so (file-panel AC 9).
    const unread = applyContent(opened(PLAN), key, { kind: 'missing' })
    expect(tabOf(unread)).toMatchObject({ deleted: true, content: { kind: 'missing' } })
  })

  it('W9 keeps the last content of a file that cannot be read', () => {
    const locked = { kind: 'error', message: 'EBUSY' } as const
    expect(applyContent(shown, key, locked)).toBe(shown)
    // Nothing to keep: the message is all there is.
    expect(tabOf(applyContent(opened(PLAN), key, locked))).toMatchObject({ content: locked })
  })

  it('W10 lifts the strike when the file is back, the same text included', () => {
    const gone = applyContent(shown, key, { kind: 'missing' })
    expect(tabOf(applyContent(gone, key, text('one')))).toMatchObject({ deleted: false })
    expect(tabOf(applyContent(gone, key, text('new')))).toMatchObject({
      deleted: false,
      content: { text: 'new' }
    })
  })

  it('W12 keeps the tab menu of a struck tab', () => {
    const gone = applyContent(shown, key, { kind: 'missing' })
    expect(tabMenuItems(gone, key, 'C:\\r')).toEqual(tabMenuItems(shown, key, 'C:\\r'))
  })

  it('W8 watches the active tab, and nothing when the panel closed', () => {
    expect(activeTabOf(shown)?.path).toBe('C:\\r\\b.md')
    expect(activeTabOf(undefined)).toBeUndefined()
  })
})

describe('line and view on open (AC 7, AC 21)', () => {
  it('C7 reveals a line only inside the file and opens a markdown tab with a line in source', () => {
    expect(revealLine(42, 100)).toBe(42)
    expect(revealLine(0, 100)).toBeNull()
    expect(revealLine(99999, 100)).toBeNull()
    expect(revealLine(100, 100)).toBe(100)

    const code = openInPanel(undefined, { path: 'C:\\r\\a.ts', line: 42, col: 7 }, 1).panel
    expect(code.tabs[0]).toMatchObject({ view: null, reveal: { line: 42, col: 7, seq: 1 } })

    const md = openInPanel(undefined, { path: 'C:\\r\\a.md', line: 3 }, 1).panel
    expect(md.tabs[0]).toMatchObject({ view: 'source', reveal: { line: 3, col: null } })

    // A line clicked on an open markdown tab moves it to Source too.
    const preview = opened('C:\\r\\b.md')
    const again = openInPanel(preview, { path: 'C:\\r\\b.md', line: 9 }, 5).panel
    expect(again.tabs[0]).toMatchObject({ view: 'source', reveal: { line: 9, seq: 5 } })
  })

  it('C21 opens markdown in preview, keeps a toggled view, and gives other files no toggle', () => {
    const panel = opened('C:\\r\\a.md', 'C:\\r\\b.MARKDOWN', 'C:\\r\\c.ts')
    expect(panel.tabs.map((t) => t.view)).toEqual(['preview', 'preview', null])
    const toggled = updateTab(panel, tabKeyOf('C:\\r\\a.md'), { view: 'source' })
    // Another click on it, with no line, keeps the choice.
    const reused = openInPanel(toggled, { path: 'C:\\r\\a.md' }, 9).panel
    expect(reused.tabs[0].view).toBe('source')
    expect(reused.tabs[1].view).toBe('preview')
  })
})

describe('tab identity and reuse (AC 12, door 2)', () => {
  it('C12 keys a tab by its real path, case and separator blind', () => {
    expect(tabKeyOf('C:\\Repo\\a.md')).toBe(tabKeyOf('c:/repo/A.md'))
    expect(tabKeyOf('C:\\Repo\\a.md')).not.toBe(tabKeyOf('C:\\Repo\\b.md'))
  })

  it('C12 reuses an open tab and bumps its flash', () => {
    const first = openInPanel(undefined, { path: 'C:\\Repo\\a.md' }, 1)
    expect(first.reused).toBe(false)
    expect(first.panel.tabs[0].flash).toBe(0)
    const withOther = openInPanel(first.panel, { path: 'C:\\Repo\\b.ts' }, 2).panel
    const second = openInPanel(withOther, { path: 'c:/repo/A.md' }, 3)
    expect(second.reused).toBe(true)
    expect(second.panel.tabs).toHaveLength(2)
    expect(second.panel.active).toBe(tabKeyOf('C:\\Repo\\a.md'))
    expect(second.panel.tabs[0].flash).toBe(3)
    // The tab keeps the spelling it was opened with.
    expect(second.panel.tabs[0].path).toBe('C:\\Repo\\a.md')
  })
})

describe('tab order (AC 13, AC 14)', () => {
  it('C13 appends a new tab at the end, makes it active and has no limit', () => {
    const panel = opened('C:\\r\\a.ts', 'C:\\r\\b.ts')
    const third = openInPanel(panel, { path: 'C:\\r\\c.ts' }, 3).panel
    expect(keys(third)).toEqual(['c:\\r\\a.ts', 'c:\\r\\b.ts', 'c:\\r\\c.ts'])
    expect(third.active).toBe('c:\\r\\c.ts')

    const many = opened(...Array.from({ length: 50 }, (_, i) => `C:\\r\\f${i}.ts`))
    expect(many.tabs).toHaveLength(50)
    expect(many.tabs[49].path).toBe('C:\\r\\f49.ts')
    expect(many.active).toBe('c:\\r\\f49.ts')
  })

  it('C14 names a tab by the last segment of its real path', () => {
    expect(fileNameOf('C:\\Users\\dev\\.claude\\plans\\x.md')).toBe('x.md')
    expect(fileNameOf('C:/Repo/src/a.ts')).toBe('a.ts')
    expect(fileNameOf('notes')).toBe('notes')
  })
})

describe('tabMenuItems (AC 15)', () => {
  it('C15 lists the tab menu in order with its rules', () => {
    const folder = 'C:\\Repo'
    const two = opened('C:\\Repo\\src\\a.ts', 'C:\\Users\\dev\\x.md')
    const inside = tabMenuItems(two, tabKeyOf('C:\\Repo\\src\\a.ts'), folder)
    expect(inside.map((i) => i.label)).toEqual([
      'Close',
      'Close Others',
      'Close All',
      'Copy Path',
      'Copy Relative Path',
      'Reveal in File Explorer'
    ])
    expect(inside.every((i) => !i.disabled)).toBe(true)

    // Outside the work folder: no Copy Relative Path.
    const outside = tabMenuItems(two, tabKeyOf('C:\\Users\\dev\\x.md'), folder)
    expect(outside.map((i) => i.label)).toEqual([
      'Close',
      'Close Others',
      'Close All',
      'Copy Path',
      'Reveal in File Explorer'
    ])

    // One tab: Close Others is disabled.
    const one = opened('C:\\Repo\\src\\a.ts')
    const lone = tabMenuItems(one, one.active, folder)
    expect(lone.find((i) => i.id === 'close-others')?.disabled).toBe(true)
  })

  it('C15 copies the path relative to the work folder with backslashes', async () => {
    const { relativeInside } = await import('./file-panel')
    expect(relativeInside('C:\\Repo', 'C:\\Repo\\src\\a.ts')).toBe('src\\a.ts')
    expect(relativeInside('c:/repo/', 'C:\\Repo\\src\\a.ts')).toBe('src\\a.ts')
    expect(relativeInside('C:\\Repo', 'C:\\Repository\\a.ts')).toBeNull()
    expect(relativeInside('C:\\Repo', 'C:\\Users\\dev\\x.md')).toBeNull()
  })
})

describe('paths on Linux (AD-073)', () => {
  it('keys, splits and shortens a path that starts at /', () => {
    expect(tabKeyOf('/home/dev/a.md')).not.toBe(tabKeyOf('/home/dev/A.md'))
    expect(tabKeyOf('/home/dev/')).toBe('/home/dev')
    expect(splitPath('/home/dev/a\\b.md')).toEqual({ folder: '/home/dev/', name: 'a\\b.md' })
    expect(relativeInside('/home/dev', '/home/dev/src/a.ts')).toBe('src/a.ts')
    expect(relativeInside('/home/dev', '/home/developer/a.ts')).toBeNull()
    expect(linkBaseOf('/home/dev/plan.md')).toBe('/home/dev')
    expect(linkBaseOf('/plan.md')).toBe('/')
  })
})

describe('closing tabs (AC 16, AC 17)', () => {
  it('C16 activates the right neighbour, else the left, when the active tab closes', () => {
    const panel = { ...opened('C:\\r\\a', 'C:\\r\\b', 'C:\\r\\c'), active: 'c:\\r\\b' }
    expect(closeTabs(panel, ['c:\\r\\b'])?.active).toBe('c:\\r\\c')
    const last = { ...panel, active: 'c:\\r\\c' }
    expect(closeTabs(last, ['c:\\r\\c'])?.active).toBe('c:\\r\\b')
    // An inactive tab closing keeps the active one.
    expect(closeTabs(panel, ['c:\\r\\a'])?.active).toBe('c:\\r\\b')
    expect(keys(closeTabs(panel, ['c:\\r\\a']))).toEqual(['c:\\r\\b', 'c:\\r\\c'])
  })

  it('C17 closes the panel when no tab is left', () => {
    const one = opened('C:\\r\\a.md')
    // × and Close.
    expect(closeTabs(one, [one.active])).toBeNull()
    // Close All.
    const three = opened('C:\\r\\a', 'C:\\r\\b', 'C:\\r\\c')
    expect(closeTabs(three, keys(three))).toBeNull()
    // Close Others keeps the one it was asked on.
    expect(keys(closeOtherTabs(three, 'c:\\r\\a'))).toEqual(['c:\\r\\a'])
    expect(closeOtherTabs(three, 'c:\\r\\a')?.active).toBe('c:\\r\\a')
    // And the folder then has no panel.
    const panels = withPanel(withPanel({}, 'C:\\r', one), 'C:\\r', closeTabs(one, [one.active]))
    expect(panelOf(panels, 'C:\\r')).toBeUndefined()
  })
})

describe('the path line (AC 18)', () => {
  it('C18 splits a path into its folder and its file name', () => {
    expect(splitPath('C:\\a\\b\\c.md')).toEqual({ folder: 'C:\\a\\b\\', name: 'c.md' })
    expect(splitPath('C:\\c.md')).toEqual({ folder: 'C:\\', name: 'c.md' })
  })
})

describe('panelLinkAction (AC 22)', () => {
  // The panel renders `plan.md` from `C:\Repo\docs`: the document path is its
  // name, so `classifyLink` resolves every link against the file's own folder.
  const doc = 'plan.md'
  const text = (path: string): PanelTarget => ({ kind: 'text', path, line: null, col: null })

  it("C22 bases a panel document's links on its own folder, the drive root included", () => {
    expect(linkBaseOf('C:\\Repo\\docs\\plan.md')).toBe('C:\\Repo\\docs')
    expect(linkBaseOf('C:\\README.md')).toBe('C:\\')
    expect(linkBaseOf('c:/repo/docs/plan.md')).toBe('c:/repo/docs')
    // What `links:target` then resolves (main joins the base with the link's text).
    expect(win32.join(linkBaseOf('C:\\Repo\\docs\\plan.md'), '../up.md')).toBe('C:\\Repo\\up.md')
    expect(win32.join(linkBaseOf('C:\\Repo\\docs\\plan.md'), 'other.md')).toBe(
      'C:\\Repo\\docs\\other.md'
    )
    expect(win32.join(linkBaseOf('C:\\README.md'), 'other.md')).toBe('C:\\other.md')
  })

  it("C22 resolves a panel link against the file's folder and decides its action", () => {
    expect(panelLinkAction(classifyLink('#x', doc))).toEqual({ do: 'scroll', anchor: 'x' })

    const sibling = classifyLink('other.md#y', doc)
    expect(sibling).toMatchObject({ kind: 'file', path: 'other.md', anchor: 'y' })
    expect(panelLinkAction(sibling, text('C:\\Repo\\docs\\other.md'))).toEqual({
      do: 'open-panel',
      path: 'C:\\Repo\\docs\\other.md',
      anchor: 'y'
    })

    // Above the file's folder still opens in the panel when it is text.
    const up = classifyLink('../up.md', doc)
    expect(up).toMatchObject({ kind: 'file', path: '../up.md' })
    expect(panelLinkAction(up, text('C:\\Repo\\up.md'))).toEqual({
      do: 'open-panel',
      path: 'C:\\Repo\\up.md',
      anchor: null
    })
    const far = classifyLink('../../x.ts', doc)
    expect(panelLinkAction(far, text('C:\\x.ts'))).toMatchObject({ do: 'open-panel' })

    expect(panelLinkAction(classifyLink('https://example.com/a', doc))).toEqual({
      do: 'open-url',
      url: 'https://example.com/a'
    })

    const image = classifyLink('img/shot.png', doc)
    expect(panelLinkAction(image, { kind: 'external' })).toEqual({
      do: 'open-path',
      pathText: 'img/shot.png'
    })

    const gone = classifyLink('gone.md', doc)
    expect(panelLinkAction(gone, { kind: 'missing' })).toEqual({
      do: 'toast',
      message: 'Link target not found: gone.md'
    })
    expect(panelLinkAction(classifyLink('javascript:alert(1)', doc))).toEqual({ do: 'nothing' })
  })
})

describe('panels by work folder (AC 23)', () => {
  it('C23 keeps one panel per work folder and shares it between its sessions', () => {
    const worktreeA = 'C:\\Repo\\wt-a'
    const worktreeB = 'C:\\Repo\\wt-b'
    let panels: Panels = {}
    // Session 1 in worktree A opens a file.
    panels = withPanel(panels, worktreeA, opened('C:\\Repo\\wt-a\\x.md'))
    // Session 2 in worktree B sees no panel.
    expect(panelOf(panels, worktreeB)).toBeUndefined()
    // It opens its own.
    panels = withPanel(panels, worktreeB, opened('C:\\Repo\\wt-b\\y.ts'))
    // Session 3, also in worktree A (spelled differently), shares A's tabs and width.
    const widened = { ...(panelOf(panels, worktreeA) as FolderPanel), width: 700 }
    panels = withPanel(panels, worktreeA, widened)
    const fromThird = panelOf(panels, 'c:/repo/WT-A')
    expect(keys(fromThird ?? null)).toEqual(['c:\\repo\\wt-a\\x.md'])
    expect(fromThird?.width).toBe(700)
    // Back in B, its set is still there.
    expect(keys(panelOf(panels, worktreeB) ?? null)).toEqual(['c:\\repo\\wt-b\\y.ts'])
  })
})
