// A write lands in the folder that was looked at, whatever is put in its place (remote verification design F2)
import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PARENT_MOVED, inParent } from './heldParent'

const linux = process.platform === 'linux'
let bases: string[] = []
afterEach(async () => {
  for (const b of bases) await fs.rm(b, { recursive: true, force: true })
  bases = []
})

/** A project with a folder `sub`, a folder outside it, and what puts a link to the outside in the place of `sub`. */
const mk = async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'astera-held-')))
  bases.push(base)
  const sub = path.join(base, 'root', 'sub')
  const outside = path.join(base, 'outside')
  await fs.mkdir(sub, { recursive: true })
  await fs.mkdir(outside)
  const swap = async (): Promise<void> => {
    await fs.rename(sub, path.join(base, 'root', 'moved'))
    await fs.symlink(outside, sub, 'junction')
  }
  return { base, sub, outside, moved: path.join(base, 'root', 'moved'), swap }
}
const openHandles = (): number => readdirSync('/proc/self/fd').length

describe('inParent', () => {
  it('acts on a name in the folder and gives the answer of the act', async () => {
    const { sub } = await mk()
    expect(await inParent({ asked: sub, real: sub }, async (h) => (await fs.writeFile(h.at('가 b.txt'), 'x'), 'done'))).toBe('done')
    expect(await fs.readFile(path.join(sub, '가 b.txt'), 'utf8')).toBe('x')
  })

  it('a parent swapped for a link before the look: nothing is run', async () => {
    const { sub, outside, swap } = await mk()
    let ran = false
    const r = await inParent({ asked: sub, real: sub }, async () => void (ran = true), { beforeLookForTest: swap })
    expect(r).toBe(PARENT_MOVED)
    expect(ran).toBe(false)
    expect(await fs.readdir(outside)).toEqual([])
  })

  it('a link of the project that leads elsewhere since: nothing is run', async () => {
    const { base, sub, outside } = await mk()
    const link = path.join(base, 'root', 'link')
    await fs.symlink(sub, link, 'junction')
    const r = await inParent({ asked: link, real: sub }, async () => 'ran', {
      beforeLookForTest: async () => {
        await fs.unlink(link)
        await fs.symlink(outside, link, 'junction')
      }
    })
    expect(r).toBe(PARENT_MOVED)
  })

  it('a parent that is gone: nothing is run', async () => {
    const { sub } = await mk()
    expect(await inParent({ asked: sub, real: sub }, async () => 'ran', { beforeLookForTest: () => fs.rmdir(sub) })).toBe(PARENT_MOVED)
  })

  it('says whether it is still the folder, for the last step of a long act', async () => {
    const { sub, swap } = await mk()
    const seen = await inParent({ asked: sub, real: sub }, async (h) => {
      const before = await h.still()
      await swap()
      return [before, await h.still()]
    })
    expect(seen).toEqual([true, false])
  })

  it.runIf(linux)('swapped after the look, the act is in the folder that was looked at', async () => {
    const { sub, outside, moved, swap } = await mk()
    await inParent({ asked: sub, real: sub }, async (h) => {
      await fs.writeFile(h.at('a.txt'), 'x')
      await fs.mkdir(h.at('dir'))
      await fs.rename(h.at('a.txt'), h.at('b.txt'))
    }, { afterLookForTest: swap })
    expect(await fs.readdir(outside)).toEqual([])
    expect((await fs.readdir(moved)).sort()).toEqual(['b.txt', 'dir'])
  })

  // Final review: a link in the folder's place as it was to be held left it unheld, and a swap back and forth went through
  it.runIf(linux)('a link in its place as it is held stops it, though the folder is back for the look and gone again after it', async () => {
    const { sub, outside, moved, swap } = await mk()
    let ran = false
    const r = await inParent({ asked: sub, real: sub }, async (h) => void (await fs.writeFile(h.at('a.txt'), 'x'), (ran = true)), {
      beforeLookForTest: swap,
      heldForTest: async () => {
        await fs.unlink(sub)
        await fs.rename(moved, sub)
      },
      afterLookForTest: swap
    })
    expect(r).toBe(PARENT_MOVED)
    expect(ran).toBe(false)
    expect(await fs.readdir(outside)).toEqual([])
  })

  it.runIf(linux)('an error names the folder and not the handle, and the handle is closed', async () => {
    const { sub } = await mk()
    const before = openHandles()
    const e = await inParent({ asked: sub, real: sub }, (h) => fs.rename(h.at('none'), h.at('other'))).then(
      () => null,
      (x: NodeJS.ErrnoException & { dest?: string }) => x
    )
    expect(e?.code).toBe('ENOENT')
    expect([e?.path, e?.dest]).toEqual([path.join(sub, 'none'), path.join(sub, 'other')])
    expect(e?.message).not.toContain('/proc/')
    expect(openHandles()).toBe(before)
  })

  // Review Focus 2: making a file asks for the right to enter and write a folder, not to list it
  it.runIf(linux && process.getuid?.() !== 0)('a folder this user may write but not list is written and held as well', async () => {
    const { sub, outside, moved, swap } = await mk()
    await fs.chmod(sub, 0o300)
    await inParent({ asked: sub, real: sub }, (h) => fs.writeFile(h.at('a.txt'), 'x'), { afterLookForTest: swap })
    await fs.chmod(moved, 0o700)
    expect(await fs.readdir(moved)).toEqual(['a.txt'])
    expect(await fs.readdir(outside)).toEqual([])
  })
})
