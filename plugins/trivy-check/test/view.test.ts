// The Trivy panel's models (batch D design §12): the database's age in words, the findings counted by severity worst
// first, why an ignore entry is or is not honoured, a refusal in words, and what a scan means for a completion check.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const { text, view } = loadUi(['lib/text.js', 'lib/view.js'])
const en = text.translator('en')
const ko = text.translator('ko')
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-07T10:00:00Z')

describe('the database’s age', () => {
  it('says today, or how many days ago, and warns past the limit', () => {
    expect(view.dbAge({ updatedAt: new Date(NOW - 3_600_000).toISOString(), stale: false }, NOW, en)).toEqual({ text: en('dbToday'), tone: 'ok' })
    expect(view.dbAge({ updatedAt: new Date(NOW - 9 * DAY).toISOString(), stale: true }, NOW, ko)).toEqual({ text: ko('dbDaysAgo', { n: 9 }), tone: 'warn' })
    expect(view.dbAge(null, NOW, en)).toEqual({ text: en('dbNone'), tone: 'warn' })
  })
})

describe('the findings', () => {
  it('counts them by severity, the worst first, leaving out a severity with none', () => {
    const f = (severity: string) => ({ id: 'x', pkg: 'p', installed: '1', severity, target: 't' })
    expect(view.severityCounts([f('LOW'), f('CRITICAL'), f('LOW'), f('UNKNOWN')])).toEqual([
      ['CRITICAL', 1],
      ['LOW', 2],
      ['UNKNOWN', 1]
    ])
  })
  // Final review M: the pills and the verdict counted only the findings shown; the Host sends every finding's counts
  it('counts from the Host’s totals when a scan carries them', () => {
    const f = (severity: string, isNew?: boolean) => ({ id: 'x', pkg: 'p', installed: '1', severity, target: 't', ...(isNew === undefined ? {} : { isNew }) })
    expect(view.severityCounts([f('HIGH')], { LOW: 5, CRITICAL: 2, HIGH: 300 })).toEqual([
      ['CRITICAL', 2],
      ['HIGH', 300],
      ['LOW', 5]
    ])
    expect(view.verdict({ compared: 'abc', threshold: 'HIGH', findings: [f('HIGH', true)], newAtOrAbove: 120 }, en)).toBe(en('verdictNew', { n: 120, threshold: 'HIGH' }))
    expect(view.verdict({ compared: null, threshold: 'HIGH', findings: [], atOrAbove: 7 }, en)).toBe(en('verdictWhole', { n: 7, threshold: 'HIGH' }))
  })

  it('says what the scan means for a completion check', () => {
    const f = (severity: string, isNew?: boolean) => ({ id: 'x', pkg: 'p', installed: '1', severity, target: 't', ...(isNew === undefined ? {} : { isNew }) })
    expect(view.verdict({ compared: 'abc', threshold: 'HIGH', findings: [f('CRITICAL', true), f('HIGH', false)] }, en)).toBe(en('verdictNew', { n: 1, threshold: 'HIGH' }))
    expect(view.verdict({ compared: 'abc', threshold: 'HIGH', findings: [f('HIGH', false)] }, en)).toBe(en('verdictNoneNew', { threshold: 'HIGH' }))
    expect(view.verdict({ compared: null, threshold: 'HIGH', findings: [f('HIGH'), f('LOW')] }, en)).toBe(en('verdictWhole', { n: 1, threshold: 'HIGH' }))
  })
})

describe('ignore entries', () => {
  it('says why an entry is or is not honoured', () => {
    expect(view.ignoreReason('honoured', en)).toBe(en('igHonoured'))
    expect(view.ignoreReason('unjustified', ko)).toBe(ko('igUnjustified'))
    expect(view.ignoreReason('expired', en)).toBe(en('igExpired'))
    expect(view.ignoreReason('added', en)).toBe(en('igAdded'))
    expect(view.ignoreReason('noBase', en)).toBe(en('igNoBase'))
  })
})

describe('refusals', () => {
  it('words the Host’s codes, the compromised release with its version and advisory, anything else as it came', () => {
    expect(view.problemText('missing', {}, en)).toBe(en('pMissing'))
    expect(view.problemText('compromised', { version: '0.69.4' }, en)).toBe(en('pCompromised', { version: '0.69.4', advisory: 'GHSA-69fq-xp46-6x23' }))
    expect(view.problemText('stale', {}, ko)).toBe(ko('pStale'))
    expect(view.problemText('folder', {}, en)).toBe(en('pFolder'))
    expect(view.problemText('NETWORK: down', {}, en)).toBe(en('problem', { detail: 'NETWORK: down' }))
  })
})

// Plugin results in tabs: the sidebar counts, and Show results opens the findings and the ignore list in a tab
describe('where the panel is drawn', () => {
  it('reads the sidebar, the results’ tab, and the whole panel', () => {
    expect(view.placeOf({ view: 'sidebar' })).toBe('side')
    expect(view.placeOf({ view: 'tab', tab: { key: 'results' } })).toBe('tab')
    for (const ctx of [null, undefined, {}, { view: 'tab' }, { view: 'tab', tab: { key: 'other' } }]) expect(view.placeOf(ctx), JSON.stringify(ctx)).toBe('both')
  })

  it('opens the results under the key the page reads', () => {
    const js = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui', 'panel.js'), 'utf8')
    expect(js).toContain("await bridge.panels.open({ key: 'results', title: t('resultsTab'), hint: 'Trivy' })")
    expect(js).toContain("body.push(place === 'tab' ? null : renderCards(), renderScan(), place === 'side' ? null : renderIgnore(),")
    // The list is cut from the sidebar's view, its counts and verdict are not
    expect(js).toContain("if (place !== 'side') body.push(el('div', { class: 'box' }")
  })
})
