// The `files` commands that change a project's tree (server file operations design): make a folder, rename or move an
// entry, delete one after a snapshot, list what was deleted and restore it. Node only, so the Host can run it.
//
// The rules are remoteFiles.ts's, in its order: the lexical ones, the real root, credential files closed to an agent,
// every segment listed under the name sent, the real parent inside the real root, `.git` and credential files again on
// the real path. **The entry acted on is the real parent joined with the last segment, never the entry's own real
// path:** a link is renamed or deleted as the link, and what it points to is never touched. Every change is made in that
// parent as it was judged: one swapped for another folder meanwhile is refused (heldParent.ts, remote verification F2).
//
// An agent (`folders: false`) may not remove, rename or restore a folder: a folder can hold credential files or a
// nested `.git`, and walking it on every call is not worth it (design, Agents).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { LocalHistoryStore } from '../localHistory/store'
import { removeWithSnapshot } from './fsTree'
import { PARENT_MOVED, inParent, type HeldSeams } from './heldParent'
import { relSegments } from './relPath'
import { isCredentialFile } from './textMatch'
import { isPathWithin } from './tree'
import {
  answering,
  credential,
  lexical,
  notFound,
  outside,
  realPathRefusal,
  realRootOf,
  Refusal,
  refuse,
  relOfReal,
  shown,
  unlisted,
  type Refused
} from './remoteFiles'

/** What the operations need of a snapshot store: the Host's own, or the app's Local History. */
export type OpsHistory = Pick<LocalHistoryStore, 'snapshot' | 'discard' | 'list' | 'restore'>
/** One deleted entry as `files-history` answers it: its path relative to the project, written with `/`. */
export type HistoryRow = { id: string; path: string; deletedAt: number; size: number; isDir: boolean }

const exists = (rel: string): Refused => refuse(409, 'FILE_EXISTS', `${shown(rel)} already exists`)
const folderMissing = (rel: string): Refused => refuse(404, 'FOLDER_NOT_FOUND', `the folder of ${shown(rel)} does not exist: no folder is made`)
const folderRefused = (rel: string): Refused =>
  refuse(403, 'FOLDER_REFUSED', `${shown(rel)} is a folder: an agent does not remove, rename or restore a folder`)

/** An existing entry by the read rules, as the real parent plus its last segment, with its lstat. */
async function entryOf(
  realRoot: string,
  rel: string,
  credentials: boolean
): Promise<{ target: string; realParent: string; parentSegs: string[]; st: Awaited<ReturnType<typeof lstatBig>> } | Refused> {
  const segs = relSegments(rel)
  if (await unlisted(realRoot, segs)) return notFound(rel)
  const parentSegs = segs.slice(0, -1)
  let realParent: string
  try {
    realParent = await fs.realpath(path.join(realRoot, ...parentSegs))
  } catch {
    return notFound(rel)
  }
  if (!isPathWithin(realRoot, realParent)) return outside(rel)
  const target = path.join(realParent, segs[segs.length - 1])
  const again = realPathRefusal(rel, realRoot, target, credentials)
  if (again) return again
  return { target, realParent, parentSegs, st: await lstatBig(target) }
}

const lstatBig = (p: string) => fs.lstat(p, { bigint: true })

/** Where a new entry goes: its real parent (which must exist and be a folder inside the root), as it was asked for and as
 *  it is, and its name there. */
async function placeFor(realRoot: string, rel: string, credentials: boolean): Promise<{ parent: { asked: string; real: string }; name: string } | Refused> {
  const segs = relSegments(rel)
  const asked = path.join(realRoot, ...segs.slice(0, -1))
  let realParent: string
  try {
    realParent = await fs.realpath(asked)
  } catch {
    return folderMissing(rel)
  }
  if (!isPathWithin(realRoot, realParent)) return outside(rel)
  if (!(await fs.stat(realParent)).isDirectory()) return folderMissing(rel)
  const name = segs[segs.length - 1]
  const again = realPathRefusal(rel, realRoot, path.join(realParent, name), credentials)
  return again ?? { parent: { asked, real: realParent }, name }
}

async function makeFolderOnDisk(root: string, rel: string, o: { credentials: boolean; heldForTest?: HeldSeams }): Promise<Record<string, never> | Refused> {
  const lex = lexical(rel, false)
  if (lex) return lex
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  if (!o.credentials && isCredentialFile(rel)) return credential(rel)
  const segs = relSegments(rel)
  const miss = await unlisted(realRoot, segs)
  if (!miss || miss.alias) return exists(rel)
  if (miss.at < segs.length - 1) return folderMissing(rel)
  const place = await placeFor(realRoot, rel, o.credentials)
  if ('refused' in place) return place
  try {
    if ((await inParent(place.parent, (held) => fs.mkdir(held.at(place.name)), o.heldForTest)) === PARENT_MOVED) return outside(rel)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return exists(rel)
    throw e
  }
  return {}
}

async function renameOnDisk(
  root: string,
  rel: string,
  to: string,
  o: { credentials: boolean; folders: boolean; heldForTest?: HeldSeams }
): Promise<Record<string, never> | Refused> {
  const lex = lexical(rel, false) ?? lexical(to, false)
  if (lex) return lex
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  if (!o.credentials && isCredentialFile(rel)) return credential(rel)
  if (!o.credentials && isCredentialFile(to)) return credential(to)
  const from = relSegments(rel)
  const toSegs = relSegments(to)
  if (toSegs.length > from.length && from.every((s, i) => toSegs[i] === s))
    return refuse(400, 'PATH_REFUSED', `${shown(rel)} cannot be moved into itself`)
  const source = await entryOf(realRoot, rel, o.credentials)
  if ('refused' in source) return source
  if (!o.folders && source.st.isDirectory()) return folderRefused(rel)
  const miss = await unlisted(realRoot, toSegs)
  if (!miss) return exists(to)
  if (miss.at < toSegs.length - 1) return folderMissing(to)
  if (miss.alias) {
    // Another name for an entry that is there: allowed only when it is the source itself (a case-only rename on a disk
    // that ignores case)
    const there = await lstatBig(path.join(realRoot, ...toSegs))
    if (there.dev !== source.st.dev || there.ino !== source.st.ino) return exists(to)
  }
  const place = await placeFor(realRoot, to, o.credentials)
  if ('refused' in place) return place
  // Both ends held, one within the other: what is moved and where it goes
  const origin = { asked: path.join(realRoot, ...source.parentSegs), real: source.realParent }
  const moved = await inParent(
    origin,
    (src) =>
      inParent(place.parent, (dst) => fs.rename(src.at(path.basename(source.target)), dst.at(place.name)), {
        afterLookForTest: o.heldForTest?.afterLookForTest
      }),
    { beforeLookForTest: o.heldForTest?.beforeLookForTest }
  )
  return moved === PARENT_MOVED ? outside(rel) : {}
}

async function removeOnDisk(
  root: string,
  rel: string,
  o: { credentials: boolean; folders: boolean; history: OpsHistory; beforeRemoveForTest?: () => Promise<void>; heldForTest?: HeldSeams }
): Promise<{ history: { id: string } | { skipped: 'too-large' | 'failed' } } | Refused> {
  const lex = lexical(rel, false)
  if (lex) return lex
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  if (!o.credentials && isCredentialFile(rel)) return credential(rel)
  const entry = await entryOf(realRoot, rel, o.credentials)
  if ('refused' in entry) return entry
  if (!o.folders && entry.st.isDirectory()) return folderRefused(rel)
  try {
    const r = await removeWithSnapshot({
      projectRoot: realRoot,
      targetPath: entry.target,
      history: o.history,
      // The parent looked at again, right before the removal: a folder swapped for a link out of the root meanwhile
      // removes nothing
      around: async (remove) => {
        await o.beforeRemoveForTest?.()
        const parent = { asked: path.join(realRoot, ...entry.parentSegs), real: entry.realParent }
        if ((await inParent(parent, (held) => remove(held.at(path.basename(entry.target))), o.heldForTest)) === PARENT_MOVED)
          throw new Refusal(outside(rel))
      }
    })
    return { history: r.snapshotId !== null ? { id: r.snapshotId } : { skipped: r.snapshotSkipped ?? 'failed' } }
  } catch (e) {
    if (e instanceof Refusal) return e.answer
    throw e
  }
}

async function historyOnDisk(root: string, o: { credentials: boolean; history: OpsHistory }): Promise<{ entries: HistoryRow[] } | Refused> {
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  const entries = o.history
    .list(realRoot)
    .filter((e) => o.credentials || !isCredentialFile(e.originalPath))
    .sort((a, b) => b.deletedAt - a.deletedAt)
    .map((e) => ({ id: e.id, path: relOfReal(realRoot, e.originalPath), deletedAt: e.deletedAt, size: e.size, isDir: e.isDir }))
  return { entries }
}

/** Makes the folders of `segs` that are not there, each in the parent above it as that was judged to be inside the root;
 *  true when one of them led elsewhere. The snapshot store would make them all in one go, through whatever is there. */
async function makeParents(realRoot: string, segs: string[], seams: HeldSeams | undefined): Promise<boolean> {
  let once = seams
  for (let i = 0; i < segs.length; i++) {
    const asked = path.join(realRoot, ...segs.slice(0, i))
    if (await fs.stat(path.join(asked, segs[i])).then(() => true, () => false)) continue
    const real = await fs.realpath(asked)
    if (!isPathWithin(realRoot, real)) return true
    if ((await inParent({ asked, real }, (held) => fs.mkdir(held.at(segs[i])), once)) === PARENT_MOVED) return true
    once = undefined
  }
  return false
}

async function restoreOnDisk(
  root: string,
  id: string,
  o: { credentials: boolean; folders: boolean; history: OpsHistory; heldForTest?: HeldSeams }
): Promise<{ path: string } | Refused> {
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  const missing = refuse(404, 'HISTORY_NOT_FOUND', `nothing deleted in this project has the id ${JSON.stringify(id)}: read files history again`)
  const entry = o.history.list(realRoot).find((e) => e.id === id)
  if (!entry) return missing
  const rel = relOfReal(realRoot, entry.originalPath)
  const lex = lexical(rel, false)
  if (lex) return missing
  if (!o.credentials && isCredentialFile(entry.originalPath)) return credential(rel)
  if (!o.folders && entry.isDir) return folderRefused(rel)
  // The store asks before it makes the parent and again before the copy: the part of the path that exists must be
  // listed as written and lie in the root by its real path; the rest is made below it
  const validateDest = async (dest: string): Promise<void> => {
    const relDest = relOfReal(realRoot, dest)
    const l = lexical(relDest, true)
    if (l) throw new Refusal(l)
    const segs = relSegments(relDest)
    const miss = await unlisted(realRoot, segs)
    if (miss?.alias) throw new Refusal(exists(relDest))
    const realExisting = await fs.realpath(path.join(realRoot, ...(miss ? segs.slice(0, miss.at) : segs)))
    if (!isPathWithin(realRoot, realExisting)) throw new Refusal(outside(rel))
    const again = realPathRefusal(rel, realRoot, realExisting, o.credentials)
    if (again) throw new Refusal(again)
  }
  try {
    await validateDest(path.dirname(path.join(realRoot, ...relSegments(rel))))
    const lost = await makeParents(realRoot, relSegments(rel).slice(0, -1), o.heldForTest)
    if (lost) return outside(rel)
    const dest = await o.history.restore(realRoot, id, validateDest, async (to, copy) => {
      const asked = path.dirname(to)
      const real = await fs.realpath(asked)
      const again = isPathWithin(realRoot, real) ? realPathRefusal(rel, realRoot, path.join(real, path.basename(to)), o.credentials) : outside(rel)
      if (again) throw new Refusal(again)
      if ((await inParent({ asked, real }, (held) => copy(held.at(path.basename(to))), o.heldForTest)) === PARENT_MOVED) throw new Refusal(outside(rel))
    })
    return { path: relOfReal(realRoot, dest) }
  } catch (e) {
    if (e instanceof Refusal) return e.answer
    if (e instanceof Error && e.message.startsWith('LOCAL_HISTORY_NOT_FOUND')) return missing
    throw e
  }
}

export const makeFolder: typeof makeFolderOnDisk = (root, rel, o) => answering(rel, () => makeFolderOnDisk(root, rel, o))
export const renameEntry: typeof renameOnDisk = (root, rel, to, o) => answering(rel, () => renameOnDisk(root, rel, to, o))
export const removeEntry: typeof removeOnDisk = (root, rel, o) => answering(rel, () => removeOnDisk(root, rel, o))
export const listHistory: typeof historyOnDisk = (root, o) => answering('', () => historyOnDisk(root, o))
export const restoreEntry: typeof restoreOnDisk = (root, id, o) => answering('', () => restoreOnDisk(root, id, o))
