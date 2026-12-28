// Remote update design §5.10, §6: what the screens say of a newer version installed on a remote, worked out from one
// overview, and how a change is followed over the link that drops with it.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RuntimeOverview } from '../../../core/remote/overview'
import type { RuntimeUpdate } from '../../../core/remote/update'
import type { NowState } from './remoteNow'
import { CHANGE_SHOWN_MS, WAITS_NAMED, changeFollow, coordinatedText, endsAsk, endsText, howToInstallUrl, startFailure, waitsForText, workingText } from './remoteUpdate'

const t = (key: string, p?: Record<string, unknown>): string => (p ? `${key}${JSON.stringify(p)}` : key)
const UPDATE: RuntimeUpdate = {
  installed: '1.6.0', running: '1.5.12', waiting: false,
  working: [{ kind: 'job', name: 'promo' }, { kind: 'session', name: 'review' }, { kind: 'run', name: 'dev' }],
  counts: { job: 1, session: 1, run: 1 }, more: 0, ends: { sessions: 1, terminals: 1, coordinated: 0 }
}
const IDLE: RuntimeUpdate = { ...UPDATE, working: [], counts: { job: 0, session: 0, run: 0 } }
const overview = (over: Partial<RuntimeOverview> = {}): RuntimeOverview =>
  ({ at: 0, startedAt: 'A', jobContinuity: true, counts: { jobs: 1, sessions: 2, held: 0, runs: 1, terminals: 1 }, rows: [], update: UPDATE, ...over }) as unknown as RuntimeOverview
const K = 'settings.remote.now.'

describe('the lines of the block', () => {
  it('counts what is at work by kind, a kind with none left out', () => {
    expect(workingText(UPDATE, t)).toBe(`${K}kind.job 1 · ${K}kind.session 1 · ${K}kind.run 1`)
    expect(workingText({ ...UPDATE, counts: { job: 0, session: 0, run: 2 } }, t)).toBe(`${K}kind.run 2`)
    expect(workingText(IDLE, t)).toBeNull()
  })

  it('says what ends though nothing waits for it, and nothing where nothing does', () => {
    expect(endsText(UPDATE, t)).toBe(`${t(`${K}update.idleSessions`, { n: 1 })} · ${K}kind.terminal 1`)
    expect(endsText({ ...UPDATE, ends: { sessions: 0, terminals: null, coordinated: 0 } }, t)).toBeNull()
  })

  // Final review minor 4: such a Job is not waited for, and its coordinator is gone after the change
  it('says which Jobs need their coordinator again, whichever way it changes', () => {
    expect(coordinatedText({ ...UPDATE, ends: { sessions: 0, terminals: 0, coordinated: 2 } }, t)).toBe(t(`${K}update.coordinated`, { n: 2 }))
    expect(coordinatedText(UPDATE, t)).toBeNull()
  })

  it('names what it waits for, a few of them and how many more', () => {
    expect(waitsForText(UPDATE, t)).toBe(`${K}kind.job promo · ${K}kind.session review · ${K}kind.run dev`)
    const many = { ...UPDATE, working: Array.from({ length: 9 }, (_, n) => ({ kind: 'run' as const, name: `r${n}` })), more: 2 }
    expect(waitsForText(many, t).split(' · ')).toHaveLength(WAITS_NAMED + 1)
    expect(waitsForText(many, t)).toMatch(/ · \+6$/)
  })
})

describe('what a change asks first', () => {
  it('everything that ends by kind, others’ things among it, and that Jobs go on', () => {
    const rows = [
      { kind: 'job', id: 'j', name: 'promo', by: 'other', stop: 'runs-stop' },
      { kind: 'run', id: 'r', name: 'dev', by: 'other', stop: 'consoles-stop' },
      { kind: 'session', id: 's', name: 'x', by: 'you', stop: 'sessions-stop' }
    ] as RuntimeOverview['rows']
    expect(endsAsk(overview({ rows }), 'build-box', t)).toEqual({
      title: t(`${K}update.confirmTitle`, { name: 'build-box' }),
      body: [
        t(`${K}stopAll.ends`, { list: `${K}kind.session 2 · ${K}kind.run 1 · ${K}kind.terminal 1` }),
        t(`${K}stopAll.others`, { n: 1 }),
        `${K}update.jobs`
      ].join('\n')
    })
  })

  it('that Jobs do not go on with Job Continuity off, and which need their coordinator again', () => {
    const o = overview({ jobContinuity: false, update: { ...UPDATE, ends: { sessions: 0, terminals: 0, coordinated: 2 } } })
    expect(endsAsk(o, 'b', t)?.body.split('\n').slice(-2)).toEqual([`${K}turnOff.jobsOff`, t(`${K}update.coordinated`, { n: 2 })])
  })

  it('nothing at all when nothing ends', () => {
    expect(endsAsk(overview({ update: { ...IDLE, ends: { sessions: 0, terminals: 0, coordinated: 0 } } }), 'b', t)).toBeNull()
    expect(endsAsk(overview({ update: IDLE }), 'b', t)).not.toBeNull()
  })
})

describe('following a change', () => {
  const ready = (over: Partial<RuntimeOverview> = {}): NowState => ({ phase: 'ready', overview: overview(over) })
  const failed: NowState = { phase: 'failed', code: 'RUNTIME_OFFLINE', message: '' }
  const waiting = ready({ update: { ...UPDATE, waiting: true } })
  const at = { installed: '1.6.0', startedAt: 'A', until: 60_000 }

  it('begins when a remote that waited stops answering, and not when any other does', () => {
    expect(changeFollow(null, waiting, failed, 1_000)).toEqual({ change: { installed: '1.6.0', startedAt: 'A', until: 1_000 + CHANGE_SHOWN_MS }, done: null })
    expect(changeFollow(null, ready(), failed, 1_000)).toEqual({ change: null, done: null })
  })

  it('goes on while nothing answers, and while the old one still does', () => {
    expect(changeFollow(at, failed, failed, 30_000)).toEqual({ change: at, done: null })
    expect(changeFollow(at, failed, ready(), 30_000)).toEqual({ change: at, done: null })
  })

  it('is done when another Host answers with nothing newer to change to', () => {
    expect(changeFollow(at, failed, ready({ startedAt: 'B', update: undefined }), 30_000)).toEqual({ change: null, done: '1.6.0' })
  })

  it('is done without a gap seen: the window slept through it', () => {
    expect(changeFollow(null, waiting, ready({ startedAt: 'B', update: undefined }), 1_000)).toEqual({ change: null, done: '1.6.0' })
  })

  it('another Host of the old version is no change', () => {
    expect(changeFollow(at, failed, ready({ startedAt: 'B' }), 30_000)).toEqual({ change: null, done: null })
  })

  it('is let go after two minutes: commands, the leaving, the service’s wait and a first start with its copy take one', () => {
    expect(CHANGE_SHOWN_MS).toBe(120_000)
    expect(changeFollow(at, failed, failed, 60_001)).toEqual({ change: null, done: null })
    expect(changeFollow(at, failed, ready(), 60_001)).toEqual({ change: null, done: null })
  })

  // Final review minor 9
  it('asked for with no answer, and the same Host is still there at the end: what the link said is said', () => {
    const lost = { ...at, lost: 'RUNTIME_OFFLINE: gone' }
    expect(changeFollow(lost, failed, ready(), 60_001)).toEqual({ change: null, done: null, failed: 'RUNTIME_OFFLINE: gone' })
    // Nothing answers at all: the row says that itself
    expect(changeFollow(lost, failed, failed, 60_001)).toEqual({ change: null, done: null })
  })

  it('the same Host that answers that it waits is waiting, not changing', () => {
    expect(changeFollow(at, failed, waiting, 30_000)).toEqual({ change: null, done: null })
  })
})

describe('an older version that did not start', () => {
  it('says which is installed, which wrote the records, and what to do', () => {
    const refused = { code: 'CONFLICT', message: 'Astera 1.5.12 is installed, and …', recordsNewer: { installed: '1.5.12', writtenBy: '1.6.0' } }
    expect(startFailure(refused, 'build-box', t)).toBe(
      `${t('settings.remote.start.recordsNewer', { name: 'build-box', installed: '1.5.12', writtenBy: '1.6.0' })} ${t('settings.remote.start.recordsNewerHelp', { writtenBy: '1.6.0' })}`
    )
    expect(startFailure({ code: 'TIMEOUT', message: 'the Host did not answer' }, 'build-box', t)).toBe('the Host did not answer')
  })
})

describe('how to install', () => {
  it('opens the part of the Remote page about upgrading', () => {
    expect(howToInstallUrl).toBe('https://github.com/parsingk/Astera/blob/main/docs/remote-runtime.md#upgrading-and-going-back')
  })
})

describe('where 켜기 is pressed', () => {
  it('both say a failure through the one that knows older records', () => {
    for (const file of ['../App.tsx', '../components/RemoteRuntimesSettings.tsx']) {
      const src = readFileSync(path.resolve(__dirname, file), 'utf8')
      const at = src.indexOf('window.api.remote.startServer(')
      expect(src.slice(at, at + 500), file).toMatch(/toast\.error\(startFailure\(r, /)
    }
  })
})
