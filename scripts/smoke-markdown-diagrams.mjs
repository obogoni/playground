/* Markdown diagrams smoke (markdown-view C11, C18, C34, C39): what reaches the
 * page when a `.md` with mermaid fences opens in a Files tab of the real app.
 * DOMPurify needs a browser, so its proof lives here and not in vitest
 * (AD-074). Hand-run, never in CI (TESTING.md).
 *
 * Run: npx electron-vite build
 *      node scripts/smoke-markdown-diagrams.mjs          (xvfb-run -a on a headless Linux)
 * It launches the BUILT app on a userData and a git repo of its own, in the
 * temp folder (`smoke-app.mjs`), and removes them: no real workspace is touched.
 * Env: SMOKE_KEEP=1 keeps that folder.
 *
 * Two rounds, the same document path both times (MarkdownView -> diagramDrawer
 * -> loadDiagramRenderer -> the page):
 *   1. `pele` as shipped. One fence carries `click A href`, which `pele` draws
 *      as an `<a href>`: the page must not hold it.
 *   2. `pele`'s chunk answered with a module that draws a hostile SVG, through
 *      Electron's own `protocol.handle`. Nothing else is replaced: DOMPurify,
 *      its config and the drawer are the app's.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checklist, clickText, launch, makeHome, REQUIRE, ROOT, until } from './smoke-app.mjs'

const ASSETS = join(ROOT, 'out', 'renderer', 'assets')
const { check, finish } = checklist()

/* ------------------------------------------------------------ the document -- */

const DOC = [
  '# Diagrams',
  '',
  '```mermaid',
  'flowchart LR',
  '  A[Start] --> B{Ok?}',
  '  click A href "https://evil.example/click"',
  '```',
  '',
  '```mermaid',
  'sequenceDiagram',
  '  Alice->>Bob: hi',
  '```',
  '',
  '```mermaid',
  'flowchart LR',
  '  A --> ',
  '```',
  '',
  'The end',
  ''
].join('\n')

const HOSTILE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="20" onload="window.__pwned=1" style="--pele-bg:#fff;color:var(--pele-fg)">' +
  '<script>window.__pwned=2</script>' +
  '<style>* { background: url(https://evil.example/style) }</style>' +
  '<foreignObject><div>html</div><img src="x" onerror="window.__pwned=3"/></foreignObject>' +
  '<a href="https://evil.example/a"><text x="1" y="2">label</text></a>' +
  '<rect x="0" y="0" width="5" height="5" onclick="window.__pwned=4" fill="var(--_bg)"/>' +
  '<path d="M0,0L5,5" onmouseover="window.__pwned=5"/>' +
  '</svg>'

/**
 * `pele/lazy`'s chunk as the built app imports it: the file, and the export
 * that holds the module when the bundler gave it a name of its own.
 */
function peleChunk() {
  const index = readdirSync(ASSETS).find((f) => /^index-.*\.js$/.test(f))
  const imported =
    index &&
    /import\("\.\/(lazy-[^"]+\.js)"\)(?:\.then\(\((\w+)\) => \2\.([\w$]+)\))?/.exec(
      readFileSync(join(ASSETS, index), 'utf8')
    )
  if (!imported) throw new Error(`no import of the pele chunk in ${ASSETS}: build the app first`)
  return { file: imported[1], name: imported[3] ?? null }
}

/* ------------------------------------------------------------------ the app -- */

const serveHostile = (chunk) => `(() => {
  const { net, protocol } = ${REQUIRE}('electron')
  protocol.handle('file', (request) =>
    request.url.endsWith(${JSON.stringify(`/${chunk.file}`)})
      ? new Response(${JSON.stringify(
        `export const renderAsync = async () => ({ svg: ${JSON.stringify(HOSTILE)} })\n` +
          (chunk.name ? `const lazy = { renderAsync }\nexport { lazy as ${chunk.name} }\n` : '')
      )}, { headers: { 'content-type': 'text/javascript' } })
      : net.fetch(request.url, { bypassCustomProtocolHandlers: true }))
  return true
})()`

/** Tree -> the worktree -> Files -> docs/diagrams.md, then every fence settled. */
async function openDocument(page) {
  await until(
    () => page.evaluate(clickText('.sidebar-worktree-branch', 'main')),
    'the worktree row'
  )
  await until(() => page.evaluate(clickText('.topbar-segment', 'Files')), 'the Files segment')
  await until(() => page.evaluate(clickText('.file-tree-mode', 'Folder')), 'the Folder lens')
  await until(() => page.evaluate(clickText('.file-tree-name', 'docs')), 'the docs folder')
  await until(() => page.evaluate(clickText('.file-tree-name', 'diagrams.md')), 'diagrams.md')
  await until(
    () =>
      page.evaluate(`(() => {
        const all = [...document.querySelectorAll('.markdown-doc .md-diagram')]
        return all.length === 3 && all.every((d) => ['drawn', 'error'].includes(d.dataset.state))
      })()`),
    'the diagrams'
  )
  return page.evaluate(`[...document.querySelectorAll('.markdown-doc .md-diagram')].map((d) => ({
    state: d.dataset.state,
    text: d.textContent,
    html: d.innerHTML,
    tags: [...d.querySelectorAll('*')].map((e) => e.tagName.toLowerCase()),
    handlers: [...d.querySelectorAll('*')].flatMap((e) =>
      e.getAttributeNames().filter((n) => /^on/i.test(n))),
    style: d.querySelector('svg')?.getAttribute('style') ?? null
  }))`)
}

const FORBIDDEN = ['script', 'style', 'foreignobject', 'a', 'div', 'img']

async function run() {
  const chunk = peleChunk()
  const { page, main, close } = await launch(
    makeHome({ 'docs/diagrams.md': DOC }, { direction: 'tree' })
  )
  try {
    const raw = await page.evaluate(
      `import(new URL('assets/${chunk.file}', location.href).href)
         .then((chunk) => chunk${chunk.name ? `.${chunk.name}` : ''}.renderAsync(${JSON.stringify(DOC.split('```mermaid\n')[1].split('```')[0])}))
         .then((drawn) => drawn.svg)`
    )
    check(
      'C34 pele itself draws the click link the page must not get',
      raw.includes('<a ') && raw.includes('evil.example')
    )

    const [flow, sequence, broken] = await openDocument(page)
    check(
      'C11 a flowchart and a sequence diagram are drawn in the document',
      flow.state === 'drawn' &&
        sequence.state === 'drawn' &&
        flow.text.includes('Start') &&
        sequence.text.includes('Alice') &&
        flow.tags.includes('text'),
      `${flow.tags.length} and ${sequence.tags.length} elements`
    )
    check(
      'C34 a drawn diagram reaches the page through the sanitizer',
      !flow.tags.includes('a') && !flow.html.includes('evil.example') && flow.text.includes('Start')
    )
    check(
      'C39 a broken fence shows its message, then its source',
      broken.state === 'error' &&
        /^Diagram error: Parse error on line 2/.test(broken.text) &&
        broken.text.endsWith('flowchart LR\n  A --> \n')
    )

    await main.evaluate(serveHostile(chunk))
    await page.evaluate('window.__before = true')
    await page.send('Page.reload', { ignoreCache: true })
    await until(
      () =>
        page
          .evaluate(`!window.__before && document.querySelector('.topbar') !== null`)
          .catch(() => false),
      'the page after the reload'
    )
    await page.evaluate(clickText('.topbar-segment', 'Tree'))
    const hostile = (await openDocument(page))[0]
    check(
      'C18 the hostile diagram is the one drawn',
      hostile.state === 'drawn' && hostile.text.includes('label'),
      hostile.text.slice(0, 80)
    )
    const left = FORBIDDEN.filter((tag) => hostile.tags.includes(tag))
    check(
      'C18 no script, style, foreign content, link or image is left',
      left.length === 0,
      left.join(', ')
    )
    check(
      'C18 no event handler is left',
      hostile.handlers.length === 0,
      hostile.handlers.join(', ')
    )
    check(
      'C18 no address of the hostile diagram is left',
      !hostile.html.includes('evil.example') && !hostile.html.includes('__pwned')
    )
    check(
      'C18 the drawing and its theme variables stay',
      ['svg', 'rect', 'path', 'text'].every((tag) => hostile.tags.includes(tag)) &&
        hostile.style === '--pele-bg:#fff;color:var(--pele-fg)',
      hostile.style ?? 'no style'
    )
    check(
      'C18 nothing of the hostile diagram ran',
      (await page.evaluate('window.__pwned ?? null')) === null
    )
  } finally {
    await close()
  }
}

await run()
finish()
