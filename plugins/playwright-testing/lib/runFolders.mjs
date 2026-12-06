// @ts-check
// Run folders (PE-06): every run writes its report, its artifacts and its record into a folder of the plugin's own,
// `<base>/<runId>/`, never into the project. A folder is the plugin's only when its marker file names it, so a prune
// never removes what it did not make, and it never follows a link. An attachment named by a report is read only when
// its real path is a regular file inside its run folder: a screenshot only as a PNG or JPEG of at most 5 MiB, a trace
// only as a .zip.
import path from 'node:path'

export const MARKER = '.astera-playwright-run'
export const SHOT_MAX = 5 * 1024 * 1024
/** A run id is a UUID as `crypto.randomUUID` writes it. */
export const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** A record's rename is tried this many times, this far apart: 2 seconds in all. */
const RENAME_TRIES = 40
const RENAME_WAIT_MS = 50
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG = [0xff, 0xd8, 0xff]

/**
 * @typedef {typeof import('node:fs').promises} Fs
 * @typedef {{ ok: true, path: string, size: number, type?: 'image/png' | 'image/jpeg' } | { ok: false, problem: 'outside' | 'not-found' | 'too-large' | 'not-image' | 'not-trace' }} AttachmentAnswer
 */

/**
 * Whether `child` is `parent` or inside it.
 * @param {string} parent
 * @param {string} child
 * @param {string} platform
 */
function within(parent, child, platform) {
  const fold = (/** @type {string} */ s) => (platform === 'win32' ? s.toLowerCase() : s)
  const rel = path.relative(fold(parent), fold(child))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * @param {{ base: string, fs: Fs, platform?: string }} o
 */
export function createRunFolders(o) {
  const { base, fs } = o
  const platform = o.platform ?? process.platform
  /** @param {string} runId */
  const dirOf = (runId) => path.join(base, runId)
  /** @param {string} runId */
  const check = (runId) => {
    if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw new Error('not a run id')
  }

  /**
   * Why `base` is not one the plugin may use, or null: it must be a real folder (not a link), and on macOS and Linux
   * this user's. A missing base is fine (nothing is in it yet).
   * @returns {Promise<string | null>}
   */
  async function ownBase() {
    /** @type {import('node:fs').Stats} */
    let st
    try {
      st = await fs.lstat(base)
    } catch {
      return null
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return 'the run folders’ base is not a folder of its own'
    if (platform !== 'win32' && typeof process.getuid === 'function' && st.uid !== process.getuid()) return 'the run folders’ base is not a folder of its own: another user owns it'
    return null
  }

  /**
   * The run folders under `base`: real folders (not links) whose marker names them, with their records (null when
   * `run.json` does not parse).
   * @returns {Promise<Array<{ runId: string, record: Record<string, any> | null }>>}
   */
  async function folders() {
    /** @type {import('node:fs').Dirent[]} */
    let entries
    try {
      if ((await ownBase()) !== null) return []
      entries = await fs.readdir(base, { withFileTypes: true })
    } catch {
      return []
    }
    /** @type {Array<{ runId: string, record: Record<string, any> | null }>} */
    const out = []
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink() || !RUN_ID.test(e.name)) continue
      const dir = dirOf(e.name)
      try {
        if ((await fs.lstat(dir)).isSymbolicLink()) continue
        if ((await fs.readFile(path.join(dir, MARKER), 'utf8')) !== e.name) continue
      } catch {
        continue
      }
      /** @type {Record<string, any> | null} */
      let record = null
      try {
        const r = JSON.parse(await fs.readFile(path.join(dir, 'run.json'), 'utf8'))
        if (typeof r === 'object' && r !== null && !Array.isArray(r)) record = r
      } catch {
        // no record
      }
      out.push({ runId: e.name, record })
    }
    const at = (/** @type {Record<string, any> | null} */ r) => (typeof r?.startedAt === 'number' ? r.startedAt : 0)
    return out.sort((a, b) => at(b.record) - at(a.record))
  }

  return {
    /**
     * @param {string} runId
     * @returns {Promise<string>} the run's folder
     */
    async make(runId) {
      check(runId)
      const dir = dirOf(runId)
      // The base has a fixed name in a temporary folder other accounts can write to: it must be a folder of this user's
      // own, not a link, and on macOS and Linux nobody else may read the screenshots and traces in it (the final review)
      await fs.mkdir(base, { recursive: true, mode: 0o700 })
      const why = await ownBase()
      if (why !== null) throw new Error(why)
      await fs.mkdir(path.join(dir, 'output'), { recursive: true, mode: 0o700 })
      await fs.writeFile(path.join(dir, MARKER), runId)
      return dir
    },

    /**
     * @param {string} runId
     * @param {object} record
     */
    async write(runId, record) {
      check(runId)
      const file = path.join(dirOf(runId), 'run.json')
      await fs.writeFile(`${file}.tmp`, JSON.stringify(record))
      // Windows refuses to rename over a file another handle has open (a status read, a virus scanner) for a moment
      for (let tries = 1; ; tries++) {
        try {
          await fs.rename(`${file}.tmp`, file)
          return
        } catch (e) {
          const code = /** @type {NodeJS.ErrnoException} */ (e).code
          if (tries >= RENAME_TRIES || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw e
          await new Promise((resolve) => setTimeout(resolve, RENAME_WAIT_MS))
        }
      }
    },

    /** @returns {Promise<Record<string, any>[]>} every run's record, the newest first */
    async list() {
      return (await folders()).flatMap((f) => (f.record === null ? [] : [f.record]))
    },

    /**
     * Removes all but the newest `keep` runs, never `active`.
     * @param {number} keep
     * @param {string | null} active
     */
    async prune(keep, active) {
      const all = await folders()
      let kept = 0
      for (const f of all) {
        if (f.runId === active) continue
        if (kept < keep) {
          kept++
          continue
        }
        await fs.rm(dirOf(f.runId), { recursive: true, force: true }).catch(() => {})
      }
    },

    /** @param {string} runId */
    outputDir: (runId) => path.join(dirOf(runId), 'output'),
    /** @param {string} runId */
    reportFile: (runId) => path.join(dirOf(runId), 'report.json'),
    /** @param {string} runId */
    lastRunFile: (runId) => path.join(dirOf(runId), 'output', '.last-run.json'),

    /**
     * An attachment a run's report names, read only from inside that run's folder.
     * @param {string} runId
     * @param {string} raw the path as the report gives it
     * @param {'image' | 'trace'} want
     * @returns {Promise<AttachmentAnswer>}
     */
    async attachment(runId, raw, want) {
      if (typeof runId !== 'string' || !RUN_ID.test(runId) || typeof raw !== 'string' || raw === '') return { ok: false, problem: 'outside' }
      const dir = dirOf(runId)
      const named = path.resolve(dir, raw)
      if (!within(dir, named, platform)) return { ok: false, problem: 'outside' }
      let real
      let realDir
      /** @type {import('node:fs').Stats} */
      let st
      try {
        realDir = await fs.realpath(dir)
        real = await fs.realpath(named)
        st = await fs.stat(real)
      } catch {
        return { ok: false, problem: 'not-found' }
      }
      if (!within(realDir, real, platform)) return { ok: false, problem: 'outside' }
      if (!st.isFile()) return { ok: false, problem: 'not-found' }
      if (want === 'trace') return real.toLowerCase().endsWith('.zip') ? { ok: true, path: real, size: st.size } : { ok: false, problem: 'not-trace' }
      if (st.size > SHOT_MAX) return { ok: false, problem: 'too-large' }
      const head = Buffer.alloc(8)
      const h = await fs.open(real, 'r')
      try {
        await h.read(head, 0, 8, 0)
      } finally {
        await h.close()
      }
      if (PNG.every((b, i) => head[i] === b)) return { ok: true, path: real, size: st.size, type: 'image/png' }
      if (JPEG.every((b, i) => head[i] === b)) return { ok: true, path: real, size: st.size, type: 'image/jpeg' }
      return { ok: false, problem: 'not-image' }
    }
  }
}

/** @typedef {ReturnType<typeof createRunFolders>} RunFolders */
