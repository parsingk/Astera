// @ts-check
// Writes (PE-05 stage 3). Never on a production profile. The panel asks for a plan and shows the person the connection,
// the database and the statement; an approved plan runs once: BEGIN, the statement, and the transaction left open, as a
// job, for the person to commit or roll back. It is rolled back by itself after TX_MAX_MS, when its panel view stops
// renewing it, and when the plugin stops. On MySQL only a statement that changes rows (MYSQL_ROW_CHANGES, its first word
// read past comments) runs in a transaction: MySQL commits before a schema change, a grant, a lock and the like, so any
// other statement is said to commit at once before approval and runs without one, no rollback offered after it. A plan
// made for an agent's request (plugin agent tools design §6) tells the request how its write ended: committed; rolled back
// by the person, by itself or at a stop (nothing changed); not run; or failed, when it ran and failed or may have run.
import { MYSQL_ROW_CHANGES, firstWord, isTimeout } from './drivers/common.mjs'
import { checkStatement } from './sql.mjs'

export const TX_MAX_MS = 120_000
export const PLAN_LIFETIME_MS = 120_000
/** How long a commit or a rollback the person asked for has, within Astera's 15 seconds for a panel call. */
export const END_MS = 12_000
const LATE = Symbol('late')
const GRACE_MS = 1000
const MAX_ROWS = 5001
const STOPPED = 'its panel stopped holding it, or Database Explorer stopped, so it was rolled back'

/** @typedef {import('./profile.mjs').Profile} Profile */
/** @typedef {{ id: string, profile: Profile, sql: string, timeoutMs: number, autoCommits: boolean, expiresAt: number, agentRequest: string | null }} Plan */
/** @typedef {{ held: { conn: any, release(): void, discard(): void } | null, timer: ReturnType<typeof setTimeout> | null, state: 'running' | 'open' | 'done', agentRequest: string | null, affectedRows: number | null }} Tx */
/** @typedef {import('./agentRequests.mjs').Outcome} Outcome */

/**
 * @param {{ connections: ReturnType<typeof import('./connections.mjs').createConnections>, jobs: ReturnType<typeof import('./jobs.mjs').createJobs>,
 *   results: ReturnType<typeof import('./results.mjs').createResults>, post(m: object): Promise<void>, now(): number, newId(): string,
 *   setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout, settleAgent?(id: string, outcome: Outcome): void, startAgent?(id: string): void }} deps
 */
export function createWrites(deps) {
  /** @type {Map<string, Plan>} */
  const plans = new Map()
  /** @type {Map<string, Tx>} */
  const txs = new Map()

  /** @param {Tx} tx */
  const clearTimer = (tx) => {
    if (tx.timer !== null) deps.clearTimeout(tx.timer)
    tx.timer = null
  }
  /** @param {string} id @param {Tx} tx */
  const done = (id, tx) => {
    tx.state = 'done'
    clearTimer(tx)
    // Closed, never reused: a write may have changed its session (SET, USE), which a later statement must not inherit
    tx.held?.discard()
    txs.delete(id)
  }
  /** Tells an agent's request how its write ended. @param {string | null} request @param {Outcome} outcome */
  const settle = (request, outcome) => {
    if (request !== null) deps.settleAgent?.(request, outcome)
  }
  /** @param {string} id */
  const stopped = (id) => {
    const job = deps.jobs.get(id)
    return job === undefined || job.stoppedFor !== null
  }

  return {
    /**
     * @param {{ profile: Profile, sql: unknown, timeoutS: unknown, agentRequest?: string }} o
     * @returns {{ ok: true, plan: { id: string, profileName: string, database: string | number, statement: string, autoCommits: boolean, agentRequest?: string } } | { ok: false, problem: 'production' | 'bad-input', detail: string }}
     */
    plan(o) {
      if (o.profile.production) return { ok: false, problem: 'production', detail: 'this connection is marked production: write mode is off for it' }
      const st = checkStatement(o.sql, o.timeoutS)
      if (!st.ok) return { ok: false, problem: 'bad-input', detail: st.detail }
      const t = deps.now()
      for (const [id, p] of plans) if (p.expiresAt < t) plans.delete(id)
      /** @type {Plan} */
      const plan = {
        id: deps.newId(),
        profile: o.profile,
        sql: st.sql,
        timeoutMs: st.timeoutMs,
        autoCommits: o.profile.kind === 'mysql' && !MYSQL_ROW_CHANGES.has(firstWord('mysql', st.sql)),
        expiresAt: t + PLAN_LIFETIME_MS,
        agentRequest: o.agentRequest ?? null
      }
      plans.set(plan.id, plan)
      const agent = plan.agentRequest !== null ? { agentRequest: plan.agentRequest } : {}
      return { ok: true, plan: { id: plan.id, profileName: o.profile.name, database: o.profile.database, statement: plan.sql, autoCommits: plan.autoCommits, ...agent } }
    },

    /**
     * Runs an approved plan, once: its job's id is the transaction's.
     * @param {{ view: string, planId: unknown }} o
     * @returns {{ ok: true, jobId: string } | { ok: false, problem: 'no-plan', detail: string }}
     */
    act(o) {
      const plan = typeof o.planId === 'string' ? plans.get(o.planId) : undefined
      if (plan === undefined) return { ok: false, problem: 'no-plan', detail: 'that approval is no longer open: ask again' }
      plans.delete(plan.id)
      if (deps.now() > plan.expiresAt) {
        settle(plan.agentRequest, { state: 'not-run', detail: 'its approval in Database Explorer waited too long and was not run' })
        return { ok: false, problem: 'no-plan', detail: 'that approval waited too long: ask again' }
      }
      if (plan.agentRequest !== null) deps.startAgent?.(plan.agentRequest)
      /** @type {Tx} */
      const tx = { held: null, timer: null, state: 'running', agentRequest: plan.agentRequest, affectedRows: null }
      const id = deps.jobs.start({
        view: o.view,
        kind: plan.autoCommits ? 'statement' : 'transaction',
        // Its lease run out, a cancel, or the plugin stopping: the statement cancelled, the transaction rolled back
        stop: async () => {
          const h = tx.held
          if (h === null || tx.state === 'done') return
          const running = tx.state === 'running'
          if (running) await h.conn.cancel().catch(() => {})
          if (!plan.autoCommits) await h.conn.rollback().catch(() => {})
          done(id, tx)
          settle(tx.agentRequest, plan.autoCommits && running ? { state: 'failed', detail: 'it was stopped while it ran' } : { state: 'rolled-back', detail: STOPPED })
        }
      })
      txs.set(id, tx)
      void (async () => {
        /** @type {ReturnType<typeof setTimeout> | null} */
        let guard = null
        let timedOut = false
        try {
          tx.held = await deps.connections.acquire(plan.profile)
          // Stopped while it waited for a connection (its stop found nothing held): nothing runs, the connection goes
          if (stopped(id)) {
            done(id, tx)
            settle(tx.agentRequest, { state: 'not-run', detail: 'its panel stopped holding it, or Database Explorer stopped, before it ran' })
            return
          }
          const conn = tx.held.conn
          guard = deps.setTimeout(() => {
            timedOut = true
            void conn.cancel().catch(() => {})
          }, plan.timeoutMs + GRACE_MS)
          if (plan.autoCommits) {
            const r = await conn.run(plan.sql, { readOnly: false, timeoutMs: plan.timeoutMs, maxRows: MAX_ROWS })
            done(id, tx)
            deps.jobs.finish(id, { committed: true, autoCommitted: true, ...(r.affectedRows !== null ? { affectedRows: r.affectedRows } : {}) })
            settle(tx.agentRequest, { state: 'committed', affectedRows: r.affectedRows, autoCommitted: true })
            return
          }
          await conn.begin()
          const r = await conn.run(plan.sql, { readOnly: false, timeoutMs: plan.timeoutMs, maxRows: MAX_ROWS })
          if (stopped(id)) return
          // Stopped at its limit by the plugin's timer, it may still answer (MySQL's SLEEP answers 1 when killed): rolled
          // back, not offered. An answer at the limit the driver says so itself, timing its own statement.
          if (timedOut) throw new Error('the statement ran to its time limit and was stopped')
          tx.state = 'open'
          tx.affectedRows = r.affectedRows
          // Rows it answered (RETURNING) go with the notice as a statement's do: the panel shows them under their columns
          const kept = r.columns.length > 0 ? deps.results.keep(o.view, r) : null
          const shown = kept !== null ? { resultId: kept.id, columns: kept.columns, rowCount: kept.rowCount, cut: kept.cut, truncatedBytes: kept.truncatedBytes } : {}
          await deps.post({ v: 1, type: 'tx.open', txId: id, ...(r.affectedRows !== null ? { affectedRows: r.affectedRows } : {}), ...shown }).catch(() => {})
          tx.timer = deps.setTimeout(() => {
            if (tx.state !== 'open') return
            // Done before the rollback is on its way: a commit arriving meanwhile is told it came too late
            tx.state = 'done'
            void conn
              .rollback()
              .catch(() => ({}))
              .then((/** @type {{ partial?: boolean } | undefined} */ rb) => {
                done(id, tx)
                deps.jobs.finish(id, { rolledBack: true, detail: 'time', ...(rb?.partial ? { partial: true } : {}) })
                settle(
                  tx.agentRequest,
                  rb?.partial
                    ? { state: 'failed', detail: `nobody committed it within ${TX_MAX_MS / 60_000} minutes, so it was rolled back, but a table that keeps no transactions kept its change` }
                    : { state: 'rolled-back', detail: `nobody committed it within ${TX_MAX_MS / 60_000} minutes, so it was rolled back` }
                )
              })
          }, TX_MAX_MS)
        } catch (e) {
          if (stopped(id)) return
          if (!plan.autoCommits) await tx.held?.conn.rollback().catch(() => {})
          done(id, tx)
          const detail = e instanceof Error ? e.message : String(e)
          deps.jobs.finish(id, { failure: timedOut || isTimeout(detail) ? 'timeout' : 'failed', detail })
          settle(tx.agentRequest, { state: 'failed', detail })
        } finally {
          if (guard !== null) deps.clearTimeout(guard)
        }
      })()
      return { ok: true, jobId: id }
    },

    /**
     * Ends an open transaction by the person's word.
     * @param {unknown} txId
     * @param {'commit' | 'rollback'} how
     * @returns {Promise<{ ok: true, partial?: true } | { ok: false, problem: 'no-transaction' | 'busy' | 'failed', detail: string }>}
     */
    async end(txId, how) {
      const tx = typeof txId === 'string' ? txs.get(txId) : undefined
      if (tx === undefined || tx.state === 'done' || tx.held === null) return { ok: false, problem: 'no-transaction', detail: 'that transaction is no longer open: it was committed or rolled back' }
      if (tx.state === 'running') return { ok: false, problem: 'busy', detail: 'its statement is still running' }
      const id = /** @type {string} */ (txId)
      const conn = tx.held.conn
      tx.state = 'done'
      clearTimer(tx)
      /** @type {ReturnType<typeof setTimeout> | null} */
      let wait = null
      // A commit or a rollback the database never answers (a synchronous standby down) would hold its connection and the
      // panel's call: after END_MS the connection is closed, which rolls back whatever was not committed
      const late = new Promise((resolve) => {
        wait = deps.setTimeout(() => resolve(LATE), END_MS)
      })
      /** @type {unknown} */
      let answer
      try {
        answer = await Promise.race([how === 'commit' ? conn.commit() : conn.rollback(), late])
      } catch (e) {
        await conn.rollback().catch(() => {})
        done(id, tx)
        const detail = e instanceof Error ? e.message : String(e)
        deps.jobs.finish(id, { failure: 'failed', detail })
        settle(tx.agentRequest, { state: 'failed', detail })
        return { ok: false, problem: 'failed', detail }
      } finally {
        if (wait !== null) deps.clearTimeout(wait)
      }
      done(id, tx)
      if (answer === LATE) {
        const detail =
          how === 'commit'
            ? `the database did not answer the commit within ${END_MS / 1000} seconds: its connection was closed, so whether it committed is unknown`
            : `the database did not answer the rollback within ${END_MS / 1000} seconds: its connection was closed, which rolls it back`
        deps.jobs.finish(id, { failure: 'failed', detail })
        settle(tx.agentRequest, { state: 'failed', detail })
        return { ok: false, problem: 'failed', detail }
      }
      // MySQL rolls back a non-transactional table's change (MyISAM, MEMORY) with a warning only: said, never claimed undone
      const partial = how === 'rollback' && /** @type {{ partial?: boolean } | undefined} */ (answer)?.partial === true
      deps.jobs.finish(id, how === 'commit' ? { committed: true } : { rolledBack: true, ...(partial ? { partial: true } : {}) })
      settle(
        tx.agentRequest,
        how === 'commit'
          ? { state: 'committed', affectedRows: tx.affectedRows }
          : partial
            ? { state: 'failed', detail: 'the person rolled it back in Database Explorer, but a table that keeps no transactions kept its change' }
            : { state: 'rolled-back', detail: 'the person rolled it back in Database Explorer' }
      )
      return partial ? { ok: true, partial: true } : { ok: true }
    }
  }
}
