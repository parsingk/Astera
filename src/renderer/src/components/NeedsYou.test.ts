// The title bar's button and the list it opens of what needs a person (IDE-04)
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CATALOGS, LANGS, t as translate, type Lang } from '../../../core/i18n'

const box = vi.hoisted(() => ({ lang: 'ko' as 'ko' | 'en' }))
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: box.lang, t: (k: never, p: never) => translate(box.lang, k, p) })
}))
import type { Need } from '../lib/needsYou'
import type { RemoteNeeds } from '../lib/remoteNeedsWatch'
import { NeedsButton, NeedsPopoverView, needsPlace, whenText, whereText, whyText } from './NeedsYou'

const NOW = new Date(2027, 0, 2, 20, 20).getTime()
const MIN = 60_000
const need = (kind: Need['kind'], over: Partial<Need> = {}): Need => ({ key: 'k', kind, title: 'Cart coupon', project: { path: '/p/shop', name: 'shop-web' }, open: { runId: 'r' }, ...over })
const ko = (k: never, p?: never): string => translate('ko', k, p)
const why = (n: Need) => whyText(n, NOW, ko as never)
const when = (n: Need, lang: Lang = 'ko') => whenText(n, NOW, lang, ((k: never, p?: never) => translate(lang, k, p)) as never)

describe('what a line says', () => {
  it('says why it waits, with what it asks', () => {
    expect(why(need('waiting', { ask: 'permission', detail: 'npm test' }))).toEqual({ lead: '권한을 묻는 중', rest: 'npm test' })
    expect(why(need('waiting', { ask: 'question', detail: 'Newest first,\n  or best match?' }))).toEqual({ lead: '질문하는 중', rest: 'Newest first, or best match?' })
    expect(why(need('waiting', { ask: 'input' }))).toEqual({ lead: '응답 대기 중' })
  })

  it('says when a limit resets only where that is known and ahead, and that it will not go on by itself', () => {
    expect(why(need('limit', { resetsAt: NOW + 80 * MIN }))).toEqual({ lead: '리셋 대기 · 1시간 20분' })
    expect(why(need('limit'))).toEqual({ lead: '리셋 대기' })
    expect(why(need('limit', { resetsAt: NOW - 1 }))).toEqual({ lead: '리셋 대기' })
    expect(why(need('limit', { manual: true }))).toEqual({ lead: '한도에 걸림', rest: '자동으로 재개하지 않습니다' })
  })

  it('tells an end that passed its checks from one that had none, and names the checks that failed', () => {
    expect(why(need('failed', { checks: { passed: 1, total: 3, failed: ['unit', 'lint'] } }))).toEqual({ lead: '검사 실패', rest: 'unit, lint' })
    expect(why(need('failed', { detail: 'Write the API' }))).toEqual({ lead: '실패', rest: 'Write the API' })
    // A Job of one Task has that Task's title
    expect(why(need('failed', { title: 'Write the API', detail: 'Write the API' }))).toEqual({ lead: '실패' })
    expect(why(need('done', { checks: { passed: 3, total: 3, failed: [] } }))).toEqual({ lead: '검사 통과 3/3' })
    expect(why(need('done', { checks: { passed: 1, total: 3, failed: [] } }))).toEqual({ lead: '검사 통과 1/3', plain: true })
    expect(why(need('done', { checks: { passed: 2, total: 3, failed: ['unit'] } }))).toEqual({ lead: '검사 실패', rest: 'unit', plain: true })
    expect(why(need('done'))).toEqual({ lead: '검사 없음', plain: true })
  })

  it('says since when, when it resets or when it ended, and nothing where no time is known', () => {
    expect(when(need('waiting', { at: NOW - 12 * MIN }))).toBe('12분째')
    expect(when(need('waiting'))).toBe('')
    expect(when(need('failed', { at: NOW - 31 * MIN }))).toBe('31분 전')
    expect(when(need('done', { at: NOW - 4 * MIN }))).toBe('4분 전 끝남')
    expect(when(need('limit', { resetsAt: new Date(2027, 0, 2, 21, 40).getTime() }))).toBe('오후 9:40')
    expect(when(need('limit', { resetsAt: new Date(2027, 0, 5, 9, 0).getTime() }))).toContain('1. 5.')
    expect(when(need('limit', { resetsAt: NOW - 1 }))).toBe('')
    expect(when(need('limit', { manual: true, resetsAt: NOW + MIN }))).toBe('')
    expect(when(need('waiting', { at: NOW - 12 * MIN, unsure: true }))).toBe('확인 안 됨')
  })

  it('says where: the project, the other computer, and the agent or that it is a Job', () => {
    expect(whereText(need('waiting'), ko as never)).toBe('shop-web · 작업')
    expect(whereText(need('waiting', { runtime: { id: 'r', name: 'mac-mini' }, open: { sessionId: 's' }, agent: { id: 'codex', name: 'Codex' } }), ko as never)).toBe('shop-web · mac-mini · Codex')
    expect(whereText(need('waiting', { open: { sessionId: 's' } }), ko as never)).toBe('shop-web')
  })
})

describe('NeedsButton', () => {
  const button = (count: number, chord?: string) => renderToStaticMarkup(React.createElement(NeedsButton, { count, open: false, onPress: () => {}, ...(chord ? { chord } : {}) }))
  it('counts what waits, in words for a reader as well, and is a bell alone where nothing does', () => {
    const html = button(3, 'Ctrl+Shift+Y')
    expect(html).toContain('<b>3</b>')
    expect(html).toContain('aria-label="확인할 일, 응답 대기 3 (Ctrl+Shift+Y)"')
    expect(html).toContain('title="확인할 일 (Ctrl+Shift+Y)"')
    const none = button(0)
    expect(none).toContain('aria-label="확인할 일"')
    expect(none).toContain('<svg')
    expect(none).not.toContain('<b>')
  })

  it('tells a reader the new number on its own, and nothing where nothing waits', () => {
    expect(button(3)).toContain('<span class="sr-only" aria-live="polite">응답 대기 3</span>')
    expect(button(0)).toContain('<span class="sr-only" aria-live="polite"></span>')
    // Left where it falls, at the window's right edge, it makes the whole app scroll sideways by a pixel
    expect(readFileSync(new URL('../styles.css', import.meta.url), 'utf8')).toMatch(/\.tb-end > \.sr-only \{[^}]*left: 0;/)
  })

  it('gives the focus back however it is closed, unless the person went elsewhere', () => {
    const src = readFileSync(new URL('./NeedsYou.tsx', import.meta.url), 'utf8')
    const effect = src.slice(src.indexOf('const before = document.activeElement'), src.indexOf('// The line that held the focus went'))
    expect(effect.slice(effect.indexOf('return () => {'))).toContain('if (!elsewhere.current && before instanceof HTMLElement) before.focus()')
    // A press outside, and a line that was opened, put it somewhere themselves
    expect(src.match(/elsewhere\.current = true/g)).toHaveLength(2)
  })

  it('neither drags nor maximizes the window, and leaves the focus where it was', () => {
    const src = readFileSync(new URL('./NeedsYou.tsx', import.meta.url), 'utf8')
    expect(src).toContain('onDoubleClick={(e) => e.stopPropagation()}')
    expect(src).toContain('onMouseDown={(e) => e.preventDefault()}')
    expect(readFileSync(new URL('../styles.css', import.meta.url), 'utf8')).toMatch(/\.tb-needs \{[^}]*-webkit-app-region: no-drag;/)
  })
})

describe('NeedsPopoverView', () => {
  const view = (items: Need[], over: Partial<React.ComponentProps<typeof NeedsPopoverView>> = {}) =>
    renderToStaticMarkup(
      React.createElement(NeedsPopoverView, { items, remotes: [], notice: null, now: NOW, filter: { kind: 'all', project: null }, onFilter: () => {}, onOpen: () => {}, onMarkAll: () => {}, markOf: () => null, ...over })
    )
  const mini = { id: 'rt', name: 'mac-mini' }

  it('groups what it lists, each with its count, and lets the ends be marked seen', () => {
    const html = view([need('waiting', { key: 'a' }), need('waiting', { key: 'b' }), need('failed', { key: 'c', at: 1 }), need('done', { key: 'd', at: 1 })])
    for (const head of ['응답 대기 2', '실패 1', '새로 끝난 작업 1']) expect(html).toContain(`<h3>${head}</h3>`)
    expect(html).not.toContain('한도 대기')
    expect(html.match(/모두 확인/g)).toHaveLength(2)
    expect(html).toContain('role="dialog"')
  })

  it('says that nothing waits, and apart from it that the filter hides what does', () => {
    expect(view([])).toContain('응답을 기다리는 세션이나 작업이 없습니다.')
    const hidden = view([need('waiting')], { filter: { kind: 'done', project: null } })
    expect(hidden).toContain('여기에 해당하는 것이 없습니다.')
    expect(hidden).not.toContain('응답을 기다리는 세션이나 작업이 없습니다.')
  })

  it('offers the projects it has lines of, with their computer, and drops a choice that has none left', () => {
    const items = [need('waiting', { key: 'a' }), need('waiting', { key: 'b', runtime: mini })]
    const html = view(items)
    expect(html).toContain('모든 프로젝트')
    expect(html).toContain('shop-web · mac-mini')
    expect(view(items, { filter: { kind: 'all', project: 'gone|x' } })).toContain('<h3>응답 대기 2</h3>')
  })

  it('says which computer does not answer and since when, and dims what it last said', () => {
    const at = new Date(2027, 0, 2, 20, 2).getTime()
    const down: RemoteNeeds = { runtime: mini, state: 'down', readAt: at, items: [] }
    const old = [need('done', { key: 'o1', title: 'Old end', runtime: mini, unsure: true }), need('waiting', { key: 'o2', title: 'Old ask', runtime: mini, unsure: true })]
    const html = view([...old, need('waiting', { key: 'n', title: 'New ask' })], { remotes: [down] })
    // Under the line that says so, after what is known, and in no section's number
    expect(html).toContain('<h3>응답 대기 1</h3>')
    expect(html.match(/<h3>/g)).toHaveLength(1)
    expect(['New ask', '마지막으로 확인했습니다', 'Old ask', 'Old end'].map((x) => html.lastIndexOf(x))).toEqual([...['New ask', '마지막으로 확인했습니다', 'Old ask', 'Old end'].map((x) => html.lastIndexOf(x))].sort((a, b) => a - b))
    const filtered = view(old, { remotes: [down], filter: { kind: 'done', project: null } })
    expect(filtered).toContain('Old end')
    expect(filtered).not.toContain('Old ask')
    expect(filtered).not.toContain('needs-empty')
    expect(html).toContain('mac-mini에 연결되지 않아 지금 상태를 알 수 없습니다. 오후 8:02에 마지막으로 확인했습니다.')
    expect(html).toContain('needs-item is-unsure')
    expect(view([], { remotes: [{ ...down, readAt: null }] })).toContain('mac-mini에 연결되지 않아 지금 상태를 알 수 없습니다.<')
    expect(view([], { remotes: [{ ...down, state: 'reading', readAt: null }] })).toContain('mac-mini 확인 중')
  })

  it("says why this computer's own list may be old", () => {
    const html = view([], { notice: 'Host 에 연결하는 중입니다' })
    expect(html).toContain('Host 에 연결하는 중입니다')
    expect(html).not.toContain('응답을 기다리는 세션이나 작업이 없습니다.')
  })
})

describe('needsPlace', () => {
  const size = { width: 420 }
  it('sits under the button, its right edge on the button’s, inside the window', () => {
    expect(needsPlace({ right: 900, bottom: 29 }, size, { width: 1200, height: 800 })).toEqual({ right: 300, top: 35, maxHeight: 757 })
    expect(needsPlace({ right: 300, bottom: 29 }, size, { width: 1200, height: 800 }).right).toBe(772)
    expect(needsPlace({ right: 300, bottom: 29 }, size, { width: 400, height: 800 }).right).toBe(8)
  })
})

describe('the words', () => {
  it('are there in every language', () => {
    for (const lang of LANGS) for (const k of Object.keys(CATALOGS.ko.messages).filter((k) => k.startsWith('needs.') || k === 'shortcut.needsYou.open')) expect(CATALOGS[lang].messages[k as never], `${lang} ${k}`).toBeTruthy()
    expect(Object.keys(CATALOGS.ko.messages).filter((k) => k.startsWith('needs.')).length).toBeGreaterThan(20)
  })
})
