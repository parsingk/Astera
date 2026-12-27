// Reading a file in pieces for a download (server file operations design, `files-chunk`): each piece with its hash, and
// the file's identity and size, so a download stops when the file is replaced or made smaller and reads on when it grows.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { CHUNK_MAX_BYTES, readChunk, type ChunkAnswer } from './remoteChunk'
import type { Refused } from './remoteFiles'

let bases: string[] = []
afterEach(async () => {
  for (const b of bases) await fs.rm(b, { recursive: true, force: true })
  bases = []
})

const mk = async (): Promise<string> => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-chunk-'))
  bases.push(base)
  const root = path.join(base, 'root')
  await fs.mkdir(root)
  return root
}
const person = { credentials: true }
const agent = { credentials: false }
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const codeOf = (r: object): string | null => ('refused' in r ? (r as Refused).refused.code : null)
const ok = (r: ChunkAnswer | Refused): ChunkAnswer => {
  if ('refused' in r) throw new Error(`refused: ${JSON.stringify(r.refused)}`)
  return r
}

describe('readChunk', () => {
  it('answers the bytes at an offset with their sha256', async () => {
    const root = await mk()
    const bytes = Buffer.from('0123456789abcdef')
    await fs.writeFile(path.join(root, 'f.bin'), bytes)
    const r = ok(await readChunk(root, 'f.bin', { offset: 4, length: 6 }, person))
    expect(Buffer.from(r.base64, 'base64').toString()).toBe('456789')
    expect(r.sha256).toBe(sha(Buffer.from('456789')))
    expect(r).toMatchObject({ size: 16, offset: 4 })
    expect(r.identity).toMatch(/^\d+:\d+$/)
  })

  // Remote render and outputs design §7.5: the media viewer's look at a remote file is a zero-length piece, and it
  // needs the time the local stat gives
  it('answers the modification time with every piece, a zero-length one included', async () => {
    const root = await mk()
    await fs.writeFile(path.join(root, 'a.bin'), Buffer.from('0123456789'))
    await fs.utimes(path.join(root, 'a.bin'), 1_700_000_000, 1_700_000_000)
    const look = ok(await readChunk(root, 'a.bin', { offset: 0, length: 0 }, agent))
    expect(look.mtimeMs).toBe(1_700_000_000_000)
    expect(look.base64).toBe('')
    expect(look.size).toBe(10)
    const piece = ok(await readChunk(root, 'a.bin', { offset: 2, length: 4 }, agent))
    expect(piece.mtimeMs).toBe(1_700_000_000_000)
    expect(typeof piece.mtimeMs).toBe('number')
  })

  // Remote verification design F1: a download that saw the file change asks for its pieces again by their hashes
  it('answers the hash alone when no bytes are asked for', async () => {
    const root = await mk()
    await fs.writeFile(path.join(root, 'f.bin'), '0123456789abcdef')
    const r = ok(await readChunk(root, 'f.bin', { offset: 4, length: 6, bytes: false }, person))
    expect(r.base64).toBe('')
    expect(r.sha256).toBe(sha(Buffer.from('456789')))
    expect(r).toMatchObject({ size: 16, offset: 4 })
  })

  it('says that the file was written while the piece was read', async () => {
    const root = await mk()
    const file = path.join(root, 'f.bin')
    await fs.writeFile(file, '0123456789')
    await fs.utimes(file, 1_700_000_000, 1_700_000_000)
    const still = ok(await readChunk(root, 'f.bin', { offset: 0, length: 4 }, person))
    expect('changing' in still).toBe(false)
    const r = ok(await readChunk(root, 'f.bin', { offset: 0, length: 4 }, { ...person, beforeReadForTest: () => fs.appendFile(file, 'more') }))
    expect(r.changing).toBe(true)
  })

  it('answers an empty piece at the end of the file', async () => {
    const root = await mk()
    await fs.writeFile(path.join(root, 'f.bin'), 'abc')
    const r = ok(await readChunk(root, 'f.bin', { offset: 3, length: 10 }, person))
    expect(r.base64).toBe('')
    expect(r.sha256).toBe(sha(Buffer.alloc(0)))
  })

  it('refuses a length over 4 MiB and an offset past the end (BAD_RANGE)', async () => {
    const root = await mk()
    await fs.writeFile(path.join(root, 'f.bin'), 'abc')
    expect(codeOf(await readChunk(root, 'f.bin', { offset: 0, length: CHUNK_MAX_BYTES + 1 }, person))).toBe('BAD_RANGE')
    expect(codeOf(await readChunk(root, 'f.bin', { offset: 4, length: 1 }, person))).toBe('BAD_RANGE')
    expect(codeOf(await readChunk(root, 'f.bin', { offset: -1, length: 1 }, person))).toBe('BAD_RANGE')
    expect(codeOf(await readChunk(root, 'f.bin', { offset: 0.5, length: 1 }, person))).toBe('BAD_RANGE')
  })

  it('answers FILE_REPLACED for a file renamed over', async () => {
    const root = await mk()
    await fs.writeFile(path.join(root, 'f.bin'), 'first')
    const since = ok(await readChunk(root, 'f.bin', { offset: 0, length: 2 }, person))
    await fs.writeFile(path.join(root, 'other.bin'), 'second')
    await fs.rename(path.join(root, 'other.bin'), path.join(root, 'f.bin'))
    expect(codeOf(await readChunk(root, 'f.bin', { offset: 2, length: 2, since: { identity: since.identity, size: since.size } }, person))).toBe('FILE_REPLACED')
  })

  it('answers FILE_SHRANK for a truncated file and reads on for a grown one', async () => {
    const root = await mk()
    const p = path.join(root, 'log.txt')
    await fs.writeFile(p, 'line one\n')
    const since = ok(await readChunk(root, 'log.txt', { offset: 0, length: 4 }, person))
    await fs.appendFile(p, 'line two\n')
    const grown = ok(await readChunk(root, 'log.txt', { offset: 4, length: 5, since: { identity: since.identity, size: since.size } }, person))
    expect(Buffer.from(grown.base64, 'base64').toString()).toBe(' one\n')
    await fs.truncate(p, 3)
    expect(codeOf(await readChunk(root, 'log.txt', { offset: 3, length: 1, since: { identity: since.identity, size: since.size } }, person))).toBe('FILE_SHRANK')
  })

  it('refuses a folder (NOT_A_FILE) and a credential file to an agent', async () => {
    const root = await mk()
    await fs.mkdir(path.join(root, 'dir'))
    await fs.writeFile(path.join(root, '.env'), 'X=1')
    expect(codeOf(await readChunk(root, 'dir', { offset: 0, length: 1 }, person))).toBe('NOT_A_FILE')
    expect(codeOf(await readChunk(root, '.env', { offset: 0, length: 1 }, agent))).toBe('CREDENTIAL_FILE')
    expect(ok(await readChunk(root, '.env', { offset: 0, length: 3 }, person)).base64).toBe(Buffer.from('X=1').toString('base64'))
  })
})
