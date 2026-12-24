/**
 * Cascadia Mono first, always (INPUT-12): Claude Code's boxed TUI uses corner
 * glyphs (U+23BE/U+23BF) that JetBrains Mono lacks — the browser fallback breaks
 * the grid at any pane width (UAT 2026-08-31: broken maximized, correct narrow;
 * the only variable was the font).
 */
export const TERMINAL_FONT_FAMILY = "'Cascadia Mono', Consolas, 'JetBrains Mono', monospace"
export const TERMINAL_FONT_SIZE = 13

/** The app is shown without the font rather than not at all. */
const FONT_WAIT_MS = 3000

/**
 * Resolves when the web font of the list is in. xterm measures its cell when it
 * opens: with the font still on its way it counts rows of a fallback's height,
 * and the last ones end up below the pane. Only a machine without the first two
 * fonts, such as a Linux one, ever draws with it.
 */
export async function terminalFontReady(
  fonts: Pick<FontFaceSet, 'load'>,
  waitMs = FONT_WAIT_MS
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs)
  })
  const loaded = Promise.all(
    ['400', '700'].map((weight) =>
      fonts.load(`${weight} ${TERMINAL_FONT_SIZE}px 'JetBrains Mono'`, 'W')
    )
  ).catch(() => {})
  await Promise.race([loaded, late])
  clearTimeout(timer)
}
