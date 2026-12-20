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
// Messages name the path the caller sent and never a resolved one: a link out of the root must not tell the caller
// where it leads. No file content goes into a message.
import { promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { isPathWithin, sortEntries } from './tree'
import { foldPathCase } from './paths'
import { relPathRefusal, relSegments } from './relPath'
import { writeWithinRoot } from './atomicWrite'
import { readBounded, statFile } from './fileStat'
import type { FileIndex } from './fileIndex'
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
/** The most entries one listing returns. */
export const LIST_MAX_ENTRIES = 5000

export type Refused = { refused: { status: 400 | 403 | 404 | 409; code: string; message: string; current?: string } }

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

const refuse = (status: Refused['refused']['status'], code: string, message: string, current?: string): Refused => ({
  refused: { status, code, message, ...(current !== undefined ? { current } : {}) }
})
const shown = (rel: string): string => JSON.stringify(rel)
const notFound = (rel: string): Refused => refuse(404, 'FILE_NOT_FOUND', `${shown(rel)} does not exist in the project`)
const outside = (rel: string): Refused => refuse(403, 'OUTSIDE_ROOT', `${shown(rel)} leads outside the project`)
const credential = (rel: string): Refused =>
  refuse(403, 'CREDENTIAL_FILE', `${shown(rel)} is a credential file: an agent neither reads nor writes one`)

/** A refusal thrown out of writeWithinRoot's last check, carried back as the answer. */
class Refusal extends Error {
  constructor(readonly answer: Refused) {
    super(answer.refused.message)
  }
}

/** The lexical rules' answer as a refusal. */
function lexical(rel: string, allowEmpty: boolean): Refused | null {
  const r = relPathRefusal(rel, { allowEmpty })
  return r ? refuse(r.status, 'PATH_REFUSED', r.message) : null
}

/** The root's real path, or the refusal for a registered folder that is gone. */
async function realRootOf(root: string): Promise<string | Refused> {
  try {
    const real = await fs.realpath(root)
    if ((await fs.stat(real)).isDirectory()) return real
  } catch {
    // gone, or unreadable: the same answer
  }
  return refuse(404, 'ROOT_NOT_FOUND', 'the project folder is not there any more')
}

/** A real path inside the real root, root-relative with `/`. */
const relOfReal = (realRoot: string, real: string): string => path.relative(realRoot, real).split(path.sep).join('/')

/** The two rules a real path meets again, since a link inside the root can lead into `.git` or to a credential file. */
function realPathRefusal(rel: string, realRel: string, credentials: boolean): Refused | null {
  if (relSegments(realRel).some((s) => foldPathCase(s) === '.git'))
    return refuse(403, 'PATH_REFUSED', `${shown(rel)} leads into .git, which no file command reads or writes`)
  if (!credentials && isCredentialFile(realRel)) return credential(rel)
  return null
}

/** Reads the open file to its end: its first `keep` bytes, its size and the SHA-256 of all of it. */
async function readHandle(handle: FileHandle, keep: number): Promise<{ head: Buffer; size: number; revision: string }> {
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

/** The file at `real` opened for reading, when it is still the regular file a stat just saw; null otherwise. */
async function openChecked(real: string): Promise<{ handle: FileHandle; mtime: Date } | null> {
  const seen = await fs.stat(real, { bigint: true })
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

export async function listFiles(
  root: string,
  rel: string,
  o: { credentials: boolean }
): Promise<{ entries: ListEntry[]; truncated: boolean } | Refused> {
  const lex = lexical(rel, true)
  if (lex) return lex
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  let realDir: string
  try {
    realDir = await fs.realpath(path.join(realRoot, ...relSegments(rel)))
  } catch {
    return notFound(rel)
  }
  if (!isPathWithin(realRoot, realDir)) return outside(rel)
  const again = realPathRefusal(rel, relOfReal(realRoot, realDir), o.credentials)
  if (again) return again
  if (!(await fs.stat(realDir)).isDirectory()) return refuse(400, 'NOT_A_FOLDER', `${shown(rel)} is a file, not a folder`)
  const prefix = rel === '' ? '' : `${rel}/`
  const kept = (await fs.readdir(realDir, { withFileTypes: true })).filter(
    (d) => foldPathCase(d.name) !== '.git' && (o.credentials || !isCredentialFile(prefix + d.name))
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
  return { entries, truncated: sorted.length > LIST_MAX_ENTRIES }
}

export async function readFile(
  root: string,
  rel: string,
  o: { credentials: boolean }
): Promise<
  { content?: string; revision: string; size: number; mtime: string; binary: boolean; utf8: boolean; truncated: boolean } | Refused
> {
  const lex = lexical(rel, false)
  if (lex) return lex
  const realRoot = await realRootOf(root)
  if (typeof realRoot !== 'string') return realRoot
  if (!o.credentials && isCredentialFile(rel)) return credential(rel)
  let real: string
  try {
    real = await fs.realpath(path.join(realRoot, ...relSegments(rel)))
  } catch {
    return notFound(rel)
  }
  if (!isPathWithin(realRoot, real)) return outside(rel)
  const again = realPathRefusal(rel, relOfReal(realRoot, real), o.credentials)
  if (again) return again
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

export async function writeFile(
  root: string,
  rel: string,
  text: string,
  o: {
    expect?: string
    create?: true
    credentials: boolean
    /** Test seam: runs inside the last check, before the revision is read again. */
    beforeRenameForTest?: () => Promise<void>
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
  let realParent: string
  try {
    realParent = await fs.realpath(path.join(realRoot, ...segments.slice(0, -1)))
  } catch {
    return folderMissing
  }
  if (!isPathWithin(realRoot, realParent)) return outside(rel)
  if (!(await fs.stat(realParent)).isDirectory()) return folderMissing
  const target = path.join(realParent, segments[segments.length - 1])
  const again = realPathRefusal(rel, relOfReal(realRoot, target), o.credentials)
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

export async function searchFiles(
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
    if (isCredentialFile(rel)) continue
    const abs = path.join(realRoot, ...rel.split('/'))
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
