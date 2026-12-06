// @ts-check
// An import's record (schema export and import design, call 4). Astera gives a plugin no data folder of its own, so,
// as Docker Explorer and Playwright Testing do, the plugin keeps a small record of each import under the OS temp
// folder: `<profile id>.json` holds the import (its file, target and statements) and `<profile id>.state.json` how far
// it got, rewritten as each statement ends and when it ends. An import this process runs is marked live (by its job, so
// the late end of one import never unmarks the next); a record still saying running that no live import owns was left by
// a plugin that stopped, and reads as stopped. The folder's name is fixed in a folder other accounts may write to: both
// its levels are made for this account alone (0700), and a level that is a link, or on POSIX another account's, is
// refused, for writing and for reading. Only names that are profile ids are used, and a link is never read, followed or
// written through. The import's file is written whole (a part file renamed over it); the state file is overwritten in
// place (Windows refuses a rename over a file being read), so a crash may cut it short: it reads as stopped with nothing
// known.
import { constants } from 'node:fs'
import path from 'node:path'
import { isProfileId } from './profile.mjs'

export const RECORD_DAYS = 7
const DAY_MS = 86_400_000
/** Writing a file: made if missing, emptied if not, and on POSIX never through a link (Windows has no such flag; the
 *  lstat before it answers there). */
const WRITE = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0)
const RENAME_TRIES = 5

/**
 * @typedef {{ jobId: string, fileName: string, kind: string, target: object, total: number, entries: Array<{ text: string, delimiter: string, kind: string, line: number }> }} ImportRecord
 * @typedef {{ state: 'running', done: number, running: number | null } | { state: 'done' | 'failed' | 'cancelled' | 'time', done: number, failed?: { number: number, line: number, text: string, message: string } } | { state: 'stopped', done: number | null, running: number | null }} ImportState
 */

/**
 * @param {{ base: string, fs: typeof import('node:fs').promises, now(): number }} o
 */
export function createImportStore(o) {
  const { base, fs } = o
  /** The job of the import live on each profile. @type {Map<string, string>} */
  const live = new Map()
  const levels = [path.dirname(base), base]
  /** @param {string} id */
  const check = (id) => {
    if (!isProfileId(id)) throw new Error('an import record is named by a profile id')
  }
  /** @param {string} id */
  const recPath = (id) => path.join(base, `${id}.json`)
  /** @param {string} id */
  const statePath = (id) => path.join(base, `${id}.state.json`)
  /** A regular file's text, or null (missing, a link, anything else). @param {string} file */
  const readFile = async (file) => {
    try {
      const st = await fs.lstat(file)
      if (!st.isFile()) return null
      return await fs.readFile(file, 'utf8')
    } catch {
      return null
    }
  }
  /** Whether `dir` is a folder of this account's: no link, and on POSIX owned by this user. @param {string} dir */
  const own = async (dir) => {
    try {
      const st = await fs.lstat(dir)
      const uid = process.getuid?.()
      return st.isDirectory() && (uid === undefined || st.uid === uid)
    } catch {
      return false
    }
  }
  const ownFolder = async () => {
    for (const dir of levels) if (!(await own(dir))) return false
    return true
  }
  const makeFolder = async () => {
    for (const dir of levels) {
      await fs.mkdir(dir, { mode: 0o700 }).catch((/** @type {any} */ e) => {
        if (e?.code !== 'EEXIST') throw e
      })
      if (!(await own(dir))) throw new Error(`an import record needs a folder of its own: ${dir} is a link or another account's`)
    }
  }
  /** Writes `text` to `file`, never through a link: one there, or anything else that is no file, is refused. @param {string} file @param {string} text */
  const writeOwn = async (file, text) => {
    try {
      if (!(await fs.lstat(file)).isFile()) throw Object.assign(new Error(`an import record is never written through a link: ${file}`), { code: 'ELINK' })
    } catch (/** @type {any} */ e) {
      if (e?.code !== 'ENOENT') throw e
    }
    const h = await fs.open(file, WRITE, 0o600)
    try {
      await h.writeFile(text)
    } finally {
      await h.close()
    }
  }
  /** Writes `file` whole: a part file beside it, renamed over it (tried again while Windows holds it open). @param {string} file @param {string} text */
  const replaceOwn = async (file, text) => {
    const part = `${file}.part`
    await writeOwn(part, text)
    for (let i = 1; ; i++)
      try {
        await fs.rename(part, file)
        return
      } catch (/** @type {any} */ e) {
        if (i >= RENAME_TRIES || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) {
          await fs.unlink(part).catch(() => {})
          throw e
        }
        await new Promise((resolve) => setTimeout(resolve, 50 * i))
      }
  }
  /** @param {string} id @param {ImportState} s */
  const writeState = (id, s) => writeOwn(statePath(id), JSON.stringify(s))

  return {
    /** @param {string} id @param {ImportRecord} rec */
    async start(id, rec) {
      check(id)
      await makeFolder()
      await replaceOwn(recPath(id), JSON.stringify({ ...rec, at: o.now() }))
      await writeState(id, { state: 'running', done: 0, running: null })
    },

    /** @param {string} id @param {{ done: number, running: number | null }} s */
    async progress(id, s) {
      check(id)
      await writeState(id, { state: 'running', done: s.done, running: s.running })
    },

    /** @param {string} id @param {Exclude<ImportState, { state: 'running' } | { state: 'stopped' }>} s */
    async end(id, s) {
      check(id)
      await writeState(id, s)
    },

    /**
     * @param {string} id
     * @returns {Promise<{ rec: ImportRecord & { at: number }, state: ImportState } | null>}
     */
    async read(id) {
      if (!isProfileId(id) || !(await ownFolder())) return null
      const recText = await readFile(recPath(id))
      if (recText === null) return null
      /** @type {ImportRecord & { at: number }} */
      let rec
      try {
        rec = JSON.parse(recText)
      } catch {
        return null
      }
      /** @type {ImportState} */
      let state = { state: 'stopped', done: null, running: null }
      const stateText = await readFile(statePath(id))
      if (stateText !== null)
        try {
          const s = JSON.parse(stateText)
          if (s !== null && typeof s === 'object' && typeof s.state === 'string') state = s
        } catch {
          // cut short: stopped, with nothing known
        }
      if (state.state === 'running' && !live.has(id)) state = { state: 'stopped', done: state.done, running: state.running }
      return { rec, state }
    },

    /** @param {string} id */
    async remove(id) {
      if (!isProfileId(id) || !(await ownFolder())) return
      for (const file of [recPath(id), statePath(id)])
        try {
          const st = await fs.lstat(file)
          // A link is removed as a link (unlink never follows it); anything else that is no file is left alone
          if (st.isFile() || st.isSymbolicLink()) await fs.unlink(file)
        } catch {
          // already gone
        }
    },

    /** Removes records older than RECORD_DAYS, and records that cannot be read. */
    async sweep() {
      /** @type {string[]} */
      let names
      if (!(await ownFolder())) return
      try {
        names = await fs.readdir(base)
      } catch {
        return
      }
      for (const name of names) {
        const m = /^([a-z0-9]+)\.json$/.exec(name)
        if (m === null || !isProfileId(m[1]) || live.has(m[1])) continue
        const text = await readFile(path.join(base, name))
        let at = -Infinity
        try {
          at = Number(JSON.parse(text ?? '').at)
        } catch {
          // unreadable: removed
        }
        if (!(o.now() - at <= RECORD_DAYS * DAY_MS)) await this.remove(m[1])
      }
    },

    /** The import of job `jobId` runs on profile `id`. @param {string} id @param {string} jobId */
    markLive(id, jobId) {
      live.set(id, jobId)
    },

    /** The import of job `jobId` ended; a later import on the profile stays live. @param {string} id @param {string} jobId */
    markIdle(id, jobId) {
      if (live.get(id) === jobId) live.delete(id)
    }
  }
}
