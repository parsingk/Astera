// The panel's models (batch C design §7): a watch row's words, what a token's scopes allow, the other projects with
// proposals, how a pipeline status is drawn and how long a card has left.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const ui = loadUi(['lib/text.js', 'lib/view.js'])
const t = ui.text.translator('en')
const { view } = ui

describe('watchStatus', () => {
  const when = (s: string) => `at ${s}`
  it('says the last check, an error in the person’s words, and whether its connection is paused', () => {
    expect(view.watchStatus({ lastPollAt: '10:00' }, t, when)).toEqual({ tone: 'ok', text: 'Checked at 10:00', paused: false })
    expect(view.watchStatus({}, t, when)).toEqual({ tone: 'idle', text: 'Not checked yet', paused: false })
    expect(view.watchStatus({ error: { kind: 'auth', at: '10:05' }, paused: true }, t, when)).toMatchObject({ tone: 'err', paused: true, text: expect.stringContaining('refused the token') })
    // Final review M12: an error says when it happened
    expect(view.watchStatus({ error: { kind: 'auth', at: '10:05' } }, t, when).text).toContain('at 10:05')
    expect(view.watchStatus({ error: { kind: 'rate' } }, t, when).text).toContain('asked to wait')
    expect(view.watchStatus({ error: { kind: 'something new' } }, t, when).text).toBe(t('errOther'))
  })
})

describe('scopeLine', () => {
  it('says which features need the api scope', () => {
    expect(view.scopeLine(['api', 'read_api'], t)).toEqual({ scopes: 'api, read_api', can: t('canAll') })
    expect(view.scopeLine(['read_api'], t)).toEqual({ scopes: 'read_api', can: t('canRead') })
    expect(view.scopeLine(null, t)).toEqual({ scopes: 'Unknown', can: t('canUnknown') })
  })
})

describe('elsewhereLine', () => {
  it('names the other projects with proposals by folder name, and nothing when there are none', () => {
    expect(view.elsewhereLine([{ projectRoot: 'F:\\work\\billing', count: 2 }, { projectRoot: '/home/k/api/', count: 1 }], t)).toBe(
      'Other projects have proposals too: billing 2, api 1. Open this panel there to see them.'
    )
    expect(view.elsewhereLine([], t)).toBeNull()
  })
})

// Final review M6: a refusal's code reads as words in the panel's language
describe('problemText', () => {
  it('words a known code, and keeps an unknown one as it came', () => {
    expect(view.problemText('not-https', t)).toBe(t('pNotHttps'))
    expect(view.problemText('read-only', t)).toBe(t('pReadOnly'))
    expect(view.problemText('something else', t)).toBe('something else')
  })
})

// Mac check 2026-12-08: Astera's refusal of the token window (one already open, closed unanswered, refused) showed as
// its English sentence
describe('bridgeProblem', () => {
  it('words Astera’s refusals of the token window, and leaves any other error to the caller', () => {
    expect(view.bridgeProblem(new Error('BUSY: GitLab Integration is already asking you something'), t)).toBe(t('pBusy'))
    expect(view.bridgeProblem(new Error('NOT_ANSWERED: the window was closed'), t)).toBe(t('pNotAnswered'))
    expect(view.bridgeProblem({ message: 'REFUSED: the person refused' }, t)).toBe(t('pRefused'))
    expect(view.bridgeProblem(new Error('NETWORK: unreachable'), t)).toBeNull()
    expect(view.bridgeProblem(new Error('boom'), t)).toBeNull()
    expect(view.bridgeProblem('not-https', t)).toBeNull()
  })
  it('is what the panel says for an error that is no code of its own', () => {
    const panel = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui', 'panel.js'), 'utf8')
    expect(panel).toContain('view.bridgeProblem(e, t)')
  })
})

describe('pipelineTone and minutesLeft', () => {
  it('draws a status and counts whole minutes left', () => {
    expect(['success', 'failed', 'running', 'manual', 'canceled'].map(view.pipelineTone)).toEqual(['ok', 'err', 'run', 'idle', 'idle'])
    expect(view.minutesLeft(1_000_000 + 9 * 60_000 + 1, 1_000_000)).toBe(10)
    expect(view.minutesLeft(0, 1_000_000)).toBe(0)
  })
})
