// Remote render and outputs design §7.4, §7.6, §7.7: what a run's outputs are, their order, and the one line of facts
import { describe, it, expect } from 'vitest'
import {
  OUTPUTS_SHOWN,
  SERVER_LINK_CAPABILITY,
  SERVER_LINK_READS,
  SERVER_MEDIA_CAPABILITY,
  SERVER_MEDIA_READS,
  codecLabel,
  compareOutputs,
  durationText,
  factsLine,
  mediaFactsOf,
  sizeText
} from './outputs'

describe('a run\'s outputs', () => {
  it('shows twenty and names its two commands and their capabilities', () => {
    expect(OUTPUTS_SHOWN).toBe(20)
    expect([SERVER_MEDIA_CAPABILITY, [...SERVER_MEDIA_READS]]).toEqual(['remote.media-probe', ['media-probe']])
    expect([SERVER_LINK_CAPABILITY, [...SERVER_LINK_READS]]).toEqual(['remote.files-link', ['files-link']])
  })

  it('orders videos before images, then paths with numbers as numbers', () => {
    const f = (rel: string, kind: 'video' | 'image') => ({ rel, kind })
    const sorted = [f('out/frame-10.png', 'image'), f('out/z.mp4', 'video'), f('out/frame-2.png', 'image'), f('a/b.webm', 'video')].sort(compareOutputs).map((x) => x.rel)
    expect(sorted).toEqual(['a/b.webm', 'out/z.mp4', 'out/frame-2.png', 'out/frame-10.png'])
  })

  it('orders the same way whatever order it was given', () => {
    const f = (rel: string) => ({ rel, kind: 'image' as const })
    const names = ['f-1.png', 'f-2.png', 'f-10.png', 'f-11.png', 'f-100.png']
    expect([...names].reverse().map(f).sort(compareOutputs).map((x) => x.rel)).toEqual(names)
  })
})

describe('the wording of a media file\'s facts', () => {
  it('names the codecs of the table and capitalises the rest', () => {
    expect(['h264', 'hevc', 'prores', 'vp9', 'vp8', 'av1', 'mjpeg', 'png', 'dnxhd'].map(codecLabel)).toEqual(['H.264', 'HEVC', 'ProRes', 'VP9', 'VP8', 'AV1', 'MJPEG', 'PNG', 'DNXHD'])
  })

  it('writes a length as m:ss, and h:mm:ss past an hour', () => {
    expect([0, 42_900, 605_000, 3_723_000].map(durationText)).toEqual(['0:00', '0:42', '10:05', '1:02:03'])
  })

  it('writes a size in the mockup\'s units', () => {
    expect([0, 512, 284 * 1024, 12.4 * 1024 ** 2, 1.8 * 1024 ** 3].map(sizeText)).toEqual(['0 B', '512 B', '284 KB', '12.4 MB', '1.8 GB'])
  })

  it('never writes a unit\'s thousand: a size just under the next unit moves up to it', () => {
    expect(sizeText(1024 * 1024 - 1)).toBe('1.0 MB')
    expect(sizeText(1024 ** 3 - 1)).toBe('1.0 GB')
    expect(sizeText(1023)).toBe('1023 B')
    expect(sizeText(1024)).toBe('1 KB')
  })

  it('a video line is length, resolution, codec, size, each only when known', () => {
    const facts = { durationMs: 42_000, width: 1920, height: 1080, videoCodec: 'h264' }
    expect(factsLine({ kind: 'video', size: 13_002_342, facts })).toBe('0:42 · 1920×1080 · H.264 · 12.4 MB')
    expect(factsLine({ kind: 'video', size: 13_002_342 })).toBe('12.4 MB')
    expect(factsLine({ kind: 'video', size: 13_002_342, facts: null })).toBe('12.4 MB')
    expect(factsLine({ kind: 'video', facts: { width: 1920, height: 1080 } })).toBe('1920×1080')
    expect(factsLine({ kind: 'video', facts: { width: 1920 } })).toBe('')
    expect(factsLine({ kind: 'video' })).toBe('')
  })

  it('an image line has no length and no codec', () =>
    expect(factsLine({ kind: 'image', size: 284 * 1024, facts: { durationMs: 40, width: 1920, height: 1080, videoCodec: 'png' } })).toBe('1920×1080 · 284 KB'))
})

// Final review Minor 2: facts come from another computer's Astera (a run's row, a media-probe answer), and each is kept
// only when it is of the kind the wording writes
describe('mediaFactsOf', () => {
  it('keeps the facts of the kinds it knows', () => {
    const facts = { durationMs: 42_000, width: 1920, height: 1080, videoCodec: 'h264', audioCodec: 'aac', fps: 30 }
    expect(mediaFactsOf({ ...facts, extra: 1 })).toEqual(facts)
    expect(mediaFactsOf({ durationMs: 0 })).toEqual({ durationMs: 0 })
  })
  it('leaves out each fact of another kind', () => {
    expect(mediaFactsOf({ durationMs: '42', width: -1, height: 1080, videoCodec: 7, audioCodec: '', fps: Number.NaN })).toEqual({ height: 1080 })
    expect(mediaFactsOf({ width: 0, height: 0, fps: 0, durationMs: -1, videoCodec: null })).toEqual({})
    expect(mediaFactsOf({ durationMs: Number.POSITIVE_INFINITY })).toEqual({})
  })
  it('is empty for what is not an object', () => {
    for (const v of [null, undefined, 'x', 7, true, []]) expect(mediaFactsOf(v), JSON.stringify(v)).toEqual({})
  })
  it('what it keeps is safe to word', () => {
    expect(() => factsLine({ kind: 'video', size: 9, facts: mediaFactsOf({ videoCodec: 7, durationMs: 'x', width: 'w', height: 2 }) })).not.toThrow()
  })
})
