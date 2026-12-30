import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { ENTER_QUIET_MS } from '../../../core/sessions/sessionDriver'

// 모듈 싱글턴이라 테스트마다 새로 import해 상태(buffers·listeners·initialized)를 격리한다
// — worktreeBus.test.ts와 같은 관례.
let mod: typeof import('./sessionBus')

type DataEvent = { sessionId: string; data: string }
/** init()이 window.api.on('session:data')로 등록한 핸들러. main이 보내는 이벤트를 흉내내려면
 *  이것을 직접 부른다 — init의 계약(인자 없음·중복 호출 무해)은 바꾸지 않았다. */
let emit: (e: DataEvent) => void = () => {}
/** `rendererReady` 가 불린 순간 이미 리스너가 걸려 있었는지. 이 신고를 받은 메인이 붙잡아 둔
 *  재생 데이터를 흘리므로, 순서가 뒤집히면 그 출력이 갈 곳 없이 사라진다. */
let listenerWasSetAtReady: boolean | null = null

beforeEach(async () => {
  emit = () => {}
  listenerWasSetAtReady = null
  let listening = false
  // 테스트 환경은 node라 window가 없다. init()이 의존하는 최소한만 세운다.
  vi.stubGlobal('window', {
    api: {
      on: (channel: string, cb: (e: DataEvent) => void) => {
        // Only the output channel: init also listens for a remote tab's reset (sessionBus.reset.test.ts).
        if (channel !== 'session:data') return () => {}
        emit = cb
        listening = true
        return () => {}
      },
      system: {
        rendererReady: () => {
          listenerWasSetAtReady = listening
        }
      }
    }
  })
  vi.resetModules()
  mod = await import('./sessionBus')
  mod.init()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const CAP = 256 * 1024
/** 실제 절단 지점 — 상한 도달 후 청크마다 평탄화하지 않으려는 히스테리시스 (sessionBus.ts) */
const TRIM_AT = CAP * 1.5

describe('sessionBus', () => {
  it('리스너가 붙어 있으면 버퍼링하지 않고 바로 전달한다', () => {
    const got: string[] = []
    mod.attach('s1', (d) => got.push(d))
    emit({ sessionId: 's1', data: 'hello' })
    expect(got).toEqual(['hello'])
  })

  it('리스너가 없으면 버퍼에 모아 두고 attach 시 한 번에 준다', () => {
    emit({ sessionId: 's1', data: 'a' })
    emit({ sessionId: 's1', data: 'b' })
    const got: string[] = []
    mod.attach('s1', (d) => got.push(d))
    expect(got).toEqual(['ab'])
  })

  // 상한이 없으면 탭 없는 세션(오케스트레이션 워커)의 출력이 무계로 자란다.
  // 종전에 안전했던 것은 우연이다 — manager.ts의 PTY 영구 정지가 100KB에서 상한 역할을 했고,
  // 이후 그 정지에 자동 해제를 붙여 그 우연한 상한이 사라졌다.
  it('리스너가 없을 때 버퍼는 유계다 — 계속 밀어 넣어도 절단 지점을 넘지 않는다', () => {
    // 2MB를 100KB씩 밀어 넣는다. 상한이 없으면 2MB가 그대로 남는다
    for (let i = 0; i < 20; i++) emit({ sessionId: 's1', data: 'x'.repeat(100 * 1024) })
    let received = ''
    mod.attach('s1', (d) => {
      received = d
    })
    expect(received.length).toBeLessThanOrEqual(TRIM_AT)
    expect(received.length).toBeGreaterThanOrEqual(CAP) // 꼬리는 상한만큼 온전히 남긴다
  })

  it('절단되면 앞이 아니라 뒤가 남는다 (터미널은 최근 출력을 원한다)', () => {
    emit({ sessionId: 's1', data: 'FIRST' + 'x'.repeat(2 * CAP) }) // 절단 지점 초과
    emit({ sessionId: 's1', data: 'LAST' })
    let received = ''
    mod.attach('s1', (d) => {
      received = d
    })
    expect(received.endsWith('LAST')).toBe(true)
    expect(received).not.toContain('FIRST')
    expect(received.length).toBeLessThanOrEqual(TRIM_AT)
  })

  it('상한 이하면 전부 보존된다 — 정상 마운트 창의 회귀 방어', () => {
    // manager.ts의 highWater(100KB)보다 상한이 커야 spawn → TerminalView attach 창에서 잘리지 않는다
    const data = 'y'.repeat(100 * 1024)
    emit({ sessionId: 's1', data })
    let received = ''
    mod.attach('s1', (d) => {
      received = d
    })
    expect(received).toBe(data)
  })

  it('discard는 쌓인 버퍼를 지운다', () => {
    emit({ sessionId: 's1', data: 'a' })
    mod.discard('s1')
    const got: string[] = []
    mod.attach('s1', (d) => got.push(d))
    expect(got).toEqual([])
  })

  it('detach 후에는 전달이 멈추고 이후 출력은 다시 버퍼로 간다', () => {
    const first: string[] = []
    const off = mod.attach('s1', (d) => first.push(d))
    emit({ sessionId: 's1', data: 'a' })
    off()
    emit({ sessionId: 's1', data: 'b' }) // 리스너가 없으니 버퍼로
    const second: string[] = []
    mod.attach('s1', (d) => second.push(d))
    expect(first).toEqual(['a']) // detach 뒤의 'b'는 오지 않았다
    expect(second).toEqual(['b'])
  })

  // StrictMode(dev)는 마운트 직후 effect 를 한 번 걷었다가 다시 건다. 재생분을 넘겨받은 첫 터미널은
  // 그 자리에서 버려지므로, 되돌려 두지 않으면 남는 터미널은 빈 화면이다 — dev 앱을 다시 띄울 때마다
  // 되찾은 세션이 검은 탭으로 돌아오던 것 (2026-09-28 측정).
  it('넘겨받은 재생분은 같은 차례 안에 detach 되면 다음 attach 가 다시 받는다', () => {
    emit({ sessionId: 's1', data: 'replay' })
    const first: string[] = []
    const off = mod.attach('s1', (d) => first.push(d))
    off()
    emit({ sessionId: 's1', data: '+live' })
    const second: string[] = []
    mod.attach('s1', (d) => second.push(d))
    expect(first).toEqual(['replay'])
    expect(second).toEqual(['replay+live'])
  })

  it('차례가 지난 뒤의 detach 는 재생분을 되돌리지 않는다 — 탭을 닫았다 여는 것은 예전 그대로', async () => {
    emit({ sessionId: 's1', data: 'replay' })
    const off = mod.attach('s1', () => {})
    await Promise.resolve()
    off()
    const second: string[] = []
    mod.attach('s1', (d) => second.push(d))
    expect(second).toEqual([])
  })
})

// 이 수정의 계약이다. 메인은 이 신고를 받고서야 붙잡아 둔 재생 데이터를 흘리므로(main/rendererGate.ts),
// 신고가 리스너보다 먼저 나가면 Host 가 돌려준 스크롤백이 갈 곳 없이 사라진다 — 업데이트 뒤
// 재시작에서 탭만 남고 속은 검은 터미널이 되던 바로 그 경로다.
describe('init 의 준비 신고', () => {
  it('리스너를 건 뒤에 메인에 신고한다', () => {
    expect(listenerWasSetAtReady).toBe(true)
  })
})

// Performance audit (renderer, small): a session's last output arrives after its tab closed (the kill settles later),
// and it re-made the closed session's buffer, up to 384 KB held for the app's life. Output for a session just discarded
// is dropped for a while; a view attaching again takes it back at once.
describe('discard', () => {
  afterEach(() => vi.useRealTimers())

  it('drops output that arrives just after a discard', () => {
    vi.useFakeTimers()
    mod.discard('s1')
    emit({ sessionId: 's1', data: 'late' })
    const got: string[] = []
    mod.attach('s1', (d) => got.push(d))
    emit({ sessionId: 's1', data: 'again' })
    expect(got).toEqual(['again'])
  })

  it('holds output for that id again once the discard has settled', () => {
    vi.useFakeTimers()
    mod.discard('s1')
    vi.advanceTimersByTime(mod.DISCARD_SETTLE_MS + 1)
    emit({ sessionId: 's1', data: 'new' })
    const got: string[] = []
    mod.attach('s1', (d) => got.push(d))
    expect(got).toEqual(['new'])
  })
})

// Codex swallows an Enter that comes right after a paste (openai/codex#56982), and the browser pane's send pressed Enter
// 50 ms after its paste: the Enter now waits until the session has drawn the paste and gone quiet
describe('pasteAndSubmit', () => {
  const rig = () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const writes: Array<[number, string, string]> = []
    const pasted: string[] = []
    ;(window as unknown as { api: Record<string, unknown> }).api.sessions = {
      write: (id: string, data: string) => void writes.push([Date.now(), id, data])
    }
    mod.registerPaste('s1', (text) => void pasted.push(text))
    return { writes, pasted }
  }
  afterEach(() => vi.useRealTimers())

  it('pastes, then presses Enter once the session has drawn the paste and gone quiet', async () => {
    const r = rig()
    expect(mod.pasteAndSubmit('s1', 'a long batch')).toBe(true)
    expect(r.pasted).toEqual(['a long batch'])
    for (const t of [50, 180, 300]) {
      await vi.advanceTimersByTimeAsync(t - Date.now())
      emit({ sessionId: 's1', data: 'drawn' })
    }
    await vi.advanceTimersByTimeAsync(ENTER_QUIET_MS - 1)
    expect(r.writes).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(r.writes).toEqual([[300 + ENTER_QUIET_MS, 's1', '\r']])
  })

  it('output of another session does not count as this one drawing the paste', async () => {
    const r = rig()
    mod.pasteAndSubmit('s1', 'a long batch')
    await vi.advanceTimersByTimeAsync(50)
    emit({ sessionId: 's2', data: 'elsewhere' })
    await vi.advanceTimersByTimeAsync(400)
    expect(r.writes).toEqual([])
  })

  it('leaves the paste without its Enter when a question opened meanwhile, which the Enter would answer', async () => {
    const r = rig()
    let screen = '\u203a a long batch'
    const off = mod.registerScreen('s1', () => screen)
    expect(mod.pasteAndSubmit('s1', 'a long batch')).toBe(true)
    await vi.advanceTimersByTimeAsync(50)
    screen = 'Would you like to run the following command?\n\n\u203a 1. Yes, proceed (y)\n  2. No (esc)'
    emit({ sessionId: 's1', data: 'drawn' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(r.writes).toEqual([])
    off()
  })

  it('answers false and writes nothing when no terminal is registered for the session', async () => {
    const r = rig()
    expect(mod.pasteAndSubmit('gone', 'x')).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(r.writes).toEqual([])
  })
})

// W4: whether a session can take a paste is asked before its tab is brought forward, so a refusal comes first and
// nothing is shown for a paste that cannot land.
describe('canPaste', () => {
  it('is true only while a paste is registered for the session', () => {
    expect(mod.canPaste('s9')).toBe(false)
    const off = mod.registerPaste('s9', () => {})
    expect(mod.canPaste('s9')).toBe(true)
    off()
    expect(mod.canPaste('s9')).toBe(false)
  })
})

// Final review I1: a chat composer registered as a paster made Design Mode's paste-and-Enter report "sent" for a chat
// session, emptying its tray while nothing arrived. A composer pastes; it never submits.
describe('a paste that does not submit', () => {
  it('is refused by pasteAndSubmit and submitInto, and taken by pasteInto', () => {
    const pasted: string[] = []
    const writes: string[] = []
    ;(window as unknown as { api: Record<string, unknown> }).api.sessions = { write: (_id: string, d: string) => void writes.push(d) }
    const off = mod.registerPaste('chat1', (text) => void pasted.push(text), { submits: false })
    expect(mod.pasteAndSubmit('chat1', 'batch')).toBe(false)
    expect(mod.submitInto('chat1')).toBe(false)
    expect(pasted).toEqual([])
    expect(mod.pasteInto('chat1', 'context')).toBe(true)
    expect(pasted).toEqual(['context'])
    expect(writes).toEqual([])
    off()
  })
})

// Final review I5: with bracketed paste off (a CLI still starting), every line break of a paste is an Enter. The paste
// says whether it takes a text; attach asks first.
describe('a paste that takes only some text', () => {
  it('canPaste and pasteInto ask it, and pasteInto reports its own failure', () => {
    let bracketed = false
    let took = true
    const off = mod.registerPaste('t1', () => took, { accepts: (text) => !/[\r\n]/.test(text) || bracketed })
    expect(mod.canPaste('t1')).toBe(true)
    expect(mod.canPaste('t1', 'one line')).toBe(true)
    expect(mod.canPaste('t1', 'two\nlines')).toBe(false)
    expect(mod.pasteInto('t1', 'two\nlines')).toBe(false)
    bracketed = true
    expect(mod.canPaste('t1', 'two\nlines')).toBe(true)
    took = false
    expect(mod.pasteInto('t1', 'two\nlines')).toBe(false)
    off()
  })
})
