// What a server terminal tab says while its link is down and once its shell ended (server terminal design 1.3,
// mockup artboard 4): one line and one action each.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate } from '../../../core/i18n'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))

const { ServerShellBanner } = await import('./ServerShellBanner')
type State = Parameters<typeof ServerShellBanner>[0]['state']
const draw = (state: State): string => renderToStaticMarkup(React.createElement(ServerShellBanner, { state, onReconnect: () => {}, onReopen: () => {} }))
const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1])

describe('ServerShellBanner', () => {
  it('down says the shell goes on, with reconnect', () => {
    const html = draw({ kind: 'down', hostOff: false })
    expect(html).toContain('연결이 끊겼습니다. 셸은 원격에서 계속 돕니다.')
    expect(buttons(html)).toEqual(['지금 다시 연결'])
  })
  it("down while the server's Astera is off says that instead", () => {
    const html = draw({ kind: 'down', hostOff: true })
    expect(html).toContain('원격 Astera 가 꺼져 있어 이 터미널에 닿지 않습니다.')
    expect(html).not.toContain('셸은 원격에서 계속 돕니다')
  })
  // Remote verification: the console of a remote render stood at frame 299 for 90 s and said nothing of the lost link
  it('over a run’s console it says that the remote is out of reach, in the words its ▶ says it', () => {
    const html = draw({ kind: 'down', hostOff: false, run: true })
    expect(html).toContain('원격에 닿지 않습니다')
    expect(html).not.toContain('셸')
    expect(buttons(html)).toEqual(['지금 다시 연결'])
    expect(buttons(draw({ kind: 'down', hostOff: true, run: true }))).toEqual([])
  })
  it('an exit says its code, with reopen', () => {
    const zero = draw({ kind: 'ended', end: { kind: 'exit', code: 0 } })
    expect(zero).toContain('셸이 끝났습니다 (종료 코드 0).')
    expect(buttons(zero)).toEqual(['다시 열기'])
    expect(draw({ kind: 'ended', end: { kind: 'exit', code: null } })).toContain('셸이 끝났습니다.')
  })
  it('gone says the server restarted, with reopen', () => {
    const html = draw({ kind: 'ended', end: { kind: 'gone' } })
    expect(html).toContain('원격 Astera 가 다시 시작되어 셸이 끝났습니다.')
    expect(buttons(html)).toEqual(['다시 열기'])
  })
})

// Remote status design §7.8: a terminal of a Runtime this computer disconnected from says so, with the way back
describe('ServerShellBanner: a disconnected Runtime', () => {
  it('draws the band and 다시 연결, nothing else', () => {
    const html = draw({ kind: 'disconnected', name: 'build-box' })
    expect(html).toContain('build-box 와의 연결을 끊었습니다 · 작업은 거기서 계속됩니다')
    expect(buttons(html)).toEqual(['다시 연결'])
    expect(html).not.toContain('지금 다시 연결')
  })
})
