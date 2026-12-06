// @ts-check
// Importing a .sql file (schema export and import design, "Import", calls 2 to 4). The panel sends the file in pieces;
// a plan says what will run and what the file drops (read from the target), and is approved once for the whole file;
// the import then runs as a job on a connection of its own, discarded after, so its SET and USE reach nothing else:
// MySQL into the database chosen (`USE` first), stopping at a failure since MySQL commits each statement; PostgreSQL in
// one transaction with search_path set to the schema chosen, rolled back on a failure. Its job is not leased (a view
// that goes away does not stop it); it has its own limits, IMPORT_STATEMENT_MS a statement and IMPORT_MAX_MS in all.
// Progress is posted as it goes. The last import of each profile is kept in memory and in a record under the temp
// folder (lib/importStore.mjs), written as it goes without holding the import up; a view that opens asks for it, and a
// plugin that stopped mid import reads its record as stopped when it starts again (a PostgreSQL import it stopped was
// rolled back, and its record says so). What a failed or stopped MySQL import did not run comes back as a file `mysql`
// runs. A MySQL file is read as its server reads it (which executable comments run), so the plan connects first. At
// most UPLOADS_MAX uploads and PLANS_MAX plans are kept, the oldest let go; a new plan of a file replaces its last.
import { buildPlan, dropTargets, prepareImport, sqlFile } from './importPlan.mjs'
import { textPiece } from './results.mjs'
import { quoteName } from './sqlClassify.mjs'

export const IMPORT_MAX_CHARS = 5 * 1024 * 1024
export const IMPORT_PLAN_MS = 300_000
export const IMPORT_STATEMENT_MS = 300_000
export const IMPORT_MAX_MS = 1_800_000
const PROGRESS_MS = 500
const FAILED_MAX = 2000
const GRACE_MS = 1000
const SETUP_MS = 30_000
const READ_MS = 10_000
const READ_ROWS = 100_001
const NAME_MAX = 128
const FILE_NAME_MAX = 255
const UPLOADS_MAX = 3
const PLANS_MAX = 5

/** MySQL's version as its executable comments name it (80413 for 8.4.13), or undefined. @param {unknown} server */
const mysqlVersionOf = (server) => {
  const m = /^MySQL (\d+)\.(\d+)\.(\d+)/.exec(String(server))
  return m === null ? undefined : Number(m[1]) * 10_000 + Number(m[2]) * 100 + Number(m[3])
}

/**
 * @typedef {import('./profile.mjs').Profile} Profile
 * @typedef {import('./importPlan.mjs').Entry} Entry
 * @typedef {import('./importPlan.mjs').Plan} Plan
 * @typedef {{ ok: false, problem: string, detail: string }} Refusal
 * @typedef {{ number: number, line: number, text: string, message: string }} Failed
 * @typedef {'running' | 'done' | 'failed' | 'cancelled' | 'time' | 'stopped'} State
 * @typedef {{ jobId: string, profileId: string, fileName: string, kind: 'mysql' | 'postgres', target: { database?: string, schema?: string }, total: number, entries: Array<{ text: string, delimiter: string, kind: string, line: number }>, state: State, done: number | null, running: number | null, failed: Failed | null, cancelled: boolean, timeUp: boolean, conn: any }} Live
 */

/**
 * @param {{ connections: ReturnType<typeof import('./connections.mjs').createConnections>, jobs: ReturnType<typeof import('./jobs.mjs').createJobs>,
 *   store: ReturnType<typeof import('./importStore.mjs').createImportStore>, post(m: object): Promise<void>, now(): number, newId(): string,
 *   setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout, withinCall<T>(work: Promise<T>): Promise<T>, log?: { warn(message: string): void } }} deps
 */
export function createImports(deps) {
  /** @type {Map<string, { text: string, at: number }>} */
  const uploads = new Map()
  /** @type {Map<string, { plan: Plan, profile: Profile, uploadId: string, entries: Entry[], expiresAt: number, text: string | null }>} */
  const plans = new Map()
  /** @type {Map<string, Live>} */
  const records = new Map()
  /** The file of statements not run, kept per profile for the import it is of. @type {Map<string, { jobId: string, text: string }>} */
  const rests = new Map()
  let stopping = false
  let writes = Promise.resolve()

  /** @param {string} problem @param {string} detail @returns {Refusal} */
  const refuse = (problem, detail) => ({ ok: false, problem, detail })
  /** An answer that is no refusal, its `ok` kept as `true`. @template {object} T @param {T} o */
  const granted = (o) => ({ ok: /** @type {const} */ (true), ...o })
  /** @param {unknown} e */
  const words = (e) => (e instanceof Error ? e.message : String(e))
  /** @param {string} s */
  const cut = (s) => (s.length > FAILED_MAX ? s.slice(0, FAILED_MAX) : s)
  /** @param {number} ms */
  const utc = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`
  /** The record's writes, one after another, never holding the import up; a failure is logged. Answers when this one is
   *  done. @param {() => Promise<void>} fn */
  const record = (fn) => {
    writes = writes.then(fn).catch((e) => deps.log?.warn(`import record: ${words(e)}`))
    return writes
  }
  const sweep = () => {
    const t = deps.now()
    for (const [id, u] of uploads) if (t - u.at > IMPORT_PLAN_MS) uploads.delete(id)
    for (const [id, p] of plans) if (p.expiresAt < t) plans.delete(id)
  }
  void deps.store.sweep().catch(() => {})

  /** @param {Live} live */
  const stopLive = async (live) => {
    if (live.state !== 'running') return
    live.cancelled = true
    // PostgreSQL's statement is cancelled and the transaction rolled back; MySQL finishes the statement it runs
    if (live.kind === 'postgres' && live.conn !== null) await live.conn.cancel().catch(() => {})
  }

  /** @param {Live} live */
  const shown = (live) => ({ jobId: live.jobId, fileName: live.fileName, kind: live.kind, target: live.target, total: live.total, state: live.state, done: live.done, running: live.running, ...(live.failed !== null ? { failed: live.failed } : {}) })

  /** @param {string} profileId @returns {Promise<Live | null>} */
  const fromStore = async (profileId) => {
    const r = await deps.store.read(profileId)
    if (r === null) return null
    const s = /** @type {any} */ (r.state)
    return {
      jobId: r.rec.jobId,
      profileId,
      fileName: r.rec.fileName,
      kind: /** @type {'mysql' | 'postgres'} */ (r.rec.kind),
      target: /** @type {any} */ (r.rec.target),
      total: r.rec.total,
      entries: r.rec.entries,
      state: s.state,
      done: typeof s.done === 'number' ? s.done : null,
      running: typeof s.running === 'number' ? s.running : null,
      failed: s.failed ?? null,
      cancelled: false,
      timeUp: false,
      conn: null
    }
  }

  /**
   * @param {Live} live
   * @param {Profile} profile
   */
  async function run(live, profile) {
    const id = live.profileId
    let lastPost = -Infinity
    /** @type {ReturnType<typeof setTimeout> | null} */
    let trailing = null
    /** Posts progress at most every PROGRESS_MS; one held back goes out when the spacing allows, never dropped. @param {boolean} force */
    const progress = (force) => {
      const t = deps.now()
      if (!force && t - lastPost < PROGRESS_MS) {
        trailing ??= deps.setTimeout(() => {
          trailing = null
          if (live.state === 'running') progress(true)
        }, PROGRESS_MS - (t - lastPost))
        return
      }
      if (trailing !== null) deps.clearTimeout(trailing)
      trailing = null
      lastPost = t
      void deps.post({ v: 1, type: 'import.progress', jobId: live.jobId, done: live.done, total: live.total }).catch(() => {})
    }
    const limit = deps.setTimeout(() => {
      live.timeUp = true
      void stopLive(live)
    }, IMPORT_MAX_MS)
    /** @type {{ conn: any, release(): void, discard(): void } | null} */
    let held = null
    let index = 0
    let inStatement = false
    /** @type {Exclude<State, 'running' | 'stopped'>} */
    let state = 'done'
    /** @type {Failed | null} */
    let failed = null
    try {
      held = await deps.connections.acquire(profile)
      live.conn = held.conn
      const conn = held.conn
      if (!live.cancelled) {
        if (live.kind === 'mysql') await conn.run(`USE ${quoteName('mysql', live.target.database ?? '')}`, { readOnly: false, timeoutMs: SETUP_MS, maxRows: 2 })
        else {
          await conn.begin()
          await conn.run(`SET search_path TO ${quoteName('postgres', live.target.schema ?? '')}`, { readOnly: false, timeoutMs: SETUP_MS, maxRows: 2 })
        }
      }
      for (; index < live.entries.length && !live.cancelled; index++) {
        const e = live.entries[index]
        live.running = index + 1
        const at = { done: /** @type {number} */ (live.done), running: index + 1 }
        record(() => deps.store.progress(id, at))
        progress(false)
        const guard = deps.setTimeout(() => void conn.cancel().catch(() => {}), IMPORT_STATEMENT_MS + GRACE_MS)
        // Still set when the statement fails, so the failure names it
        inStatement = true
        try {
          await conn.run(e.text, { readOnly: false, timeoutMs: IMPORT_STATEMENT_MS, maxRows: 2 })
        } finally {
          deps.clearTimeout(guard)
        }
        inStatement = false
        live.done = index + 1
        live.running = null
      }
      if (live.cancelled) {
        state = live.timeUp ? 'time' : 'cancelled'
        if (live.kind === 'postgres') await conn.rollback().catch(() => {})
      } else if (live.kind === 'postgres') await conn.commit()
    } catch (err) {
      const message = cut(words(err))
      if (live.cancelled && live.kind === 'postgres') state = live.timeUp ? 'time' : 'cancelled'
      else {
        state = 'failed'
        const e = inStatement ? live.entries[index] : undefined
        failed = e !== undefined ? { number: index + 1, line: e.line, text: cut(e.text), message } : { number: 0, line: 0, text: '', message }
      }
      if (live.kind === 'postgres') await held?.conn.rollback().catch(() => {})
    } finally {
      deps.clearTimeout(limit)
      if (trailing !== null) deps.clearTimeout(trailing)
      trailing = null
      held?.discard()
      live.conn = null
    }
    live.running = null
    live.state = state
    live.failed = failed
    if (!stopping) progress(true)
    const done = /** @type {number} */ (live.done)
    // The plugin stopping leaves a MySQL import's record running (read as stopped where it got to); a PostgreSQL import
    // it stopped was rolled back, and one that ended first ended: their records say so
    if (!stopping || state === 'done' || live.kind === 'postgres')
      record(async () => {
        await deps.store.end(id, failed !== null ? { state, done, failed } : { state, done })
        deps.store.markIdle(id, live.jobId)
      })
    if (stopping) return
    deps.jobs.finish(live.jobId, { state, total: live.total, done, ...(failed !== null ? { failed } : {}) })
  }

  return {
    /**
     * A piece of the file: the first starts an upload, each next one carries on at the characters received so far.
     * @param {{ uploadId?: unknown, offset?: unknown, text?: unknown }} m
     */
    upload(m) {
      sweep()
      if (typeof m.text !== 'string') return refuse('bad-input', 'a piece of a file is text')
      if (m.uploadId === undefined) {
        if (m.offset !== 0) return refuse('bad-input', 'the first piece of a file starts at 0')
        if (m.text.length > IMPORT_MAX_CHARS) return refuse('bad-input', 'a file is at most 5 MiB')
        const uploadId = deps.newId()
        uploads.set(uploadId, { text: m.text, at: deps.now() })
        for (const old of uploads.keys()) if (uploads.size > UPLOADS_MAX) uploads.delete(old)
        return granted({ uploadId })
      }
      const u = typeof m.uploadId === 'string' ? uploads.get(m.uploadId) : undefined
      if (u === undefined) return refuse('no-upload', 'that file is no longer kept: pick it again')
      if (m.offset !== u.text.length) return refuse('bad-input', 'a piece of the file came out of order: pick it again')
      if (u.text.length + m.text.length > IMPORT_MAX_CHARS) {
        uploads.delete(/** @type {string} */ (m.uploadId))
        return refuse('bad-input', 'a file is at most 5 MiB')
      }
      u.text += m.text
      u.at = deps.now()
      return granted({ uploadId: m.uploadId })
    },

    /**
     * The plan for an uploaded file into a target, the tables it drops read from that target.
     * @param {{ profile: Profile, uploadId: unknown, fileName: unknown, target: unknown }} o
     */
    async plan(o) {
      sweep()
      const { profile } = o
      if (profile.production) return refuse('production', 'this connection is marked production: import is off for it')
      const u = typeof o.uploadId === 'string' ? uploads.get(o.uploadId) : undefined
      if (u === undefined) return refuse('no-upload', 'that file is no longer kept: pick it again')
      if (typeof o.fileName !== 'string' || o.fileName === '' || o.fileName.length > FILE_NAME_MAX) return refuse('bad-input', `a file name is 1 to ${FILE_NAME_MAX} characters`)
      const kind = /** @type {'mysql' | 'postgres'} */ (profile.kind)
      const key = kind === 'mysql' ? 'database' : 'schema'
      const named = o.target !== null && typeof o.target === 'object' ? /** @type {Record<string, unknown>} */ (o.target)[key] : undefined
      if (typeof named !== 'string' || named === '' || named.length > NAME_MAX)
        return refuse('bad-input', kind === 'mysql' ? 'pick the database to import into' : 'pick the schema names without a schema go to')
      const target = { [key]: named }
      const text = u.text
      /** @type {import('./importPlan.mjs').Prepared} */
      let prepared
      /** @type {Array<{ schema: string, name: string, rows: number | null }>} */
      let existing = []
      let foldCase = kind === 'mysql'
      try {
        const read = await deps.withinCall(
          (async () => {
            /** @type {{ conn: any, release(): void, discard(): void } | null} */
            let held = null
            try {
              // MySQL's version decides which executable comments its server runs: the file is read as that server reads it
              if (kind === 'mysql') held = await deps.connections.acquire(profile)
              const mysqlVersion = held !== null ? mysqlVersionOf(held.conn.server) : undefined
              const prepared = prepareImport(kind, text, mysqlVersion !== undefined ? { mysqlVersion } : {})
              const schemas = [...new Set(dropTargets(kind, prepared, target).map((x) => x.schema).filter((s) => s !== ''))]
              /** @type {unknown[][]} */
              let rows = []
              let fold = false
              if (schemas.length > 0) {
                held ??= await deps.connections.acquire(profile)
                const ro = { readOnly: true, timeoutMs: READ_MS, maxRows: READ_ROWS }
                if (kind === 'mysql') {
                  const lc = await held.conn.run('SELECT @@lower_case_table_names', ro)
                  fold = String(lc.rows[0]?.[0] ?? '0') !== '0'
                  rows = (await held.conn.run(`SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_TYPE = 'BASE TABLE' AND TABLE_SCHEMA IN (${schemas.map(() => '?').join(', ')})`, { ...ro, values: schemas })).rows
                } else
                  rows = (
                    await held.conn.run(
                      "SELECT n.nspname, c.relname, CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p', 'm') AND n.nspname = ANY($1)",
                      { ...ro, values: [schemas] }
                    )
                  ).rows
              }
              const done = held
              held = null
              done?.release()
              return { prepared, rows, fold }
            } catch (e) {
              held?.discard()
              throw e
            }
          })()
        )
        prepared = read.prepared
        foldCase = kind === 'mysql' && read.fold
        existing = read.rows.map((row) => {
          const n = row[2] === null || row[2] === undefined || row[2] === '' ? null : Number(row[2])
          return { schema: String(row[0]), name: String(row[1]), rows: n !== null && Number.isFinite(n) ? n : null }
        })
      } catch (e) {
        return refuse(/** @type {any} */ (e)?.timeout === true ? 'timeout' : 'failed', words(e))
      }
      const plan = buildPlan({ id: deps.newId(), kind, fileName: o.fileName, profileName: profile.name, target, prepared, existing, foldCase })
      const uploadId = /** @type {string} */ (o.uploadId)
      // The panel acts on the last plan of a file (planned again when the target changes); the oldest go past PLANS_MAX
      for (const [id, p] of plans) if (p.uploadId === uploadId) plans.delete(id)
      plans.set(plan.id, { plan, profile, uploadId, entries: prepared.entries.filter((e) => e.action === 'run'), expiresAt: deps.now() + IMPORT_PLAN_MS, text: null })
      for (const old of plans.keys()) if (plans.size > PLANS_MAX) plans.delete(old)
      return granted({ plan })
    },

    /** @param {unknown} planId @param {unknown} offset */
    statements(planId, offset) {
      const p = typeof planId === 'string' ? plans.get(planId) : undefined
      if (p === undefined) return refuse('no-plan', 'that approval is no longer open: pick the file again')
      p.text ??= sqlFile(p.plan.kind, p.entries, [`Statements to run from ${p.plan.fileName}`])
      return granted({ ...textPiece(p.text, offset) })
    },

    /**
     * Runs an approved plan, once.
     * @param {string} view
     * @param {unknown} planId
     */
    act(view, planId) {
      sweep()
      const p = typeof planId === 'string' ? plans.get(planId) : undefined
      if (p === undefined) return refuse('no-plan', 'that approval is no longer open: pick the file again')
      if (!p.plan.runnable) return refuse('bad-input', 'the file has statements an import does not run: fix the file and pick it again')
      const profileId = p.profile.id
      if (records.get(profileId)?.state === 'running') return refuse('import-busy', 'an import is already running on this connection')
      plans.delete(p.plan.id)
      /** @type {Live} */
      const live = {
        jobId: '',
        profileId,
        fileName: p.plan.fileName,
        kind: p.plan.kind,
        target: p.plan.target,
        total: p.plan.total,
        entries: p.entries.map((e) => ({ text: e.text, delimiter: e.delimiter, kind: e.kind, line: e.line })),
        state: 'running',
        done: 0,
        running: null,
        failed: null,
        cancelled: false,
        timeUp: false,
        conn: null
      }
      live.jobId = deps.jobs.start({ view, kind: 'import', stop: () => stopLive(live) })
      records.set(profileId, live)
      rests.delete(profileId)
      deps.store.markLive(profileId, live.jobId)
      const rec = { jobId: live.jobId, fileName: live.fileName, kind: live.kind, target: live.target, total: live.total, entries: live.entries }
      record(() => deps.store.start(profileId, rec))
      void run(live, p.profile)
      return granted({ jobId: live.jobId })
    },

    /** @param {string} jobId @returns {boolean} whether an import was told to stop */
    cancel(jobId) {
      for (const live of records.values())
        if (live.jobId === jobId && live.state === 'running') {
          void stopLive(live)
          return true
        }
      return false
    },

    /** @param {string} profileId */
    async status(profileId) {
      const live = records.get(profileId) ?? (await fromStore(profileId))
      return granted({ record: live === null ? null : shown(live) })
    },

    /** @param {string} profileId @param {unknown} offset */
    async rest(profileId, offset) {
      const live = records.get(profileId) ?? (await fromStore(profileId))
      if (live === null) return refuse('no-result', 'that import is no longer kept')
      if (live.state === 'running') return refuse('import-busy', 'the import is still running')
      if (live.kind !== 'mysql') return refuse('no-rest', 'PostgreSQL rolled the whole file back: import it again')
      const from = live.failed !== null && live.failed.number > 0 ? live.failed.number - 1 : live.done
      if (from === null) return refuse('no-rest', 'how far the import got is not known')
      if (live.state === 'done' || from >= live.entries.length) return refuse('no-rest', 'every statement ran')
      let kept = rests.get(profileId)
      if (kept === undefined || kept.jobId !== live.jobId) {
        const first = live.entries[from]
        kept = { jobId: live.jobId, text: sqlFile('mysql', live.entries.slice(from), [`Statements not run of ${live.fileName}, from statement ${from + 1} (line ${first.line}); ${utc(deps.now())}`]) }
        rests.set(profileId, kept)
      }
      return granted({ ...textPiece(kept.text, offset) })
    },

    /** @param {string} profileId */
    async dismiss(profileId) {
      const was = records.get(profileId)
      if (was?.state === 'running') return refuse('import-busy', 'the import is still running')
      // After the record's writes still on their way, so none of them makes it again; until the record is gone, a view
      // asking sees the import as it ended, not its record half written
      await record(() => deps.store.remove(profileId))
      // An import started meanwhile is no longer the one dismissed
      if (records.get(profileId) === was) {
        records.delete(profileId)
        rests.delete(profileId)
      }
      return granted({})
    },

    /** The plugin is stopping: every import stops as a cancel would, and its record stays as it is. */
    stopAll() {
      stopping = true
      for (const live of records.values()) void stopLive(live)
    }
  }
}
