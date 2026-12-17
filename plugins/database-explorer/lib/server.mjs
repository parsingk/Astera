// @ts-check
// The Host code's answers to the panel (PE-05). The panel sends `{ v: 1, type, ... }` through
// `window.astera.host.send`; Astera hands it to `onPanelMessage`, which must settle within 15 seconds and answer at most
// 64 KiB of JSON. Every answer is `{ v: 1, ok: true, ... }` or `{ v: 1, ok: false, problem, detail }`: a message this
// server cannot read is an answer saying so, never a throw. A statement runs as a job (jobs.mjs): the answer names it,
// and its end is posted with the id of its result (results.mjs), which the panel pages through. Agents call the tools of
// lib/agentTools.mjs (`callTool`); a write they ask for waits on the panel's card (`agent.pending`, `agent.decline`, and
// `write.plan` naming the request when the person runs it).
import { promises as fsPromises } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { allowedProfiles } from './agentProfiles.mjs'
import { createAgentRequests } from './agentRequests.mjs'
import { createAgentTools } from './agentTools.mjs'
import { createConnections } from './connections.mjs'
import { MYSQL_READS, firstWord, isTimeout } from './drivers/common.mjs'
import { checkExport, createExports, startExport } from './exports.mjs'
import { createImports } from './imports.mjs'
import { createImportStore } from './importStore.mjs'
import { createJobs } from './jobs.mjs'
import { checkProfile, fingerprint, isProfileId, secretName } from './profile.mjs'
import { cellOf, createResults, PAGE_BYTES } from './results.mjs'
import { checkScan, scan, value } from './redisRead.mjs'
import { checkStatement, explainText, schema } from './sql.mjs'
import { createStructures } from './structure.mjs'
import { createWrites } from './write.mjs'

/**
 * @typedef {object} ServerDeps
 * @property {string} version the plugin's version, as installed
 * @property {string} hostname this computer's name, which the panel shows: the plugin acts on the computer its Host runs on
 * @property {string} platform `process.platform`
 * @property {(message: object) => Promise<void>} post `ctx.panels.post`
 * @property {() => number} now
 * @property {{ warn(message: string): void }} [log]
 * @property {{ get(name: string): Promise<string | undefined>, set(name: string, value: string): Promise<void>, delete(name: string): Promise<void> }} [secrets] `ctx.secrets`
 * @property {Record<string, import('./connections.mjs').Driver>} [drivers] lib/drivers/*.mjs by kind
 * @property {() => string} [newId]
 * @property {typeof setInterval} [setInterval]
 * @property {typeof clearInterval} [clearInterval]
 * @property {typeof setTimeout} [setTimeout]
 * @property {typeof clearTimeout} [clearTimeout]
 * @property {string} [importsDir] where imports keep their records (schema export and import design, call 4): the OS
 *   temp folder's `astera-database-explorer/imports` unless given
 * @property {typeof import('node:fs').promises} [fs]
 * @property {{ get(key: string): Promise<unknown> }} [storage] `ctx.storage`, the panel's own store: the profiles agents may use
 */

/** The longest password kept. */
const PASSWORD_MAX = 1024
/** A call made inside a panel call has this much: Astera gives onPanelMessage 15 seconds. */
const CALL_MS = 12_000
/** The plugin's own limit past a statement's: the server's own (statement_timeout, max_execution_time) comes first. */
const GRACE_MS = 1000
const MAX_ROWS = 5001
const VIEW = /^[A-Za-z0-9_-]{8,64}$/
const RENEW_MAX = 50
const SQL_KINDS = new Set(['mysql', 'postgres'])
/** The longest Redis key the panel may name. */
const KEY_MAX = 65_536
/** A panel's project, as ui/lib/profiles.js keys it. */
const PROJECT_KEY = /^(none|p[0-9a-f]{8})$/
/** The waiting requests one answer carries, as JSON: Astera takes at most 64 KiB (the final review). */
const PENDING_BYTES = 48_000

/**
 * @param {string} problem
 * @param {string} detail
 */
const refuse = (problem, detail) => ({ v: 1, ok: false, problem, detail })

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)

/** @param {ServerDeps} deps */
export function createServer(deps) {
  const secrets = () => {
    if (deps.secrets === undefined) throw new Error('no secret store')
    return deps.secrets
  }
  /** @param {unknown} id */
  const badId = (id) => (isProfileId(/** @type {string} */ (id)) ? null : refuse('bad-input', 'the profile id is 8 to 32 lowercase letters and digits'))
  /** @param {unknown} view */
  const badView = (view) => (typeof view !== 'string' || !VIEW.test(view) ? refuse('bad-message', 'a view id is 8 to 64 letters, digits, - or _') : null)

  const timers = {
    setInterval: deps.setInterval ?? setInterval,
    clearInterval: deps.clearInterval ?? clearInterval,
    setTimeout: deps.setTimeout ?? setTimeout,
    clearTimeout: deps.clearTimeout ?? clearTimeout
  }
  const newId = deps.newId ?? (() => Math.random().toString(36).slice(2))
  const connections = createConnections({ drivers: deps.drivers ?? {}, secrets: { get: (n) => secrets().get(n) }, now: deps.now, setInterval: timers.setInterval, clearInterval: timers.clearInterval })
  const jobs = createJobs({ post: deps.post, now: deps.now, newId, setInterval: timers.setInterval, clearInterval: timers.clearInterval })
  const results = createResults({ newId })
  const requests = createAgentRequests({ post: deps.post, now: deps.now, newId, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout })
  const writes = createWrites({
    connections,
    jobs,
    results,
    post: deps.post,
    now: deps.now,
    newId,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    settleAgent: (id, outcome) => requests.settle(id, outcome),
    startAgent: (id) => requests.started(id)
  })
  const storage = deps.storage ?? { get: async () => undefined }
  const agentTools = createAgentTools({ storage, connections, requests, now: deps.now, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout })

  /**
   * The profile in a message, checked; for SQL only when `sql` says so.
   * @param {unknown} p
   * @param {boolean} sql
   * @returns {{ ok: true, profile: import('./profile.mjs').Profile } | { ok: false, answer: object }}
   */
  const profileOf = (p, sql) => {
    const r = checkProfile(p)
    if (!r.ok) return { ok: false, answer: refuse('bad-input', r.detail) }
    if (sql && !SQL_KINDS.has(r.profile.kind)) return { ok: false, answer: refuse('bad-input', 'this is for MySQL and PostgreSQL') }
    return r
  }

  /**
   * `work`, or a timeout once CALL_MS have passed: an answer must come within the panel call.
   * @template T
   * @param {Promise<T>} work
   * @returns {Promise<T>}
   */
  const withinCall = (work) =>
    new Promise((resolve, reject) => {
      const t = timers.setTimeout(() => reject(Object.assign(new Error('the database did not answer in time'), { timeout: true })), CALL_MS)
      work.then(
        (v) => {
          timers.clearTimeout(t)
          resolve(v)
        },
        (e) => {
          timers.clearTimeout(t)
          reject(e)
        }
      )
    })

  /** @param {unknown} e */
  const failed = (e) => refuse(/** @type {any} */ (e)?.timeout === true ? 'timeout' : 'failed', e instanceof Error ? e.message : String(e))

  const imports = createImports({
    connections,
    jobs,
    store: createImportStore({ base: deps.importsDir ?? path.join(os.tmpdir(), 'astera-database-explorer', 'imports'), fs: deps.fs ?? fsPromises, now: deps.now }),
    post: deps.post,
    now: deps.now,
    newId,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    withinCall,
    ...(deps.log !== undefined ? { log: deps.log } : {})
  })
  /** @param {{ ok: true } | { ok: false, problem: string, detail: string }} r */
  const answer = (r) => (r.ok ? { v: 1, ...r } : refuse(r.problem, r.detail))
  const exports = createExports({ newId })
  const structures = createStructures({ connections, jobs, post: deps.post, now: deps.now, newId, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, withinCall })

  /** @type {Record<string, (m: Record<string, unknown>, from: { panel: string }) => Promise<object> | object>} */
  const handlers = {
    hello: () => ({ v: 1, ok: true, version: deps.version, hostname: deps.hostname, platform: deps.platform }),

    // The password goes in once and never comes back: no message answers it
    async 'secret.set'(m) {
      const bad = badId(m.profileId)
      if (bad) return bad
      if (typeof m.password !== 'string' || m.password === '' || m.password.length > PASSWORD_MAX) return refuse('bad-input', `a password is 1 to ${PASSWORD_MAX} characters`)
      await secrets().set(secretName(/** @type {string} */ (m.profileId)), m.password)
      return { v: 1, ok: true }
    },
    async 'secret.has'(m) {
      const bad = badId(m.profileId)
      if (bad) return bad
      return { v: 1, ok: true, has: (await secrets().get(secretName(/** @type {string} */ (m.profileId)))) !== undefined }
    },
    async 'secret.delete'(m) {
      const bad = badId(m.profileId)
      if (bad) return bad
      await secrets().delete(secretName(/** @type {string} */ (m.profileId)))
      return { v: 1, ok: true }
    },

    async connect(m) {
      const p = profileOf(m.profile, false)
      if (!p.ok) return p.answer
      try {
        const conn = await withinCall(
          (async () => {
            // The server is asked, so a connection it dropped is not called connected; a kept one dropped without its
            // driver knowing fails its ping, and gets one fresh try
            for (let attempt = 0; ; attempt++) {
              const held = await connections.acquire(p.profile)
              try {
                await held.conn.ping?.()
                held.release()
                return held.conn
              } catch (e) {
                held.discard()
                if (attempt > 0) throw e
              }
            }
          })()
        )
        return { v: 1, ok: true, server: conn.server, tls: conn.tls }
      } catch (e) {
        return failed(e)
      }
    },

    async disconnect(m) {
      const bad = badId(m.profileId)
      if (bad) return bad
      await connections.drop(/** @type {string} */ (m.profileId))
      return { v: 1, ok: true }
    },

    async schema(m) {
      const bv = badView(m.view)
      if (bv) return bv
      const p = profileOf(m.profile, true)
      if (!p.ok) return p.answer
      try {
        const r = await withinCall(
          (async () => {
            const held = await connections.acquire(p.profile)
            try {
              const r = await schema(/** @type {any} */ (held.conn), { level: m.level, database: m.database, table: m.table })
              held.release()
              return r
            } catch (e) {
              held.discard()
              throw e
            }
          })()
        )
        // Answered, not kept as a result (so a statement's result is not pushed out of the view's last five): as many
        // rows as one answer holds, and whether that was all of them
        /** @type {string[][]} */
        const rows = []
        let bytes = 64
        for (const raw of r.rows) {
          const row = raw.map((v) => cellOf(v).text ?? '')
          const n = Buffer.byteLength(JSON.stringify(row)) + 1
          if (bytes + n > PAGE_BYTES) break
          rows.push(row)
          bytes += n
        }
        return { v: 1, ok: true, rows, cut: r.cut || rows.length < r.rows.length }
      } catch (e) {
        return failed(e)
      }
    },

    // A statement, in read mode: one, in the server's read-only transaction, rolled back after (lib/drivers)
    query(m) {
      const bv = badView(m.view)
      if (bv) return bv
      const p = profileOf(m.profile, true)
      if (!p.ok) return p.answer
      const st = checkStatement(m.sql, m.timeoutS)
      if (!st.ok) return refuse('bad-input', st.detail)
      if (m.explain !== undefined && m.explain !== 'plan' && m.explain !== 'analyze') return refuse('bad-input', 'explain is plan or analyze')
      const profile = p.profile
      const kind = /** @type {'mysql' | 'postgres'} */ (profile.kind)
      const text = m.explain === undefined ? st.sql : explainText(kind, /** @type {'plan' | 'analyze'} */ (m.explain), st.sql)
      // MySQL commits before a schema change, a grant, a lock and the like: its read-only transaction holds none of them
      if (kind === 'mysql' && !MYSQL_READS.has(firstWord('mysql', text)))
        return refuse('read-mode', 'MySQL read mode runs a statement that reads (SELECT, WITH, SHOW, DESCRIBE, EXPLAIN, TABLE, VALUES): use write mode to change anything')
      const view = /** @type {string} */ (m.view)
      /** @type {{ conn: any, release(): void, discard(): void } | null} */
      let held = null
      let timedOut = false
      // A cancel sent on its connection may land on whatever runs there next: such a connection is closed, not reused
      let cancelSent = false
      const jobId = jobs.start({
        view,
        kind: 'statement',
        stop: async () => {
          if (held === null) return
          cancelSent = true
          await held.conn.cancel()
        }
      })
      void (async () => {
        const started = deps.now()
        /** @type {ReturnType<typeof setTimeout> | null} */
        let timer = null
        let failedRun = false
        try {
          held = await connections.acquire(profile)
          // Cancelled while it waited for a connection (its stop found nothing to cancel): nothing runs
          const job = jobs.get(jobId)
          if (job === undefined || job.stoppedFor !== null) return
          const h = held
          timer = timers.setTimeout(() => {
            timedOut = true
            cancelSent = true
            void h.conn.cancel().catch(() => {})
          }, st.timeoutMs + GRACE_MS)
          const r = await h.conn.run(text, { readOnly: true, timeoutMs: st.timeoutMs, maxRows: MAX_ROWS })
          // Stopped by the plugin's timer, it may still answer (MySQL's SLEEP answers 1 when killed): not its result. An
          // answer at the server's own limit the driver says itself, timing its own statement.
          if (timedOut) throw new Error('the statement ran to its time limit and was stopped')
          const k = results.keep(view, r)
          jobs.finish(jobId, {
            resultId: k.id,
            columns: k.columns,
            rowCount: k.rowCount,
            cut: k.cut,
            truncatedBytes: k.truncatedBytes,
            ms: deps.now() - started,
            ...(r.affectedRows !== null ? { affectedRows: r.affectedRows } : {})
          })
        } catch (e) {
          failedRun = true
          const detail = e instanceof Error ? e.message : String(e)
          jobs.finish(jobId, timedOut || isTimeout(detail) ? { failure: 'timeout', detail } : { failure: 'failed', detail })
        } finally {
          if (timer !== null) timers.clearTimeout(timer)
          // A failure may be the connection itself (the server dropped it): closed, so the next statement opens another
          if (held !== null) {
            if (failedRun || cancelSent) held.discard()
            else held.release()
          }
        }
      })()
      return { v: 1, ok: true, jobId }
    },

    // Redis, read only: one SCAN step with each key's type and TTL, and a key's value by its type
    async 'redis.scan'(m) {
      const p = profileOf(m.profile, false)
      if (!p.ok) return p.answer
      if (p.profile.kind !== 'redis') return refuse('bad-input', 'this is for Redis')
      const o = checkScan({ cursor: m.cursor, pattern: m.pattern, count: m.count, skip: m.skip })
      if (!o.ok) return refuse('bad-input', o.detail)
      try {
        const r = await withinCall(
          (async () => {
            const held = await connections.acquire(p.profile)
            try {
              const r = await scan(/** @type {any} */ (held.conn), o)
              held.release()
              return r
            } catch (e) {
              held.discard()
              throw e
            }
          })()
        )
        return { v: 1, ok: true, ...r }
      } catch (e) {
        return failed(e)
      }
    },
    async 'redis.value'(m) {
      const bv = badView(m.view)
      if (bv) return bv
      const p = profileOf(m.profile, false)
      if (!p.ok) return p.answer
      if (p.profile.kind !== 'redis') return refuse('bad-input', 'this is for Redis')
      if (typeof m.key !== 'string' || m.key === '' || m.key.length > KEY_MAX) return refuse('bad-input', `a key is 1 to ${KEY_MAX} characters`)
      try {
        const r = await withinCall(
          (async () => {
            const held = await connections.acquire(p.profile)
            try {
              const r = await value(/** @type {any} */ (held.conn), /** @type {string} */ (m.key))
              held.release()
              return r
            } catch (e) {
              held.discard()
              throw e
            }
          })()
        )
        const result = results.keep(/** @type {string} */ (m.view), r)
        return { v: 1, ok: true, result, page: results.page(result.id, 0) }
      } catch (e) {
        return failed(e)
      }
    },

    // Write mode: a plan the person approves (never on production), run once in a transaction they commit or roll back.
    // For an agent's request the plan is its statement on its connection, checked again: allowed and not production now
    async 'write.plan'(m) {
      if (m.agentRequest !== undefined) {
        const r = requests.claim(m.agentRequest)
        if (r === null) return refuse('no-request', 'that agent request is no longer waiting: it ran, was declined or ran out of time')
        const profile = (await allowedProfiles(storage, r.root)).find((x) => x.id === r.profileId)
        if (profile === undefined) {
          const detail = `${r.profileName} is no longer allowed for agents, or is marked production: the write did not run`
          requests.settle(r.id, { state: 'not-allowed', detail })
          return refuse('not-allowed', detail)
        }
        // The card showed where the write goes: a profile edited since then sends nothing elsewhere
        if (fingerprint(profile) !== r.fingerprint) {
          const detail = `${r.profileName} changed since the agent asked (its host, port, database, user or TLS): the write did not run`
          requests.settle(r.id, { state: 'not-run', detail })
          return refuse('profile-changed', detail)
        }
        const w = writes.plan({ profile, sql: r.sql, timeoutS: undefined, agentRequest: r.id })
        if (!w.ok) requests.settle(r.id, { state: 'not-run', detail: w.detail })
        return w.ok ? { v: 1, ok: true, plan: w.plan } : refuse(w.problem, w.detail)
      }
      const p = profileOf(m.profile, true)
      if (!p.ok) return p.answer
      const r = writes.plan({ profile: p.profile, sql: m.sql, timeoutS: m.timeoutS })
      return r.ok ? { v: 1, ok: true, plan: r.plan } : refuse(r.problem, r.detail)
    },
    'write.act'(m) {
      const bv = badView(m.view)
      if (bv) return bv
      const r = writes.act({ view: /** @type {string} */ (m.view), planId: m.planId })
      return r.ok ? { v: 1, ok: true, jobId: r.jobId } : refuse(r.problem, r.detail)
    },
    async 'tx.commit'(m) {
      const r = await writes.end(m.txId, 'commit')
      return r.ok ? { v: 1, ok: true } : refuse(r.problem, r.detail)
    },
    async 'tx.rollback'(m) {
      const r = await writes.end(m.txId, 'rollback')
      return r.ok ? { v: 1, ok: true, ...(r.partial ? { partial: true } : {}) } : refuse(r.problem, r.detail)
    },

    // Exporting a structure (schema export and import design): a job its view holds, the file then read in pieces. A
    // production profile may export: it only reads
    'export.start'(m) {
      const bv = badView(m.view)
      if (bv) return bv
      const p = profileOf(m.profile, true)
      if (!p.ok) return p.answer
      const c = checkExport(m.scope, m.include)
      if (!c.ok) return refuse('bad-input', c.detail)
      const jobId = startExport(
        { connections, jobs, exports, now: deps.now, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout },
        { view: /** @type {string} */ (m.view), profile: p.profile, database: c.database, tables: c.tables, include: c.include }
      )
      return { v: 1, ok: true, jobId }
    },
    'export.piece'(m) {
      const piece = exports.piece(m.exportId, m.offset)
      return piece === null ? refuse('no-result', 'that export is no longer kept: export again') : { v: 1, ok: true, ...piece }
    },

    // Importing a .sql file (schema export and import design): its pieces, a plan approved once, the job, its result
    'import.upload'(m) {
      return answer(imports.upload(m))
    },
    async 'import.plan'(m) {
      const p = profileOf(m.profile, true)
      if (!p.ok) return p.answer
      return answer(await imports.plan({ profile: p.profile, uploadId: m.uploadId, fileName: m.fileName, target: m.target }))
    },
    'import.statements'(m) {
      return answer(imports.statements(m.planId, m.offset))
    },
    'import.act'(m) {
      const bv = badView(m.view)
      if (bv) return bv
      return answer(imports.act(/** @type {string} */ (m.view), m.planId))
    },
    async 'import.status'(m) {
      const bad = badId(m.profileId)
      if (bad) return bad
      return answer(await imports.status(/** @type {string} */ (m.profileId)))
    },
    async 'import.rest'(m) {
      const bad = badId(m.profileId)
      if (bad) return bad
      return answer(await imports.rest(/** @type {string} */ (m.profileId), m.offset))
    },
    async 'import.dismiss'(m) {
      const bad = badId(m.profileId)
      if (bad) return bad
      return answer(await imports.dismiss(/** @type {string} */ (m.profileId)))
    },

    // A table's structure (structure editor design): read, changed by a plan approved once, run as a job. A production
    // profile may be read
    async 'structure.read'(m) {
      const p = profileOf(m.profile, true)
      return p.ok ? answer(await structures.read(p.profile, m)) : p.answer
    },
    async 'structure.choices'(m) {
      const p = profileOf(m.profile, true)
      return p.ok ? answer(await structures.choices(p.profile, m)) : p.answer
    },
    'structure.piece'(m) {
      return answer(structures.piece(m.piece, m.offset))
    },
    async 'structure.plan'(m) {
      const p = profileOf(m.profile, true)
      return p.ok ? answer(await structures.plan(p.profile, m)) : p.answer
    },
    'structure.act'(m) {
      const bv = badView(m.view)
      if (bv) return bv
      return answer(structures.act(/** @type {string} */ (m.view), m.planId))
    },
    'structure.status'(m) {
      const bad = badId(m.profileId)
      if (bad) return bad
      return answer(structures.status({ profileId: /** @type {string} */ (m.profileId), database: m.database, table: m.table }))
    },

    // The agent requests waiting in the panel's project, and how many wait in others
    'agent.pending'(m) {
      if (typeof m.project !== 'string' || !PROJECT_KEY.test(m.project)) return refuse('bad-message', 'project is the panel’s project key')
      // Oldest first, as many as one answer carries; the rest show once these are decided
      const all = requests.pending(m.project)
      /** @type {object[]} */
      const shown = []
      let bytes = 200
      for (const r of all) {
        const n = Buffer.byteLength(JSON.stringify(r)) + 1
        if (bytes + n > PENDING_BYTES) break
        shown.push(r)
        bytes += n
      }
      return { v: 1, ok: true, requests: shown, more: all.length - shown.length, elsewhere: requests.elsewhere(m.project) }
    },
    'agent.decline'(m) {
      return { v: 1, ok: true, declined: requests.decline(m.id) }
    },

    rows(m) {
      const page = typeof m.resultId === 'string' ? results.page(m.resultId, /** @type {number} */ (m.offset)) : null
      return page === null ? refuse('no-result', 'that result is no longer kept: run the statement again') : { v: 1, ok: true, ...page }
    },

    cell(m) {
      const piece =
        typeof m.resultId === 'string' ? results.cell(m.resultId, /** @type {number} */ (m.row), /** @type {number} */ (m.col), /** @type {number} */ (m.offset)) : null
      return piece === null ? refuse('no-result', 'that cell is no longer kept, or holds no text') : { v: 1, ok: true, ...piece }
    },

    cancel(m) {
      // An import and a change of structure end by their own run, which says how far it got; any other job by the jobs' cancel
      return { v: 1, ok: true, cancelled: typeof m.jobId === 'string' && (imports.cancel(m.jobId) || structures.cancel(m.jobId) || jobs.cancel(m.jobId)) }
    },

    renew(m) {
      const bv = badView(m.view)
      if (bv) return bv
      if (!Array.isArray(m.jobIds) || m.jobIds.length > RENEW_MAX || !m.jobIds.every((x) => typeof x === 'string'))
        return refuse('bad-message', `renew names at most ${RENEW_MAX} job ids`)
      return { v: 1, ok: true, alive: jobs.renew(/** @type {string} */ (m.view), /** @type {string[]} */ (m.jobIds), m.hidden === true) }
    }
  }

  return {
    /**
     * @param {unknown} message
     * @param {{ panel: string }} from
     * @returns {Promise<object>}
     */
    async handle(message, from) {
      if (!isObject(message) || message.v !== 1 || typeof message.type !== 'string' || message.type === '')
        return refuse('bad-message', 'a message is { v: 1, type, ... }')
      const handler = Object.hasOwn(handlers, message.type) ? handlers[message.type] : undefined
      if (handler === undefined) return refuse('unknown-type', `no message of type ${JSON.stringify(message.type).slice(0, 80)}`)
      try {
        return await handler(message, from)
      } catch (e) {
        deps.log?.warn(`${message.type} failed: ${e instanceof Error ? e.message : String(e)}`)
        return refuse('failed', e instanceof Error ? e.message : String(e))
      }
    },
    /**
     * An agent's call of one of the plugin's tools.
     * @param {string} name
     * @param {Record<string, unknown>} input
     * @param {import('./agentTools.mjs').Call} call
     */
    callTool(name, input, call) {
      return agentTools.call(name, input, call)
    },
    /** Every agent request still waiting ended, every job stopped (a statement cancelled, a transaction rolled back, an
     *  import left to read as stopped) and every connection closed. */
    stop() {
      requests.stopAll()
      imports.stopAll()
      structures.stopAll()
      jobs.stopAll()
      void connections.dropAll()
    }
  }
}
