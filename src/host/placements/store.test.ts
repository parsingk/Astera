import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { removeFixture } from '../../core/testFixtures'
import { tempDir } from '../../core/worktrees/testRepo'
import { createPlacementFiles, type PlacementFiles } from './store'

const KEY = `plc_${'a'.repeat(32)}`
const OTHER = `plc_${'b'.repeat(32)}`
const parts = [Buffer.from('one '), Buffer.from('two '), Buffer.from('three')]
const SHA = createHash('sha256').update(Buffer.concat(parts)).digest('hex')

let dir: string
let files: PlacementFiles
beforeEach(async () => {
  dir = await tempDir('astera-placed-files-')
  files = createPlacementFiles(path.join(dir, 'placements'))
})
afterEach(async () => {
  await removeFixture(dir)
})

describe('the pieces of a bundle that arrive', () => {
  it('are held in any order and more than once, and joined when every one is there', async () => {
    expect(await files.put(KEY, SHA, 2, parts[2])).toEqual([2])
    expect(await files.put(KEY, SHA, 0, parts[0])).toEqual([0, 2])
    expect(await files.put(KEY, SHA, 0, parts[0])).toEqual([0, 2])
    expect(await files.join(KEY, SHA, 3)).toBeNull()
    expect(await files.put(KEY, SHA, 1, parts[1])).toEqual([0, 1, 2])
    const whole = await files.join(KEY, SHA, 3)
    expect(await fs.readFile(whole!, 'utf8')).toBe('one two three')
    // Asked again, as a start that was answered too late is
    expect(await fs.readFile((await files.join(KEY, SHA, 3))!, 'utf8')).toBe('one two three')
  })

  it('outlive the Host that took them, and one it was writing when it ended does not count', async () => {
    await files.put(KEY, SHA, 0, parts[0])
    const [folder] = await fs.readdir(path.join(dir, 'placements', KEY))
    await fs.writeFile(path.join(dir, 'placements', KEY, folder, '1.tmp'), 'tw')
    const later = createPlacementFiles(path.join(dir, 'placements'))
    expect(await later.held(KEY, SHA)).toEqual([0])
    expect(await later.join(KEY, SHA, 2)).toBeNull()
  })

  it('of another bundle for the same key take the place of the ones before', async () => {
    await files.put(KEY, SHA, 0, parts[0])
    expect(await files.put(KEY, 'c'.repeat(64), 1, parts[1])).toEqual([1])
    expect(await files.held(KEY, SHA)).toEqual([])
    expect(await files.put(OTHER, SHA, 0, parts[0])).toEqual([0])
    expect(await files.held(KEY, 'c'.repeat(64))).toEqual([1])
  })

  it('go when they are let go, and what the key keeps besides stays', async () => {
    await files.put(KEY, SHA, 0, parts[0])
    await files.saveResult(KEY, { a: 1 })
    await files.dropPieces(KEY)
    expect(await files.held(KEY, SHA)).toEqual([])
    expect(await files.result(KEY)).toEqual({ a: 1 })
    await files.dropPieces(OTHER)
  })
})

describe('where the work is', () => {
  it('is said for the one who lets its commit go, and when a piece last came for one nobody started', async () => {
    expect(await files.place(KEY)).toBeNull()
    await files.savePlace(KEY, '/repo')
    expect(await files.place(KEY)).toBe('/repo')
    await fs.utimes(path.join(dir, 'placements', KEY), new Date(0), new Date(0))
    expect(await files.touchedAt(KEY)).toBe(0)
    await files.put(KEY, SHA, 0, parts[0])
    await fs.utimes(path.join(dir, 'placements', KEY), new Date(0), new Date(0))
    await files.put(KEY, SHA, 1, parts[1])
    expect(Date.now() - (await files.touchedAt(KEY))).toBeLessThan(60_000)
  })
})

describe('what is kept of finished work', () => {
  it('is read back, and is nothing when it was never written or cannot be read', async () => {
    expect(await files.result(KEY)).toBeNull()
    await files.saveResult(KEY, { a: 1 })
    expect(await files.result(KEY)).toEqual({ a: 1 })
    await fs.writeFile(path.join(dir, 'placements', KEY, 'result.json'), '{"a":')
    expect(await files.result(KEY)).toBeNull()
  })

  it('is read a piece at a time from its bundle', async () => {
    const file = await files.bundleFile(KEY)
    expect(await files.piece(KEY, 0, 4)).toBeNull()
    await fs.writeFile(file, Buffer.concat(parts))
    expect((await files.piece(KEY, 0, 4))!.toString()).toBe('one ')
    expect((await files.piece(KEY, 3, 4))!.toString()).toBe('e')
    expect(await files.piece(KEY, 4, 4)).toBeNull()
  })

  it('goes with its folder, and going twice is no failure', async () => {
    await files.saveResult(KEY, { a: 1 })
    await files.saveResult(OTHER, { a: 2 })
    expect((await files.keys()).sort()).toEqual([KEY, OTHER])
    await files.drop(KEY)
    await files.drop(KEY)
    expect(await files.keys()).toEqual([OTHER])
  })

  it('is no key when a folder there has another name', async () => {
    await fs.mkdir(path.join(dir, 'placements', 'mine'), { recursive: true })
    expect(await files.keys()).toEqual([])
    expect(await createPlacementFiles(path.join(dir, 'nowhere')).keys()).toEqual([])
  })
})
