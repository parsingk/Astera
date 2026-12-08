// @ts-check
// The tools Database Explorer offers agents (plugin agent tools design §6), answered for Astera's `call_plugin_tool`
// and `astera plugins call`. Every tool but `connections` names a connection the person allowed for agents in the
// calling project (lib/agentProfiles.mjs): one not allowed, production or of another project is refused before any
// connection opens. Reads run as the panel runs them: a statement in read mode with the agent refusals on top
// (lib/agentRefuse.mjs), 200 rows, 1,000 characters a value, 40,000 characters an answer, the columns Save for agent
// masks masked and named (lib/agentMask.mjs). A write waits on the panel's card (lib/agentRequests.mjs) and runs, once
// the person runs it, in the transaction they commit or roll back; the agent hears how it ended. What the database
// fails with is thrown, and Astera tells the agent the call failed with its words.
import { allowedProfiles, projectKey } from './agentProfiles.mjs'
import { maskRows } from './agentMask.mjs'
import { agentRefusal } from './agentRefuse.mjs'
import { MYSQL_ROW_CHANGES, firstWord } from './drivers/common.mjs'
import { fingerprint } from './profile.mjs'
import { checkScan, scan, value } from './redisRead.mjs'
import { cellOf } from './results.mjs'
import { checkStatement, explainText, schema } from './sql.mjs'

export const ROWS_MAX = 200
export const VALUE_MAX = 1000
export const ANSWER_MAX = 40_000
/** A query's limit: its answer arrives within Astera's 30 seconds for a read tool. */
export const QUERY_S = 25
/** The longest statement an agent may ask to write: its card, and the panel's list of cards, fit Astera's 64 KiB. */
export const WRITE_BYTES = 20_000
const GRACE_MS = 1000
/** When an approval ends if Astera named none (it always does for a change tool). */
const APPROVAL_MS = 600_000
const SCHEMA_LEVELS = new Set(['databases', 'tables', 'columns', 'indexes'])
const KEY_MAX = 65_536
/** A Redis value's type, by the columns lib/redisRead.mjs reads it into. */
const TYPES = { value: 'string', 'field,value': 'hash', member: 'set', 'member,score': 'zset', 'index,value': 'list', 'id,fields': 'stream' }

/** @typedef {import('./profile.mjs').Profile} Profile */
/** @typedef {{ id: string, effect: 'read' | 'change', approveBy: string | null, project: { root: string, name: string } | null, agent: { session: string, name: string, vendor: string } | null }} Call */

/** @param {string} problem @param {string} detail */
const refused = (problem, detail) => ({ refused: { problem, detail } })
/** A statement's or a key's start, for a summary: one line, at most 80 characters. @param {string} s */
const startOf = (s) => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > 80 ? `${one.slice(0, 79)}…` : one
}
/** @param {number} n @param {string} one */
const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`
const NO_PROJECT =
  "Database Explorer keeps its connections per project, and this call names none: call it from a session in a project, or name one with --project from your own terminal"
/** @param {string} id */
const notAllowed = (id) =>
  `connection ${id} is not one agents may use in this project: in Database Explorer, turn on Allow AI agents for it (never for a production connection)`

/**
 * Rows as an agent reads them: values as text (bytes by their size), each cut at VALUE_MAX characters, at most ROWS_MAX
 * rows, and as many as fit ANSWER_MAX characters of JSON.
 * @param {string[]} columns
 * @param {unknown[][]} raw
 * @param {boolean} more the database had more rows than it answered
 * @param {boolean} mask
 */
function answerRows(columns, raw, more, mask) {
  const m = mask ? maskRows(columns, raw) : { rows: raw, masked: /** @type {string[]} */ ([]) }
  let valuesCut = 0
  /** @param {unknown} v */
  const text = (v) => {
    const c = cellOf(v)
    const t = c.text === null ? (c.binary !== undefined ? `<${c.binary} bytes>` : null) : c.text
    if (t === null || t.length <= VALUE_MAX) return t
    valuesCut++
    // Never between the two halves of a surrogate pair
    const last = t.charCodeAt(VALUE_MAX - 1)
    return `${t.slice(0, last >= 0xd800 && last <= 0xdbff ? VALUE_MAX - 1 : VALUE_MAX)}…`
  }
  const rows = m.rows.slice(0, ROWS_MAX).map((r) => r.map(text))
  let cut = more || m.rows.length > ROWS_MAX
  // Room left for the answer's other fields
  let size = JSON.stringify({ columns, rows, masked: m.masked }).length + 300
  while (rows.length > 0 && size > ANSWER_MAX) {
    size -= JSON.stringify(rows.pop()).length + 1
    cut = true
  }
  return { columns, rows, rowCount: rows.length, cut, masked: m.masked, ...(valuesCut > 0 ? { valuesCut } : {}) }
}

/**
 * @param {{ storage: { get(key: string): Promise<unknown> }, connections: ReturnType<typeof import('./connections.mjs').createConnections>,
 *   requests: ReturnType<typeof import('./agentRequests.mjs').createAgentRequests>, now(): number,
 *   setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout }} deps
 */
export function createAgentTools(deps) {
  /**
   * The allowed profile a call names, of the kind the tool reads.
   * @param {Record<string, unknown>} input
   * @param {Call} call
   * @param {'sql' | 'redis'} kind
   * @param {string} tool
   * @returns {Promise<{ profile: Profile } | { refused: { problem: string, detail: string } }>}
   */
  const profileFor = async (input, call, kind, tool) => {
    if (call.project === null) return refused('no-project', NO_PROJECT)
    if (typeof input.connection !== 'string' || input.connection === '') return refused('bad-input', 'connection is the id of a connection from the connections tool')
    const profile = (await allowedProfiles(deps.storage, call.project.root)).find((p) => p.id === input.connection)
    if (profile === undefined) return refused('not-allowed', notAllowed(input.connection))
    if (kind === 'sql' && profile.kind === 'redis') return refused('wrong-kind', `${profile.name} is Redis: ${tool} is for MySQL and PostgreSQL`)
    if (kind === 'redis' && profile.kind !== 'redis') return refused('wrong-kind', `${profile.name} is ${profile.kind === 'mysql' ? 'MySQL' : 'PostgreSQL'}: ${tool} is for Redis`)
    return { profile }
  }

  /**
   * `work` on one of the profile's connections, released after, closed when it failed.
   * @template T
   * @param {Profile} profile
   * @param {(conn: any) => Promise<T>} work
   * @returns {Promise<T>}
   */
  const withConnection = async (profile, work) => {
    const held = await deps.connections.acquire(profile)
    try {
      const r = await work(held.conn)
      held.release()
      return r
    } catch (e) {
      held.discard()
      throw e
    }
  }

  /**
   * A statement in read mode, stopped past its limit (a cancel lands on its connection, which is closed after).
   * @param {Profile} profile
   * @param {string} sql
   * @param {number} timeoutMs
   */
  const runRead = (profile, sql, timeoutMs) =>
    withConnection(profile, async (conn) => {
      let timedOut = false
      const timer = deps.setTimeout(() => {
        timedOut = true
        void conn.cancel?.().catch(() => {})
      }, timeoutMs + GRACE_MS)
      try {
        /** @type {import('./results.mjs').SqlResult} */
        const r = await conn.run(sql, { readOnly: true, timeoutMs, maxRows: ROWS_MAX + 1 })
        if (timedOut) throw new Error('the statement ran to its time limit and was stopped')
        return r
      } finally {
        deps.clearTimeout(timer)
      }
    })

  /**
   * A statement checked as an agent's read, or the refusal.
   * @param {Profile} profile
   * @param {unknown} sql
   */
  const readStatement = (profile, sql) => {
    const st = checkStatement(sql, QUERY_S)
    if (!st.ok) return refused('bad-input', st.detail)
    const why = agentRefusal(/** @type {'mysql' | 'postgres'} */ (profile.kind), st.sql)
    return why !== null ? refused('refused-statement', why) : st
  }

  /** @type {Record<string, (input: Record<string, unknown>, call: Call) => Promise<object>>} */
  const tools = {
    async connections(_input, call) {
      if (call.project === null) return refused('no-project', NO_PROJECT)
      const list = await allowedProfiles(deps.storage, call.project.root)
      return {
        summary: `${count(list.length, 'connection')} allowed for agents`,
        data: { connections: list.map((p) => ({ id: p.id, name: p.name, kind: p.kind, host: p.host, port: p.port, database: p.database })) }
      }
    },

    async schema(input, call) {
      const p = await profileFor(input, call, 'sql', 'schema')
      if ('refused' in p) return p
      const level = input.level
      if (typeof level !== 'string' || !SCHEMA_LEVELS.has(level)) return refused('bad-input', 'level is databases, tables, columns or indexes')
      if (level !== 'databases' && (typeof input.database !== 'string' || input.database === ''))
        return refused('bad-input', 'database (a schema for PostgreSQL) is needed for this level')
      if ((level === 'columns' || level === 'indexes') && (typeof input.table !== 'string' || input.table === '')) return refused('bad-input', 'table is needed for this level')
      const r = await withConnection(p.profile, (conn) => schema(conn, { level, database: input.database, table: input.table }))
      const rows = answerRows(r.columns, r.rows, r.cut, false)
      const where = level === 'databases' ? '' : ` of ${input.table ?? input.database}`
      return { summary: `${level}${where} on ${p.profile.name}: ${count(rows.rowCount, 'row')}`, data: { connection: p.profile.name, ...rows } }
    },

    async query(input, call) {
      const p = await profileFor(input, call, 'sql', 'query')
      if ('refused' in p) return p
      const st = readStatement(p.profile, input.sql)
      if ('refused' in st) return st
      const r = await runRead(p.profile, st.sql, st.timeoutMs)
      const rows = answerRows(r.columns, r.rows, r.cut, true)
      return {
        summary: `${startOf(st.sql)} on ${p.profile.name}: ${count(rows.rowCount, 'row')}${rows.cut ? ', more not shown' : ''}`,
        data: { connection: p.profile.name, ...rows }
      }
    },

    async explain(input, call) {
      const p = await profileFor(input, call, 'sql', 'explain')
      if ('refused' in p) return p
      const st = readStatement(p.profile, input.sql)
      if ('refused' in st) return st
      const r = await runRead(p.profile, explainText(/** @type {'mysql' | 'postgres'} */ (p.profile.kind), 'plan', st.sql), st.timeoutMs)
      return { summary: `EXPLAIN ${startOf(st.sql)} on ${p.profile.name}`, data: { connection: p.profile.name, ...answerRows(r.columns, r.rows, r.cut, false) } }
    },

    async keys(input, call) {
      const p = await profileFor(input, call, 'redis', 'keys')
      if ('refused' in p) return p
      const o = checkScan({ cursor: input.cursor, pattern: input.pattern, count: input.count, skip: input.skip })
      if (!o.ok) return refused('bad-input', o.detail)
      const r = await withConnection(p.profile, (conn) => scan(conn, o))
      return { summary: `${startOf(o.pattern)} on ${p.profile.name}: ${count(r.keys.length, 'key')}, cursor ${r.cursor}`, data: { connection: p.profile.name, ...r } }
    },

    async value(input, call) {
      const p = await profileFor(input, call, 'redis', 'value')
      if ('refused' in p) return p
      const key = input.key
      if (typeof key !== 'string' || key === '' || key.length > KEY_MAX) return refused('bad-input', `key is 1 to ${KEY_MAX} characters`)
      const r = await withConnection(p.profile, (conn) => value(conn, key))
      const type = /** @type {Record<string, string>} */ (TYPES)[r.columns.join(',')] ?? 'unknown'
      return { summary: `${startOf(key)} on ${p.profile.name}: ${type}`, data: { connection: p.profile.name, key, type, ...answerRows(r.columns, r.rows, r.cut, false) } }
    },

    async write(input, call) {
      const p = await profileFor(input, call, 'sql', 'write')
      if ('refused' in p) return p
      const st = checkStatement(input.sql, undefined)
      if (!st.ok) return refused('bad-input', st.detail)
      if (Buffer.byteLength(st.sql) > WRITE_BYTES)
        return refused('too-long', `a statement an agent asks to write is at most ${WRITE_BYTES.toLocaleString('en')} bytes, so its card can show it`)
      const approveBy = typeof call.approveBy === 'string' ? Date.parse(call.approveBy) : Number.NaN
      const root = call.project?.root ?? null
      const outcome = await deps.requests.add({
        kind: 'write',
        profileId: p.profile.id,
        profileName: p.profile.name,
        database: p.profile.database,
        sql: st.sql,
        autoCommits: p.profile.kind === 'mysql' && !MYSQL_ROW_CHANGES.has(firstWord('mysql', st.sql)),
        agent: call.agent !== null ? { name: call.agent.name, vendor: call.agent.vendor } : null,
        project: projectKey(root),
        projectName: call.project?.name ?? null,
        root,
        expiresAt: Number.isNaN(approveBy) ? deps.now() + APPROVAL_MS : approveBy,
        fingerprint: fingerprint(p.profile)
      })
      // It ran and failed, or may have run: a failure, never "refused", which says nothing ran
      if (outcome.state === 'failed') throw new Error(outcome.detail)
      if (outcome.state !== 'committed') return refused(outcome.state, outcome.detail)
      const changed = typeof outcome.affectedRows === 'number' ? `, ${count(outcome.affectedRows, 'row')} changed` : ''
      return {
        summary: `${startOf(st.sql)} on ${p.profile.name}: committed${changed}`,
        data: {
          outcome: 'committed',
          ...(typeof outcome.affectedRows === 'number' ? { affectedRows: outcome.affectedRows } : {}),
          ...(outcome.autoCommitted ? { autoCommitted: true } : {})
        }
      }
    }
  }

  return {
    /**
     * @param {string} name
     * @param {Record<string, unknown>} input
     * @param {Call} call
     */
    call(name, input, call) {
      const tool = Object.hasOwn(tools, name) ? tools[name] : undefined
      if (tool === undefined) return Promise.resolve(refused('unknown-tool', `Database Explorer has no tool ${name}`))
      return tool(input ?? {}, call)
    }
  }
}
