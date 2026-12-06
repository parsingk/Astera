// What an agent's read refuses on top of read mode (plugin agent tools design §6, Review Focus 4): a person typing in the
// panel sees what runs, an agent's read passes with no one looking. Only statements that read pass, and no call of a
// function that acts on the server, its backends or its files, or runs SQL given as text; the same words inside a string,
// a quoted name or a longer name are not refused.
import { describe, it, expect } from 'vitest'

const { agentRefusal } = await import('../lib/agentRefuse.mjs')

describe('agent read refusals', () => {
  it('refuses PostgreSQL statements that act outside the read-only transaction or on the server', () => {
    for (const sql of [
      "COPY t TO PROGRAM 'x'",
      "copy t from '/etc/passwd'",
      'SELECT /* x */ pg_terminate_backend(1)',
      "select lo_export(1, '/tmp/x')",
      "SELECT pg_read_file('x')",
      "SELECT * FROM dblink('host=x', 'select 1') AS t(a int)",
      'SELECT pg_catalog.pg_cancel_backend(1)',
      'SELECT "pg_reload_conf"()',
      'SELECT pg_advisory_lock(1)',
      "SELECT query_to_xml('select pg_terminate_backend(1)', true, true, '')",
      "DO $$BEGIN PERFORM pg_terminate_backend(1); END$$",
      'SELECT 1; SET ROLE admin',
      'SELECT 1; SELECT pg_rotate_logfile()',
      'ALTER SYSTEM SET work_mem = 1'
    ])
      expect(agentRefusal('postgres', sql), sql).toEqual(expect.any(String))
  })

  it('refuses MySQL statements that write files, hold locks past the transaction or act on the server', () => {
    for (const sql of [
      "SELECT 1 INTO OUTFILE '/tmp/x'",
      "SELECT a FROM t INTO DUMPFILE '/tmp/x'",
      "SELECT LOAD_FILE('/etc/hosts')",
      "SELECT GET_LOCK('a', 1)",
      'KILL 12',
      'SET GLOBAL max_connections = 1',
      "/*!50000 SELECT LOAD_FILE('/etc/hosts') */",
      "SELECT 1 /*M! , LOAD_FILE('/etc/hosts') */"
    ])
      expect(agentRefusal('mysql', sql), sql).toEqual(expect.any(String))
  })

  it('lets reads through, the same words in a string, a quoted name or a longer name included', () => {
    for (const kind of ['postgres', 'mysql'] as const)
      for (const sql of [
        "SELECT 'pg_terminate_backend(1)'",
        'SELECT "copy" FROM t',
        'SELECT id FROM copies',
        "select 'INTO OUTFILE'",
        'WITH x AS (SELECT 1) SELECT * FROM x',
        '(SELECT 1)',
        'SHOW tables',
        'VALUES (1)',
        'TABLE t',
        'SELECT get_lock_count FROM t',
        'SELECT load_files FROM t'
      ])
        expect(agentRefusal(kind, sql), `${kind}: ${sql}`).toBeNull()
    expect(agentRefusal('mysql', 'DESCRIBE t')).toBeNull()
    expect(agentRefusal('postgres', '')).toBeNull()
  })
})
