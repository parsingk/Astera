import { describe, expect, it } from 'vitest'
import type { OutputPiece, Said } from '../../../../packages/mobile-client/src'
import { MEDIA_EXTENSIONS, mediaMime } from '../../../../src/core/files/media'
import { PIECE } from './film'
import { sayIn } from '../words'
import { createSave, farSaid, LOST_MS, mimeOf, saveSaid, type SaveState } from './save'

type Got = { value: OutputPiece } | { problem: Said }
const coded = (code: string): Error => Object.assign(new Error(code), { code })
/** A phone, and a file of three pieces on the computer; each question is answered by the test. */
function rig(size = 3 * PIECE) {
  const did: string[] = []
  const asked: Array<{ offset: number; done(g: Got): void }> = []
  const waits: Array<{ ms: number; run(): void }> = []
  const r = { did, asked, waits, start: async (): Promise<void> => {}, put: async (): Promise<boolean> => true, end: async (): Promise<void> => {} }
  let n = 0
  const save = createSave({
    phone: {
      start: (id, name, mime, bytes) => (did.push(`start ${id} ${name} ${mime} ${bytes}`), r.start()),
      put: (id, offset) => (did.push(`put ${id} ${offset / PIECE}`), r.put()),
      end: (id) => (did.push(`end ${id}`), r.end()),
      drop: async (id) => void did.push(`drop ${id}`)
    },
    newId: () => `s${++n}`,
    after: (ms, run) => {
      const w = { ms, run }
      waits.push(w)
      return () => void (waits.includes(w) && waits.splice(waits.indexOf(w), 1))
    }
  })
  const settle = async (): Promise<void> => void (await new Promise((done) => setTimeout(done)))
  const file = { runtimeId: 'pc', key: 'k', name: 'out/intro.mp4', size, read: (a: { offset: number }) => new Promise<Got>((done) => void asked.push({ offset: a.offset, done })) }
  const begin = async (over: Partial<typeof file> = {}): Promise<void> => (save.start({ ...file, ...over }), settle())
  const answer = async (g?: Got): Promise<void> => {
    const q = asked.shift()!
    q.done(g ?? { value: { identity: 'a', size, mtimeMs: 5, changing: false, offset: q.offset, base64: 'x', sha256: 'y' } })
    await settle()
  }
  const lost = (): Promise<void> => answer({ problem: { say: 'not-reached' } })
  const at = (): SaveState => save.now()
  return Object.assign(r, { save, begin, answer, lost, at, settle })
}

describe('a file that is saved to the phone', () => {
  it('is read whole, and is there once it is', async () => {
    const r = rig()
    expect(r.at()).toEqual({ at: 'none' })
    await r.begin()
    expect(r.did).toEqual([`start s1 intro.mp4 video/mp4 ${3 * PIECE}`])
    expect(r.at()).toEqual({ at: 'saving', runtimeId: 'pc', key: 'k', name: 'intro.mp4', bytes: 0, size: 3 * PIECE })
    await r.answer()
    expect(r.at()).toMatchObject({ at: 'saving', bytes: PIECE })
    await r.answer()
    await r.answer()
    expect(r.did.slice(1)).toEqual(['put s1 0', 'put s1 1', 'put s1 2', 'end s1'])
    expect(r.at()).toEqual({ at: 'saved', runtimeId: 'pc', key: 'k', name: 'intro.mp4' })
  })
  it('has nothing to read of an empty one', async () => {
    const r = rig(0)
    await r.begin()
    expect([r.did, r.at().at]).toEqual([['start s1 intro.mp4 video/mp4 0', 'end s1'], 'saved'])
  })
  it('is one at a time, and another once that is over', async () => {
    const r = rig()
    await r.begin()
    await r.begin({ key: 'other', name: 'b.png' })
    expect(r.did).toHaveLength(1)
    for (let i = 0; i < 3; i++) await r.answer()
    await r.begin({ key: 'other', name: 'b.png' })
    expect(r.did.at(-1)).toBe(`start s2 b.png image/png ${3 * PIECE}`)
    expect(r.at()).toMatchObject({ at: 'saving', key: 'other' })
  })
  it('leaves nothing when it is called off, also while the phone is asked', async () => {
    const r = rig()
    await r.begin()
    await r.answer()
    r.save.cancel()
    expect(r.at()).toEqual({ at: 'none' })
    expect(r.did.at(-1)).toBe('drop s1')
    await r.answer()
    expect(r.did.filter((x) => x.startsWith('put'))).toHaveLength(1)

    let allow = (): void => {}
    r.start = () => new Promise((done) => (allow = done))
    await r.begin()
    r.save.cancel()
    allow()
    await r.settle()
    expect([r.did.at(-1), r.asked.length, r.at().at]).toEqual(['drop s2', 1, 'none'])
  })
  it('says before anything is read that there is no room, or that the phone does not let it', async () => {
    for (const [code, why] of [['NO_ROOM', 'full'], ['NOT_ALLOWED', 'denied'], ['OTHER', { say: 'unknown' }]] as const) {
      const r = rig()
      r.start = async () => { throw coded(code) }
      await r.begin()
      expect(r.at()).toEqual({ at: 'failed', runtimeId: 'pc', key: 'k', name: 'intro.mp4', size: 3 * PIECE, why })
      expect(r.asked).toEqual([])
    }
  })
  it('ends where the file is another by now, is gone, or is of a kind the phone does not take, and leaves nothing', async () => {
    for (const say of ['changed', 'gone'] as const) {
      const r = rig()
      await r.begin()
      await r.answer({ problem: { say } })
      expect(r.at()).toMatchObject({ at: 'failed', why: say === 'gone' ? { say } : say })
      expect(r.did.at(-1)).toBe('drop s1')
    }
    const r = rig()
    r.end = async () => { throw coded('FORMAT') }
    await r.begin()
    for (let i = 0; i < 3; i++) await r.answer()
    expect(r.at()).toMatchObject({ at: 'failed', why: 'format' })
    expect(r.did.at(-1)).toBe('drop s1')
  })
  it('waits for a computer that is away, five minutes in all, and goes on from where it was', async () => {
    const r = rig()
    await r.begin()
    await r.answer()
    await r.answer({ problem: { say: 'not-reached', on: 'build-box' } })
    expect(r.at()).toMatchObject({ at: 'saving', bytes: PIECE, waits: { on: 'build-box' } })
    const lost = (): Array<{ ms: number; run(): void }> => r.waits.filter((w) => w.ms === LOST_MS)
    expect(lost()).toHaveLength(1)
    await r.lost()
    r.save.retry('pc')
    await r.settle()
    await r.lost()
    expect(lost()).toHaveLength(1)
    r.save.retry('pc')
    await r.settle()
    await r.answer()
    expect(r.at()).toEqual({ at: 'saving', runtimeId: 'pc', key: 'k', name: 'intro.mp4', bytes: 2 * PIECE, size: 3 * PIECE })
    expect(lost()).toHaveLength(0)
    await r.lost()
    while (r.asked.length > 0) await r.lost()
    lost()[0].run()
    expect(r.at()).toMatchObject({ at: 'failed', why: 'lost' })
    expect(r.did.at(-1)).toBe('drop s1')
  })
  it('counts no time the app is away, and goes on when it is back', async () => {
    const r = rig()
    await r.begin()
    await r.lost()
    await r.lost()
    r.save.onScreen(false)
    expect(r.waits.filter((w) => w.ms === LOST_MS)).toEqual([])
    r.save.onScreen(true)
    await r.settle()
    await r.lost()
    expect(r.waits.filter((w) => w.ms === LOST_MS)).toHaveLength(1)
    r.save.retry('pc')
    await r.settle()
    await r.answer()
    expect(r.at()).toMatchObject({ at: 'saving', bytes: PIECE })
  })
  it('is not called off once it is whole', async () => {
    const r = rig()
    let done = (): void => {}
    r.end = () => new Promise((ok) => (done = ok))
    await r.begin()
    for (let i = 0; i < 3; i++) await r.answer()
    r.save.cancel()
    expect(r.at()).toMatchObject({ at: 'saving', bytes: 3 * PIECE })
    done()
    await r.settle()
    expect(r.at()).toMatchObject({ at: 'saved' })
    expect(r.did).not.toContain('drop s1')
  })
  it('is forgotten once what came of it was seen, and not while it goes on', async () => {
    const r = rig()
    await r.begin()
    r.save.seen('pc', 'k')
    expect(r.at().at).toBe('saving')
    for (let i = 0; i < 3; i++) await r.answer()
    r.save.seen('pc', 'other')
    expect(r.at().at).toBe('saved')
    r.save.seen('pc', 'k')
    expect(r.at()).toEqual({ at: 'none' })
  })
  it('goes with its computer, and with no other', async () => {
    const r = rig()
    await r.begin()
    r.save.forget('laptop')
    expect(r.at().at).toBe('saving')
    r.save.forget('pc')
    expect([r.at().at, r.did.at(-1)]).toEqual(['none', 'drop s1'])
    await r.begin()
    await r.lost()
    await r.lost()
    const before = r.asked.length
    r.save.retry('laptop')
    await r.settle()
    expect(r.asked.length).toBe(before)
  })
  it('tells whoever listens', async () => {
    const r = rig()
    const heard: string[] = []
    const off = r.save.on(() => heard.push(r.at().at))
    await r.begin()
    off()
    r.save.cancel()
    expect(heard).toEqual(['saving'])
  })
})

describe('what is said of it', () => {
  const t = sayIn('ko')
  it('counts in the unit of the whole', () => {
    const MB = 1 << 20
    expect([farSaid(31 * MB, 48 * MB), farSaid(0, 48 * MB), farSaid(700 * MB, 1.9 * 1024 * MB), farSaid(8.4 * MB, 12.4 * MB)]).toEqual(['31 / 48 MB', '0 B / 48 MB', '700 MB / 1.9 GB', '8.4 / 12 MB'])
  })
  it.each([
    ['full', { title: '저장 공간이 부족합니다', sub: '203 MB가 필요합니다' }],
    ['changed', { title: '파일이 바뀌었습니다', then: 'reopen' }],
    ['format', { title: '사진 앱에 저장할 수 없는 형식입니다', then: 'nothing' }],
    ['denied', { title: '사진 앱에 저장할 권한이 없습니다', then: 'settings' }],
    ['lost', { title: 'PC에 연결되지 않아 저장하지 못했습니다' }],
    [{ say: 'gone' }, { title: 'PC에서 파일을 찾을 수 없습니다' }],
    [{ say: 'not-allowed' }, { title: 'PC에서 파일을 찾을 수 없습니다' }],
    [{ say: 'names-only' }, { title: '이름과 상태만 볼 수 있습니다' }],
    [{ say: 'older-astera', on: 'build-box' }, { title: 'build-box의 Astera를 업데이트해 주세요' }],
    [{ say: 'unknown' }, { title: '저장하지 못했습니다' }]
  ] as const)('%o', (why, says) => expect(saveSaid(why, 3 * (1 << 20), t)).toEqual(says))
})

describe('mimeOf', () => {
  it('is what the computer has for each kind it shows', () => {
    for (const x of MEDIA_EXTENSIONS) expect(mimeOf(`out/a.${x.toUpperCase()}`), x).toBe(mediaMime(`a.${x}`))
  })
})
