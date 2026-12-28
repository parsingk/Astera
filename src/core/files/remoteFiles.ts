// The file service of the `files` commands (remote files design): list, read, write and search inside a project
// registered on a Host, answered the same way to this machine's CLI and to a paired controller. Node only, so the Host
// can run it.
//
// **Every call checks the real disk, not the path it was sent.** The sent path passes the lexical rules first
// (relPath.ts), then it is resolved for real and compared, real path against real path, with the project's root, as
// boundedRead.ts and atomicWrite.ts do for the editor. A link that stays inside the root can still name `.git` or a
// credential file, so the real path meets those two rules again. A read opens the file the stat saw (same device and
// file number); a write lands only on the revision the caller read, checked again just before the rename.
//
// **A name is taken only as its folder lists it.** A disk can open one file under several names: another case on a
// case-insensitive disk (Windows, macOS, a Windows drive mounted in WSL) or a Windows 8.3 short name (`GIT~1`, `ENV~1`).
// The rules for `.git` and credential files are made on names, so a segment no folder entry carries is refused before
// anything opens under it, and a credential file is named by its real absolute path, so a link to `.ssh` or a project
// registered at `.aws` itself closes what it holds too.
//
// The checks below are exported for the other `files` services (remoteFileOps, remoteWatch, remoteChunk), which follow the
// same rules in the same order.
//
// Messages name the path the caller sent and never a resolved one: a link out of the root must not tell the caller
// where it leads. No file content goes into a message, and a disk error answers a coded refusal, not its own message,
// which names the resolved path.
import { promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { isPathWithin, sortEntries } from './tree'
import { isGitSegment, relPathRefusal, relSegments } from './relPath'
import { OUTSIDE_ROOT, TMP_TAKEN, writeWithinRoot } from './atomicWrite'
import type { HeldSeams } from './heldParent'
import { readBounded, statFile } from './fileStat'
import { imageMime } from './imageMime'
import { QUICK_OPEN_MATCHES, type FileIndex, type FileIndexAnswer } from './fileIndex'
import {
  isCredentialFile,
  looksBinary,
  matchLines,
  textSearchPattern,
  TEXT_SEARCH_LINES_PER_FILE,
  TEXT_SEARCH_MAX_FILE_BYTES,
  TEXT_SEARCH_MAX_QUERY,
  TEXT_SEARCH_ROWS,
  type TextMatch
} from './textMatch'

/** The most a read returns and a write takes: 1 MiB. */
export const FILE_MAX_BYTES = 1024 * 1024
/** The most of a picture `files-image` sends: the local preview's own cap (main's files.readDataUrl). */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024
/** The most entries one listing returns. */
export const LIST_MAX_ENTRIES = 5000

export type Refused = { refused: { status: 400 | 403 | 404 | 409 | 503; code: string; message: string; current?: string } }

export interface ListEntry {
  name: string
  kind: 'file' | 'dir' | 'link'
  size?: number
  mtime: string
  /** A link that resolves inside the root: what it leads to. */
  target?: 'file' | 'dir'
  /** A link that resolves outside the root: only that, never where. */
  outside?: true
}

export const refuse = (status: Refused['refused']['status'], code: string, message: string, current?: string): Refused => ({
  refused: { status, code, message, ...(current !== undefined ? { current } : {}) }
})
export const shown = (rel: string): string => JSON.stringify(rel)
export const notFound = (rel: string): Refused =>
  refuse(404, 'FILE_NOT_FOUND', `${shown(rel)} does not exist in the project under that name: use the names files list shows`)
export const outside = (rel: string): Refused => refuse(403, 'OUTSIDE_ROOT', `${shown(rel)} leads outside the project`)
export const credential = (rel: string): Refused =>
  refuse(403, 'CREDENTIAL_FILE', `${shown(rel)} is a credential file: an agent neither reads nor writes one`)

/** A refusal thrown out of writeWithinRoot's last check, carried back as the answer. */
export class Refusal extends Error {
  constructor(readonly answer: Refused) {
    super(answer.refused.message)
  }
}

/** The lexical rules' answer as a refusal. */
export function lexical(rel: string, allowEmpty: boolean): Refused | null {
  const r = relPathRefusal(rel, { allowEmpty })
  return r ? refuse(r.status, 'PATH_REFUSED', r.message) : null
}

/** The root's real path, or the refusal for a registered folder that is gone. */
export async function realRootOf(root: string): Promise<string | Refused> {
  try {
    const real = await fs.realpath(root)
    if ((await fs.stat(real)).isDirectory()) return real
  } catch {
    // gone, or unreadable: the same answer
  }
  return refuse(404, 'ROOT_NOT_FOUND', 'the project folder is not there any more')
}

/** A real path inside the real root, root-relative with `/`. */
export const relOfReal = (realRoot: string, real: string): string => path.relative(realRoot, real).split(path.sep).join('/')

/** The two rules a real path meets again, since a link inside the root can lead into `.git` or to a credential file:
 *  `.git` by the path below the root, a credential file by the whole real path, so a project registered at `.aws` itself
 *  is closed too. */
export function realPathRefusal(rel: string, realRoot: string, real: string, credentials: boolean): Refused | null {
  if (relSegments(relOfReal(realRoot, real)).some(isGitSegment))
    return refuse(403, 'PATH_REFUSED', `${shown(rel)} leads into .git, which no file command reads or writes`)
  if (!credentials && isCredentialFile(real)) return credential(rel)
  return null
}

/** The first of `segments`, below the real root, that its folder does not list under exactly that name (a Unicode
 *  normalization aside, since macOS keeps names decomposed), with whether the disk opens something under it all the
 *  same: another case, or a short name. Null when every segment is listed. A folder that cannot be listed throws, and
 *  the caller answers that as the disk error it is. */
export async function unlisted(realRoot: string, segments: string[]): Promise<{ at: number; alias: boolean } | null> {
  for (let i = 0; i < segments.length; i++) {
    const dir = path.join(realRoot, ...segments.slice(0, i))
    let names: string[]
    try {
      names = await fs.readdir(dir)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      // The segment before is a file, or went away meanwhile: nothing is under this one
      if (code === 'ENOTDIR' || code === 'ENOENT') return { at: i, alias: false }
      throw e
    }
    const seg = segments[i]
    if (names.includes(seg) || names.some((n) => n.normalize('NFC') === seg.normalize('NFC'))) continue
    return { at: i, alias: await fs.lstat(path.join(dir, seg)).then(() => true, () => false) }
  }
  return null
}

/** A disk error as the refusal it is, naming the path as sent and the error's code and never the resolved path the
 *  error's own message holds; null for an error that is not the disk's, which stays thrown. */
export function fileErrorRefusal(rel: string, e: unknown): Refused | null {
  const message = e instanceof Error ? e.message : ''
  if (message.startsWith(`${OUTSIDE_ROOT}:`)) return outside(rel)
  if (message.startsWith(`${TMP_TAKEN}:`)) return refuse(409, 'FILE_BUSY', `${shown(rel)} is being written by another call: try again`)
  const code = (e as NodeJS.ErrnoException | null)?.code
  if (typeof code !== 'string' || !/^E[A-Z]+$/.test(code)) return null
  if (code === 'EACCES' || code === 'EPERM')
    return refuse(403, 'FILE_ACCESS_DENIED', `${shown(rel)} cannot be opened: this computer's user has no permission for it`)
  if (code === 'EBUSY') return refuse(409, 'FILE_BUSY', `${shown(rel)} is in use by another program: try again`)
  if (code === 'ENOENT' || code === 'ENOTDIR') return notFound(rel)
  // A full disk, or a quota that is used up, in its own words (remote short resources design §5.6): the one failure
  // of a write a person can do something about. 409 as FILE_FAILED is, so nothing reads it as a fault of the Runtime
  if (code === 'ENOSPC' || code === 'EDQUOT') return refuse(409, 'DISK_FULL', `${shown(rel)} could not be written: the disk is full (${code})`)
  return refuse(409, 'FILE_FAILED', `${shown(rel)} could not be read or written (${code})`)
}

/** `run`'s answer, with a disk error it throws answered as its refusal. */
export async function answering<T>(rel: string, run: () => Promise<T | Refused>): Promise<T | Refused> {
  try {
    return await run()
  } catch (e) {
    const refused = fileErrorRefusal(rel, e)
    if (refused) return refused
    throw e
  }
}

/** A file over FILE_MAX_BYTES named by what its stat says (server file operations design, Revision of a large file):
 *  such a file is never written through `files-write`, so its revision only has to move when it changes, and reading
 *  2 GB to hash it on every open or watch would cost what the file weighs. */
const statRevision = (st: { size: bigint; mtimeNs: bigint; ino: bigint }): string => `stat:${st.size}:${st.mtimeNs}:${st.ino}`

/** Reads the open file: its first `keep` bytes, its size and its revision. Up to FILE_MAX_BYTES the revision is the
 *  SHA-256 of all of it, read to its end; over that, the stat revision, and nothing past the head is read. */
async function readHandle(handle: FileHandle, keep: number): Promise<{ head: Buffer; size: number; revision: string }> {
  const st = await handle.stat({ bigint: true })
  if (st.size > BigInt(FILE_MAX_BYTES)) {
    const head = Buffer.alloc(Math.min(keep, Number(st.size)))
    let got = 0
    while (got < head.length) {
      const { bytesRead } = await handle.read(head, got, head.length - got, got)
      if (bytesRead === 0) break
      got += bytesRead
    }
    return { head: head.subarray(0, got), size: Number(st.size), revision: statRevision(st) }
  }
  const hash = createHash('sha256')
  const chunk = Buffer.alloc(64 * 1024)
  const head: Buffer[] = []
  let kept = 0
  let size = 0
  for (;;) {
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, size)
    if (bytesRead === 0) break
    const part = chunk.subarray(0, bytesRead)
    hash.update(part)
    if (kept < keep) {
      const take = Buffer.from(part.subarray(0, Math.min(bytesRead, keep - kept)))
      head.push(take)
      kept += take.length
    }
    size += bytesRead
  }
  return { head: Buffer.concat(head), size, revision: hash.digest('hex') }
}

/** The file at `real` opened for reading, when it is still the regular file a stat just saw; null otherwise. lstat: a
 *  real path is never a link, so one there now was put there since, and nothing is opened through it. */
export async function openChecked(real: string): Promise<{ handle: FileHandle; mtime: Date } | null> {
  const seen = await fs.lstat(real, { bigint: true })
  if (!seen.isFile()) return null
  const handle = await fs.open(real, 'r')
  const opened = await handle.stat({ bigint: true })
  if (!opened.isFile() || opened.dev !== seen.dev || opened.ino !== seen.ino) {
    await handle.close()
    return null
  }
  return { handle, mtime: opened.mtime }
}

/** The revision of the file at `p` now, or null when nothing readable is there. */
async function revisionOf(p: string): Promise<string | null> {
  let handle: FileHandle
  try {
    handle = await fs.open(p, 'r')
  } catch {
    return null
  }
  try {
    return (await readHandle(handle, 0)).revision
  } finally {
    await handle.close()
  }
}

/** A listing's stamp (server file operations design, `files-watch`): the SHA-256 of its entries as answered and whether
 *  it was cut, so a watch can tell a folder that changed from one that did not without sending the listing again. */
export function listingStamp(entries: ListEntry[], truncated: boolean): string {
  const rows = entries.map((e) => [e.name, e.kind, e.size ?? null, e.mtime, e.target ?? null, e.outside === true])
  return createHash('sha256').update(JSON.stringify([rows, truncated])).digest('hex')
}

/** `buf` without a UTF-8 sequence the cut left incomplete at its end. */
function wholeCharacters(buf: Buffer): Buffer {
  let i = buf.length - 1
  let continuation = 0
  while (i >= 0 && continuation < 3 && (buf[i] & 0xc0) === 0x80) {
    i--
    continuation++
  }
  if (i < 0) return buf
  const lead = buf[i]
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
  return need > continuation + 1 ? buf.subarray(0, i) : buf
}

/** The text of `buf`, or null when it is not valid UTF-8. A byte-order mark is kept, so writing the text back gives
 *  the same bytes. */
function decodeUtf8(buf: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf)
  } catch {
    return null
  }
}

async function listOnDisk(
  root: string,
  rel: string,
  o: { credentials: boolean }
): Promise<{ entries: ListEntry[]; truncated: boolean; stamp: string } | Refused> {
  const lex = lexical(rel, true)
  if (lex) return lex
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  if (await unlisted(realRoot, relSegments(rel))) return notFound(rel)
  let realDir: string
  try {
    realDir = await fs.realpath(path.join(realRoot, ...relSegments(rel)))
  } catch {
    return notFound(rel)
  }
  if (!isPathWithin(realRoot, realDir)) return outside(rel)
  const again = realPathRefusal(rel, realRoot, realDir, o.credentials)
  if (again) return again
  if (!(await fs.stat(realDir)).isDirectory()) return refuse(400, 'NOT_A_FOLDER', `${shown(rel)} is a file, not a folder`)
  const kept = (await fs.readdir(realDir, { withFileTypes: true })).filter(
    (d) => !isGitSegment(d.name) && (o.credentials || !isCredentialFile(path.join(realDir, d.name)))
  )
  // Sorted by what the directory says (a link sorts as a file), cut, and only then looked at one by one
  const sorted = sortEntries(kept.map((d) => ({ name: d.name, path: d.name, isDir: d.isDirectory() })))
  const entries: ListEntry[] = []
  for (const d of sorted.slice(0, LIST_MAX_ENTRIES)) {
    const abs = path.join(realDir, d.name)
    let st: Awaited<ReturnType<typeof fs.lstat>>
    try {
      st = await fs.lstat(abs)
    } catch {
      continue // gone since the directory was read
    }
    const mtime = st.mtime.toISOString()
    if (st.isSymbolicLink()) {
      const entry: ListEntry = { name: d.name, kind: 'link', mtime }
      try {
        const target = await fs.realpath(abs)
        if (isPathWithin(realRoot, target)) entry.target = (await fs.stat(target)).isDirectory() ? 'dir' : 'file'
        else entry.outside = true
      } catch {
        // a link that leads nowhere says nothing more
      }
      entries.push(entry)
    } else if (st.isDirectory()) entries.push({ name: d.name, kind: 'dir', mtime })
    else entries.push({ name: d.name, kind: 'file', size: Number(st.size), mtime })
  }
  const truncated = sorted.length > LIST_MAX_ENTRIES
  return { entries, truncated, stamp: listingStamp(entries, truncated) }
}

/** A file to read, by the rules every read follows: the lexical ones, credential files closed to an agent, every segment
 *  listed as written, its real path inside the project's and passing the same rules again. Its real path, or why not. */
export async function readablePath(root: string, rel: string, o: { credentials: boolean }): Promise<string | Refused> {
  const lex = lexical(rel, false)
  if (lex) return lex
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  if (!o.credentials && isCredentialFile(rel)) return credential(rel)
  if (await unlisted(realRoot, relSegments(rel))) return notFound(rel)
  let real: string
  try {
    real = await fs.realpath(path.join(realRoot, ...relSegments(rel)))
  } catch {
    return notFound(rel)
  }
  if (!isPathWithin(realRoot, real)) return outside(rel)
  const again = realPathRefusal(rel, realRoot, real, o.credentials)
  return again ?? real
}

/** A file's revision by the read rules (`files-watch`), without its content: null when the file is not there. */
async function revisionAtOnDisk(root: string, rel: string, o: { credentials: boolean }): Promise<string | null | Refused> {
  const real = await readablePath(root, rel, o)
  if (typeof real !== 'string') return real.refused.code === 'FILE_NOT_FOUND' ? null : real
  const opened = await openChecked(real)
  if (!opened) return refuse(400, 'NOT_A_FILE', `${shown(rel)} is not a file`)
  try {
    return (await readHandle(opened.handle, 0)).revision
  } finally {
    await opened.handle.close()
  }
}

async function readOnDisk(
  root: string,
  rel: string,
  o: { credentials: boolean }
): Promise<
  { content?: string; revision: string; size: number; mtime: string; binary: boolean; utf8: boolean; truncated: boolean } | Refused
> {
  const real = await readablePath(root, rel, o)
  if (typeof real !== 'string') return real
  const opened = await openChecked(real)
  if (!opened) return refuse(400, 'NOT_A_FILE', `${shown(rel)} is not a file`)
  try {
    const { head, size, revision } = await readHandle(opened.handle, FILE_MAX_BYTES)
    const truncated = size > FILE_MAX_BYTES
    const binary = looksBinary(head)
    const content = binary ? null : decodeUtf8(truncated ? wholeCharacters(head) : head)
    return {
      ...(content !== null ? { content } : {}),
      revision,
      size,
      mtime: opened.mtime.toISOString(),
      binary,
      utf8: content !== null,
      truncated
    }
  } finally {
    await opened.handle.close()
  }
}

/** One picture for the markdown preview (`files-image`): a picture type only, by the read rules, at most
 *  IMAGE_MAX_BYTES. Read in chunks until the file ends, so a picture costs what it weighs rather than the cap (a README's
 *  badges are asked for all at once, final review m7), a short read is read on, and one that grows past the cap while
 *  read is refused. openChecked has made sure it is a regular file, never a pipe or a device. */
async function readImageOnDisk(root: string, rel: string, o: { credentials: boolean }): Promise<{ mime: string; size: number; base64: string } | Refused> {
  const mime = imageMime(path.posix.extname(rel).slice(1))
  if (!mime) return refuse(400, 'UNSUPPORTED_TYPE', `${shown(rel)} is not a picture the preview shows`)
  const real = await readablePath(root, rel, o)
  if (typeof real !== 'string') return real
  const opened = await openChecked(real)
  if (!opened) return refuse(400, 'NOT_A_FILE', `${shown(rel)} is not a file`)
  try {
    const tooLarge = (): Refused => refuse(409, 'FILE_TOO_LARGE', `${shown(rel)} is larger than the preview shows (5 MB)`)
    if ((await opened.handle.stat()).size > IMAGE_MAX_BYTES) return tooLarge()
    const chunk = Buffer.alloc(64 * 1024)
    const parts: Buffer[] = []
    let size = 0
    for (;;) {
      const { bytesRead } = await opened.handle.read(chunk, 0, chunk.length, size)
      if (bytesRead === 0) break
      size += bytesRead
      if (size > IMAGE_MAX_BYTES) return tooLarge()
      parts.push(Buffer.from(chunk.subarray(0, bytesRead)))
    }
    return { mime, size, base64: Buffer.concat(parts, size).toString('base64') }
  } finally {
    await opened.handle.close()
  }
}

async function writeOnDisk(
  root: string,
  rel: string,
  text: string,
  o: {
    expect?: string
    create?: true
    credentials: boolean
    /** Test seam: runs inside the last check, before the revision is read again. */
    beforeRenameForTest?: () => Promise<void>
    heldForTest?: HeldSeams
  }
): Promise<{ revision: string; size: number } | Refused> {
  const lex = lexical(rel, false)
  if (lex) return lex
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length > FILE_MAX_BYTES) return refuse(400, 'CONTENT_TOO_LARGE', `a write takes at most ${FILE_MAX_BYTES} bytes`)
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  if (!o.credentials && isCredentialFile(rel)) return credential(rel)
  const segments = relSegments(rel)
  const folderMissing = refuse(404, 'FOLDER_NOT_FOUND', `the folder of ${shown(rel)} does not exist: no folder is made`)
  // Before the file is looked at, so another name of a file says nothing of it (no revision, final review I1)
  const miss = await unlisted(realRoot, segments)
  if (miss && miss.at < segments.length - 1) return folderMissing
  if (miss?.alias)
    return o.create ? refuse(409, 'FILE_EXISTS', `${shown(rel)} names a file that exists under another name: write that one`) : notFound(rel)
  const asked = path.join(realRoot, ...segments.slice(0, -1))
  let realParent: string
  try {
    realParent = await fs.realpath(asked)
  } catch {
    return folderMissing
  }
  if (!isPathWithin(realRoot, realParent)) return outside(rel)
  if (!(await fs.stat(realParent)).isDirectory()) return folderMissing
  const target = path.join(realParent, segments[segments.length - 1])
  const again = realPathRefusal(rel, realRoot, target, o.credentials)
  if (again) return again
  const existing = await fs.lstat(target).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null
    throw e
  })
  if (existing) {
    if (existing.isSymbolicLink()) return refuse(403, 'LINK_TARGET', `${shown(rel)} is a link: a write would replace the link with a file`)
    if (!existing.isFile()) return refuse(400, 'NOT_A_FILE', `${shown(rel)} is not a file`)
    if (o.create) return refuse(409, 'FILE_EXISTS', `${shown(rel)} already exists: write it with --expect <revision>`)
    // A file a read cannot return whole cannot be written back: its tail would be lost
    if (existing.size > FILE_MAX_BYTES) return refuse(409, 'FILE_TOO_LARGE', `${shown(rel)} is larger than a read returns whole, so it is not written`)
    const current = await revisionOf(target)
    if (current !== o.expect) return refuse(409, 'REVISION_CONFLICT', `${shown(rel)} changed since it was read`, current ?? undefined)
  } else if (!o.create) return notFound(rel)
  try {
    await writeWithinRoot(realRoot, target, text, {
      asked,
      ...(o.heldForTest ? { heldForTest: o.heldForTest } : {}),
      // On Windows the only bit is read-only, and a read-only target refuses the rename anyway
      ...(existing && process.platform !== 'win32' ? { mode: existing.mode & 0o7777 } : {}),
      beforeRename: async (t) => {
        await o.beforeRenameForTest?.()
        if (o.create) {
          if (await fs.lstat(t).then(() => true, () => false))
            throw new Refusal(refuse(409, 'FILE_EXISTS', `${shown(rel)} was created meanwhile`))
          return
        }
        const now = await revisionOf(t)
        if (now !== o.expect) throw new Refusal(refuse(409, 'REVISION_CONFLICT', `${shown(rel)} changed while it was written`, now ?? undefined))
      }
    })
  } catch (e) {
    if (e instanceof Refusal) return e.answer
    throw e
  }
  return { revision: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }
}

async function searchOnDisk(
  root: string,
  query: string,
  o: { dir?: string; index: Pick<FileIndex, 'list'> }
): Promise<{ matches: TextMatch[]; truncated: boolean; partial: boolean } | Refused> {
  if (query.trim() === '' || query.length > TEXT_SEARCH_MAX_QUERY)
    return refuse(400, 'QUERY_REFUSED', `a query is 1 to ${TEXT_SEARCH_MAX_QUERY} characters`)
  const dir = o.dir ?? ''
  const lex = lexical(dir, true)
  if (lex) return lex
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  const listed = await o.index.list(realRoot)
  if (listed.unavailable) return refuse(409, 'SEARCH_UNAVAILABLE', 'the project could not be listed')
  const pattern = textSearchPattern(query)
  const matches: TextMatch[] = []
  let truncated = false
  for (const rel of listed.paths) {
    if (dir !== '' && !rel.startsWith(`${dir}/`)) continue
    const abs = path.join(realRoot, ...rel.split('/'))
    if (isCredentialFile(abs)) continue
    let text: string
    try {
      // lstat: a link is not a regular file, so nothing is read through one
      const st = await statFile(abs)
      if (!st.isFile || st.size > TEXT_SEARCH_MAX_FILE_BYTES) continue
      const buf = await readBounded(abs, st.size + 1, st.id)
      if (buf === null || buf.length > st.size || looksBinary(buf)) continue
      text = buf.toString('utf8')
    } catch {
      continue
    }
    // One row past the cap, so `truncated` says a further line really matches
    const rows = matchLines(text, pattern, Math.min(TEXT_SEARCH_LINES_PER_FILE, TEXT_SEARCH_ROWS - matches.length + 1))
    for (const row of rows) {
      if (matches.length >= TEXT_SEARCH_ROWS) {
        truncated = true
        break
      }
      matches.push({ ...row, path: rel })
    }
    if (truncated) break
  }
  return { matches, truncated, partial: listed.truncated }
}

/** What `files-find` answers: the project's files whose names match, best first, as the local Quick Open answers. */
export interface FindAnswer {
  /** Root-relative with `/`, at most QUICK_OPEN_MATCHES. */
  paths: string[]
  indexing: boolean
  unavailable?: true
  refreshing?: true
  truncated?: true
}

/** The project's files by name (remote workspace screens design §2.1), over the same index text search walks. `refresh`
 *  makes this ask walk the project again, the list held so far answering meanwhile, as the local box's first ask does.
 *  Credential files are left out for an agent (`credentials` false), by the whole real path as the other commands judge. */
async function findOnDisk(
  root: string,
  query: string,
  o: { index: Pick<FileIndex, 'lookup' | 'expire'>; refresh?: boolean; credentials: boolean }
): Promise<FindAnswer | Refused> {
  if (query.trim() === '' || query.length > TEXT_SEARCH_MAX_QUERY)
    return refuse(400, 'QUERY_REFUSED', `a query is 1 to ${TEXT_SEARCH_MAX_QUERY} characters`)
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  if (o.refresh === true) o.index.expire(realRoot)
  const found: FileIndexAnswer = await o.index.lookup(realRoot, query, QUICK_OPEN_MATCHES)
  const paths = o.credentials ? found.paths : found.paths.filter((rel) => !isCredentialFile(path.join(realRoot, ...rel.split('/'))))
  return {
    paths,
    indexing: found.indexing,
    ...(found.unavailable === true ? { unavailable: true as const } : {}),
    ...(found.refreshing === true ? { refreshing: true as const } : {}),
    ...(found.truncated === true ? { truncated: true as const } : {})
  }
}

export const listFiles: typeof listOnDisk = (root, rel, o) => answering(rel, () => listOnDisk(root, rel, o))
export const readFile: typeof readOnDisk = (root, rel, o) => answering(rel, () => readOnDisk(root, rel, o))
export const revisionAt: typeof revisionAtOnDisk = (root, rel, o) =>
  answering(rel, () => revisionAtOnDisk(root, rel, o)).then((r) => (r !== null && typeof r === 'object' && r.refused.code === 'FILE_NOT_FOUND' ? null : r))
export const readImage: typeof readImageOnDisk = (root, rel, o) => answering(rel, () => readImageOnDisk(root, rel, o))
export const writeFile: typeof writeOnDisk = (root, rel, text, o) => answering(rel, () => writeOnDisk(root, rel, text, o))
export const searchFiles: typeof searchOnDisk = (root, query, o) => answering(o.dir ?? '', () => searchOnDisk(root, query, o))
export const findFiles: typeof findOnDisk = (root, query, o) => answering('', () => findOnDisk(root, query, o))
