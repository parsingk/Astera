import { describe, it, expect } from 'vitest'
import { t as say, type Lang, type MessageKey } from '../../../core/i18n'
import { PHONE_ACTIONS, type PhoneGrant } from '../../../core/remote/phoneGrant'
import type { PhoneRow } from '../../../core/remote/phoneStatus'
import { addedLine, digitsShown, failureText, seenLine, summaryLine, timeLeft } from './phonesText'

const words = (lang: Lang) => (key: MessageKey, params?: Record<string, string | number>) => say(lang, key, params)
const PROJECTS = [{ id: 'p1', name: 'shop-api' }, { id: 'p2', name: 'product-video' }]
const phone = (grant: Partial<PhoneGrant> = {}, over: Partial<PhoneRow> = {}): PhoneRow => ({
  id: 'ph_1', name: '내 Galaxy', addedAt: new Date(2026, 11, 29, 9, 0).toISOString(), lastSeenAt: null, connected: false, endsAt: new Date(2027, 0, 28).toISOString(),
  grant: { actions: [], projects: ['p1'], namesOnly: false, ...grant }, ...over
})

describe('what a phone may do, in a line', () => {
  it('counts the projects and says viewing, some or everything', () => {
    const ko = words('ko')
    expect(summaryLine(phone({ actions: [...PHONE_ACTIONS], projects: ['p1', 'p2'] }), PROJECTS, ko)).toBe('프로젝트 2개, 모두 허용')
    expect(summaryLine(phone(), PROJECTS, ko)).toBe('프로젝트 1개, 보기')
    expect(summaryLine(phone({ actions: ['reply'] }), PROJECTS, ko)).toBe('프로젝트 1개, 일부 허용')
    expect(summaryLine(phone({ actions: ['reply'], namesOnly: true }), PROJECTS, ko)).toBe('프로젝트 1개, 일부 허용, 이름과 상태만')
    expect(summaryLine(phone(), PROJECTS, words('en'))).toBe('1 project, view only')
    expect(summaryLine(phone({ projects: ['p1', 'p2'] }), PROJECTS, words('en'))).toBe('2 projects, view only')
  })

  it('leaves out a project that is no longer in Astera', () => {
    expect(summaryLine(phone({ projects: ['p1', 'gone'] }), PROJECTS, words('ko'))).toBe('프로젝트 1개, 보기')
    expect(summaryLine(phone({ projects: ['gone'] }), PROJECTS, words('ko'))).toBe('볼 수 있는 프로젝트 없음, 보기')
  })
})

describe('when a phone was here', () => {
  const now = new Date(2026, 11, 29, 21, 0).getTime()
  const at = (...d: [number, number, number, number, number]): string => new Date(...d).toISOString()
  const ko = (over: Partial<PhoneRow>): string => seenLine(phone({}, over), now, 'ko', words('ko'))
  it('now, today, yesterday, or on a day', () => {
    expect(ko({ connected: true, lastSeenAt: at(2026, 11, 1, 9, 0) })).toBe('지금 연결됨')
    expect(ko({ lastSeenAt: at(2026, 11, 29, 9, 5) })).toBe('오늘 오전 9:05')
    expect(ko({ lastSeenAt: at(2026, 11, 28, 19, 31) })).toBe('어제 오후 7:31')
    expect(ko({ lastSeenAt: at(2026, 11, 20, 19, 31) })).toBe('12월 20일')
    // Paired and not signed in since: the pairing is when it was last here
    expect(ko({ addedAt: at(2026, 11, 29, 9, 5), lastSeenAt: null })).toBe('오늘 오전 9:05')
  })
  // Yesterday is a day of the calendar, not 24 hours: at one in the morning, half past eleven was yesterday
  it('goes by the calendar', () => {
    const early = new Date(2026, 11, 29, 1, 0).getTime()
    expect(seenLine(phone({}, { lastSeenAt: at(2026, 11, 28, 23, 30) }), early, 'ko', words('ko'))).toBe('어제 오후 11:30')
    const newYear = new Date(2027, 0, 1, 1, 0).getTime()
    expect(seenLine(phone({}, { lastSeenAt: at(2026, 11, 31, 23, 30) }), newYear, 'ko', words('ko'))).toBe('어제 오후 11:30')
    expect(seenLine(phone({}, { lastSeenAt: at(2026, 11, 20, 23, 30) }), newYear, 'ko', words('ko'))).toBe('2026년 12월 20일')
  })
  it('says when it was added and that it lapses', () => {
    expect(addedLine(phone(), now, 'ko', words('ko'))).toBe('12월 29일에 연결함. 30일 동안 쓰지 않으면 해제됩니다.')
  })
})

describe('the pairing window', () => {
  it('counts down in minutes and seconds, never below nothing', () => {
    expect(timeLeft('2026-12-29T00:02:00.000Z', Date.parse('2026-12-29T00:00:11.200Z'))).toBe('1:49')
    expect(timeLeft('2026-12-29T00:02:00.000Z', Date.parse('2026-12-29T00:01:55.000Z'))).toBe('0:05')
    expect(timeLeft('2026-12-29T00:02:00.000Z', Date.parse('2026-12-29T00:03:00.000Z'))).toBe('0:00')
  })
  it('parts the six digits as the phone does', () => expect(digitsShown('482190')).toBe('482 190'))
})

describe('what went wrong', () => {
  const ko = (code: string, gateway?: string): string => failureText({ code, message: 'why', ...(gateway ? { gateway } : {}) }, words('ko'))
  // Review focus 5
  it('an older Host asks for Astera to be started again', () => expect(ko('VERSION_MISMATCH')).toBe('모바일 기기를 연결하려면 Astera 를 다시 시작하세요.'))
  it('has words for what a person can act on, and the message for the rest', () => {
    expect(ko('PHONE_NO_ADDRESS')).toContain('Wi-Fi')
    expect(ko('PHONE_SHUT_DOWN')).toContain('원격 Runtime')
    expect(ko('GATEWAY_FAILED', 'BIND_IN_USE')).toContain('BIND_IN_USE')
    expect(ko('HOST_NOT_RUNNING')).toContain('Host')
    expect(ko('SOMETHING')).toBe('바꾸지 못했습니다 (why).')
  })
})
