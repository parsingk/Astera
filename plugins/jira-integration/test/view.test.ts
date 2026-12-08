// The panel's models (batch D design §7): a watch row's last check and its filters, other projects with proposals, a
// refusal in words, a card's minutes left, a report card's tone and the comment the panel prefills from its evidence.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const { view, text } = loadUi(['lib/text.js', 'lib/view.js'])
const t = text.translator('en')
const ko = text.translator('ko')
const when = (iso: string) => `at ${iso.slice(11, 16)}`

describe('the panel models', () => {
  it('says a watch row’s last check, an error with its time, or none yet', () => {
    expect(view.watchStatus({ lastPollAt: '2026-12-07T10:05:00Z' }, t, when)).toEqual({ tone: 'ok', text: t('checkedAt', { time: 'at 10:05' }), paused: false })
    expect(view.watchStatus({ error: { kind: 'auth', at: '2026-12-07T10:06:00Z' }, paused: true }, t, when)).toEqual({ tone: 'err', text: `${t('errAuth')} (at 10:06)`, paused: true })
    expect(view.watchStatus({}, t, when)).toEqual({ tone: 'idle', text: t('neverChecked'), paused: false })
  })

  it('names a watch’s filters in one line', () => {
    expect(view.filterLine({ labels: ['astera', 'web'], assignee: 'me', types: ['Bug'], statusCategories: [] }, t)).toBe(`astera, web · ${t('assigneeMe')} · Bug`)
    expect(view.filterLine({ labels: [], assignee: 'anyone', types: [], statusCategories: ['To Do'] }, t)).toBe(`${t('anyLabel')} · To Do`)
  })

  it('names the other projects with proposals', () => {
    expect(view.elsewhereLine([{ projectRoot: 'F:\\work\\api', count: 2 }], t)).toBe(t('elsewhere', { list: 'api 2' }))
    expect(view.elsewhereLine([], t)).toBeNull()
  })

  it('says a refusal code in words, and anything else as it came', () => {
    expect(view.problemText('pNotHttps', t)).toBe(t('pNotHttps'))
    expect(view.problemText('gone', t)).toBe(t('pGone'))
    expect(view.problemText('something else', t)).toBe('something else')
  })

  // Mac check 2026-12-08: Astera's refusal of the token window (one already open, closed unanswered, refused) showed as
  // its English sentence
  it('words Astera’s refusals of the token window, and leaves any other error to the caller', () => {
    expect(view.bridgeProblem(new Error('BUSY: Jira Integration is already asking you something'), t)).toBe(t('pBusy'))
    expect(view.bridgeProblem(new Error('NOT_ANSWERED: the window was closed'), t)).toBe(t('pNotAnswered'))
    expect(view.bridgeProblem({ message: 'REFUSED: the person refused' }, ko)).toBe(ko('pRefused'))
    expect(view.bridgeProblem(new Error('NETWORK: unreachable'), t)).toBeNull()
    expect(view.bridgeProblem(new Error('boom'), t)).toBeNull()
    expect(view.bridgeProblem('pNotHttps', t)).toBeNull()
    const panel = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui', 'panel.js'), 'utf8')
    expect(panel).toContain('view.bridgeProblem(e, t)')
  })

  it('says a card’s whole minutes left', () => {
    expect(view.minutesLeft(10 * 60_000, 0)).toBe(10)
    expect(view.minutesLeft(0, 5000)).toBe(0)
  })

  it('draws a completed Run green and a failed one red', () => {
    expect(view.outcomeTone('completed')).toBe('ok')
    expect(view.outcomeTone('failed')).toBe('err')
  })

  it('prefills a report’s comment from its evidence, in the panel’s language', () => {
    const evidence = { jobTitle: 'Login fails', ordinal: 2, outcome: 'completed', tasks: [{ title: 'Compare in UTC', status: 'completed' }, { title: 'Review', status: 'failed' }], head: 'a1b2c3d4e5', prUrl: 'https://github.com/acme/web/pull/311' }
    expect(view.reportComment(evidence, t)).toBe(
      [t('rcHead', { title: 'Login fails', n: 2, outcome: t('rcCompleted') }), `- Compare in UTC: ${t('tsCompleted')}`, `- Review: ${t('tsFailed')}`, t('rcCommit', { sha: 'a1b2c3d' }), t('rcPr', { url: 'https://github.com/acme/web/pull/311' })].join('\n')
    )
    expect(view.reportComment({ jobTitle: 'X', ordinal: 1, outcome: 'failed', tasks: [] }, ko)).toBe(ko('rcHead', { title: 'X', n: 1, outcome: ko('rcFailed') }))
  })
})
