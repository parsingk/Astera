// Short resources design §5.9, §6: the Jobs screen says when a Runtime holds new work back. A line at the top for a
// shortage of disk or memory (never for the count of work agents, which is the Runtime working as set), a chip on each
// Job with how many of its work agents wait, and a foot whose "can start" count leaves those out. The same on the
// remote's own app, as "this computer" and with no way to a detail.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JobsView, ScheduleCard } from './JobsView'
import type { JobRow, JobTask, OrchSnapshot } from '../../../core/types'
import type { Hold } from '../../../core/remote/limits'
import { ko } from '../../../core/i18n/messages/ko'
import { en } from '../../../core/i18n/messages/en'
import { ja } from '../../../core/i18n/messages/ja'
import { es } from '../../../core/i18n/messages/es'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key) })
}))

const GIB = 1024 ** 3
const k = (key: string, p?: Record<string, unknown>): string => (p ? `${key}${JSON.stringify(p)}` : key).replace(/"/g, '&quot;')

const task = (id: string, status: JobTask['status']): JobTask => ({ id, title: id, status, deps: [], openGates: 0 }) as unknown as JobTask
const row = (over: Partial<JobRow>): JobRow =>
  ({ id: 'r1', objective: 'ship it', outcome: 'running', done: 0, total: 1, eventCount: 1, sharesProjectFolder: false, tasks: [], ...over }) as JobRow

const snapshot: OrchSnapshot = {
  runs: [
    row({ id: 'run_a', objective: 'promo', tasks: [task('a1', 'ready'), task('a2', 'ready'), task('a3', 'ready'), task('a4', 'pending')] }),
    row({ id: 'job_b', foldedRunId: 'run_b', objective: 'thumbs', tasks: [task('b1', 'ready'), task('b2', 'completed')] }),
    row({ id: 'run_c', objective: 'docs', tasks: [task('c1', 'ready')] })
  ],
  projectFolderBusy: false
}

const render = (over: Partial<React.ComponentProps<typeof JobsView>> = {}): string =>
  renderToStaticMarkup(
    React.createElement(JobsView, {
      snapshot,
      hostGate: null,
      stall: null,
      hasProject: true,
      canOpenSession: () => false,
      onOpenSession: () => {},
      onOpenRun: () => {},
      onNewRun: () => {},
      onPauseRun: () => {},
      onResumeRun: () => {},
      onDeleteRun: () => {},
      onRestartCoordinator: () => {},
      ...over
    })
  )

const DISK: Hold = { why: 'disk', free: 3.25 * GIB, keep: 5 * GIB }
const MEMORY: Hold = { why: 'memory', total: 16 * GIB, available: 0.55 * GIB, keepPercent: 5 }
const LIMIT: Hold = { why: 'limit', limit: 6, open: 6 }

/** The top line, from its opening tag to its end. */
const topLine = (html: string): string => html.split('<div class="jobs-hold"')[1]!.split('</div>')[0]!
/** Each Job card, in order. */
const cards = (html: string): string[] => html.split(/<div class="jobs-run(?=[ "])/).slice(1)
/** A card's head: what stands on its title line. */
const head = (card: string): string => card.split('class="jobs-run-head"')[1]!.split('class="jobs-bar"')[0]!
/** A card's foot counts as `label n`. */
const foot = (card: string): string => card.split('class="jobs-foot"')[1] ?? ''
const chip = (card: string): string | undefined => head(card).match(/<span class="jobs-ordinal jobs-held[^>]*>.*?<\/span>/)?.[0]

describe('JobsView: the line at the top while a Runtime is short', () => {
  it('a paired Runtime short of disk: its name, what is left, and the way to its detail', () => {
    const line = topLine(render({ remote: true, hold: DISK, holdName: 'build-box', onHoldDetails: () => {} }))
    expect(line).toContain(`<span role="status">${k('jobs.hold.disk', { name: 'build-box' })}`)
    expect(line).toContain(`· ${k('settings.remote.now.diskFree', { free: 3.2 })}`)
    expect(line).toMatch(/<button[^>]*>jobs\.hold\.details<\/button>/)
  })

  it('the button stands outside what a reader is told changed', () => {
    const line = topLine(render({ remote: true, hold: DISK, holdName: 'build-box', onHoldDetails: () => {} }))
    const said = line.split('<span role="status">')[1]!.split('<button')[0]!
    expect(said).not.toContain('jobs.hold.details')
    expect(line.indexOf('</span><button')).toBeGreaterThan(0)
  })

  it('short of memory: what is used of the whole, the used to a tenth', () => {
    const line = topLine(render({ remote: true, hold: MEMORY, holdName: 'build-box', onHoldDetails: () => {} }))
    expect(line).toContain(k('jobs.hold.memory', { name: 'build-box' }))
    expect(line).toContain(`· ${k('settings.remote.now.memoryOf', { used: 15.4, total: 16 })}`)
  })

  it('on the remote\u2019s own app it is this computer, with no way to a detail', () => {
    const disk = topLine(render({ hold: DISK }))
    expect(disk).toContain('<span role="status">jobs.hold.disk.here')
    expect(disk).toContain(`· ${k('settings.remote.now.diskFree', { free: 3.2 })}`)
    expect(disk).not.toContain('<button')
    expect(topLine(render({ hold: MEMORY }))).toContain('<span role="status">jobs.hold.memory.here')
  })

  it('carries a mark that is not colour', () => {
    expect(topLine(render({ hold: DISK }))).toMatch(/<svg[^>]*aria-hidden="true"/)
  })

  // Remote update design §6: news, not a shortage
  it('a remote about to change its version: in the tone of news, with its mark and the way to its detail', () => {
    const html = render({ hold: { why: 'update', version: '1.6.0' }, holdName: 'build-box', onHoldDetails: () => {} })
    expect(html).toContain('class="jobs-hold is-info"')
    expect(html).toContain(k('jobs.hold.update', { name: 'build-box' }))
    expect(html).toContain('jobs.hold.details')
    expect(html).toContain('lucide-clock')
    expect(html).not.toContain('jobs-hold-figure')
    // Said in the view with no Job too: a Job made now would wait
    expect(render({ snapshot: { runs: [], projectFolderBusy: false }, hold: { why: 'update', version: '1.6.0' }, holdName: 'build-box' })).toContain('jobs-hold is-info')
  })

  it('its chip is plain, with the reason as its title', () => {
    const html = render({ hold: { why: 'update', version: '1.6.0' }, held: { run_a: 2 }, holdName: 'build-box' })
    expect(html).toContain('title="jobs.held.why.update"')
    expect(html).not.toContain('is-short')
  })

  it('this computer’s own app says nothing of it: a change is not made while it is open', () => {
    expect(render({ hold: { why: 'update', version: '1.6.0' } })).not.toContain('jobs-hold')
  })

  it('work that waits for a place among those that run at once draws no line, and neither does nothing held', () => {
    expect(render({ hold: LIMIT, held: { run_a: 2 } })).not.toContain('class="jobs-hold"')
    expect(render({ hold: null })).not.toContain('class="jobs-hold"')
    expect(render()).not.toContain('class="jobs-hold"')
  })

  it('stands above the line that says nothing moves, and in the view with no Job too', () => {
    const stall = { kind: 'unresponsive' as const }
    const list = render({ hold: DISK, stall })
    expect(list.indexOf('class="jobs-hold"')).toBeGreaterThan(0)
    expect(list.indexOf('class="jobs-hold"')).toBeLessThan(list.indexOf('class="jobs-stall"'))
    const empty = render({ snapshot: { runs: [], projectFolderBusy: false }, hold: DISK, stall })
    expect(empty).toContain('class="jobs-empty"')
    expect(empty.indexOf('class="jobs-hold"')).toBeLessThan(empty.indexOf('class="jobs-stall"'))
    expect(empty.indexOf('class="jobs-hold"')).toBeGreaterThan(0)
  })
})

describe('JobsView: the chip on a Job whose work agents wait', () => {
  it('says how many wait, in the danger tone with a mark and the reason as its title, for a shortage', () => {
    const html = render({ hold: DISK, held: { run_a: 2 } })
    const c = chip(cards(html)[0]!)!
    expect(c).toContain('class="jobs-ordinal jobs-held is-short"')
    expect(c).toContain('title="jobs.held.why.disk"')
    expect(c).toContain(k('jobs.held', { n: 2 }))
    expect(c).toMatch(/<svg[^>]*aria-hidden="true"/)
    expect(chip(cards(render({ hold: MEMORY, held: { run_a: 1 } }))[0]!)).toContain('title="jobs.held.why.memory"')
  })

  it('is a plain chip with how many run at once as its title when the count holds it', () => {
    const c = chip(cards(render({ hold: LIMIT, held: { run_a: 2 } }))[0]!)!
    expect(c).toContain('class="jobs-ordinal jobs-held"')
    expect(c).toContain(`title="${k('jobs.held.why.limit', { n: 6 })}"`)
    expect(c).toContain(k('jobs.held', { n: 2 }))
    expect(c).not.toContain('<svg')
  })

  it('a reason this version cannot read leaves the chip with its count and no title', () => {
    const c = chip(cards(render({ hold: null, held: { run_a: 1 } }))[0]!)!
    expect(c).toContain('class="jobs-ordinal jobs-held"')
    expect(c).not.toContain('title=')
    expect(c).not.toContain('sr-only')
  })

  // Final review, Minor 8: a title is reached by a pointer alone. The chip is not a stop for the keyboard, so the reason
  // is also in it as text a screen reader says after the count; the count being full has no line at the top to say it
  it('says the reason after the count for a reader, where the pointer has the title', () => {
    const limit = cards(render({ hold: LIMIT, held: { run_a: 2 } }))[0]!
    expect(head(limit)).toContain(`${k('jobs.held', { n: 2 })}<span class="sr-only"> ${k('jobs.held.why.limit', { n: 6 })}</span></span>`)
    const disk = cards(render({ hold: DISK, held: { run_a: 1 } }))[0]!
    expect(head(disk)).toContain(`${k('jobs.held', { n: 1 })}<span class="sr-only"> jobs.held.why.disk</span></span>`)
  })

  it('a Job row that shows its one Run is looked up by that Run', () => {
    const html = render({ hold: DISK, held: { run_b: 1 } })
    expect(chip(cards(html)[0]!)).toBeUndefined()
    expect(chip(cards(html)[1]!)).toContain(k('jobs.held', { n: 1 }))
    expect(chip(cards(render({ hold: DISK, held: { job_b: 1 } }))[1]!)).toBeUndefined()
  })

  it('a Job with none waiting, or a count that is no count, has no chip', () => {
    const html = render({ hold: DISK, held: { run_a: 0, run_c: -1 } })
    for (const card of cards(html)) expect(chip(card)).toBeUndefined()
    for (const card of cards(render({ hold: DISK }))) expect(chip(card)).toBeUndefined()
  })

  it('a round under a Job that ran more than once carries its own chip', () => {
    const nested: OrchSnapshot = {
      runs: [row({ id: 'job_n', objective: 'nightly', schedule: { kind: 'interval', minutes: 60 }, children: [row({ id: 'run_n1', tasks: [task('n1', 'ready')] }), row({ id: 'run_n2' })] })],
      projectFolderBusy: false
    }
    const html = render({ snapshot: nested, hold: LIMIT, held: { run_n1: 1 } })
    const kids = html.split('class="jobs-tmpl-kids"')[1]!
    expect(chip(cards(kids)[0]!)).toContain(k('jobs.held', { n: 1 }))
    expect(chip(cards(kids)[1]!)).toBeUndefined()
  })
})

// Final review (declined: a folded card): a Job that ran more than once folds its rounds away, and with them the chip
// of a round that waits. Folded, its own line says how many of its rounds' work agents wait; open, the rounds say it
describe('ScheduleCard: a Job that ran more than once, folded', () => {
  const nested = row({
    id: 'job_n',
    objective: 'nightly',
    schedule: { kind: 'interval', minutes: 60 } as JobRow['schedule'],
    children: [row({ id: 'run_n1', tasks: [task('n1', 'ready')] }), row({ id: 'run_n2', tasks: [task('n2', 'ready')] }), row({ id: 'run_n3' })]
  })
  const held: Record<string, number> = { run_n1: 1, run_n2: 2 }
  const draw = (open: boolean, over: Partial<React.ComponentProps<typeof ScheduleCard>> = {}): string =>
    renderToStaticMarkup(
      React.createElement(ScheduleCard, {
        run: nested,
        open,
        onToggle: () => {},
        collapsed: new Set<string>(),
        onToggleChild: () => {},
        nowMs: 0,
        canOpenSession: () => false,
        onOpenSession: () => {},
        onOpenRun: () => {},
        heldOf: (r: JobRow) => held[r.id] ?? 0,
        heldWhy: 'why',
        heldShort: false,
        isAway: () => false,
        ...over
      })
    )
  const ownLine = (html: string): string => html.split('class="jobs-run-head"')[1]!.split('class="jobs-tmpl-kids"')[0]!

  it('says on its own line how many of its rounds\u2019 work agents wait, with the reason', () => {
    const line = ownLine(draw(false))
    expect(line).toContain('class="jobs-ordinal jobs-held"')
    expect(line).toContain('title="why"')
    expect(line).toContain(`${k('jobs.held', { n: 3 })}<span class="sr-only"> why</span>`)
  })

  it('in the danger tone with its mark for a shortage', () => {
    const line = ownLine(draw(false, { heldShort: true }))
    expect(line).toContain('class="jobs-ordinal jobs-held is-short"')
    expect(line).toMatch(/<svg[^>]*aria-hidden="true"/)
  })

  it('open, the rounds say it and its own line does not say it twice', () => {
    const html = draw(true)
    expect(ownLine(html)).not.toContain('jobs-held')
    expect(html.split('class="jobs-tmpl-kids"')[1]).toContain(k('jobs.held', { n: 1 }))
  })

  it('with no round waiting there is no chip', () => {
    expect(ownLine(draw(false, { heldOf: () => 0 }))).not.toContain('jobs-held')
  })
})

describe('JobsView: the foot counts what can start now', () => {
  /** The foot's count of Tasks that can start, as it is drawn; undefined when the foot does not say it. */
  const ready = (card: string): string | undefined =>
    foot(card)
      .split('class="jobs-count"')
      .find((c) => c.includes('<title>jobs.state.ready</title>'))
      ?.match(/<span>(\d+)<\/span>/)?.[1]

  it('with nothing held, every ready Task', () => {
    expect(ready(cards(render())[0]!)).toBe('3')
  })

  it('less the ones that wait', () => {
    expect(ready(cards(render({ hold: DISK, held: { run_a: 2 } }))[0]!)).toBe('1')
  })

  it('left out when every ready Task waits, and never below nothing', () => {
    const all = cards(render({ hold: DISK, held: { run_a: 3 } }))[0]!
    expect(foot(all)).not.toContain('jobs.state.ready')
    expect(foot(all)).toContain('jobs.state.pending')
    expect(foot(cards(render({ hold: DISK, held: { run_a: 9 } }))[0]!)).not.toContain('jobs.state.ready')
  })

  it('another Job\u2019s count is its own', () => {
    expect(ready(cards(render({ hold: DISK, held: { run_a: 2 } }))[2]!)).toBe('1')
  })
})

describe('the words and the rules', () => {
  it('every sentence is there in the four languages', () => {
    const keys = ['jobs.hold.disk', 'jobs.hold.memory', 'jobs.hold.disk.here', 'jobs.hold.memory.here', 'jobs.hold.details', 'jobs.held', 'jobs.held.why.disk', 'jobs.held.why.memory', 'jobs.held.why.limit'] as const
    for (const m of [ko, en, ja, es] as Array<Record<string, string | undefined>>) for (const key of keys) expect((m[key] ?? '').length, key).toBeGreaterThan(0)
  })

  it('the line and the chip are styled, the chip in the danger tone only for a shortage', () => {
    const css = readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8')
    expect(css).toMatch(/\.jobs-hold\s*\{[^}]*var\(--danger/)
    expect(css).toMatch(/\.jobs-held\.is-short\s*\{[^}]*var\(--danger/)
    expect(css).toMatch(/\.jobs-hold\s+button:focus-visible/)
  })

  // Real check: in the narrow sidebar the sentence broke inside its last word and left one syllable on a line by
  // itself ("…않습니 / 다"). A Korean sentence breaks between words; a token too long for the line still breaks
  it('the sentence at the top breaks between words', () => {
    const css = readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8')
    const rule = css.match(/\.jobs-hold\s*>\s*span\s*\{[^}]*\}/)?.[0] ?? ''
    expect(rule).toMatch(/word-break:\s*keep-all/)
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/)
  })

  // Real check, on a computer used as a remote with no project open: under the line, the empty view's own hint left
  // its last syllable alone on a line ("…만들 수 있습니 / 다"). The empty view and the line of why nothing moves
  // are Korean sentences in the same narrow column, and break between words too
  it('the empty view and the line of why nothing moves break between words', () => {
    const css = readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8')
    for (const selector of ['\\.jobs-empty', '\\.jobs-stall']) {
      const rule = css.match(new RegExp(`(^|\\n)${selector}\\s*\\{[^}]*\\}`))?.[0] ?? ''
      expect(rule, selector).toMatch(/word-break:\s*keep-all/)
      expect(rule, selector).toMatch(/overflow-wrap:\s*anywhere/)
    }
  })
})
