// @ts-check
// An import's record (schema export and import design, call 4). Astera gives a plugin no data folder of its own, so,
// as Docker Explorer and Playwright Testing do, the plugin keeps a small record of each import under the OS temp
// folder: `<profile id>.json` holds the import (its file, target and statements) and `<profile id>.state.json` how far
// it got, rewritten as each statement ends and when it ends. An import this process runs is marked live; a record still
// saying running that no live import owns was left by a plugin that stopped, and reads as stopped. Only names that are
// profile ids are used, and a link is never read or followed. A state file overwritten in place (no rename: Windows
// refuses a rename over a file being read) may be cut short by a crash: it reads as stopped with nothing known.
import path from 'node:path'
import { isProfileId } from './profile.mjs'

export const RECORD_DAYS = 7
const DAY_MS = 86_400_000

/**
 * @typedef {{ jobId: string, fileName: string, kind: string, target: object, total: number, entries: Array<{ text: string, delimiter: string, kind: string, line: number }> }} ImportRecord
 * @typedef {{ state: 'running', done: number, running: number | null } | { state: 'done' | 'failed' | 'cancelled' | 'time', done: number, failed?: { number: number, line: number, text: string, message: string } } | { state: 'stopped', done: number | null, running: number | null }} ImportState
 */

/**
 * @param {{ base: string, fs: typeof import('node:fs').promises, now(): number }} o
 */
export function createImportStore(o) {
  const { base, fs } = o
  /** @type {Set<string>} */
  const live = new Set()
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
  /** @param {string} id @param {ImportState} s */
  const writeState = (id, s) => fs.writeFile(statePath(id), JSON.stringify(s))

  return {
    /** @param {string} id @param {ImportRecord} rec */
    async start(id, rec) {
      check(id)
      await fs.mkdir(base, { recursive: true })
      await fs.writeFile(recPath(id), JSON.stringify({ ...rec, at: o.now() }))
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
      if (!isProfileId(id)) return null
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
      if (!isProfileId(id)) return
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

    /** @param {string} id @param {boolean} on */
    markLive(id, on) {
      if (on) live.add(id)
      else live.delete(id)
    }
  }
}
