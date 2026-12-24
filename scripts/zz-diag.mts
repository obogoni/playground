import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileVersion, PanelWatcher } from '../src/main/panel-watcher'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const file = join(mkdtempSync(join(tmpdir(), 'd-')), 'plan.md')
writeFileSync(file, 'x'.repeat(2000))
let log: string[] = []
let t0 = 0
let emits = 0
const w = new PanelWatcher({
  schedule: { after: (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) } },
  look: async (p) => { const a = performance.now(); const v = await fileVersion(p); log.push(`look ${Math.round(a - t0)}+${Math.round(performance.now() - a)} ${v?.slice(-40)}`); return v },
  emit: () => { emits++; log.push(`EMIT ${Math.round(performance.now() - t0)}`) }
})
await w.select(file)
const counts: number[] = []
let shown = 0
for (let round = 0; round < 25; round++) {
  await sleep(37 * (round % 13))
  log = []; emits = 0; t0 = performance.now()
  for (let i = 0; i < 5; i++) { writeFileSync(file, 'x'.repeat(2000) + `${round} burst ${i}`); log.push(`write ${Math.round(performance.now() - t0)}`); await sleep(50) }
  await sleep(1300)
  counts.push(emits)
  if (emits !== 1 && shown++ < 2) console.log(`round ${round}\n${log.join('\n')}`)
}
console.log('emits', counts.join(' '))
await w.select(null)
process.exit(0)
