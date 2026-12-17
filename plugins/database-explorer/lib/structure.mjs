// @ts-check
// Structures read and changed from the panel (structure editor design, "Reading" and "Applying"). A read answers the
// table as JSON with its revision. A plan is made of the table read again here and the changes the panel names, never of
// SQL the panel sends; it is approved once, within STRUCTURE_PLAN_MS, and the revision is checked once more on the
// connection that runs it, which is closed after, with the table locked: a change by someone else may finish while this
// one waits for it. Running is a job with no lease (a view that goes away does not leave
// a table half changed), one at a time for a table, STRUCTURE_MAX_MS at most. A stop and the time limit cancel the
// statement on the server, and the end posted is how the work really ended: PostgreSQL's statements are one
// transaction, MySQL commits each, so its end says how many were applied and what is left to be made, and `unsure` when
// the connection went while one ran. What is longer than an answer is read in pieces.
import { textPiece } from './results.mjs'
import { quoteName } from './sqlClassify.mjs'
import { Refused, applyChanges, isSystem } from './structureChanges.mjs'
import { bareTimestamps, choicesMysql, plainTimestamps, planDatabase, planMysql, prepareMysql, readMysql } from './structureMysql.mjs'
import { choicesPostgres, planPostgres, readPostgres, settingsPostgres, typesOf } from './structurePostgres.mjs'

export const STRUCTURE_PLAN_MS = 120_000
export const STRUCTURE_MAX_MS = 1_800_000
/** Each read's time inside a panel call; past the plugin's own limit for a statement, so its cancel comes first. */
const READ_MS = 10_000
const STATEMENT_MS = STRUCTURE_MAX_MS + 60_000
const NAME_MAX = 128
const TEXT_MAX = 2000
const PIECES_MAX = 20
const PLANS_MAX = 5
const ENDS_MAX = 20
/** What is left to be made goes with the end of a job, inside a message's 64 KiB. */
const LEFT_MAX = 32 * 1024

/**
 * @typedef {import('./profile.mjs').Profile} Profile
 * @typedef {import('./structureChanges.mjs').Table} Table
 * @typedef {import('./structureChanges.mjs').Warning} Warning
 * @typedef {'change' | 'create' | 'drop' | 'database'} What
 * @typedef {{ id: string, what: What, database: string, table: string | null, name: string | null, rows: number | null, statements: string[], warnings: Warning[] }} Plan
 *   `table` is the one there now, `name` the one there after
 * @typedef {import('./structureChanges.mjs').After} After
 * @typedef {{ plan: Omit<Plan, 'id'>, after: After[] | null, revision: string | null, dirty: boolean }} Made `after` says what each statement leaves to be made
 *   where it is kept by itself (MySQL's changes)
 * @typedef {{ plan: Plan, after: After[] | null, profile: Profile, revision: string | null, expiresAt: number }} Kept
 * @typedef {{ jobId: string, kept: Kept, done: number, cancelled: boolean, timeUp: boolean, conn: any }} Live
 */

/** @param {string} detail @returns {never} */
const bad = (detail) => {
  throw new Refused('bad-input', detail)
}
/** @param {unknown} x @param {string} what @returns {string} */
const nameOf = (x, what) => (typeof x === 'string' && x !== '' && x.length <= NAME_MAX ? x : bad(`${what} is needed`))

/**
 * @param {{ connections: ReturnType<typeof import('./connections.mjs').createConnections>, jobs: ReturnType<typeof import('./jobs.mjs').createJobs>,
 *   post(m: object): Promise<void>, now(): number, newId(): string, setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout,
 *   withinCall<T>(work: Promise<T>): Promise<T> }} deps
 */
export function createStructures(deps) {
  /** @type {Map<string, string>} */
  const pieces = new Map()
  /** @type {Map<string, Kept>} */
  const plans = new Map()
  /** @type {Map<string, Live>} */
  const live = new Map()
  /** How the last ones ended, for a view that opens after. @type {Array<{ profileId: string, database: string, names: Array<string | null>, end: { jobId: string, [k: string]: unknown } }>} */
  let ends = []
  let stopping = false

  /** @param {string} problem @param {string} detail */
  const refuse = (problem, detail) => ({ ok: /** @type {const} */ (false), problem, detail })
  /** @template {object} T @param {T} o */
  const granted = (o) => ({ ok: /** @type {const} */ (true), ...o })
  /** @param {any} e */
  const refusal = (e) => refuse(e instanceof Refused ? e.problem : e?.timeout === true ? 'timeout' : 'failed', e instanceof Error ? e.message : String(e))
  /** @param {string} s */
  const short = (s) => (s.length > TEXT_MAX ? s.slice(0, TEXT_MAX) : s)
  /** A value as JSON, its first piece answered and the rest kept for `structure.piece`. @param {unknown} value */
  const answer = (value) => {
    const text = JSON.stringify(value)
    const piece = deps.newId()
    const first = textPiece(text, 0)
    if (first.text.length < text.length) {
      pieces.set(piece, text)
      for (const old of pieces.keys()) if (pieces.size > PIECES_MAX) pieces.delete(old)
    }
    return granted({ piece, ...first })
  }
  const until = () => {
    const end = deps.now() + READ_MS
    return () => Math.max(1000, end - deps.now())
  }
  /** @param {any} conn @param {string} database @param {string} table @param {boolean} [locked] whether this connection holds the table's lock */
  const readTable = (conn, database, table, locked = false) => {
    const o = { database, table, timeoutMs: until(), locked }
    return conn.kind === 'mysql' ? readMysql(conn, o) : readPostgres(conn, o)
  }
  /**
   * `work` on a connection of the profile, inside a panel call; what it answers, or the refusal.
   * @param {Profile} profile
   * @param {(conn: any) => Promise<{ value: unknown, dirty?: boolean }>} work
   */
  const asking = async (profile, work) => {
    try {
      return answer(
        await deps.withinCall(
          (async () => {
            const held = await deps.connections.acquire(profile)
            try {
              const r = await work(held.conn)
              if (r.dirty === true) held.discard()
              else held.release()
              return r.value
            } catch (e) {
              held.discard()
              throw e
            }
          })()
        )
      )
    } catch (e) {
      return refusal(e)
    }
  }
  /** The rows it holds as the server estimates them; null when not known. An estimate of 0 may be an old one: one row is
   *  looked for. @param {any} conn @param {Table} t */
  const rowsOf = async (conn, t) => {
    if (t.rows !== null && t.rows > 0) return t.rows
    const r = await conn.run(`SELECT 1 FROM ${quoteName(t.kind, t.database)}.${quoteName(t.kind, t.name)} LIMIT 1`, { readOnly: true, timeoutMs: READ_MS, maxRows: 1 })
    return r.rows.length === 0 ? 0 : null
  }
  /** @param {any} conn @param {string} database @returns {Table} a new table's, with nothing in it */
  const empty = (conn, database) => ({ kind: conn.kind, database, name: '', server: conn.server, comment: '', rows: 0, readOnly: null, columns: [], primary: null, indexes: [], foreign: [], checks: [], triggers: [], views: null })

  /**
   * @param {any} conn
   * @param {Record<string, unknown>} m
   * @param {What} what
   * @returns {Promise<Made>}
   */
  const planned = async (conn, m, what) => {
    const kind = /** @type {'mysql' | 'postgres'} */ (conn.kind)
    const database = nameOf(m.database, 'a database')
    if (isSystem(kind, database)) throw new Refused('read-only', 'system')
    if (what === 'database') {
      const s = /** @type {any} */ (m.settings)
      if (kind !== 'mysql' || s === null || typeof s !== 'object') return bad('a MySQL database has a character set and a collation')
      return { plan: { what, database, table: null, name: null, rows: null, ...planDatabase(database, s) }, after: null, revision: null, dirty: false }
    }
    /** @param {Table} table @param {unknown} changes */
    const made = async (table, changes) => {
      const target = applyChanges(table, changes)
      if (target.create !== (what === 'create')) return bad('a new table is made by a plan of its own')
      if (kind === 'postgres') return { name: target.name, after: null, set: false, ...planPostgres(table, target, await typesOf(conn, table, target, until())) }
      const { plain, set } = bareTimestamps(table, target).length > 0 ? await plainTimestamps(conn, READ_MS) : { plain: true, set: false }
      const { after = null, ...p } = planMysql(table, target, { changes, implicit: !plain })
      return { name: target.name, after, set, ...p }
    }
    if (what === 'create') {
      const { after, set, ...p } = await made(empty(conn, database), m.changes)
      return { plan: { what, database, table: null, rows: 0, ...p }, after, revision: null, dirty: set }
    }
    const name = nameOf(m.table, 'a table')
    const { table, revision, dirty } = await readTable(conn, database, name)
    if (table.readOnly !== null) throw new Refused('read-only', table.readOnly)
    if (m.revision !== revision) throw new Refused('changed', name)
    if (what === 'change') {
      const { after, set, ...p } = await made(table, m.changes)
      return { plan: { what, database, table: name, rows: await rowsOf(conn, table), ...p }, after, revision, dirty: dirty || set }
    }
    /** @type {Warning[]} */
    const warnings = [{ code: 'drop-table' }]
    if ((table.views?.length ?? 0) > 0 || table.triggers.length > 0) warnings.push({ code: 'readers', views: table.views ?? [], triggers: table.triggers })
    warnings.push({ code: kind === 'mysql' ? 'mysql-commits' : 'postgres-together' })
    return { plan: { what, database, table: name, name: null, rows: await rowsOf(conn, table), statements: [`DROP TABLE ${quoteName(kind, database)}.${quoteName(kind, name)}`], warnings }, after: null, revision, dirty }
  }

  /** @param {Live} l */
  const stopLive = async (l) => {
    l.cancelled = true
    if (l.conn !== null) await l.conn.cancel().catch(() => {})
  }

  /**
   * Waits for MySQL's lock on a table, which ends with the next transaction or UNLOCK TABLES; false where there is none to
   * be had (a user who may not take one, a trigger MySQL cannot open), and the table is then looked at without it.
   * @param {Live} l
   * @param {string} at
   * @param {object} o
   */
  const lockMysql = async (l, at, o) => {
    try {
      await l.conn.run(`LOCK TABLES ${at} WRITE`, o)
      return true
    } catch (e) {
      if (l.cancelled || l.conn.alive?.() === false || /lock wait timeout/i.test(String(/** @type {any} */ (e)?.message))) throw e
      return false
    }
  }

  /** @param {Live} l */
  async function run(l) {
    const { plan, after, profile, revision } = l.kept
    const total = plan.statements.length
    /** @type {{ conn: any, release(): void, discard(): void } | null} */
    let held = null
    let postgres = false
    /** @type {'done' | 'failed' | 'cancelled' | 'time'} */
    let state = 'done'
    /** @type {Record<string, unknown>} */
    let more = {}
    /** What is on its way when something fails: a statement's place, or the transaction's commit. @type {number | 'commit' | null} */
    let going = null
    const limit = deps.setTimeout(() => {
      l.timeUp = true
      void stopLive(l)
    }, STRUCTURE_MAX_MS)
    try {
      held = await deps.connections.acquire(profile)
      const conn = held.conn
      l.conn = conn
      postgres = conn.kind === 'postgres'
      // MySQL's driver would answer a statement past its limit as failed, though it ran: this job has its own
      const o = { readOnly: false, timeoutMs: STATEMENT_MS, maxRows: 2, ...(postgres ? { values: [] } : {}) }
      const table = plan.table ?? ''
      const at = `${quoteName(conn.kind, plan.database)}.${quoteName(conn.kind, table)}`
      /** @param {boolean} locked */
      const check = async (locked) => {
        if ((await readTable(conn, plan.database, table, locked)).revision !== revision) throw new Refused('changed', table)
      }
      if (postgres) {
        // One gone or changed already is said so before anything waits for it
        if (revision !== null) await check(false)
        await conn.begin()
        for (const s of [`SET LOCAL lock_timeout TO '10s'`, ...settingsPostgres(plan.database)]) await conn.run(s, o)
        if (revision !== null) {
          await conn.run(`LOCK TABLE ${at} IN ACCESS EXCLUSIVE MODE`, o)
          await check(true)
        }
      } else {
        await prepareMysql(conn, READ_MS)
        if (revision !== null) {
          const locked = await lockMysql(l, at, o)
          await check(true)
          // Under it a key to a table that is not locked too could not be made: let go right before the statements
          if (locked) await conn.run('UNLOCK TABLES', o)
        }
      }
      for (let i = 0; i < total && !l.cancelled; i++) {
        going = i
        await conn.run(plan.statements[i], o)
        going = null
        l.done = i + 1
        if (!stopping) void deps.post({ v: 1, type: 'structure.progress', jobId: l.jobId, done: l.done, total }).catch(() => {})
      }
      // PostgreSQL can take back what it finished before the stop reached it; MySQL has it already
      if (l.cancelled && (postgres || l.done < total)) state = l.timeUp ? 'time' : 'cancelled'
      else if (postgres) {
        going = 'commit'
        await conn.commit()
      }
    } catch (e) {
      const message = short(e instanceof Error ? e.message : String(e))
      state = l.cancelled && going !== 'commit' ? (l.timeUp ? 'time' : 'cancelled') : 'failed'
      if (state === 'failed') more = e instanceof Refused ? { problem: e.problem, message } : { failed: typeof going === 'number' ? { number: going + 1, text: short(plan.statements[going]), message } : { number: 0, text: '', message } }
      // With the connection gone nobody told how its last statement ended (a transaction not committed is rolled back)
      if (going !== null && (!postgres || going === 'commit') && held?.conn.alive?.() === false) more.unsure = true
    } finally {
      deps.clearTimeout(limit)
      if (state !== 'done' && postgres) {
        await held?.conn.rollback().catch(() => {})
        if (more.unsure !== true) l.done = 0
      }
      held?.discard()
      l.conn = null
    }
    live.delete(l.jobId)
    if (stopping) return
    const reached = state !== 'done' && l.done > 0 ? (after?.[l.done - 1] ?? null) : null
    const left = reached?.left ?? null
    const end = {
      state, what: plan.what, table: state === 'done' ? plan.name : (reached?.table ?? plan.table), total, done: l.done, ...more,
      ...(left !== null && Buffer.byteLength(JSON.stringify(left)) <= LEFT_MAX ? { left } : {})
    }
    ends = [...ends, { profileId: profile.id, database: plan.database, names: [plan.table, plan.name], end: { jobId: l.jobId, ...end } }].slice(-ENDS_MAX)
    deps.jobs.finish(l.jobId, end)
  }

  /** Whether one is about `table` of a database, null being the database itself. @param {Live} l @param {string} profileId @param {string} database @param {Array<string | null>} names */
  const about = (l, profileId, database, names) =>
    l.kept.profile.id === profileId && l.kept.plan.database === database && (l.kept.plan.what === 'database' ? names.every((n) => n === null) : names.some((n) => n !== null && (n === l.kept.plan.table || n === l.kept.plan.name)))

  return {
    /** @param {Profile} profile @param {Record<string, unknown>} m */
    read: (profile, m) =>
      asking(profile, async (conn) => {
        const { table, revision, dirty } = await readTable(conn, nameOf(m.database, 'a database'), nameOf(m.table, 'a table'))
        return { value: { table, revision }, dirty }
      }),

    /** What the lists of a structure tab offer. @param {Profile} profile @param {Record<string, unknown>} m */
    choices: (profile, m) =>
      asking(profile, async (conn) => {
        const o = { database: nameOf(m.database, 'a database'), timeoutMs: until() }
        return { value: { server: conn.server, ...(conn.kind === 'mysql' ? await choicesMysql(conn, o) : await choicesPostgres(conn, o)) } }
      }),

    /** @param {unknown} id @param {unknown} offset */
    piece(id, offset) {
      const text = typeof id === 'string' ? pieces.get(id) : undefined
      return text === undefined ? refuse('no-result', 'that answer is no longer kept: read again') : granted(textPiece(text, offset))
    },

    /** @param {Profile} profile @param {Record<string, unknown>} m */
    async plan(profile, m) {
      const what = /** @type {What} */ (m.what)
      if (!['change', 'create', 'drop', 'database'].includes(what)) return refuse('bad-input', 'a plan is a change, a new table, a drop or a database’s settings')
      if (profile.production) return refuse('production', 'this connection is marked production: its structure is not changed')
      return asking(profile, async (conn) => {
        const { plan, after, revision, dirty } = await planned(conn, m, what)
        const t = deps.now()
        for (const [id, p] of plans) if (p.expiresAt < t) plans.delete(id)
        const kept = { plan: { id: deps.newId(), ...plan }, after, profile, revision, expiresAt: t + STRUCTURE_PLAN_MS }
        plans.set(kept.plan.id, kept)
        for (const old of plans.keys()) if (plans.size > PLANS_MAX) plans.delete(old)
        return { value: kept.plan, dirty }
      })
    },

    /** Runs an approved plan, once. @param {string} view @param {unknown} planId */
    act(view, planId) {
      const kept = typeof planId === 'string' ? plans.get(planId) : undefined
      if (kept === undefined || kept.expiresAt < deps.now()) return refuse('no-plan', 'that approval is no longer open: look at the change again')
      const { plan, profile } = kept
      for (const l of live.values()) if (about(l, profile.id, plan.database, [plan.table, plan.name])) return refuse('structure-busy', 'a change of this is already running')
      plans.delete(plan.id)
      /** @type {Live} */
      const l = { jobId: '', kept, done: 0, cancelled: false, timeUp: false, conn: null }
      l.jobId = deps.jobs.start({ view, kind: 'structure', stop: () => stopLive(l) })
      live.set(l.jobId, l)
      void run(l)
      return granted({ jobId: l.jobId })
    },

    /** The one running on a table (null for the database itself), and how the last one ended. @param {{ profileId: string, database: unknown, table: unknown }} m */
    status(m) {
      const database = String(m.database)
      const table = typeof m.table === 'string' ? m.table : null
      const l = [...live.values()].find((x) => about(x, m.profileId, database, [table]))
      const last = ends.filter((x) => x.profileId === m.profileId && x.database === database && (table === null ? x.names.every((n) => n === null) : x.names.includes(table))).at(-1)
      return granted({ running: l === undefined ? null : { jobId: l.jobId, what: l.kept.plan.what, total: l.kept.plan.statements.length, done: l.done }, last: last?.end ?? null })
    },

    /** @param {string} jobId @returns {boolean} whether one running was told to stop; its end says how it ended */
    cancel(jobId) {
      const l = live.get(jobId)
      if (l === undefined) return false
      void stopLive(l)
      return true
    },

    /** The plugin is stopping: what runs is cancelled, and nothing more is posted. */
    stopAll() {
      stopping = true
      for (const l of live.values()) void stopLive(l)
    }
  }
}
