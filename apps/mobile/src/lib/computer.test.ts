import { describe, expect, it } from 'vitest'
import type { ComputerView, JobRow, LinkState, PhoneGrant } from '../../../../packages/mobile-client/src'
import { sayIn } from '../words'
import { chosenOf, goingOn, maySaid, systemOf, usageBars, wayOf } from './computer'

const t = sayIn('ko')
const grant = (actions: string[], namesOnly = false): PhoneGrant => ({ actions: actions as never, projects: ['p'], namesOnly })
const at = (runtimeId: string, state: LinkState = { at: 'off' }): ComputerView => ({ runtimeId, state }) as ComputerView

describe('the computer the tabs show', () => {
  it('is the one the person chose, and the first where that is gone or none was chosen', () => {
    const all = [at('a'), at('b')]
    expect(chosenOf(all, 'b')?.runtimeId).toBe('b')
    expect(chosenOf(all, null)?.runtimeId).toBe('a')
    expect(chosenOf(all, 'gone')?.runtimeId).toBe('a')
    expect(chosenOf([], 'b')).toBeUndefined()
  })
  it('is one that is still paired before one that is not', () => {
    const all = [at('a', { at: 'ended', why: 'not-paired' }), at('b')]
    expect(chosenOf(all, null)?.runtimeId).toBe('b')
    // The person sees what became of the one they had
    expect(chosenOf(all, 'a')?.runtimeId).toBe('a')
    expect(chosenOf([all[0]], null)?.runtimeId).toBe('a')
  })
})

describe('what is said of a computer', () => {
  it('is what this phone may do there, in one word', () => {
    expect(maySaid(grant(['reply', 'approve', 'control', 'start']), t)).toBe('모두 허용')
    expect(maySaid(grant(['reply']), t)).toBe('일부 허용')
    expect(maySaid(grant(['reply', 'approve', 'control', 'start'], true), t)).toBe('일부 허용')
    expect(maySaid(grant([]), t)).toBe('보기 권한만')
    expect(maySaid(grant([], true), t)).toBe('이름과 상태만')
  })
  it('is how it is reached', () => {
    expect(wayOf('192.168.0.4', 'wifi', t)).toBe('같은 Wi-Fi')
    expect(wayOf('10.1.2.3', 'wifi', t)).toBe('같은 Wi-Fi')
    expect(wayOf('172.20.0.1', 'wifi', t)).toBe('같은 Wi-Fi')
    expect(wayOf('fd12:3456::1', 'wifi', t)).toBe('같은 Wi-Fi')
    expect(wayOf('desk.local', 'wifi', t)).toBe('같은 Wi-Fi')
    expect(wayOf('172.32.0.1', 'wifi', t)).toBe('Wi-Fi')
    expect(wayOf('100.101.102.103', 'vpn', t)).toBe('Tailscale')
    expect(wayOf('desk.tail1234.ts.net', 'mobile', t)).toBe('Tailscale')
    expect(wayOf('100.128.0.1', 'vpn', t)).toBe('VPN')
    expect(wayOf('192.168.0.4', 'vpn', t)).toBe('VPN')
    expect(wayOf('desk.example.com', 'mobile', t)).toBe('모바일 데이터')
    expect(wayOf('192.168.0.4', 'other', t)).toBe('네트워크')
    // The app inside the computer itself, as a test has it
    expect(wayOf('127.0.0.1', 'wifi', t)).toBe('Wi-Fi')
  })
  it('is how many Jobs go on: those the lists have as waiting and as in progress', () => {
    const job = (outcome: JobRow['outcome'], over: Partial<JobRow> = {}): JobRow => ({ id: 'j', title: 't', createdAt: 'c', outcome, done: 0, total: 1, questionsOpen: 0, scheduled: false, ...over })
    expect(goingOn([job('running'), job('running', { needs: 'answer' }), job('paused'), job('completed'), job('pending')], 0)).toBe(3)
  })
  it('is its version and its system', () => {
    expect(systemOf({ version: '1.6.0', platform: 'win32' })).toBe('1.6.0, Windows')
    expect(systemOf({ version: '1.6.0', platform: 'darwin' })).toBe('1.6.0, macOS')
    expect(systemOf({ version: '1.6.0', platform: 'freebsd' })).toBe('1.6.0')
  })
  it('is what its accounts have used up, and no bar for what could not be read', () => {
    const row = { id: 'a', name: 'n', provider: 'claude' as const }
    expect(usageBars({ ...row, session: 36, weekly: 62 }, t)).toEqual([{ label: '5시간', percent: 36 }, { label: '주간', percent: 62 }])
    expect(usageBars({ ...row, session: null, weekly: 0 }, t)).toEqual([{ label: '주간', percent: 0 }])
    expect(usageBars({ ...row, session: null, weekly: null }, t)).toEqual([])
  })
})
