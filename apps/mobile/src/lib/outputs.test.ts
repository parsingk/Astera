import { describe, expect, it } from 'vitest'
import type { OutputRow, Said, TaskOutputs } from '../../../../packages/mobile-client/src'
import { sayIn } from '../words'
import { clockOf, factLines, lengthOf, nameIn, outputsSaid, shortFacts, sizeOf, stopSaid, tooLarge, whatFailed, whereOf } from './outputs'

const t = sayIn('ko')
const MB = 1 << 20
const film = (rel = 'out/intro-final.mp4', over: Partial<OutputRow> = {}): OutputRow =>
  ({ rel, kind: 'video', size: 48 * MB, mtimeMs: 0, kept: false, facts: { durationMs: 30_000, width: 1920, height: 1080, fps: 30, videoCodec: 'h264', audioCodec: 'aac' }, ...over })
const image = (rel = 'out/cover.png'): OutputRow => ({ rel, kind: 'image', size: 1.4 * MB, mtimeMs: 0, kept: false, facts: { width: 1280, height: 720 } })
const got = (files: OutputRow[], over: Partial<TaskOutputs> = {}): { value: TaskOutputs } => ({ value: { files, total: files.length, cut: false, left: 0, ...over } })

describe('the files on a result', () => {
  it('the first video is the picture, the rest are rows', () => {
    const files = [film(), film('out/teaser.mp4'), image()]
    expect(outputsSaid(got(files))).toEqual({ at: 'files', count: 3, film: files[0], rows: files.slice(1), more: 0, left: 0 })
    expect(outputsSaid(got([image()]))).toMatchObject({ film: undefined, rows: [image()] })
  })
  it('no files draw nothing, and neither does one that is not known yet or that the connection is in the way of', () => {
    for (const nothing of [got([]), null, { problem: { say: 'not-reached' } }, { problem: { say: 'older-astera' } }, { problem: { say: 'names-only' } }, { problem: { say: 'gone' } }] as const) expect(outputsSaid(nothing)).toBeNull()
  })
  it('a computer that is off and an older one are said by name', () => {
    expect(outputsSaid({ problem: { say: 'not-reached', on: 'build-box' } })).toEqual({ at: 'cannot', key: 'outputs.offline', name: 'build-box' })
    expect(outputsSaid({ problem: { say: 'older-astera', on: 'build-box' } })).toEqual({ at: 'cannot', key: 'outputs.older', name: 'build-box' })
    expect(outputsSaid({ problem: { say: 'unknown' } })).toEqual({ at: 'cannot', key: 'read.failed', again: true })
  })
  it('more than twenty are a count', () => {
    const many = Array.from({ length: 20 }, (_, i) => film(`${i}.mp4`))
    expect(outputsSaid(got(many, { total: 34 }))).toMatchObject({ count: 34, more: 14 })
  })
  it('how many went with the folder is said, with none that were kept too', () => {
    expect(outputsSaid(got([film()], { left: 3 }))).toMatchObject({ left: 3 })
    expect(outputsSaid(got([], { left: 3 }))).toEqual({ at: 'files', count: 0, film: undefined, rows: [], more: 0, left: 3 })
  })
  it('are called by their names, and by their folders too where two have one name', () => {
    const files = [film('a/intro.mp4'), film('b/intro.mp4'), image('c/cover.png')]
    expect(files.map((f) => nameIn(files, f))).toEqual(['a/intro.mp4', 'b/intro.mp4', 'cover.png'])
  })
})

describe('what a file is', () => {
  it('a size is as short as it can be told apart by', () => {
    expect([284 * 1024, 1.4 * MB, 9.96 * MB, 48 * MB, 1.9 * 1024 * MB, 0].map(sizeOf)).toEqual(['284 KB', '1.4 MB', '10 MB', '48 MB', '1.9 GB', '0 B'])
  })
  it('a length is in seconds under a minute', () => {
    expect([lengthOf(30_000, t), lengthOf(400, t), lengthOf(59_990, t), lengthOf(65_000, t)]).toEqual(['30.0초', '0.4초', '1:00', '1:05'])
  })
  it('one of less than a second is not of none', () => expect([clockOf(66), clockOf(0), clockOf(29_970)]).toEqual(['0:01', '0:00', '0:30']))
  it('on a row, only what is known', () => {
    expect([shortFacts(film()), shortFacts(image()), shortFacts(film('x.mp4', { facts: {} }))]).toEqual(['0:30, 48 MB', '1280×720, 1.4 MB', '48 MB'])
  })
  it('in full, with what the player found where the computer could not look', () => {
    expect(factLines(film(), null, t)).toEqual([['길이', '30.0초'], ['화면 크기', '1920×1080'], ['형식', 'H.264, 30fps'], ['소리', '있음']])
    expect(factLines(film('x.mp4', { facts: { durationMs: 1000, videoCodec: 'prores', fps: 30_000 / 1001 } }), null, t)).toEqual([['길이', '1.0초'], ['형식', 'ProRes, 29.97fps'], ['소리', '없음']])
    expect(factLines(film('x.mp4', { facts: {} }), { durationMs: 2000, width: 640, height: 360 }, t)).toEqual([['길이', '2.0초'], ['화면 크기', '640×360']])
    expect(factLines(film('x.mp4', { facts: {} }), null, t)).toEqual([])
  })
  it('an image past thirty megabytes is not opened', () => expect([tooLarge(image()), tooLarge({ ...image(), size: 31 * MB }), tooLarge(film())]).toEqual([false, true, false]))
})

describe('why one is not shown', () => {
  it.each<[Parameters<typeof stopSaid>[0], ReturnType<typeof stopSaid>]>([
    ['changed', { icon: 'file', title: '파일이 바뀌었습니다', again: 'reopen' }],
    ['full', { icon: 'save', title: '저장 공간이 부족합니다', sub: '248 MB가 필요합니다' }],
    ['format', { icon: 'play', title: '이 기기에서 재생할 수 없는 형식입니다', sub: '저장한 뒤 다른 앱에서 열 수 있습니다', save: true }],
    ['broken', { icon: 'play', title: '재생하지 못했습니다', again: 'reopen' }],
    [{ say: 'gone' }, { icon: 'file', title: 'PC에서 파일을 찾을 수 없습니다' }],
    [{ say: 'names-only' }, { icon: 'lock', title: '이름과 상태만 볼 수 있습니다' }],
    [{ say: 'older-astera', on: 'build-box' }, { icon: 'pc', title: 'build-box의 Astera를 업데이트해 주세요' }],
    [{ say: 'unknown' } as Said, { icon: 'file', title: '불러오지 못했습니다', again: 'retry' }]
  ])('%o', (why, says) => expect(stopSaid(why, film(), t)).toEqual(says))
  it('an image is not played', () => {
    expect(stopSaid('format', image(), t)).toMatchObject({ icon: 'image', title: '이 기기에서 볼 수 없는 형식입니다' })
    expect(stopSaid('large', image(), t)).toEqual({ icon: 'image', title: '크기가 커서 앱에서 열 수 없습니다', sub: '저장한 뒤 다른 앱에서 열 수 있습니다', save: true })
  })
  it('one that could not be opened here has no room, or another reason', () => {
    expect([whatFailed({ code: 'NO_ROOM' }), whatFailed(new Error('x'))]).toEqual(['full', { say: 'unknown' }])
  })
})

describe('where a file is that a conversation names', () => {
  it('is said where the name does not say it', () => {
    expect(whereOf('out/v2/intro.mp4', 'intro.mp4')).toBe('out/v2/intro.mp4')
    expect(whereOf('packages/web/out/intro.mp4', 'out/intro.mp4')).toBe('packages/web/out/intro.mp4')
  })
  it('is not said twice', () => {
    for (const said of ['out/intro.mp4', './out/intro.mp4', 'out\\intro.mp4', 'F:\\work\\shop\\out\\intro.mp4', '/home/me/shop/out/intro.mp4']) expect(whereOf('out/intro.mp4', said), said).toBeUndefined()
    expect(whereOf('intro.mp4', 'intro.mp4')).toBeUndefined()
  })
})
