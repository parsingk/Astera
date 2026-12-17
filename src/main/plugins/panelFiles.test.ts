import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { createPanelFiles, type PanelFileGuest } from './panelFiles'
import type { PanelAnswer, PanelAsk } from './panelAsk'
import { writeWithinRoot } from '../../core/files/atomicWrite'
import { isPathWithin } from '../../core/files/tree'

let dir: string
let project: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-panel-files-'))
  project = path.join(dir, 'my project 프로젝트')
  await fs.mkdir(path.join(project, 'docs'), { recursive: true })
  await fs.writeFile(path.join(project, 'docs', 'flow.mmd'), 'graph TD\nA-->B\n')
  await fs.writeFile(path.join(project, 'notes.txt'), 'hello')
  await fs.mkdir(path.join(dir, 'outside'), { recursive: true })
  await fs.writeFile(path.join(dir, 'outside', 'secret.mmd'), 'secret')
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
const guest = (id = 1, root: string | undefined = project): PanelFileGuest => ({ id, pluginName: 'Mermaid', panelTitle: 'Editor', root })

/** Files with an asker that answers from `answer`, recording every ask. */
function files(answer: (a: PanelAsk) => PanelAnswer | null | Promise<PanelAnswer | null>) {
  const asks: PanelAsk[] = []
  let n = 0
  const f = createPanelFiles({
    assertAllowedPath: async (p) => {
      if (isPathWithin(project, p)) return project
      throw new Error('this path is not allowed')
    },
    write: (root, file, text) => writeWithinRoot(root, file, text),
    ask: async (a) => {
      asks.push(a)
      return answer(a)
    },
    token: () => `h${++n}`
  })
  return { f, asks }
}

const code = async (p: Promise<unknown>): Promise<string> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x
  )
  expect(e).toBeInstanceOf(Error)
  return (e as Error).message.split(':')[0]
}

describe('a panel’s files, by handle', () => {
  it('never takes a path: a handle from another guest is refused', async () => {
    const { f } = files(() => ({ path: path.join(project, 'docs', 'flow.mmd') }))
    const picked = await f.pick(guest(1), { extensions: ['mmd'] })
    expect(picked).toEqual({ handle: 'h1', name: 'flow.mmd' })
    expect(await code(f.read(guest(2), picked!.handle))).toBe('BAD_HANDLE')
    expect(await code(f.read(guest(1), path.join(project, 'docs', 'flow.mmd')))).toBe('BAD_HANDLE')
    expect(await f.read(guest(1), picked!.handle)).toEqual({ text: 'graph TD\nA-->B\n', revision: sha('graph TD\nA-->B\n') })
  })

  it('pick returns a handle only for a file inside the project with an allowed extension', async () => {
    let answer: string | null = path.join(dir, 'outside', 'secret.mmd')
    const { f, asks } = files(() => ({ path: answer }))
    expect(await code(f.pick(guest(), { extensions: ['.MMD'] }))).toBe('OUTSIDE_PROJECT')
    expect(asks[0]).toEqual({ kind: 'pick', pluginName: 'Mermaid', panelTitle: 'Editor', root: project, extensions: ['mmd'] })
    answer = path.join(project, 'notes.txt')
    expect(await code(f.pick(guest(), { extensions: ['mmd'] }))).toBe('WRONG_TYPE')
    answer = path.join(project, 'docs', '..', '..', 'outside', 'secret.mmd')
    expect(await code(f.pick(guest(), { extensions: ['mmd'] }))).toBe('OUTSIDE_PROJECT')
    answer = null
    expect(await f.pick(guest(), {})).toBeNull()
    expect(await code(f.pick({ ...guest(), root: undefined }, {}))).toBe('NO_PROJECT')
    expect(await code(f.pick(guest(), { extensions: ['a/b'] }))).toBe('BAD_REQUEST')
  })

  it('read refuses a file that is not UTF-8 and one over 5 MiB', async () => {
    await fs.writeFile(path.join(project, 'bin.mmd'), Buffer.from([0xff, 0xfe, 0x00]))
    await fs.writeFile(path.join(project, 'big.mmd'), Buffer.alloc(5 * 1024 * 1024 + 1, 0x61))
    let which = 'bin.mmd'
    const { f } = files(() => ({ path: path.join(project, which) }))
    const bin = await f.pick(guest(), {})
    expect(await code(f.read(guest(), bin!.handle))).toBe('NOT_UTF8')
    which = 'big.mmd'
    const big = await f.pick(guest(), {})
    expect(await code(f.read(guest(), big!.handle))).toBe('TOO_LARGE')
  })

  it('save with a stale revision is a CONFLICT', async () => {
    const { f } = files((a) => (a.kind === 'pick' ? { path: path.join(project, 'docs', 'flow.mmd') } : { editor: 'absent' }))
    const h = (await f.pick(guest(), {}))!.handle
    expect(await code(f.save(guest(), h, 'new', { revision: sha('old') }))).toBe('CONFLICT')
    expect(await fs.readFile(path.join(project, 'docs', 'flow.mmd'), 'utf8')).toBe('graph TD\nA-->B\n')
  })

  it('save refuses when the editor tab has unsaved changes', async () => {
    const { f, asks } = files((a) => (a.kind === 'pick' ? { path: path.join(project, 'docs', 'flow.mmd') } : { editor: 'dirty' }))
    const h = (await f.pick(guest(), {}))!.handle
    const { revision } = await f.read(guest(), h)
    expect(await code(f.save(guest(), h, 'new', { revision }))).toBe('UNSAVED_IN_EDITOR')
    // By the path as picked, which an editor tab names it by (final review I6), not the real one
    expect(asks[1]).toEqual({ kind: 'editorSave', path: path.join(project, 'docs', 'flow.mmd'), text: 'new' })
    expect(await fs.readFile(path.join(project, 'docs', 'flow.mmd'), 'utf8')).toBe('graph TD\nA-->B\n')
  })

  it('save into a clean CRLF tab returns the disk revision', async () => {
    const file = path.join(project, 'docs', 'flow.mmd')
    const { f } = files(async (a) => {
      if (a.kind === 'pick') return { path: file }
      // The editor writes the file back with the line endings it had
      if (a.kind === 'editorSave') await fs.writeFile(a.path, a.text.replace(/\n/g, '\r\n'))
      return { editor: 'saved' }
    })
    const h = (await f.pick(guest(), {}))!.handle
    const { revision } = await f.read(guest(), h)
    const saved = await f.save(guest(), h, 'graph LR\nA-->C\n', { revision })
    const disk = await fs.readFile(file)
    expect(disk.toString()).toBe('graph LR\r\nA-->C\r\n')
    expect(saved).toEqual({ revision: sha(disk) })
    expect(saved.revision).not.toBe(sha('graph LR\nA-->C\n'))
  })

  // A UTF-8 file with a byte order mark keeps it (PE-F final review): read answers the text without it, and a save puts
  // it back, so a panel that changes one line changes no other byte of the file
  it('save keeps a UTF-8 byte order mark the file had, and adds none to a file without one', async () => {
    const file = path.join(project, 'docs', 'bom.md')
    await fs.writeFile(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# T\n')]))
    const { f } = files((a) => (a.kind === 'pick' ? { path: file } : { editor: 'absent' }))
    const h = (await f.pick(guest(), {}))!.handle
    const read = await f.read(guest(), h)
    expect(read.text).toBe('# T\n')
    const { revision } = await f.save(guest(), h, '# U\n', { revision: read.revision })
    const bytes = await fs.readFile(file)
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(bytes.subarray(3).toString('utf8')).toBe('# U\n')
    expect(revision).toBe(sha(bytes))
    // A text that already starts with one is not given a second
    await f.save(guest(), h, `${String.fromCharCode(0xfeff)}# V\n`, { revision })
    expect([...(await fs.readFile(file)).subarray(0, 6)]).toEqual([0xef, 0xbb, 0xbf, 0x23, 0x20, 0x56])
  })

  it('save writes through the root check when no tab has the file', async () => {
    const file = path.join(project, 'docs', 'flow.mmd')
    const { f } = files((a) => (a.kind === 'pick' ? { path: file } : { editor: 'absent' }))
    const h = (await f.pick(guest(), {}))!.handle
    const { revision } = await f.read(guest(), h)
    expect(await f.save(guest(), h, 'graph LR\n', { revision })).toEqual({ revision: sha('graph LR\n') })
    expect(await fs.readFile(file, 'utf8')).toBe('graph LR\n')
    expect(await code(f.save(guest(), h, 1 as unknown as string, { revision: sha('graph LR\n') }))).toBe('BAD_REQUEST')
  })

  it('create names only a new path inside the project with an allowed extension', async () => {
    let answer = path.join(dir, 'outside', 'new.mmd')
    const { f, asks } = files((a) => (a.kind === 'create' ? { path: answer } : { editor: 'absent' }))
    expect(await code(f.create(guest(), { suggestedName: 'new.mmd', extensions: ['mmd'] }))).toBe('OUTSIDE_PROJECT')
    expect(asks[0]).toEqual({ kind: 'create', pluginName: 'Mermaid', panelTitle: 'Editor', root: project, suggestedName: 'new.mmd', extensions: ['mmd'] })
    answer = path.join(project, 'docs', 'flow.mmd')
    expect(await code(f.create(guest(), { suggestedName: 'new.mmd', extensions: ['mmd'] }))).toBe('EXISTS')
    answer = path.join(project, 'docs', 'new.txt')
    expect(await code(f.create(guest(), { suggestedName: 'new.mmd', extensions: ['mmd'] }))).toBe('WRONG_TYPE')
    answer = path.join(project, 'nowhere', 'new.mmd')
    expect(await code(f.create(guest(), { suggestedName: 'new.mmd', extensions: ['mmd'] }))).toBe('OUTSIDE_PROJECT')
    expect(await code(f.create(guest(), { suggestedName: '../x.mmd' }))).toBe('BAD_REQUEST')
    answer = path.join(project, 'docs', 'new.mmd')
    const made = await f.create(guest(), { suggestedName: 'new.mmd', extensions: ['mmd'] })
    expect(made?.name).toBe('new.mmd')
    expect(await code(f.read(guest(), made!.handle))).toBe('NOT_FOUND')
    expect(await code(f.save(guest(), made!.handle, 'graph TD\n', { revision: 'abc' }))).toBe('BAD_REQUEST')
    expect(await f.save(guest(), made!.handle, 'graph TD\n', { revision: null })).toEqual({ revision: sha('graph TD\n') })
    expect(await fs.readFile(path.join(project, 'docs', 'new.mmd'), 'utf8')).toBe('graph TD\n')
    // Once written it is an ordinary file: the next save needs its revision
    expect(await f.save(guest(), made!.handle, 'graph LR\n', { revision: sha('graph TD\n') })).toEqual({ revision: sha('graph LR\n') })
  })

  it('the first save of a created file refuses if the path appeared meanwhile', async () => {
    const target = path.join(project, 'docs', 'race.mmd')
    const { f } = files(() => ({ path: target }))
    const made = await f.create(guest(), { suggestedName: 'race.mmd' })
    await fs.writeFile(target, 'someone else')
    expect(await code(f.save(guest(), made!.handle, 'mine', { revision: null }))).toBe('CONFLICT')
    expect(await fs.readFile(target, 'utf8')).toBe('someone else')
  })

  it('a link inside the project pointing outside it is refused', async (ctx) => {
    const link = path.join(project, 'escape.mmd')
    try {
      await fs.symlink(path.join(dir, 'outside', 'secret.mmd'), link)
    } catch {
      // Windows without the right to make links
      ctx.skip()
    }
    const { f } = files(() => ({ path: link }))
    expect(await code(f.pick(guest(), {}))).toBe('OUTSIDE_PROJECT')
  })

  it('says which file a handle is, to main only, and refuses another guest’s', async () => {
    const { f } = files(() => null)
    const h = await f.offer(guest(), path.join(project, 'docs', 'flow.mmd'))
    expect(f.fileOf(guest(), h!.handle)).toBe(path.join(project, 'docs', 'flow.mmd'))
    expect(() => f.fileOf(guest(2), h!.handle)).toThrow(/^BAD_HANDLE/)
  })

  it('offers a handle for a file opened in the panel, inside the project only', async () => {
    const { f, asks } = files(() => null)
    expect(await f.offer(guest(), path.join(project, 'docs', 'flow.mmd'))).toEqual({ handle: 'h1', name: 'flow.mmd' })
    expect(await f.offer(guest(), path.join(dir, 'outside', 'secret.mmd'))).toBeNull()
    expect(asks).toEqual([])
    f.forget(1)
    expect(await code(f.read(guest(), 'h1'))).toBe('BAD_HANDLE')
  })
})

// Final review: the editor is told the path as the person picked it, a failed write says no path, and an editor that
// does not answer refuses the save
describe('a panel’s files after the final review', () => {
  it('tells the editor the path as picked, not as resolved through a link', async (ctx) => {
    const real = path.join(dir, 'real project')
    await fs.mkdir(real)
    await fs.writeFile(path.join(real, 'a.mmd'), 'x')
    const linked = path.join(dir, 'linked')
    try {
      await fs.symlink(real, linked, 'junction')
    } catch {
      ctx.skip()
    }
    const asks: PanelAsk[] = []
    const f = createPanelFiles({
      assertAllowedPath: async () => linked,
      write: (root, file, text) => writeWithinRoot(root, file, text),
      ask: async (a) => {
        asks.push(a)
        return a.kind === 'pick' ? { path: path.join(linked, 'a.mmd') } : { editor: 'dirty' }
      },
      token: () => 'h'
    })
    const g = { id: 1, pluginName: 'M', panelTitle: 'E', root: linked }
    const h = await f.pick(g, {})
    const { revision } = await f.read(g, h!.handle)
    expect(await code(f.save(g, h!.handle, 'y', { revision }))).toBe('UNSAVED_IN_EDITOR')
    expect(asks[1]).toEqual({ kind: 'editorSave', path: path.join(linked, 'a.mmd'), text: 'y' })
  })

  it('a write that fails says SAVE_FAILED and no path', async () => {
    const f = createPanelFiles({
      assertAllowedPath: async () => project,
      write: async () => {
        throw new Error('WRITE_OUTSIDE_ROOT: C:\\Users\\someone\\secret\\x.mmd')
      },
      ask: async (a) => (a.kind === 'pick' ? { path: path.join(project, 'docs', 'flow.mmd') } : { editor: 'absent' }),
      token: () => 'h'
    })
    const h = await f.pick(guest(), {})
    const { revision } = await f.read(guest(), h!.handle)
    const e = await f.save(guest(), h!.handle, 'y', { revision }).catch((x: unknown) => x as Error)
    expect((e as Error).message).toMatch(/^SAVE_FAILED: /)
    expect((e as Error).message).not.toContain('someone')
  })

  it('an editor that does not answer refuses the save; with no window the file is written', async () => {
    let answer: unknown = null
    const { f } = files((a) => (a.kind === 'pick' ? { path: path.join(project, 'docs', 'flow.mmd') } : (answer as never)))
    const h = await f.pick(guest(), {})
    const { revision } = await f.read(guest(), h!.handle)
    expect(await code(f.save(guest(), h!.handle, 'y', { revision }))).toBe('SAVE_FAILED')
    answer = { noWindow: true }
    expect(await f.save(guest(), h!.handle, 'y', { revision })).toEqual({ revision: sha('y') })
  })
})
