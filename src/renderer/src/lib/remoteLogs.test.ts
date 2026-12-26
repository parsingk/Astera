import { describe, expect, it } from 'vitest'
import type { DiagnosticsReply, LogAsk, LogPage } from '../../../core/diagnostics/types'
import { BLOCK_LINES, agoText, createFinder, createLogView, logLineParts, shownBlocks, textOf, type LogBlock, type LogViewState } from './remoteLogs'

const lines = (a: number, b: number): string => Array.from({ length: b - a }, (_, i) => `line ${a + i}\n`).join('')
/** A log on a remote, given `size` lines a page: the cursor is a line's number. */
const remote = (o: { size?: number; over?: 'link' | 'ssh' } = {}) => {
  let over = o.over ?? 'link'
  const all: string[] = []
  const asks: LogAsk[] = []
  let broken: { code: string; message: string } | null = null
  let gen = 0
  let tail: string | undefined
  const size = o.size ?? 10
  const read = async (a: LogAsk & { name: string }): Promise<DiagnosticsReply<LogPage>> => {
    asks.push(a)
    if (broken) return { ok: false, ...broken }
    const at = (c: string): number | null => (c.startsWith(`${gen}:`) ? Number(c.slice(c.indexOf(':') + 1)) : null)
    const given = a.after ?? a.before
    const pos = given === undefined ? null : at(given)
    const reset = given !== undefined && pos === null
    const [from, to] = a.after !== undefined && pos !== null ? [pos, Math.min(all.length, pos + size)] : [Math.max(0, (a.before !== undefined && pos !== null ? pos : all.length) - size), a.before !== undefined && pos !== null ? pos : all.length]
    const atEnd = to === all.length && !(a.before !== undefined && !reset)
    return {
      ok: true,
      over,
      value: { name: a.name, text: all.slice(from, to).map((l) => `${l}\n`).join(''), ...(atEnd && tail !== undefined ? { tail } : {}), start: `${gen}:${from}`, end: `${gen}:${to}`, atStart: from === 0, atEnd, ...(reset ? { reset: true as const } : {}) }
    }
  }
  return {
    read,
    asks,
    write: (text: string) => void all.push(...text.split('\n').filter((l) => l !== '')),
    tail: (t: string | undefined) => void (tail = t),
    restart: () => {
      gen++
      all.length = 0
    },
    breaks: (b: { code: string; message: string } | null) => void (broken = b),
    route: (r: 'link' | 'ssh') => void (over = r)
  }
}
const rig = (r: ReturnType<typeof remote>) => {
  const states: LogViewState[] = []
  let wake: () => void = () => {}
  let paused = false
  const view = createLogView({ read: r.read, onState: (s) => void states.push(s), sleep: () => new Promise((ok) => (wake = ok)), paused: () => paused, everyMs: 5_000 })
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  return { view, states, last: () => states[states.length - 1], settle, turn: async () => (wake(), settle()), pause: (p: boolean) => void (paused = p) }
}

describe('createLogView (remote logs and diagnosis design §5.4)', () => {
  it('shows the last page, then what comes, no line twice and in their order', async () => {
    const r = remote()
    r.write(lines(0, 25))
    const v = rig(r)
    v.view.open('host')
    expect(v.last()).toMatchObject({ name: 'host', phase: 'reading' })
    await v.settle()
    expect(textOf(v.last())).toBe(lines(15, 25))
    expect(v.last()).toMatchObject({ phase: 'ready', atStart: false })
    r.write(lines(25, 50))
    await v.turn()
    // More than a page came: taken on at once, without waiting for the next turn
    expect(textOf(v.last())).toBe(lines(15, 50))
    await v.turn()
    expect(textOf(v.last())).toBe(lines(15, 50))
  })
  it('a line being written shows at the end and is replaced by the whole one', async () => {
    const r = remote()
    r.write('a\n')
    r.tail('half')
    const v = rig(r)
    v.view.open('host')
    await v.settle()
    expect(v.last().tail).toEqual({ time: null, text: 'half' })
    // Copied and searched as the lines above it are, with its time
    r.tail('2026-12-26T05:03:21.000Z half')
    await v.turn()
    expect(v.last().tail?.time).toMatch(/^12-26 /)
    expect(textOf(v.last())).toMatch(/^a\n12-26 .* half\n$/)
    expect(createFinder()(shownBlocks(v.last()), 'half').hits).toHaveLength(1)
    r.write('half done\n')
    r.tail(undefined)
    await v.turn()
    expect(textOf(v.last())).toBe('a\nhalf done\n')
    expect(v.last().tail).toBeUndefined()
  })
  it('walks back a page at a press, and to the start for a search', async () => {
    const r = remote()
    r.write(lines(0, 45))
    const v = rig(r)
    v.view.open('host')
    await v.settle()
    const older = v.view.older()
    expect(v.last().loading).toBe(true)
    await older
    expect(textOf(v.last())).toBe(lines(25, 45))
    expect(v.last().loading).toBe(false)
    await v.view.all()
    expect(textOf(v.last())).toBe(lines(0, 45))
    expect(v.last().atStart).toBe(true)
    const asked = r.asks.length
    await v.view.older()
    await v.view.all()
    expect(r.asks).toHaveLength(asked)
  })
  // Final review, minor 16: what somebody was reading does not go from under them
  it('a log that started again goes on under what was read, with a mark between', async () => {
    const r = remote()
    r.write(lines(0, 5))
    const v = rig(r)
    v.view.open('host')
    await v.settle()
    r.restart()
    r.write('new\n')
    await v.turn()
    expect(textOf(v.last())).toBe(`${lines(0, 5)}⋯\nnew\n`)
    expect(v.last()).toMatchObject({ atStart: true, error: null })
    expect(v.last().blocks.map((b) => b.gap ?? false)).toEqual([false, true])
    r.write('more\n')
    await v.turn()
    expect(textOf(v.last())).toBe(`${lines(0, 5)}⋯\nnew\nmore\n`)
  })
  // Final review, minor 15
  it('an earlier page asked for before the log started again is dropped', async () => {
    const r = remote()
    r.write(lines(0, 25))
    const v = rig(r)
    v.view.open('host')
    await v.settle()
    const older = v.view.older()
    r.restart()
    r.write('new\n')
    v.view.wake()
    await older
    await v.settle()
    expect(textOf(v.last())).toBe(`${lines(15, 25)}⋯\nnew\n`)
    expect(v.last().loading).toBe(false)
  })
  it('a page ahead that is gone ends the walk where it is', async () => {
    const r = remote()
    r.write(lines(0, 25))
    const v = rig(r)
    v.view.open('host')
    await v.settle()
    r.restart()
    r.write('new\n')
    await v.view.older()
    expect(textOf(v.last())).toBe(lines(15, 25))
    expect(v.last().atStart).toBe(true)
  })
  it('a link that drops keeps what was read, says why, and goes on when it is back', async () => {
    const r = remote()
    r.write(lines(0, 3))
    const v = rig(r)
    v.view.open('host')
    await v.settle()
    r.breaks({ code: 'RUNTIME_OFFLINE', message: 'gone' })
    await v.turn()
    expect(v.last()).toMatchObject({ phase: 'ready', error: { code: 'RUNTIME_OFFLINE', message: 'gone' } })
    expect(textOf(v.last())).toBe(lines(0, 3))
    r.breaks(null)
    r.write('back\n')
    await v.turn()
    expect(v.last().error).toBeNull()
    expect(textOf(v.last())).toBe(`${lines(0, 3)}back\n`)
  })
  it('a first read that fails says so, and is tried again', async () => {
    const r = remote()
    r.write('a\n')
    r.breaks({ code: 'FAILED', message: 'x' })
    const v = rig(r)
    v.view.open('host')
    await v.settle()
    expect(v.last()).toMatchObject({ phase: 'failed', error: { code: 'FAILED' } })
    r.breaks(null)
    await v.turn()
    expect(v.last().phase).toBe('ready')
  })
  // Final review I4: with nobody to say that the remote is on again, a window left open showed nothing new for ever
  it('read over ssh it looks every fourth turn, at once when it is told the remote is on, and every turn once the link answers', async () => {
    const r = remote({ over: 'ssh' })
    r.write('a\n')
    const v = rig(r)
    v.view.open('host')
    await v.settle()
    for (let i = 0; i < 3; i++) await v.turn()
    expect(r.asks).toHaveLength(1)
    r.write('b\n')
    await v.turn()
    expect(textOf(v.last())).toBe('a\nb\n')
    r.write('c\n')
    r.route('link')
    v.view.wake()
    await v.settle()
    expect(textOf(v.last())).toBe('a\nb\nc\n')
    r.write('d\n')
    await v.turn()
    expect(textOf(v.last())).toBe('a\nb\nc\nd\n')
  })
  // Final review, minor 17: each try over SSH is a connection and a login
  it('a read that keeps failing is tried less and less often, up to every sixth turn', async () => {
    const r = remote()
    r.write('a\n')
    r.breaks({ code: 'RUNTIME_OFFLINE', message: 'gone' })
    const v = rig(r)
    v.view.open('host')
    await v.settle()
    const at: number[] = []
    for (let i = 1; i <= 25; i++) {
      const before = r.asks.length
      await v.turn()
      if (r.asks.length > before) at.push(i)
    }
    expect(at).toEqual([1, 3, 7, 13, 19, 25])
  })
  it('rests while the window is hidden', async () => {
    const r = remote()
    r.write('a\n')
    const v = rig(r)
    v.view.open('host')
    await v.settle()
    v.pause(true)
    await v.turn()
    expect(r.asks).toHaveLength(1)
    v.pause(false)
    await v.turn()
    expect(r.asks).toHaveLength(2)
  })
  it('another log opened, or the window closed, drops what was on its way', async () => {
    const r = remote()
    r.write(lines(0, 3))
    const v = rig(r)
    v.view.open('host')
    v.view.open('gateway')
    await v.settle()
    expect(v.last().name).toBe('gateway')
    expect(v.states.filter((s) => s.phase === 'ready').every((s) => s.name === 'gateway')).toBe(true)
    const n = v.states.length
    v.view.stop()
    await v.turn()
    expect(v.states).toHaveLength(n)
  })
  it('keeps its lines in blocks whose place does not change as lines come before and after them', async () => {
    const r = remote({ size: BLOCK_LINES * 2 + 10 })
    r.write(lines(0, BLOCK_LINES * 4))
    const v = rig(r)
    v.view.open('host')
    await v.settle()
    const before = v.last().blocks
    r.write('new\n')
    await v.turn()
    await v.view.older()
    const after = v.last().blocks
    expect(after.every((b) => b.lines.length <= BLOCK_LINES)).toBe(true)
    // The whole ones are the same objects, so nothing of them is drawn again
    for (const b of before.filter((x) => x.lines.length === BLOCK_LINES)) expect(after).toContain(b)
    expect(new Set(after.map((b) => b.id)).size).toBe(after.length)
  })
})

describe('logLineParts', () => {
  it('puts the time in the given zone and leaves the rest', () => {
    expect(logLineParts('2026-12-26T05:03:21.123Z Host: listening', 'Asia/Seoul')).toEqual({ time: '12-26 14:03:21', text: 'Host: listening' })
    expect(logLineParts('2026-12-31T23:59:59.000Z x', 'Asia/Seoul')).toEqual({ time: '01-01 08:59:59', text: 'x' })
    expect(logLineParts('    at leave (host.js:1:2)')).toEqual({ time: null, text: '    at leave (host.js:1:2)' })
    expect(logLineParts('2026-13-45T99:99:99.000Z x').time).toBeNull()
  })
  it('takes out colours and control characters, and keeps markup as the text it is', () => {
    expect(logLineParts('\u001b[31mred\u001b[0m\u0007\u0000 a\tb <script>x</script>')).toEqual({ time: null, text: 'red a\tb <script>x</script>' })
  })
})

describe('createFinder', () => {
  const block = (id: number, texts: string[]): LogBlock => ({ id, lines: texts.map((text) => ({ time: null, text })) })
  it('finds every place in the order of the lines, whatever the case', () => {
    const found = createFinder()([block(1, ['Failed failed', 'ok']), block(2, ['x', 'FAILED'])], 'failed')
    expect(found.hits).toEqual([
      { block: 1, line: 0, at: 0 },
      { block: 1, line: 0, at: 7 },
      { block: 2, line: 1, at: 0 }
    ])
    expect(found.more).toBe(false)
    expect(found.of(2)).toEqual([{ block: 2, line: 1, at: 0 }])
  })
  it('an empty search finds nothing, and one that is a pattern is only text', () => {
    expect(createFinder()([block(1, ['a.b'])], '').hits).toEqual([])
    expect(createFinder()([block(1, ['a.b axb'])], 'a.b').hits).toEqual([{ block: 1, line: 0, at: 0 }])
  })
  // Final review I6 and I7: what did not change is not drawn again, and a common letter does not stop the app
  it('gives a block that did not change the same list, and one with none always the same empty one', () => {
    const find = createFinder()
    const [a, b] = [block(1, ['x failed']), block(2, ['ok'])]
    const first = find([a, b], 'failed')
    const next = find([block(0, ['failed']), a, b, block(3, ['failed'])], 'failed')
    expect(next.hits).toHaveLength(3)
    expect(next.of(1)).toBe(first.of(1))
    expect(next.of(2)).toBe(first.of(99))
    expect(find([a, b], 'ok').of(1)).toHaveLength(0)
  })
  it('stops at a number of places, and says that there are more', () => {
    const find = createFinder(5)
    const found = find([block(1, ['eee']), block(2, ['eee']), block(3, ['eee'])], 'e')
    expect(found.hits).toHaveLength(5)
    expect(found.more).toBe(true)
    expect(found.of(2)).toHaveLength(2)
    expect(found.of(3)).toHaveLength(0)
    expect(createFinder(3)([block(1, ['eee'])], 'e').more).toBe(false)
  })
})

describe('agoText', () => {
  const now = Date.parse('2026-12-26T12:00:00.000Z')
  it('says how long ago in the language, and a clock ahead as now', () => {
    const at = (ms: number): string => new Date(now - ms).toISOString()
    expect(agoText(at(20_000), now, 'ko')).toBe('지금')
    expect(agoText(at(-90_000), now, 'ko')).toBe('지금')
    expect(agoText(at(12 * 60_000), now, 'ko')).toBe('12분 전')
    expect(agoText(at(2 * 3_600_000), now, 'ko')).toBe('2시간 전')
    expect(agoText(at(3 * 86_400_000), now, 'ko')).toBe('3일 전')
    expect(agoText(at(12 * 60_000), now, 'en')).toBe('12 minutes ago')
    expect(agoText('nonsense', now, 'ko')).toBe('')
  })
})
