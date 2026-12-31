import { describe, expect, it } from 'vitest'
import { namedOutput, outputPiece, taskOutputs } from './outputs'

const film = { rel: 'out/intro.mp4', kind: 'video', size: 48, mtimeMs: 7 }

describe('the videos and images of a Task', () => {
  it('are told by their names, with what is known of each', () => {
    const facts = { durationMs: 30_000, width: 1920, height: 1080, fps: 30, videoCodec: 'h264', audioCodec: 'aac' }
    const body = { total: 23, cut: true, left: 3, files: [{ ...film, facts: { ...facts, else: 1 }, kept: true }, { rel: 'cover.png', kind: 'image', size: 1, mtimeMs: 8 }] }
    expect(taskOutputs(body)).toEqual({
      total: 23, cut: true, left: 3,
      files: [{ ...film, facts, kept: true }, { rel: 'cover.png', kind: 'image', size: 1, mtimeMs: 8, facts: {}, kept: false }]
    })
  })
  it('leaves out a row that names no file it can show, and is null for another shape', () => {
    const odd = [null, {}, { ...film, rel: 7 }, { ...film, kind: 'sound' }, { ...film, size: '48' }]
    expect(taskOutputs({ total: 'x', files: [...odd, { ...film, facts: { width: 'wide' } }] })).toEqual({ total: 1, cut: false, left: 0, files: [{ ...film, facts: {}, kept: false }] })
    for (const no of [null, [], {}, { files: {} }]) expect(taskOutputs(no)).toBeNull()
  })
  it('come in pieces, each of one version of its file', () => {
    const piece = { identity: '1:2', size: 48, mtimeMs: 7, offset: 0, base64: 'AAAA', sha256: 'ab' }
    expect(outputPiece({ ...piece, more: 1 })).toEqual({ ...piece, changing: false })
    expect(outputPiece({ ...piece, changing: true })).toMatchObject({ changing: true })
    for (const k of Object.keys(piece)) expect(outputPiece({ ...piece, [k]: null }), k).toBeNull()
  })
})

describe('the answer of sessions-media', () => {
  it('is the file, and what it is asked for by', () => {
    const body = { file: '../a/out/intro.mp4', rel: 'out/intro.mp4', kind: 'video', size: 6, mtimeMs: 9, facts: { durationMs: 30_000 } }
    expect(namedOutput(body)).toEqual({ file: '../a/out/intro.mp4', row: { rel: 'out/intro.mp4', kind: 'video', size: 6, mtimeMs: 9, facts: { durationMs: 30_000 }, kept: false } })
    for (const no of [null, {}, { ...body, file: 1 }, { ...body, kind: 'pdf' }, { ...body, size: null }]) expect(namedOutput(no)).toBeNull()
  })
})
