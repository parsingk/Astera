import { describe, expect, it } from 'vitest'
import type { LinkState, View } from '../../../../packages/mobile-client/src'
import { sayIn } from '../words'
import { headLine, notice, steady } from './link'

const ko = sayIn('ko')
const NOW = new Date(2026, 11, 30, 14, 9).getTime()
const read = (min: number | null, over: Partial<View<unknown>> = {}): View<unknown> => ({ value: min === null ? null : [], readAt: min === null ? null : NOW - min * 60_000, kept: false, problem: null, ...over })
const live: LinkState = { at: 'live', ready: {} as never }
const waiting = (why: Extract<LinkState, { at: 'waiting' }>['why']): LinkState => ({ at: 'waiting', why, until: 0 })
const ended = (why: Extract<LinkState, { at: 'ended' }>['why']): LinkState => ({ at: 'ended', why })

describe('the line under the name of the computer', () => {
  const line = (s: LinkState, v: View<unknown>) => headLine(s, v, NOW, 'ko', ko)
  it('says how fresh what is shown is', () => {
    expect(line(live, read(0))).toEqual({ is: 'on', said: '연결됨, 방금 업데이트' })
    expect(line(live, read(3))).toEqual({ is: 'on', said: '연결됨, 3분 전 업데이트' })
    expect(line(live, read(null))).toEqual({ is: 'on', said: '연결됨, 불러오는 중' })
    // Kept of yesterday, and not read since
    expect(line(live, read(900, { kept: true }))).toEqual({ is: 'on', said: '연결됨, 불러오는 중' })
  })
  it('does not say that what the computer cannot tell is on its way', () => {
    expect(line(live, read(null, { problem: { say: 'older-astera' } }))).toEqual({ is: 'on', said: '연결됨' })
  })
  it('says of when it is where there is no connection', () => {
    expect(line(waiting('unreachable'), read(2))).toEqual({ is: 'off', said: '연결 끊김, 오후 2:07 기준' })
    // A moment ago is a time as well: it does not stay a moment ago
    expect(line(waiting('unreachable'), read(0)).said).toBe('연결 끊김, 오후 2:09 기준')
    expect(line(ended('computer-older'), read(24 * 60))).toEqual({ is: 'off', said: '연결 끊김, 어제 기준' })
    expect(line(waiting('off'), read(null))).toEqual({ is: 'off', said: '연결 끊김' })
  })
  it.each<LinkState>([{ at: 'off' }, { at: 'connecting' }, { at: 'signing-in' }, waiting('lost')])('says that it connects: %j', (s) => expect(line(s, read(2))).toEqual({ is: 'coming', said: '연결하는 중' }))
})

describe('the note over the lists', () => {
  it('is there where a person can do something, or has to know', () => {
    expect(notice(waiting('unreachable'), 'wifi')).toEqual({ icon: 'off', title: 'note.unreachable', sub: 'note.kept', action: 'retry' })
    expect(notice(waiting('busy'), 'wifi')).toMatchObject({ title: 'note.unreachable', action: 'retry' })
    expect(notice(waiting('failed'), 'wifi')).toMatchObject({ title: 'note.unreachable', action: 'retry' })
    expect(notice(waiting('unreachable'), 'none')).toEqual({ icon: 'off', title: 'note.offline', sub: 'note.offline.sub' })
    // An iPhone that keeps the app from the local network says the same as a computer that is off
    expect(notice(waiting('unreachable'), 'denied')).toEqual({ icon: 'globe', title: 'note.denied', sub: 'note.denied.sub', action: 'settings' })
    expect(notice(waiting('off'), 'denied')).toMatchObject({ title: 'note.off' })
    expect(notice(waiting('off'), 'wifi')).toEqual({ icon: 'phone', title: 'note.off', sub: 'note.off.sub' })
    expect(notice(ended('phone-older'), 'wifi')).toEqual({ icon: 'save', title: 'note.phone-older', sub: 'failed.phone-older.sub' })
    expect(notice(ended('computer-older'), 'wifi')).toEqual({ icon: 'pc', title: 'note.computer-older', sub: 'failed.computer-older.sub' })
    expect(notice(ended('other-computer'), 'wifi')).toEqual({ icon: 'lock', title: 'note.other-computer', sub: 'note.other-computer.sub', action: 'diagnose' })
  })
  it.each<LinkState>([{ at: 'off' }, { at: 'connecting' }, { at: 'signing-in' }, live, waiting('lost')])('is not there: %j', (s) => expect(notice(s, 'wifi')).toBeNull())
})

describe('the state that is shown', () => {
  it('stays with the last failure while it is tried again, so that the note does not come and go', () => {
    expect(steady(waiting('unreachable'), { at: 'connecting' })).toEqual(waiting('unreachable'))
    expect(steady(waiting('off'), { at: 'signing-in' })).toEqual(waiting('off'))
    expect(steady(waiting('unreachable'), live)).toBe(live)
    expect(steady(waiting('unreachable'), waiting('off'))).toEqual(waiting('off'))
    expect(steady(waiting('unreachable'), { at: 'off' })).toEqual({ at: 'off' })
    expect(steady({ at: 'off' }, { at: 'connecting' })).toEqual({ at: 'connecting' })
    expect(steady(waiting('lost'), { at: 'connecting' })).toEqual({ at: 'connecting' })
    expect(steady(undefined, { at: 'connecting' })).toEqual({ at: 'connecting' })
  })
})
