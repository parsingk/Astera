// Settings › Phones (Mobile M1 design §11). No DOM here: the pieces are drawn to text, and what they send is read from the
// props React would call.
import { describe, it, expect, vi } from 'vitest'
import React, { isValidElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { encode } from 'uqr'
import { t as say, type MessageKey } from '../../../core/i18n'
import type { PhoneGrant } from '../../../core/remote/phoneGrant'
import type { PhoneRow } from '../../../core/remote/phoneStatus'

vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'ko', t: (key: MessageKey, params?: Record<string, string | number>) => say('ko', key, params) }) }))
vi.mock('../lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))

const { PhoneAddresses, PhoneCard, nextAnswer } = await import('./PhonesSettings')
const { PairAsk, PairCode } = await import('./PhonePairDialog')
const { PhoneActions, PhoneProjects } = await import('./PhoneGrantFields')
const { qrPath } = await import('./PhoneQr')

const PROJECTS = [{ id: 'p1', name: 'shop-api' }, { id: 'p2', name: 'product-video' }, { id: 'p3', name: 'admin-web' }]
const NOW = new Date(2026, 11, 29, 21, 0).getTime()
const phone = (grant: Partial<PhoneGrant> = {}, over: Partial<PhoneRow> = {}): PhoneRow => ({
  id: 'ph_1', name: '내 Galaxy', addedAt: new Date(2026, 11, 29, 9, 0).toISOString(), lastSeenAt: null, connected: true, endsAt: new Date(2027, 0, 28).toISOString(),
  grant: { actions: [], projects: ['p1'], namesOnly: false, ...grant }, ...over
})
const html = (el: ReactElement): string => renderToStaticMarkup(el)
/** Every element a component returned, its own children only. */
function all(node: unknown): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(all)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...all(node.props.children)]
}
const inputs = (el: ReactElement): ReactElement<Record<string, unknown>>[] => all(el).filter((x) => x.type === 'input')
const tick = (el: ReactElement<Record<string, unknown>>, checked: boolean): void => (el.props.onChange as (e: unknown) => void)({ target: { checked } })
const checkedCount = (text: string): number => text.split('checked=""').length - 1

describe('a phone in the list', () => {
  const card = (p: PhoneRow, open: boolean): string => html(React.createElement(PhoneCard, { phone: p, projects: PROJECTS, open, now: NOW, onOpen: () => {}, onGrant: () => {}, onRemove: () => {} }))
  it('closed: its name, what it may do, and whether it is here', () => {
    const text = card(phone(), false)
    for (const part of ['내 Galaxy', '프로젝트 1개, 보기', '지금 연결됨', 'aria-expanded="false"']) expect(text).toContain(part)
    expect(text).not.toContain('연결 해제')
  })
  it('open: its switches as they are, its projects, when it lapses and the way out', () => {
    const text = card(phone({ actions: ['reply', 'approve'], projects: ['p1', 'p2'] }), true)
    for (const part of ['aria-expanded="true"', '할 수 있는 일', '답장 보내기', '허용한 명령은 이 컴퓨터에서 바로 실행됩니다', '연결 가능 프로젝트', 'admin-web', '이름과 상태만 보내기', '12월 29일에 연결함. 30일 동안 쓰지 않으면 해제됩니다.', '연결 해제'])
      expect(text).toContain(part)
    expect(checkedCount(text)).toBe(4)
  })
})

describe('the fields of a grant', () => {
  it('a switch sends every action as it then is', () => {
    const sent: string[][] = []
    const fields = PhoneActions({ actions: ['reply'], onChange: (a) => sent.push(a) })
    const [reply, approve] = inputs(fields)
    tick(approve, true)
    tick(reply, false)
    expect(sent).toEqual([['reply', 'approve'], []])
  })
  it('a box sends every project as it then is, one that is gone from Astera with them', () => {
    const sent: string[][] = []
    const fields = PhoneProjects({ projects: PROJECTS, chosen: ['p1', 'p2', 'gone'], keepOne: true, onChange: (p) => sent.push(p) })
    const boxes = inputs(fields)
    tick(boxes[2], true)
    tick(boxes[0], false)
    expect(sent).toEqual([['p1', 'p2', 'gone', 'p3'], ['p2', 'gone']])
  })
  it('a project whose folder is gone says so, and can only be taken away', () => {
    const projects = [{ id: 'p1', name: 'shop-api' }, { id: 'p2', name: 'demo', gone: true as const }]
    const fields = (chosen: string[]) => PhoneProjects({ projects, chosen, onChange: () => {} })
    expect(html(fields([]))).toContain('폴더 없음')
    expect(inputs(fields([])).map((x) => x.props.disabled)).toEqual([false, true])
    expect(inputs(fields(['p2'])).map((x) => x.props.disabled)).toEqual([false, false])
    expect(html(PhoneProjects({ projects: PROJECTS, chosen: [], onChange: () => {} }))).not.toContain('폴더 없음')
  })
  it('the last project of a paired phone cannot be taken away', () => {
    expect(inputs(PhoneProjects({ projects: PROJECTS, chosen: ['p1', 'gone'], keepOne: true, onChange: () => {} })).map((x) => x.props.disabled)).toEqual([true, false, false])
    expect(inputs(PhoneProjects({ projects: PROJECTS, chosen: ['p1'], onChange: () => {} })).map((x) => x.props.disabled)).toEqual([false, false, false])
  })
})

describe('the addresses phones connect at', () => {
  const HERE = [{ address: '192.168.0.10', iface: 'en0' }, { address: '100.64.0.5', iface: 'Tailscale' }]
  const at = (o: { chosen: string[]; at?: string[]; starting?: boolean; busy?: boolean; onChange?(a: string[]): void }) =>
    PhoneAddresses({ here: HERE, at: o.chosen, starting: false, busy: false, onChange: () => {}, ...o })
  const disabled = (el: ReactElement) => inputs(el).map((x) => x.props.disabled)
  it('are boxes, and each change sends all that are then chosen', () => {
    const sent: string[][] = []
    const one = at({ chosen: ['192.168.0.10'], onChange: (a) => sent.push(a) })
    for (const part of ['192.168.0.10 (en0)', '100.64.0.5 (Tailscale)']) expect(html(one)).toContain(part)
    expect(inputs(one).map((x) => x.props.checked)).toEqual([true, false])
    tick(inputs(one)[1], true)
    tick(inputs(at({ chosen: ['192.168.0.10', '100.64.0.5'], onChange: (a) => sent.push(a) }))[0], false)
    expect(sent).toEqual([['192.168.0.10', '100.64.0.5'], ['100.64.0.5']])
  })
  it('the last one a phone could reach cannot be taken away', () => {
    expect(disabled(at({ chosen: ['192.168.0.10'] }))).toEqual([true, false])
    expect(disabled(at({ chosen: ['192.168.0.10', '100.64.0.5'] }))).toEqual([false, false])
    expect(html(at({ chosen: ['192.168.0.10'] }))).toContain('주소를 하나 이상 고르세요')
  })
  it('one this computer has no more is shown, says so, and goes once there is another', () => {
    const gone = at({ chosen: ['192.168.9.9', '100.64.0.5'], at: ['100.64.0.5'] })
    expect(html(gone)).toContain('192.168.9.9')
    expect(html(gone).split('지금 사용할 수 없음')).toHaveLength(2)
    expect(disabled(gone)).toEqual([false, false, true])
    expect(disabled(at({ chosen: ['192.168.9.9'], at: [] }))).toEqual([true, false, false])
  })
  it('one that went with its network after it was opened says so too', () => {
    const text = html(at({ chosen: ['192.168.0.10', '100.99.9.9'], at: ['192.168.0.10', '100.99.9.9'] }))
    expect(text.split('지금 사용할 수 없음')).toHaveLength(2)
  })
  it('none is said to be missing while they are still being opened, and none is turned meanwhile', () => {
    expect(html(at({ chosen: ['192.168.0.10'], at: [], starting: true }))).not.toContain('지금 사용할 수 없음')
    expect(disabled(at({ chosen: ['192.168.0.10', '100.64.0.5'], busy: true }))).toEqual([true, true])
  })
})

describe('the pairing window', () => {
  const step = { at: 'asked', id: 'o1', name: 'Pixel 10', digits: '482190', until: new Date(NOW + 60_000).toISOString() } as const
  const connect = (text: string): string => text.slice(text.lastIndexOf('<button'))
  it('asks with everything off and nothing chosen, and cannot be answered yes like that', () => {
    const text = html(React.createElement(PairAsk, { step, projects: PROJECTS, busy: false, onAccept: () => {}, onClose: () => {} }))
    for (const part of ['이 모바일 기기를 연결할까요?', 'Pixel 10', '482 190', '모바일에도 같은 번호가 보여야 합니다', '보기 외에 허용할 일', '프로젝트를 하나 이상 고르세요']) expect(text).toContain(part)
    expect(checkedCount(text)).toBe(0)
    expect(connect(text)).toContain('disabled')
  })
  it('with no project in Astera it says to add one', () => {
    expect(html(React.createElement(PairAsk, { step, projects: [], busy: false, onAccept: () => {}, onClose: () => {} }))).toContain('프로젝트를 먼저 추가하세요')
  })
  it('shows the code with its time, and the text only when it is asked for', () => {
    const code = { at: 'code', id: 'o1', text: 'astera-phone:v1:192.168.0.10:47831:abc', expiresAt: new Date(NOW + 108_000).toISOString() } as const
    const draw = (text: boolean): string => html(React.createElement(PairCode, { step: code, now: NOW, text, onText: () => {} }))
    expect(draw(false)).toContain('남은 시간 1:48')
    expect(draw(false)).toContain('주소와 코드 보기')
    expect(draw(false)).not.toContain(code.text)
    expect(draw(true)).toContain(code.text)
  })
})

describe('the QR code', () => {
  it('draws every dark square of the code and no other', () => {
    const text = 'astera-phone:v1:192.168.0.10:47831:abc'
    const { data, size } = encode(text, { ecc: 'M', border: 4 })
    const drawn = data.map((row) => row.map(() => false))
    const { d, size: drawnSize } = qrPath(text)
    for (const m of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) for (let x = 0; x < Number(m[3]); x++) drawn[Number(m[2])][Number(m[1]) + x] = true
    expect(drawnSize).toBe(size)
    expect(drawn).toEqual(data)
  })
})

describe('what the page shows after a read', () => {
  type Answer = Parameters<typeof nextAnswer>[1]
  const good = (n: number): Answer => ({ ok: true, body: { unsaved: [String(n)] } }) as never
  const bad: Answer = { ok: false, code: 'TIMEOUT', message: 'x' }
  it('is the answer, a failed one too', () => {
    expect(nextAnswer(null, bad, false)).toBe(bad)
    const newer = good(2)
    expect(nextAnswer(good(1), newer, true)).toBe(newer)
    expect(nextAnswer(good(1), bad, false)).toBe(bad)
  })
  // The page is what holds the pairing window: replaced by a failure, it took a pairing away half way
  it('stays as it was while a phone is being paired and one read fails', () => {
    const was = good(1)
    expect(nextAnswer(was, bad, true)).toBe(was)
    expect(nextAnswer(bad, bad, true)).toBe(bad)
  })
})
