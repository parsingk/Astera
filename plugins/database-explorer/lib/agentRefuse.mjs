// @ts-check
// What an agent's read refuses on top of read mode (plugin agent tools design §6, Review Focus 4). Read mode runs any
// statement in a read-only transaction it rolls back; a person typing in the panel sees what runs, an agent's read passes
// with no one looking. So an agent's statement must read: every statement in the text starts with one of the words below.
// And no call of a function that ends or signals backends, reloads or rotates the server, holds a lock past the
// transaction, reads, writes or lists the server's files or large objects, or runs SQL given as text (whose words this
// reading cannot see); MySQL's INTO OUTFILE and INTO DUMPFILE write a file. Words are read past comments and outside
// strings and quoted names (sqlClassify's tokens), so the same words inside a string are not refused. A second line only:
// the switch's words recommend a read-only database account for a connection agents use.
import { tokenize } from './sqlClassify.mjs'

/** @typedef {import('./sqlClassify.mjs').Token} Token */

const READS = {
  postgres: new Set(['SELECT', 'WITH', 'VALUES', 'TABLE', 'SHOW']),
  mysql: new Set(['SELECT', 'WITH', 'VALUES', 'TABLE', 'SHOW', 'DESCRIBE', 'DESC'])
}

const PG_FUNCTIONS = new Set([
  'pg_terminate_backend',
  'pg_cancel_backend',
  'pg_reload_conf',
  'pg_rotate_logfile',
  'pg_promote',
  'pg_switch_wal',
  'pg_create_restore_point',
  'pg_log_backend_memory_contexts',
  'pg_advisory_lock',
  'pg_advisory_lock_shared',
  'pg_try_advisory_lock',
  'pg_try_advisory_lock_shared',
  'pg_read_file',
  'pg_read_binary_file',
  'pg_stat_file',
  'pg_logdir_ls',
  'loread',
  'lowrite',
  'query_to_xml',
  'query_to_xmlschema',
  'query_to_xml_and_xmlschema',
  'ts_stat',
  'ts_rewrite',
  'connectby'
])
/** Families: dblink's calls, large objects, the server's directories and files, replication slots, backups, statistics
 *  resets, tablefunc's crosstab (SQL as text). */
const PG_PREFIXES = ['dblink', 'lo_', 'pg_ls_', 'pg_file_', 'pg_drop_replication', 'pg_create_physical', 'pg_create_logical', 'pg_backup_', 'pg_start_backup', 'pg_stop_backup', 'pg_wal_replay_', 'pg_stat_reset', 'crosstab']
const MYSQL_FUNCTIONS = new Set(['load_file', 'get_lock'])

/** @param {'mysql' | 'postgres'} kind @param {string} name lowercase */
const refusedFunction = (kind, name) =>
  kind === 'postgres' ? PG_FUNCTIONS.has(name) || PG_PREFIXES.some((p) => name.startsWith(p)) : MYSQL_FUNCTIONS.has(name)

/** @param {Token | undefined} tk */
const isName = (tk) => tk !== undefined && (tk.t === 'word' || tk.t === 'ident')
/** @param {Token | undefined} tk @param {string} p */
const isPunct = (tk, p) => tk !== undefined && tk.t === 'punct' && tk.v === p

/**
 * The refusal's words, or null when the statement may run as an agent's read.
 * @param {'mysql' | 'postgres'} kind
 * @param {string} sql
 * @returns {string | null}
 */
export function agentRefusal(kind, sql) {
  // MariaDB runs /*M! … */ and MySQL's reading of it is a comment, so its words are never seen here
  if (kind === 'mysql' && sql.includes('/*M!')) return 'agents cannot run a MariaDB executable comment (/*M! … */): its words are not read before it runs'
  // MySQL's executable comments are read into, as a server of any version runs them
  const tokens = tokenize(kind, sql, undefined).filter((tk) => tk.t !== 'exec-open' && tk.t !== 'exec-close')
  let start = true
  for (let k = 0; k < tokens.length; k++) {
    const tk = tokens[k]
    if (isPunct(tk, ';')) {
      start = true
      continue
    }
    if (start) {
      if (isPunct(tk, '(')) continue
      start = false
      const word = tk.t === 'word' ? tk.v.toUpperCase() : ''
      if (!READS[kind].has(word))
        return `agents read with ${[...READS[kind]].join(', ')}; ${word === '' ? 'this statement' : word} does not only read`
    }
    if (kind === 'mysql' && tk.t === 'word' && tk.v.toUpperCase() === 'INTO') {
      const next = tokens[k + 1]
      const into = next !== undefined && next.t === 'word' ? next.v.toUpperCase() : ''
      if (into === 'OUTFILE' || into === 'DUMPFILE') return `agents cannot run INTO ${into}: it writes a file on the server`
    }
    // A call: a name, unquoted, quoted or the last part of a schema-qualified one, then an opening parenthesis
    if (isName(tk) && isPunct(tokens[k + 1], '(') && refusedFunction(kind, tk.v.toLowerCase()))
      return `agents cannot call ${tk.v}: it acts on the server, its backends or its files outside the read-only transaction, or runs SQL given as text`
  }
  return null
}
