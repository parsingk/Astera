import { describe, expect, it } from 'vitest'
import type { OutputPiece, Said } from '../../../../packages/mobile-client/src'
import { AHEAD, AT_ONCE, createFilm, PIECE, type FilmState } from './film'

type Got = { value: OutputPiece } | { problem: Said }
const MB = 1 << 20
/** A film of so many pieces, and what was asked of the computer; each question is answered by the test. */
function rig(pieces: number, more = 0, ahead?: number) {
  const size = pieces * PIECE + more
  const asked: Array<{ i: number; a: { offset: number; length: number; since?: unknown }; done(g: Got): void }> = []
  const put: number[] = []
  const states: FilmState[] = []
  const waits: Array<{ ms: number; run(): void }> = []
  const r = { size, asked, put, states, waits, good: (_: number): boolean | Error | Promise<boolean> => true }
  const film = createFilm({
    size, ahead,
    read: (a) => new Promise((done) => void asked.push({ i: a.offset / PIECE, a, done })),
    put: async (offset) => {
      const ok = await r.good(offset / PIECE)
      if (ok instanceof Error) throw ok
      if (ok) put.push(offset / PIECE)
      return ok
    },
    after: (ms, run) => {
      const w = { ms, run }
      waits.push(w)
      return () => void (waits.includes(w) && waits.splice(waits.indexOf(w), 1))
    },
    onState: (s) => states.push(s)
  })
  const settle = async (): Promise<void> => void (await new Promise((r) => setTimeout(r)))
  const piece = (i: number, over: Partial<OutputPiece> = {}): Got => ({ value: { identity: 'a', size, mtimeMs: 5, changing: false, offset: i * PIECE, base64: 'x', sha256: 'y', ...over } })
  /** The oldest open question of this piece. */
  const answer = async (i: number, g: Got = piece(i)): Promise<void> => {
    asked.find((q) => q.i === i && !answered.has(q))!.done(g)
    answered.add(asked.find((q) => q.i === i && !answered.has(q))!)
    await settle()
  }
  const answered = new Set<unknown>()
  const order = (): number[] => asked.map((q) => q.i)
  const all = async (): Promise<void> => {
    for (let q; (q = asked.find((x) => !answered.has(x))); ) await answer(q.i)
  }
  return Object.assign(r, { film, piece, answer, order, all })
}

describe('which bytes of a film are asked for', () => {
  it('says how far it is here from where the player stands', async () => {
    const r = rig(40)
    const to = (): number => (r.states.at(-1) as { to: number }).to / PIECE
    r.film.need(0, 10)
    await r.answer(1)
    expect(to()).toBe(0)
    await r.answer(0)
    expect(to()).toBe(2)
    r.film.need(20 * PIECE, 10)
    await r.answer(2)
    expect(to()).toBe(20)
    await r.answer(20)
    expect(to()).toBe(21)
    r.film.need(PIECE, 10)
    await r.answer(3)
    expect(to()).toBe(4)
  })
  it('is the wanted place first, then what is ahead of it, two at once and never a piece twice', async () => {
    const r = rig(40)
    r.film.need(2 * PIECE + 5, 10)
    expect(r.order()).toEqual([2, 3])
    expect(AT_ONCE).toBe(2)
    await r.answer(2)
    r.film.need(2 * PIECE + 500, 10)
    await r.all()
    const ahead = AHEAD / PIECE
    expect(r.order()).toEqual([2, ...Array.from({ length: ahead }, (_, k) => 3 + k)])
    expect(new Set(r.put).size).toBe(r.put.length)
    // Read on, the place 8 MB ahead moves with it
    r.film.need(4 * PIECE, 10)
    await r.all()
    expect(r.order().slice(-2)).toEqual([2 + ahead + 1, 2 + ahead + 2])
  })
  it('does not ask again for one the phone is still writing down, nor for a place it was told of before', async () => {
    const r = rig(3)
    let written = (_: boolean): void => {}
    r.good = (i) => (i === 0 ? new Promise((ok) => (written = ok)) : true)
    for (let k = 0; k < 3; k++) r.film.need(0, 10)
    await r.answer(0)
    await r.answer(1)
    await r.answer(2)
    expect(r.order()).toEqual([0, 1, 2])
    written(true)
    await r.all()
    expect(r.order()).toEqual([0, 1, 2])
    expect(r.put.sort()).toEqual([0, 1, 2])
  })
  it('reads nothing ahead for who wants only that', async () => {
    const r = rig(40, 0, 0)
    r.film.need(5 * PIECE, 2 * PIECE)
    await r.all()
    expect(r.order()).toEqual([5, 6])
  })
  it('asks for whole pieces, and for what is left at the end', async () => {
    const r = rig(1, 100)
    r.film.need(0, r.size)
    expect(r.asked.map((q) => [q.a.offset, q.a.length])).toEqual([[0, PIECE], [PIECE, 100]])
  })
  it('jumps: what was waiting for the old place is dropped, but not what the player still stands at', async () => {
    const r = rig(100)
    r.film.need(0, 10)
    r.film.need(50 * PIECE, 10)
    await r.answer(0)
    await r.answer(1)
    expect(r.order()).toEqual([0, 1, 50, 51])
    r.film.need(80 * PIECE, 10)
    r.film.need(90 * PIECE, 10)
    await r.answer(50)
    await r.answer(51)
    expect(r.order().slice(4)).toEqual([90, 80])
  })
  it('reads a film whose index is at its end', async () => {
    const r = rig(60)
    r.film.need(0, 10)
    r.film.need(59 * PIECE, PIECE)
    await r.answer(0)
    r.film.need(1 * PIECE, 10)
    await r.answer(1)
    expect(r.order()).toEqual([0, 1, 59, 2])
  })
  it('tells how much of it is here, up to all of it', async () => {
    const r = rig(1, 100)
    r.film.need(0, r.size)
    await r.all()
    expect(r.states).toEqual([{ at: 'reading', bytes: PIECE, to: PIECE }, { at: 'reading', bytes: r.size, to: r.size }])
  })
})

describe('a film that is not the one it was', () => {
  it('has the version of its first piece asked for with every other', async () => {
    const r = rig(5)
    r.film.need(0, 10)
    await r.answer(0)
    expect(r.asked.map((q) => q.a.since)).toEqual([undefined, undefined, { identity: 'a', size: r.size }])
  })
  it.each<[string, (r: ReturnType<typeof rig>) => Got]>([
    ['another file', () => ({ problem: { say: 'changed' } })],
    ['the same one written again', (r) => r.piece(1, { mtimeMs: 6 })],
    ['one of another size', (r) => r.piece(1, { size: 7 })],
    ['another in the piece asked for beside the first', (r) => r.piece(1, { identity: 'b' })],
    ['one being written', (r) => r.piece(1, { changing: true })]
  ])('ends as %s', async (_what, second) => {
    const r = rig(5)
    r.film.need(0, 10)
    await r.answer(0)
    await r.answer(1, second(r))
    expect(r.states.at(-1)).toEqual({ at: 'ended', why: 'changed' })
    const n = r.asked.length
    r.film.need(3 * PIECE, 10)
    r.film.retry()
    expect(r.asked).toHaveLength(n)
    expect(r.put).toEqual([0])
  })
  it('ends where the size is not what the list said', async () => {
    const r = rig(5)
    r.film.need(0, 10)
    await r.answer(0, r.piece(0, { size: 9 * MB }))
    expect(r.states).toEqual([{ at: 'ended', why: 'changed' }])
  })
})

describe('a film that cannot be read on', () => {
  it.each<Said>([{ say: 'not-reached' }, { say: 'busy' }])('waits while the computer does not answer (%o), and goes on', async (problem) => {
    const r = rig(5)
    r.film.need(0, 10)
    await r.answer(0, { problem })
    await r.answer(1, { problem })
    expect(r.states).toEqual([{ at: 'waiting' }])
    expect([r.asked.length, r.waits.length]).toEqual([2, 1])
    r.waits[0].run()
    expect(r.order()).toEqual([0, 1, 0, 1])
    await r.answer(0)
    expect(r.states.at(-1)).toEqual({ at: 'reading', bytes: PIECE, to: PIECE })
  })
  it('goes on when what was asked beside it is answered after all', async () => {
    const r = rig(5)
    r.film.need(0, 10)
    await r.answer(0, { problem: { say: 'busy' } })
    await r.answer(1)
    expect(r.states).toEqual([{ at: 'waiting' }, { at: 'reading', bytes: PIECE, to: 0 }])
    expect(r.order()).toEqual([0, 1, 0, 2])
    expect(r.waits).toEqual([])
  })
  it('goes on at once when it is told the connection is back, and names another computer it waits for', async () => {
    const r = rig(5)
    r.film.need(0, 10)
    await r.answer(0, { problem: { say: 'not-reached', on: 'build-box' } })
    expect(r.states).toEqual([{ at: 'waiting', on: 'build-box' }])
    r.film.retry()
    expect(r.order()).toEqual([0, 1, 0])
    expect(r.waits).toEqual([])
  })
  it.each<Said>([{ say: 'gone' }, { say: 'names-only' }, { say: 'older-astera', on: 'build-box' }])('ends with why: %o', async (problem) => {
    const r = rig(5)
    r.film.need(0, 10)
    await r.answer(0, { problem })
    expect(r.states).toEqual([{ at: 'ended', why: problem }])
  })
  it('asks once more for a piece that came broken, and then ends', async () => {
    const r = rig(5)
    r.good = (i) => i !== 0
    r.film.need(0, 10)
    await r.answer(0)
    expect(r.order()).toEqual([0, 1, 0])
    await r.answer(0)
    expect(r.states).toEqual([{ at: 'ended', why: 'changed' }])
  })
  it('ends where the phone has no room for the piece', async () => {
    const r = rig(5)
    r.good = () => new Error('ENOSPC')
    r.film.need(0, 10)
    await r.answer(0)
    expect(r.states).toEqual([{ at: 'ended', why: 'full' }])
  })
  it('asks for nothing and says nothing once it is closed', async () => {
    const r = rig(5)
    r.film.need(0, 10)
    await r.answer(1, { problem: { say: 'not-reached' } })
    r.film.close()
    expect(r.waits).toEqual([])
    const said = r.states.length
    await r.answer(0)
    r.film.need(2 * PIECE, 1)
    r.film.retry()
    expect([r.asked.length, r.put, r.states.length]).toEqual([2, [], said])
  })
})
