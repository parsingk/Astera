import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readBounded, statFile } from './fileStat'

// The real reader: a file is read only if the one opened is the one stat saw, so a file swapped for another (a link to
// something outside the project, say) between the two is not read.
describe('statFile and readBounded', () => {
  let dir = ''
  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true })
    dir = ''
  })

  it('reads at most the bytes asked for, of the file stat saw', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-ts-'))
    const file = path.join(dir, 'a.txt')
    await fs.writeFile(file, 'hello world')
    const st = await statFile(file)
    expect(st).toEqual({ isFile: true, size: 11, id: expect.any(String) })
    expect((await readBounded(file, 5, st.id))?.toString()).toBe('hello')
    expect((await readBounded(file, st.size + 1, st.id))?.toString()).toBe('hello world')
  })

  it('reads nothing when the file at that path is no longer the one stat saw', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-ts-'))
    const file = path.join(dir, 'a.txt')
    const other = path.join(dir, 'b.txt')
    await fs.writeFile(file, 'first')
    await fs.writeFile(other, 'second')
    const st = await statFile(file)
    await fs.rm(file)
    await fs.rename(other, file)
    expect(await readBounded(file, 100, st.id)).toBeNull()
  })

  it('says a folder is not a file', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-ts-'))
    expect((await statFile(dir)).isFile).toBe(false)
  })
})
