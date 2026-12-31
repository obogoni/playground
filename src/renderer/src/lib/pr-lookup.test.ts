import { describe, expect, it } from 'vitest'
import type { PrDetail, PrSearch, PrSummary, PrTarget } from '../../../shared/files'
import {
  EMPTY_LOOKUP,
  joinsRunning,
  landRead,
  landSearches,
  pickPr,
  providersToAsk,
  prsToRead,
  reportedLookup,
  type PrLookupEntry,
  wantPr
} from './pr-lookup'
import { prKey } from './pr-view'

const ADO: PrTarget = { provider: 'azure-devops', org: 'acme', project: 'platform', repo: 'widget' }
const GH: PrTarget = { provider: 'github', owner: 'contoso', repo: 'widget' }

function summary(target: PrTarget, id: number): PrSummary {
  return { target, id, title: `Fix login redirect ${id}`, targetBranch: 'main', isDraft: false }
}

function detail(pr: PrSummary, revision: string): PrDetail {
  return { ...pr, revision, reviewers: [] } as unknown as PrDetail
}

function found(...prs: PrSummary[]): PrSearch {
  return { kind: 'found', prs }
}

function entry(change: Partial<PrLookupEntry>): PrLookupEntry {
  return { ...EMPTY_LOOKUP, ...change }
}

describe('providersToAsk', () => {
  it('skips a rate-limited provider on a reload that happens on its own (FPRG-26, SPRL-02)', () => {
    expect(providersToAsk(entry({ limited: ['github'] }), false)).toEqual({
      ask: ['azure-devops'],
      limited: ['github']
    })
  })

  it('asks every provider again on a reload the user asked for (FPRG-26, SPRL-01)', () => {
    expect(providersToAsk(entry({ limited: ['github'] }), true)).toEqual({
      ask: ['azure-devops', 'github'],
      limited: []
    })
  })

  it('asks the other provider when the rate-limited one is skipped (SCTX-27)', () => {
    const waiting = wantPr(entry({ limited: ['github'] }), 42)
    expect(providersToAsk(waiting, false)).toEqual({
      ask: ['azure-devops'],
      limited: ['github']
    })
  })
})

describe('wantPr', () => {
  it('keeps a reported number in place of the one waiting before it (SCTX-24)', () => {
    const before = entry({ chosen: { target: GH, id: 41 }, wanted: 41 })
    expect(wantPr(before, 42)).toEqual({ ...before, wanted: 42 })
  })

  it('starts with no number waiting (SCTX-24)', () => {
    expect(EMPTY_LOOKUP.wanted).toBeNull()
  })
})

describe('pickPr', () => {
  it('picks the PR by hand and forgets a number waiting (SCTX-25)', () => {
    const after = pickPr(wantPr(EMPTY_LOOKUP, 42), summary(GH, 41))
    expect(after.chosen).toEqual({ target: GH, id: 41 })
    expect(after.shown).toEqual({ target: GH, id: 41 })
    expect(after.wanted).toBeNull()
  })

  it('keeps the hand pick when a later search lists the waiting number (SCTX-25)', () => {
    const picked = pickPr(wantPr(EMPTY_LOOKUP, 42), summary(GH, 41))
    const after = landSearches(picked, { github: found(summary(GH, 41), summary(GH, 42)) }, [])
    expect(after.chosen).toEqual({ target: GH, id: 41 })
    expect(after.shown).toEqual({ target: GH, id: 41 })
    expect(after.wanted).toBeNull()
  })
})

describe('landSearches', () => {
  it("keeps a provider's last answer when it was not asked (FPRG-26)", () => {
    const limitedAnswer: PrSearch = { kind: 'rate-limited', resetAt: 1000 }
    const before = entry({
      searches: { 'azure-devops': found(), github: limitedAnswer },
      limited: ['github']
    })
    const pr = summary(ADO, 7)
    const after = landSearches(before, { 'azure-devops': found(pr) }, ['github'])
    expect(after.searches).toEqual({ 'azure-devops': found(pr), github: limitedAnswer })
    expect(after.limited).toEqual(['github'])
  })

  it('remembers a provider that answered "rate limited" (FPRG-26)', () => {
    const after = landSearches(
      EMPTY_LOOKUP,
      { 'azure-devops': { kind: 'no-remote' }, github: { kind: 'rate-limited', resetAt: 1000 } },
      []
    )
    expect(after.limited).toEqual(['github'])
  })

  it('shows the only PR found, or the one picked among several (FPRA-04)', () => {
    const a = summary(GH, 12)
    const b = summary(GH, 13)
    expect(landSearches(EMPTY_LOOKUP, { github: found(a) }, []).shown).toEqual({
      target: GH,
      id: 12
    })
    expect(
      landSearches(entry({ chosen: { target: GH, id: 13 } }), { github: found(a, b) }, []).shown
    ).toEqual({ target: GH, id: 13 })
    expect(landSearches(EMPTY_LOOKUP, { github: found(a, b) }, []).shown).toBeNull()
  })

  it('keeps showing the last PR when the search stops listing it (edge case)', () => {
    const shown = { target: GH, id: 12 }
    const after = landSearches(
      entry({ shown }),
      { github: { kind: 'none', createUrlAvailable: true } },
      []
    )
    expect(after.shown).toBe(shown)
  })

  it('keeps the reads of the PRs already read, so a refresh does not drop their marks (SPRL-09)', () => {
    const pr = summary(GH, 12)
    const reads = { [prKey(pr)]: { detail: detail(pr, 'a1'), failure: null } }
    const after = landSearches(entry({ reads }), { github: found(pr) }, [])
    expect(after.reads).toBe(reads)
  })

  it('picks the only PR with the waiting number, in place of the pick before (SCTX-24)', () => {
    const before = entry({ chosen: { target: GH, id: 41 }, wanted: 42 })
    const after = landSearches(before, { github: found(summary(GH, 41), summary(GH, 42)) }, [])
    expect(after.chosen).toEqual({ target: GH, id: 42 })
    expect(after.shown).toEqual({ target: GH, id: 42 })
    expect(after.wanted).toBeNull()
  })

  it('keeps the pick and the waiting number when no PR has it yet (SCTX-24)', () => {
    const before = entry({ chosen: { target: GH, id: 41 }, wanted: 42 })
    const after = landSearches(before, { github: found(summary(GH, 40), summary(GH, 41)) }, [])
    expect(after.chosen).toEqual({ target: GH, id: 41 })
    expect(after.shown).toEqual({ target: GH, id: 41 })
    expect(after.wanted).toBe(42)

    const later = landSearches(
      after,
      { github: found(summary(GH, 40), summary(GH, 41), summary(GH, 42)) },
      []
    )
    expect(later.chosen).toEqual({ target: GH, id: 42 })
    expect(later.shown).toEqual({ target: GH, id: 42 })
    expect(later.wanted).toBeNull()
  })

  it('keeps the pick and the waiting number when two PRs have it (SCTX-24)', () => {
    const before = entry({ chosen: { target: GH, id: 41 }, wanted: 42 })
    const after = landSearches(
      before,
      { github: found(summary(GH, 41), summary(GH, 42)), 'azure-devops': found(summary(ADO, 42)) },
      []
    )
    expect(after.chosen).toEqual({ target: GH, id: 41 })
    expect(after.wanted).toBe(42)
  })

  it('leaves nothing picked when two PRs have the waiting number and none was picked (SCTX-24)', () => {
    const before = wantPr(EMPTY_LOOKUP, 42)
    const after = landSearches(
      before,
      { github: found(summary(GH, 42)), 'azure-devops': found(summary(ADO, 42)) },
      []
    )
    expect(after.chosen).toBeNull()
    expect(after.shown).toBeNull()
    expect(after.wanted).toBe(42)
  })
})

describe('prsToRead', () => {
  it('reads every PR the searches found, in the providers order (SPRL-01)', () => {
    const ado = summary(ADO, 7)
    const a = summary(GH, 12)
    const b = summary(GH, 13)
    const prs = prsToRead(
      entry({ searches: { github: found(a, b), 'azure-devops': found(ado) } }),
      []
    )
    expect(prs.map(prKey)).toEqual([prKey(ado), prKey(a), prKey(b)])
  })

  it('also reads the PR on screen when the search no longer lists it, once (edge case)', () => {
    const listed = summary(GH, 12)
    const gone = summary(GH, 9)
    const prs = prsToRead(entry({ searches: { github: found(listed) } }), [gone, listed])
    expect(prs.map(prKey)).toEqual([prKey(listed), prKey(gone)])
  })

  it('reads nothing from a provider in the rate-limit memory (FPRG-26)', () => {
    const prs = prsToRead(
      entry({ searches: { github: found(summary(GH, 12)) }, limited: ['github'] }),
      [summary(GH, 9)]
    )
    expect(prs).toEqual([])
  })
})

describe('landRead', () => {
  const pr = summary(ADO, 7)
  const key = prKey(pr)

  it('stores a detail and clears the last failure', () => {
    const before = entry({
      reads: { [key]: { detail: null, failure: { provider: 'azure-devops', kind: 'auth' } } }
    })
    const fresh = detail(pr, '3')
    const after = landRead(before, pr, { kind: 'ok', detail: fresh })
    expect(after.reads[key]).toEqual({ detail: fresh, failure: null })
  })

  it('keeps the last good detail beside a failure (edge case)', () => {
    const shown = detail(pr, '2')
    const before = entry({ reads: { [key]: { detail: shown, failure: null } } })
    const after = landRead(before, pr, { kind: 'error', message: 'HTTP 500' }, true)
    expect(after.reads[key]).toEqual({
      detail: shown,
      failure: { provider: 'azure-devops', kind: 'error', message: 'HTTP 500' },
      afterWrite: true
    })
  })

  it('remembers a provider whose read answered "rate limited" (FPRG-26)', () => {
    const gh = summary(GH, 12)
    const after = landRead(EMPTY_LOOKUP, gh, { kind: 'rate-limited', resetAt: 1000 })
    expect(after.limited).toEqual(['github'])
    expect(after.reads[prKey(gh)]).toEqual({
      detail: null,
      failure: { provider: 'github', kind: 'rate-limited', resetAt: 1000 }
    })
  })
})

describe('joinsRunning', () => {
  const user = { search: true, userDriven: true }
  const focus = { search: true, userDriven: false }

  it("joins the bar's selection lookup when the mode asks for the same worktree (edge case)", () => {
    expect(joinsRunning({ userDriven: true }, user)).toBe(true)
    expect(joinsRunning({ userDriven: true }, focus)).toBe(true)
  })

  it('asks again when nothing runs for the worktree (SPRL-01)', () => {
    expect(joinsRunning(undefined, user)).toBe(false)
  })

  it('asks again when the running one keeps the rate-limit memory the new one forgets (FPRG-26)', () => {
    expect(joinsRunning({ userDriven: false }, user)).toBe(false)
    expect(joinsRunning({ userDriven: false }, focus)).toBe(true)
  })

  it('never joins a pick or a write, which read one PR without searching', () => {
    expect(joinsRunning({ userDriven: true }, { search: false, userDriven: true })).toBe(false)
    expect(joinsRunning({ userDriven: true }, { ...user, only: [{}] })).toBe(false)
  })

  it('never joins a lookup an agent reported, whoever runs it (SCTX-23)', () => {
    const reported = { search: true, userDriven: false, reported: true }
    expect(joinsRunning({ userDriven: true }, reported)).toBe(false)
    expect(joinsRunning({ userDriven: false }, reported)).toBe(false)
  })

  it('still joins a focus lookup that is not reported (SCTX-23)', () => {
    const plain = { search: true, userDriven: false }
    expect(joinsRunning({ userDriven: true }, plain)).toBe(true)
    expect(joinsRunning({ userDriven: false }, plain)).toBe(true)
  })
})

describe('reportedLookup', () => {
  it('is a search that is not driven by the user, and is reported (SCTX-23)', () => {
    expect(reportedLookup()).toEqual({ search: true, userDriven: false, reported: true })
  })

  it('never joins a search already running, whichever way that one came (SCTX-23)', () => {
    expect(joinsRunning({ userDriven: true }, reportedLookup())).toBe(false)
    expect(joinsRunning({ userDriven: false }, reportedLookup())).toBe(false)
  })

  it('asks only the providers the rate-limit memory does not hold (SCTX-27)', () => {
    const { ask } = providersToAsk(entry({ limited: ['github'] }), reportedLookup().userDriven)
    expect(ask).toEqual(['azure-devops'])
  })
})
