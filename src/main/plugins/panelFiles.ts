// The files a plugin panel may read and save (Plugin Ecosystem PE-B part 1, design "Files the person picks"): only ones
// the person picked, named, or opened in the panel, and only by handle. A handle is a random token bound to one guest,
// the project the panel was opened in, and one file inside it; no method takes a path from the panel. A save needs the
// revision the panel last read or saved, refuses an open editor tab with unsaved changes, lets a clean open tab take it
// (so the editor's undo reverts it), and otherwise writes through the same within-root write the editor uses.
import { createReadStream, promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { isPathWithin } from '../../core/files/tree'
import { BROKER_LIMITS } from '../../core/plugins/broker'
import type { PanelAsker } from './panelAsk'

/** The guest a call is from, as main recorded it: the project root is the one its tab gave. */
export type PanelFileGuest = {
  id: number
  pluginName: string
  panelTitle: string
  root: string | undefined
  /** Aborted when the guest goes: its open picker leaves the screen. */
  signal?: AbortSignal
}

type Entry = { guestId: number; root: string; file: string; shown: string; exists: boolean }

const EXTENSION = /^[a-z0-9][a-z0-9+_-]{0,15}$/
const CONTROL = /[\x00-\x1f\x7f]/
const NAME_MAX = 255

const refused = (code: string, sentence: string): Error => new Error(`${code}: ${sentence}`)
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const extOf = (file: string): string => path.extname(file).slice(1).toLowerCase()
/** A UTF-8 byte order mark, as text. */
const BOM = String.fromCharCode(0xfeff)

/** The extensions a call names, lower case and without a dot; none means any. */
function extensionsOf(o: unknown): string[] {
  const v = isObject(o) ? o.extensions : undefined
  if (v === undefined) return []
  if (!Array.isArray(v) || v.length > BROKER_LIMITS.fileTypesMax) throw refused('BAD_REQUEST', `extensions is a list of at most ${BROKER_LIMITS.fileTypesMax}`)
  const out: string[] = []
  for (const x of v) {
    const e = typeof x === 'string' ? x.replace(/^\./, '').toLowerCase() : ''
    if (!EXTENSION.test(e)) throw refused('BAD_REQUEST', `${String(x)} is not an extension`)
    if (!out.includes(e)) out.push(e)
  }
  return out
}

export function createPanelFiles(d: {
  /** The app's own check that a path is in a project it knows; answers that project's root. */
  assertAllowedPath: (p: string) => Promise<string>
  /** The editor's within-root write (core/files/atomicWrite.ts). */
  write: (root: string, file: string, text: string) => Promise<void>
  ask: PanelAsker['ask']
  token: () => string
}) {
  /** Each handle: the guest it was given to, the project's real root, the file's real path, the path as the person
   *  picked or opened it (what an editor tab names it by), and whether it exists yet. */
  const handles = new Map<string, Entry>()

  /** The guest's project, real, once the app knows it as one of its projects. */
  async function rootOf(g: PanelFileGuest): Promise<string> {
    if (g.root === undefined) throw refused('NO_PROJECT', 'the panel was opened with no project open')
    try {
      await d.assertAllowedPath(g.root)
      return await fs.realpath(g.root)
    } catch {
      throw refused('NO_PROJECT', 'the panel’s project is not one Astera has open')
    }
  }

  /** `file`'s real path when it is a file inside `root`, else why not. */
  async function realFileIn(root: string, file: unknown): Promise<string> {
    if (typeof file !== 'string' || !path.isAbsolute(file)) throw refused('OUTSIDE_PROJECT', 'that is not a file in the project')
    let real: string
    try {
      real = await fs.realpath(file)
    } catch {
      throw refused('NOT_FOUND', 'that file is not there')
    }
    if (!isPathWithin(root, real)) throw refused('OUTSIDE_PROJECT', 'that file is not in the project')
    const st = await fs.stat(real).catch(() => null)
    if (!st?.isFile()) throw refused('NOT_FOUND', 'that is not a file')
    return real
  }

  const mint = (g: PanelFileGuest, root: string, file: string, shown: string, exists: boolean): { handle: string; name: string } => {
    const handle = d.token()
    handles.set(handle, { guestId: g.id, root, file, shown, exists })
    return { handle, name: path.basename(file) }
  }

  /** A write the panel asked for, its failure said without a path (final review m2). */
  const write = async (root: string, file: string, text: string): Promise<void> => {
    try {
      await d.write(root, file, text)
    } catch {
      throw refused('SAVE_FAILED', 'the file could not be written')
    }
  }

  const entryOf = (g: PanelFileGuest, handle: unknown): Entry => {
    const e = typeof handle === 'string' ? handles.get(handle) : undefined
    if (!e || e.guestId !== g.id) throw refused('BAD_HANDLE', 'that is not a file this panel was given')
    return e
  }

  /** Whether the file starts with a UTF-8 byte order mark. */
  async function hasBom(file: string): Promise<boolean> {
    let handle: fs.FileHandle
    try {
      handle = await fs.open(file, 'r')
    } catch {
      return false
    }
    try {
      const head = Buffer.alloc(3)
      const { bytesRead } = await handle.read(head, 0, 3, 0)
      return bytesRead === 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf
    } finally {
      await handle.close()
    }
  }

  /** The file's bytes, at most `max`, or null when it is not there. */
  async function bytesOf(file: string, max = BROKER_LIMITS.fileReadBytes): Promise<Buffer | null> {
    let handle: fs.FileHandle
    try {
      handle = await fs.open(file, 'r')
    } catch {
      return null
    }
    try {
      const buf = Buffer.alloc(max + 1)
      const { bytesRead } = await handle.read(buf, 0, max + 1, 0)
      if (bytesRead > max) throw refused('TOO_LARGE', `a panel reads files of at most ${max / 1024 / 1024} MiB`)
      return buf.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  }

  /** The handle's file again, as it is now: still inside the project, links resolved. */
  async function still(e: { root: string; file: string }): Promise<string> {
    const real = await fs.realpath(e.file).catch(() => null)
    if (real !== null && !isPathWithin(e.root, real)) throw refused('OUTSIDE_PROJECT', 'the file now points outside the project')
    return real ?? e.file
  }

  /** The sha256 of the whole file as it is on disk, read as a stream; CONFLICT when it is not there. */
  const revisionOf = (file: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const h = createHash('sha256')
      createReadStream(file)
        .on('data', (c) => h.update(c))
        .on('end', () => resolve(h.digest('hex')))
        .on('error', () => reject(refused('CONFLICT', 'the file is no longer there')))
    })

  return {
    async pick(g: PanelFileGuest, o: unknown): Promise<{ handle: string; name: string } | null> {
      const extensions = extensionsOf(o)
      const root = await rootOf(g)
      const a = await d.ask({ kind: 'pick', pluginName: g.pluginName, panelTitle: g.panelTitle, root: g.root as string, extensions }, { signal: g.signal })
      const chosen = a !== null && 'path' in a ? a.path : null
      if (chosen === null) return null
      const real = await realFileIn(root, chosen)
      if (extensions.length > 0 && !extensions.includes(extOf(real))) throw refused('WRONG_TYPE', `the panel takes ${extensions.join(', ')} files`)
      return mint(g, root, real, chosen, true)
    },

    async create(g: PanelFileGuest, o: unknown): Promise<{ handle: string; name: string } | null> {
      const suggested = isObject(o) ? o.suggestedName : undefined
      if (typeof suggested !== 'string' || suggested === '' || suggested.length > NAME_MAX || /[\\/]/.test(suggested) || suggested === '.' || suggested === '..' || CONTROL.test(suggested))
        throw refused('BAD_REQUEST', 'suggestedName is a file name, with no folder')
      const extensions = extensionsOf(o)
      const root = await rootOf(g)
      const a = await d.ask({ kind: 'create', pluginName: g.pluginName, panelTitle: g.panelTitle, root: g.root as string, suggestedName: suggested, extensions }, { signal: g.signal })
      const chosen = a !== null && 'path' in a ? a.path : null
      if (chosen === null) return null
      if (!path.isAbsolute(chosen)) throw refused('OUTSIDE_PROJECT', 'that is not a place in the project')
      if (extensions.length > 0 && !extensions.includes(extOf(chosen))) throw refused('WRONG_TYPE', `the panel makes ${extensions.join(', ')} files`)
      const parent = await fs.realpath(path.dirname(chosen)).catch(() => null)
      if (parent === null || !isPathWithin(root, parent) || !(await fs.stat(parent)).isDirectory()) throw refused('OUTSIDE_PROJECT', 'that folder is not in the project')
      const target = path.join(parent, path.basename(chosen))
      if (await fs.lstat(target).then(() => true, () => false)) throw refused('EXISTS', 'a file is already there')
      return mint(g, root, target, chosen, false)
    },

    async read(g: PanelFileGuest, handle: unknown): Promise<{ text: string; revision: string }> {
      const e = entryOf(g, handle)
      if (!e.exists) throw refused('NOT_FOUND', 'the file has not been saved yet')
      const file = await still(e)
      const bytes = await bytesOf(file)
      if (bytes === null) throw refused('NOT_FOUND', 'the file is no longer there')
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        throw refused('NOT_UTF8', 'a panel reads UTF-8 text files only')
      }
      return { text, revision: sha256(bytes) }
    },

    async save(g: PanelFileGuest, handle: unknown, text: unknown, o: unknown): Promise<{ revision: string }> {
      const e = entryOf(g, handle)
      if (typeof text !== 'string') throw refused('BAD_REQUEST', 'a panel saves text')
      const revision = isObject(o) ? o.revision : undefined
      if (!e.exists) {
        if (revision !== null) throw refused('BAD_REQUEST', 'the first save of a new file takes revision null')
        if (await fs.lstat(e.file).then(() => true, () => false)) throw refused('CONFLICT', 'a file appeared there meanwhile')
        await write(e.root, e.file, text)
        e.exists = true
        return { revision: await revisionOf(e.file) }
      }
      if (typeof revision !== 'string') throw refused('BAD_REQUEST', 'a save takes the revision the panel last read or saved')
      const file = await still(e)
      if ((await revisionOf(file)) !== revision) throw refused('CONFLICT', 'the file changed since the panel read it')
      // An open editor tab decides first: one with unsaved changes refuses, a clean one takes the text as one edit
      // By the path the person picked or opened it by: an editor tab names a file the way it was opened, which a link or a
      // mapped drive makes other than its real path (final review I6). A window that does not answer refuses: a tab there
      // may hold unsaved changes; no window at all has no tab
      const a = await d.ask({ kind: 'editorSave', path: e.shown, text })
      if (a === null) throw refused('SAVE_FAILED', 'the editor did not answer; nothing was written')
      const editor = 'editor' in a ? a.editor : 'absent'
      if (editor === 'dirty') throw refused('UNSAVED_IN_EDITOR', 'the file has unsaved changes in the editor')
      if (editor === 'failed') throw refused('SAVE_FAILED', 'the editor could not save the file')
      // read answers the text without a UTF-8 byte order mark, so a save puts back one the file had (PE-F final review)
      if (editor === 'absent') await write(e.root, file, (await hasBom(file)) && !text.startsWith(BOM) ? BOM + text : text)
      return { revision: await revisionOf(file) }
    },

    /** A file the person opened in the panel ("Open in <panel>"): a handle, or null when it is not a file in the
     *  guest's project. */
    async offer(g: PanelFileGuest, file: string): Promise<{ handle: string; name: string } | null> {
      try {
        const root = await rootOf(g)
        return mint(g, root, await realFileIn(root, file), file, true)
      } catch {
        return null
      }
    },

    /** The file a handle is, as the person picked it: main's alone, to open it in a tab of its own (`panels.open`). */
    fileOf(g: PanelFileGuest, handle: unknown): string {
      return entryOf(g, handle).shown
    },

    /** A guest gone: its handles go with it. */
    forget(guestId: number): void {
      for (const [h, e] of handles) if (e.guestId === guestId) handles.delete(h)
    }
  }
}

export type PanelFiles = ReturnType<typeof createPanelFiles>
