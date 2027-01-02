import { describe, expect, it } from 'vitest'
import type { ActivityRow, News, Notice, NoticeKind } from '../../../../packages/mobile-client/src'
import type { Notice as Shown } from '../../modules/astera-link'
import { CATALOGS, sayIn, type Language } from '../words'
import { choicesOf, createCards, createLooking, createTelling, holds, lasting, noticeLink, noticeSaid, subjectSeen } from './notices'
import { NONE, type Prefs } from './prefs'

const NOW = new Date(2026, 11, 31, 14, 9).getTime()
const LANGUAGES = Object.keys(CATALOGS) as Language[]
const job = (over: object = {}) => ({ job: { id: 'SECRET-job', title: 'SECRET title', projectId: 'SECRET', createdAt: 'x', outcome: 'running', done: 0, total: 1, questionsOpen: 0, scheduled: false, runId: 'SECRET', ask: 'SECRET words', now: 'SECRET now', agent: 'SECRET agent', checks: { passed: 1, total: 3 }, ...over } as never })
const row = (what: ActivityRow['what'], of: object = job(), over: Partial<ActivityRow> = {}): ActivityRow => ({ id: 'SECRET-row', at: new Date(NOW - 60_000).toISOString(), what, stands: 'open', ...of, ...over })
const notice = (kind: NoticeKind, r: ActivityRow): Notice => ({ subject: 'job:SECRET', kind, row: r })
const ON: Prefs = { ...NONE, notices: true }

describe('what a notice says', () => {
  it('with content off is nothing of the work', () => {
    const all = [notice('asks', row('asks', job({ needs: 'permission' }))), notice('ends', row('done')), notice('ends', row('failed')), notice('replies', row('replied', { session: { id: 'SECRET', title: 'SECRET', last: 'SECRET' } as never }))]
    for (const l of LANGUAGES)
      for (const n of all) {
        const said = noticeSaid(n, false, NOW, l, sayIn(l))
        expect([l, said.title, JSON.stringify(said).includes('SECRET'), /\d/.test(said.text)]).toEqual([l, 'Astera', false, false])
      }
    expect(all.map((n) => noticeSaid(n, false, NOW, 'ko', sayIn('ko')).text)).toEqual(['작업에 응답이 필요합니다', '작업이 끝났습니다', '작업이 실패했습니다', '보낸 메시지에 답이 왔습니다'])
  })
  it('with content on is the line of the list, and never a command', () => {
    const t = sayIn('ko')
    expect(noticeSaid(notice('asks', row('asks', job({ title: '결제', needs: 'permission', ask: 'npm run migrate' }))), true, NOW, 'ko', t)).toEqual({ title: '결제', text: '권한을 요청했습니다' })
    expect(noticeSaid(notice('asks', row('asks', job({ title: '영상', needs: 'answer', ask: '배경 음악을\n무엇으로 할까요?' }))), true, NOW, 'ko', t)).toEqual({ title: '영상', text: '배경 음악을 무엇으로 할까요?' })
  })
  it('opens by its ids alone', () => expect(noticeLink('rt/1', notice('asks', row('asks', job(), { id: 'ev 1' })))).toBe('astera://notice/rt%2F1?row=ev%201&of=job%3ASECRET'))
})

describe('the app off the screen', () => {
  it('is held only with a computer, a permission, the switch and a kind', () => {
    const base = { prefs: ON, state: 'on' as const, computers: 1 }
    expect(holds(base)).toBe(true)
    for (const over of [{ computers: 0 }, { state: 'off' as const }, { state: 'ask' as const }, { prefs: NONE }, { prefs: { ...ON, hold: false } }, { prefs: { ...ON, asks: false, ends: false, replies: false } }]) expect([over, holds({ ...base, ...over })]).toEqual([over, false])
    expect(holds({ ...base, prefs: { ...ON, asks: false, ends: false } })).toBe(true)
  })
  it('says with whom it is connected', () => {
    const t = sayIn('ko')
    expect(lasting([{ name: '작업실 PC', there: true }, { name: '노트북', there: false }, { name: '서버실 PC', there: true }], t)).toEqual({ title: 'PC와 연결 중', text: '작업실 PC, 서버실 PC' })
    expect(lasting([{ name: '작업실 PC', there: false }], t)).toEqual({ title: 'PC에 연결되지 않았습니다', text: '작업실 PC' })
  })
})

describe('the choices', () => {
  it('are none while notices are off, whatever was chosen', () => {
    const off = { asks: false, ends: false, replies: false, quiet: null }
    expect([choicesOf(NONE, 'on'), choicesOf(ON, 'off'), choicesOf(ON, 'ask')]).toEqual([off, off, off])
    expect(choicesOf(ON, 'on')).toEqual({ asks: true, ends: true, replies: true, quiet: null })
    expect(choicesOf({ ...ON, ends: false, quiet: { on: true, from: 1320, to: 480 } }, 'on')).toEqual({ asks: true, ends: false, replies: true, quiet: { from: 1320, to: 480 } })
  })
})

describe('what is looked at', () => {
  it('is the Job its session asks for, where it does', () => {
    const rows = [row('asks', job({ id: 'j1', asks: { session: 's1' } })), row('asks', job({ id: 'j2', asks: { question: 's2' } }))]
    const seen = (kind: 'job' | 'session', id: string) => subjectSeen({ runtimeId: 'a', kind, id }, rows)
    expect([seen('session', 's1'), seen('session', 's2'), seen('job', 'j2'), seen('job', 's1')]).toEqual(['job:j1', 'session:s2', 'job:j2', 'job:s1'])
  })
})

describe('telling', () => {
  const nothing = (): News => ({ show: [], stay: new Set(), quiet: false })
  const make = (o: { up?: string[]; iphone?: true } = {}) => {
    const did: string[] = []
    const shown: Shown[] = []
    const timers: Array<{ run: () => void }> = []
    const cards = createCards((_ms, run) => {
      const t = { run }
      timers.push(t)
      return () => void timers.splice(timers.indexOf(t), 1)
    })
    const at = {
      prefs: ON as Prefs,
      state: 'on' as 'on' | 'off' | 'ask',
      screen: false,
      seeing: null as null | { runtimeId: string; subject: string },
      may: true,
      computers: [{ runtimeId: 'a', name: 'PC a', there: true, news: nothing() as News | null }],
      asked: [] as unknown[]
    }
    const telling = createTelling({
      phone: {
        noticeState: () => at.state,
        noticeShow: (n) => void (did.push(`show ${n.key}`), shown.push(n)),
        noticeDrop: (keys) => void did.push(`drop ${keys.join()}`),
        noticeKeys: () => o.up ?? [],
        ...(o.iphone
          ? { look: (on: boolean) => void did.push(`look ${on}`) }
          : {
              hold: (l: { title: string } | null) => {
                did.push(`hold ${l && l.title}`)
                return at.may
              }
            })
      },
      cards, now: () => NOW, prefs: () => at.prefs, language: () => 'ko',
      onScreen: () => at.screen,
      seeing: () => at.seeing,
      computers: () => at.computers.map(({ news, ...c }) => ({ ...c, news: (q) => (at.asked.push(q), news) }))
    })
    const news = (over: Partial<News>, i = 0) => void (at.computers[i].news = { ...nothing(), ...over })
    return { at, did, shown, cards, timers, telling, news }
  }
  const asks = notice('asks', row('asks', job({ title: '결제', needs: 'permission' }), { id: 'e1' }))
  const SUBJECT = 'job:SECRET'

  it('off the screen is a notice of the phone, with nothing of the work in it', () => {
    const m = make()
    m.news({ show: [asks], stay: new Set([SUBJECT]) })
    m.telling.tell()
    expect(m.shown).toEqual([{ key: `a ${SUBJECT}`, channel: 'asks', title: 'Astera', text: '작업에 응답이 필요합니다', link: 'astera://notice/a?row=e1&of=job%3ASECRET', at: NOW - 60_000, plain: true }])
    expect(m.cards.now()).toBeNull()
    m.at.prefs = { ...ON, content: true }
    m.telling.tell()
    expect(m.shown[1]).toMatchObject({ title: '결제', text: '권한을 요청했습니다', plain: false })
  })
  it('on the screen is a card, which says what it is and goes after 6 seconds', () => {
    const m = make()
    m.at.screen = true
    m.news({ show: [asks], stay: new Set([SUBJECT]), quiet: true })
    m.telling.tell()
    expect([m.shown, m.cards.now()]).toEqual([[], { key: `a ${SUBJECT}`, runtimeId: 'a', row: asks.row }])
    m.timers[0].run()
    expect(m.cards.now()).toBeNull()
  })
  it('on the screen is one card for all that is new: what is asked, else the newest', () => {
    const m = make()
    const done = (id: string) => notice('ends', row('done', job(), { id }))
    m.at.screen = true
    m.at.computers.push({ ...m.at.computers[0], runtimeId: 'b' })
    m.news({ show: [done('e3'), asks, done('e2')], stay: new Set([SUBJECT]) })
    m.news({ show: [done('f1')], stay: new Set([SUBJECT]) }, 1)
    m.telling.tell()
    expect(m.cards.now()).toMatchObject({ runtimeId: 'a', row: { id: 'e1' } })
    m.news({ show: [done('e5'), done('e4')], stay: new Set([SUBJECT]) })
    m.telling.tell()
    expect(m.cards.now()).toMatchObject({ runtimeId: 'a', row: { id: 'e5' } })
  })
  it('that said what the work is goes once the person does not want it to', () => {
    const m = make()
    m.at.prefs = { ...ON, content: true }
    m.news({ show: [asks], stay: new Set([SUBJECT]) })
    m.telling.tell()
    m.news({ stay: new Set([SUBJECT]) })
    m.telling.tell()
    expect(m.did.filter((d) => d.startsWith('drop'))).toEqual([])
    m.at.prefs = ON
    m.telling.tell()
    m.telling.tell()
    expect(m.did.filter((d) => d.startsWith('drop'))).toEqual([`drop a ${SUBJECT}`])
  })
  it('in the quiet hours is nothing outside the app', () => {
    const m = make()
    m.news({ show: [asks], stay: new Set([SUBJECT]), quiet: true })
    m.telling.tell()
    expect([m.shown, m.cards.now()]).toEqual([[], null])
  })
  it('takes back what no longer stands, one of an earlier start and a card too', () => {
    const m = make({ up: ['a job:old', 'a job:b', 'gone job:c'] })
    m.news({ stay: new Set(['job:b']) })
    m.telling.tell()
    expect(m.did.filter((d) => d.startsWith('drop'))).toEqual(['drop a job:old,gone job:c'])
    m.telling.tell()
    expect(m.did.filter((d) => d.startsWith('drop'))).toHaveLength(1)
    m.at.screen = true
    m.news({ show: [asks], stay: new Set([SUBJECT]) })
    m.telling.tell()
    m.news({})
    m.telling.tell()
    expect(m.cards.now()).toBeNull()
  })
  it('leaves those of a computer it knows nothing of yet', () => {
    const m = make({ up: ['a job:b'] })
    m.at.computers[0].news = null
    m.telling.tell()
    expect(m.did.filter((d) => d.startsWith('drop'))).toEqual([])
  })
  it('asks with what is chosen and what is looked at, of the computer it is on', () => {
    const m = make()
    m.at.computers.push({ runtimeId: 'b', name: 'PC b', there: true, news: nothing() })
    m.at.screen = true
    m.at.seeing = { runtimeId: 'b', subject: SUBJECT }
    m.telling.tell()
    const q = { choices: choicesOf(ON, 'on'), minute: 14 * 60 + 9 }
    expect(m.at.asked).toEqual([{ ...q, seeing: null }, { ...q, seeing: SUBJECT }])
    m.at.screen = false
    m.telling.tell()
    expect(m.at.asked[3]).toEqual({ ...q, seeing: null })
  })
  it('holds the app while it may, says so once, and tries again where it could not begin', () => {
    const m = make()
    m.telling.tell()
    m.telling.tell()
    m.at.computers[0].there = false
    m.telling.tell()
    m.at.may = false
    m.at.computers[0].there = true
    m.telling.tell()
    m.telling.tell()
    m.at.prefs = NONE
    m.telling.tell()
    m.telling.tell()
    expect(m.did).toEqual(['hold PC와 연결 중', 'hold PC에 연결되지 않았습니다', 'hold PC와 연결 중', 'hold PC와 연결 중', 'hold null'])
  })
  it('has an iPhone look now and then while anything is to be told, whatever Android\'s switch says', () => {
    const m = make({ iphone: true })
    m.at.prefs = { ...ON, hold: false }
    m.telling.tell()
    m.telling.tell()
    m.at.state = 'off'
    m.telling.tell()
    m.at.state = 'on'
    m.at.computers = []
    m.telling.tell()
    expect(m.did).toEqual(['look true', 'look false'])
  })
  it('ends what an earlier start began, where it is not to be held', () => {
    const m = make()
    m.at.computers = []
    m.telling.tell()
    m.telling.tell()
    expect(m.did).toEqual(['hold null'])
  })
  it('is told once where telling itself has the computers say that they changed', () => {
    const m = make()
    let deep = 0
    const c = m.at.computers[0]
    Object.defineProperty(c, 'news', { get: () => (deep++ < 5 && m.telling.tell(), { ...nothing(), show: deep === 1 ? [asks] : [], stay: new Set([SUBJECT]) }), enumerable: true })
    m.telling.tell()
    expect(m.shown).toHaveLength(1)
  })
})

describe('an iPhone that was woken', () => {
  const make = () => {
    const did: string[] = []
    const at = { id: 'l1' as string | null, visit: () => Promise.resolve() }
    let ready = (): void => {}
    const look = createLooking({
      looking: () => at.id,
      ready: new Promise<void>((r) => (ready = r)),
      visit: (ms) => (did.push(`visit ${ms}`), at.visit()),
      tell: () => void did.push('tell'),
      kept: () => (did.push('kept'), Promise.resolve()),
      looked: (id) => void did.push(`looked ${id}`)
    })
    return { did, at, look, ready: () => ready() }
  }
  it('looks once it knows whom to ask, tells, and says when it is done', async () => {
    const m = make()
    const over = Promise.all([m.look(), m.look()])
    await Promise.resolve()
    expect(m.did).toEqual([])
    m.ready()
    await over
    expect(m.did).toEqual(['visit 20000', 'tell', 'kept', 'looked l1'])
  })
  it('does nothing where it was not woken', async () => {
    const m = make()
    m.at.id = null
    m.ready()
    await m.look()
    expect(m.did).toEqual([])
  })
  it('is done where looking failed too, and looks again when it is woken again', async () => {
    const m = make()
    m.ready()
    m.at.visit = () => Promise.reject(new Error('no'))
    await m.look()
    m.at.id = 'l2'
    m.at.visit = () => Promise.resolve()
    await m.look()
    expect(m.did).toEqual(['visit 20000', 'looked l1', 'visit 20000', 'tell', 'kept', 'looked l2'])
  })
})

describe('the card', () => {
  const card = (key: string) => ({ key, runtimeId: 'a', row: row('done') })
  it('gives way to a later one, whose time is its own', () => {
    const ends: Array<() => void> = []
    const stopped: number[] = []
    const cards = createCards((ms, run) => {
      expect(ms).toBe(6_000)
      const i = ends.push(run) - 1
      return () => void stopped.push(i)
    })
    let told = 0
    const off = cards.on(() => void told++)
    cards.put(card('1'))
    cards.put(card('2'))
    expect([cards.now()?.key, stopped, told]).toEqual(['2', [0], 2])
    cards.keep((k) => k !== '1')
    expect(cards.now()?.key).toBe('2')
    cards.keep((k) => k !== '2')
    expect([cards.now(), told]).toEqual([null, 3])
    cards.drop()
    off()
    expect(told).toBe(3)
  })
  it('waits for what is over every screen, and has its whole time after', () => {
    const ends: Array<() => void> = []
    const cards = createCards((_ms, run) => {
      ends.push(run)
      return () => {}
    })
    const [sheet, film] = [cards.cover(), cards.cover()]
    cards.put(card('1'))
    cards.put(card('2'))
    sheet()
    sheet()
    expect([cards.now(), ends]).toEqual([null, []])
    film()
    expect([cards.now()?.key, ends.length]).toEqual(['2', 1])
    // One that is up when something comes over it is seen again after
    const again = cards.cover()
    expect(cards.now()).toBeNull()
    again()
    expect([cards.now()?.key, ends.length]).toEqual(['2', 2])
    const last = cards.cover()
    cards.keep((k) => k !== '2')
    last()
    expect(cards.now()).toBeNull()
  })
})
