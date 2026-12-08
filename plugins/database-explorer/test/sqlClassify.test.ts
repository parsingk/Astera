// Which statements an import runs (schema export and import design, "Schema statements only" and call 1): schema
// statements run, statements tied to the source server are skipped and said, anything else is refused. A MySQL DEFINER
// is taken out of the statement, so it runs for whoever imports it.
import { describe, it, expect } from 'vitest'

const { classify, classifyMeta, quoteName } = await import('../lib/sqlClassify.mjs')

describe('classifying MySQL statements', () => {
  it('runs schema statements and counts them by kind', () => {
    expect(classify('mysql', 'CREATE TABLE `a` (id INT)')).toMatchObject({ action: 'run', kind: 'CREATE TABLE', object: { schema: null, name: 'a' } })
    expect(classify('mysql', 'RENAME TABLE a TO b')).toMatchObject({ action: 'run', kind: 'RENAME TABLE' })
    expect(classify('mysql', '/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */')).toMatchObject({ action: 'run', kind: 'SET' })
    expect(classify('mysql', 'CREATE UNIQUE INDEX i ON a (b)')).toMatchObject({ action: 'run', kind: 'CREATE INDEX' })
    expect(classify('mysql', 'CREATE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW shop.v AS SELECT 1')).toMatchObject({ action: 'run', kind: 'CREATE VIEW', object: { schema: 'shop', name: 'v' } })
    expect(classify('mysql', 'DROP TEMPORARY TABLE IF EXISTS t')).toMatchObject({ action: 'run', kind: 'DROP TABLE' })
  })

  it('refuses data, databases, users, locks, calls and anything it does not know', () => {
    for (const [sql, why] of [
      ['INSERT INTO a VALUES (1)', 'data'],
      ['LOAD DATA INFILE "x" INTO TABLE a', 'data'],
      ['CREATE DATABASE x', 'database'],
      ['USE shop', 'use'],
      ['CREATE USER u', 'users'],
      ['SET PASSWORD = "x"', 'users'],
      ['SET DEFAULT ROLE r TO u', 'users'],
      ['LOCK TABLES a WRITE', 'lock'],
      ['CALL p()', 'call'],
      ['START TRANSACTION', 'transaction'],
      ['FLUSH TABLES', 'unknown'],
      ['SET GLOBAL max_connections = 9', 'global-set'],
      ['SET @@PERSIST.max_connections = 9', 'global-set']
    ])
      expect(classify('mysql', sql), sql).toMatchObject({ action: 'refuse', why })
  })

  // Real run: a table made from a query copies rows, so it is a data statement, though it starts CREATE TABLE
  it('refuses a table made from a query, and keeps one made like another', () => {
    for (const sql of ['CREATE TABLE t AS SELECT * FROM orders', 'CREATE TABLE t SELECT id FROM orders', 'CREATE TABLE t (id INT) SELECT id FROM orders', 'CREATE TABLE t (id INT) AS WITH x AS (SELECT 1) SELECT * FROM x'])
      expect(classify('mysql', sql), sql).toMatchObject({ action: 'refuse', why: 'data' })
    expect(classify('mysql', 'CREATE TABLE t LIKE orders')).toMatchObject({ action: 'run', kind: 'CREATE TABLE' })
    expect(classify('mysql', 'CREATE TABLE t (a INT, b INT AS (a * 2) STORED)')).toMatchObject({ action: 'run' })
  })

  it('skips grants and the GTID and binary log settings mysqldump writes', () => {
    expect(classify('mysql', 'GRANT SELECT ON shop.* TO u')).toMatchObject({ action: 'skip', why: 'grant' })
    expect(classify('mysql', "SET @@GLOBAL.GTID_PURGED=/*!80000 '+'*/ '3E11FA47-71CA-11E1-9E33-C80AA9429562:1-5'")).toMatchObject({ action: 'skip', why: 'gtid' })
    expect(classify('mysql', 'SET @@SESSION.SQL_LOG_BIN= 0')).toMatchObject({ action: 'skip', why: 'binlog' })
    expect(classify('mysql', 'SET @MYSQLDUMP_TEMP_LOG_BIN = @@SESSION.SQL_LOG_BIN')).toMatchObject({ action: 'run' })
    expect(classify('mysql', "SET NAMES utf8mb4, @a = 1, time_zone = '+00:00'")).toMatchObject({ action: 'run', kind: 'SET' })
  })

  it('removes a DEFINER from mysqldump’s routines, triggers and views, and only there', () => {
    const proc = "/*!50003 CREATE*/ /*!50020 DEFINER=`root`@`localhost`*/ /*!50003 PROCEDURE `p`()\nBEGIN SELECT 'DEFINER=x'; END */"
    expect(classify('mysql', proc)).toMatchObject({
      action: 'run',
      kind: 'CREATE PROCEDURE',
      definerRemoved: true,
      text: "/*!50003 CREATE*/ /*!50003 PROCEDURE `p`()\nBEGIN SELECT 'DEFINER=x'; END */"
    })
    const view = '/*!50001 CREATE ALGORITHM=UNDEFINED */\n/*!50013 DEFINER=`app`@`%` SQL SECURITY DEFINER */\n/*!50001 VIEW `v` AS select 1 AS `1` */'
    expect(classify('mysql', view)).toMatchObject({
      kind: 'CREATE VIEW',
      definerRemoved: true,
      text: '/*!50001 CREATE ALGORITHM=UNDEFINED */\n/*!50013 SQL SECURITY DEFINER */\n/*!50001 VIEW `v` AS select 1 AS `1` */'
    })
    expect(classify('mysql', 'CREATE DEFINER=CURRENT_USER TRIGGER t BEFORE INSERT ON a FOR EACH ROW SET NEW.x = 1')).toMatchObject({
      kind: 'CREATE TRIGGER',
      text: 'CREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW SET NEW.x = 1'
    })
    expect(classify('mysql', "CREATE DEFINER='app'@'%' FUNCTION f() RETURNS INT DETERMINISTIC RETURN 1")).toMatchObject({ kind: 'CREATE FUNCTION', text: 'CREATE FUNCTION f() RETURNS INT DETERMINISTIC RETURN 1' })
    expect(classify('mysql', 'CREATE TABLE definer (DEFINER INT)')).toMatchObject({ definerRemoved: false, text: 'CREATE TABLE definer (DEFINER INT)' })
  })

  it('names what a statement drops', () => {
    expect(classify('mysql', 'DROP TABLE IF EXISTS `orders`, shop2.`items`').drops).toEqual([
      { what: 'table', schema: null, name: 'orders', cascade: false },
      { what: 'table', schema: 'shop2', name: 'items', cascade: false }
    ])
    expect(classify('mysql', 'ALTER TABLE a DROP COLUMN b, DROP INDEX i, DROP c, DROP PARTITION p1, p2').drops).toEqual([
      { what: 'column', schema: null, name: 'a', column: 'b', cascade: false },
      { what: 'column', schema: null, name: 'a', column: 'c', cascade: false },
      { what: 'partition', schema: null, name: 'a', partition: 'p1', cascade: false },
      { what: 'partition', schema: null, name: 'a', partition: 'p2', cascade: false }
    ])
    expect(classify('mysql', 'ALTER TABLE a ADD COLUMN x INT, DROP FOREIGN KEY fk, DROP PRIMARY KEY').drops).toEqual([])
  })
})

describe('classifying PostgreSQL statements', () => {
  it('runs what pg_dump writes', () => {
    for (const sql of [
      'SET statement_timeout = 0',
      "SELECT pg_catalog.set_config('search_path', '', false)",
      'CREATE SCHEMA app',
      'CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public',
      'ALTER SEQUENCE app.s OWNED BY app.t.id',
      "COMMENT ON TABLE app.t IS 'x'",
      'CREATE UNIQUE INDEX i ON app.t USING btree (a)',
      'CREATE OR REPLACE FUNCTION app.f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
      'CREATE MATERIALIZED VIEW app.m AS SELECT 1 WITH NO DATA',
      'CREATE CONSTRAINT TRIGGER t AFTER INSERT ON app.t DEFERRABLE FOR EACH ROW EXECUTE FUNCTION app.f()'
    ])
      expect(classify('postgres', sql), sql).toMatchObject({ action: 'run' })
    expect(classify('postgres', "SELECT pg_catalog.set_config('search_path', '', false)").kind).toBe('SET')
    expect(classify('postgres', 'CREATE MATERIALIZED VIEW app.m AS SELECT 1').kind).toBe('CREATE MATERIALIZED VIEW')
  })

  it('skips ownership and grants, refuses what cannot run in a transaction or is not structure', () => {
    expect(classify('postgres', 'ALTER TABLE app.t OWNER TO alice')).toMatchObject({ action: 'skip', why: 'owner' })
    expect(classify('postgres', 'ALTER FUNCTION app.f(integer) OWNER TO alice')).toMatchObject({ action: 'skip', why: 'owner' })
    expect(classify('postgres', 'ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT SELECT ON TABLES TO r')).toMatchObject({ action: 'skip', why: 'default-privileges' })
    expect(classify('postgres', 'REVOKE ALL ON SCHEMA app FROM PUBLIC')).toMatchObject({ action: 'skip', why: 'grant' })
    for (const [sql, why] of [
      ['CREATE INDEX CONCURRENTLY i ON t (a)', 'concurrently'],
      ['DROP INDEX CONCURRENTLY i', 'concurrently'],
      ['VACUUM t', 'not-in-transaction'],
      ['CREATE TABLESPACE x LOCATION $$/x$$', 'not-in-transaction'],
      ['ALTER SYSTEM SET work_mem = 1', 'not-in-transaction'],
      ['REFRESH MATERIALIZED VIEW m', 'data'],
      ['COPY t FROM stdin', 'data'],
      ['SELECT 1', 'data'],
      ["SELECT pg_catalog.set_config('search_path', '', false), 1", 'data'],
      ['DO $$ BEGIN END $$', 'unknown'],
      ['COMMIT', 'transaction'],
      ['SET TRANSACTION ISOLATION LEVEL SERIALIZABLE', 'transaction'],
      ['SET ROLE admin', 'users'],
      ['SET SESSION AUTHORIZATION admin', 'users'],
      ['CREATE ROLE r', 'users'],
      ['CREATE DATABASE x', 'database'],
      ['CREATE POLICY p ON t USING (true)', 'unknown']
    ])
      expect(classify('postgres', sql), sql).toMatchObject({ action: 'refuse', why })
  })

  it('refuses a table made from a query unless it is made WITH NO DATA', () => {
    for (const sql of ['CREATE TABLE app.t AS SELECT * FROM app.orders', 'CREATE TABLE t AS TABLE app.orders', 'CREATE TABLE t AS VALUES (1)', 'CREATE UNLOGGED TABLE t (a) AS SELECT 1'])
      expect(classify('postgres', sql), sql).toMatchObject({ action: 'refuse', why: 'data' })
    expect(classify('postgres', 'CREATE TABLE t AS SELECT * FROM app.orders WITH NO DATA')).toMatchObject({ action: 'run', kind: 'CREATE TABLE' })
    expect(classify('postgres', 'CREATE TABLE t (a int GENERATED ALWAYS AS (1) STORED)')).toMatchObject({ action: 'run' })
  })

  it('folds unquoted names, keeps quoted ones, and reads search_path settings', () => {
    expect(classify('postgres', 'DROP TABLE IF EXISTS App."Orders", items CASCADE').drops).toEqual([
      { what: 'table', schema: 'app', name: 'Orders', cascade: true },
      { what: 'table', schema: null, name: 'items', cascade: true }
    ])
    expect(classify('postgres', 'DROP SCHEMA IF EXISTS old CASCADE').drops).toEqual([{ what: 'schema', schema: null, name: 'old', cascade: true }])
    expect(classify('postgres', 'ALTER TABLE ONLY app.t DROP COLUMN IF EXISTS note, ALTER COLUMN a DROP DEFAULT').drops).toEqual([{ what: 'column', schema: 'app', name: 't', column: 'note', cascade: false }])
    expect(classify('postgres', 'SET search_path TO app, public').searchPath).toBe('app')
    // Final review: in SET a string literal is one name, exact; "$user" names no schema here; the default path starts
    // at public
    expect(classify('postgres', "SET search_path = 'App', public").searchPath).toBe('App')
    expect(classify('postgres', 'SET search_path = "$user", app').searchPath).toBe('app')
    expect(classify('postgres', 'SET search_path TO DEFAULT').searchPath).toBe('public')
    expect(classify('postgres', 'RESET search_path').searchPath).toBe('public')
    expect(classify('postgres', 'RESET ALL').searchPath).toBe('public')
    expect(classify('postgres', "SELECT pg_catalog.set_config('search_path', '\"$user\", public', false)").searchPath).toBe('public')
    expect(classify('postgres', "SELECT pg_catalog.set_config('search_path', '', false)").searchPath).toBeNull()
    expect(classify('postgres', "SELECT pg_catalog.set_config('search_path', '\"Billing\", public', false)").searchPath).toBe('Billing')
    expect(classify('postgres', 'SET statement_timeout = 0').searchPath).toBeUndefined()
  })

  it('skips \\restrict and refuses other backslash commands', () => {
    expect(classifyMeta('\\unrestrict abc')).toMatchObject({ action: 'skip', why: 'meta' })
    expect(classifyMeta('\\restrict abc')).toMatchObject({ action: 'skip', why: 'meta' })
    expect(classifyMeta('\\connect other')).toMatchObject({ action: 'refuse', why: 'meta' })
  })
})

// Final review: where the classifier read a statement differently from the server, a data change ran under a schema
// label. Each input here is read the way the server reads it.
describe('reading a statement as the server reads it', () => {
  it('reads a MySQL versioned comment above the server as a comment, and MariaDB’s /*M! always', () => {
    expect(classify('mysql', '/*!99999 CREATE TABLE z */ DELETE FROM orders', { mysqlVersion: 80413 })).toMatchObject({ action: 'refuse', why: 'data' })
    expect(classify('mysql', '/*M!100100 CREATE TABLE z */ DELETE FROM orders', { mysqlVersion: 80413 })).toMatchObject({ action: 'refuse', why: 'data' })
    expect(classify('mysql', '/*!40101 SET NAMES utf8mb4 */', { mysqlVersion: 80413 })).toMatchObject({ action: 'run', kind: 'SET' })
    expect(classify('mysql', '/*!80413 CREATE TABLE z (id INT) */', { mysqlVersion: 80413 })).toMatchObject({ action: 'run', kind: 'CREATE TABLE' })
    expect(classify('mysql', '/*! CREATE TABLE z (id INT) */', { mysqlVersion: 80413 })).toMatchObject({ action: 'run', kind: 'CREATE TABLE' })
  })

  it('ends a line comment at a carriage return, as the server does', () => {
    expect(classify('postgres', "SELECT pg_catalog.set_config('search_path', '', false) --\r, wipe()")).toMatchObject({ action: 'refuse', why: 'data' })
    expect(classify('postgres', 'DROP TABLE a --\r, b').drops.map((d: { name: string }) => d.name)).toEqual(['a', 'b'])
    expect(classify('mysql', 'CREATE TABLE z (id INT) -- \r SELECT * FROM orders')).toMatchObject({ action: 'refuse', why: 'data' })
  })

  it('refuses a SET that changes how strings are read', () => {
    for (const sql of ['SET standard_conforming_strings = off', 'SET standard_conforming_strings TO false', "SET standard_conforming_strings = '0'", "SELECT pg_catalog.set_config('standard_conforming_strings', 'off', false)"])
      expect(classify('postgres', sql), sql).toMatchObject({ action: 'refuse', why: 'string-mode' })
    expect(classify('postgres', 'SET standard_conforming_strings = on')).toMatchObject({ action: 'run' })
    for (const sql of ["SET sql_mode = 'NO_BACKSLASH_ESCAPES'", "SET SESSION sql_mode = 'STRICT_TRANS_TABLES,ANSI_QUOTES'", "SET sql_mode = 'ANSI'", "SET @m = 'no_backslash_escapes'"])
      expect(classify('mysql', sql), sql).toMatchObject({ action: 'refuse', why: 'string-mode' })
    expect(classify('mysql', "SET sql_mode = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES'")).toMatchObject({ action: 'run' })
  })

  it('reads a dollar tag with letters past ASCII', () => {
    expect(classify('postgres', 'ALTER TABLE t ADD COLUMN c text DEFAULT $ä$ /* $ä$, DROP COLUMN important -- */').drops).toEqual([{ what: 'column', schema: null, name: 't', column: 'important', cascade: false }])
  })

  it('refuses a MySQL SET that evaluates something', () => {
    expect(classify('mysql', 'SET @x = wipe()')).toMatchObject({ action: 'refuse', why: 'set-expression' })
    expect(classify('mysql', 'SET sql_mode = (SELECT 1)')).toMatchObject({ action: 'refuse', why: 'set-expression' })
    expect(classify('mysql', 'SET @OLD_SQL_MODE = @@SESSION.sql_mode')).toMatchObject({ action: 'run' })
  })

  it('refuses the ALTER TABLE actions that move or empty rows, and a table made from a query in parentheses', () => {
    for (const sql of ['ALTER TABLE orders TRUNCATE PARTITION p0', 'ALTER TABLE orders DISCARD TABLESPACE', 'ALTER TABLE orders IMPORT TABLESPACE', 'ALTER TABLE orders EXCHANGE PARTITION p0 WITH TABLE o2', 'CREATE TABLE t (SELECT * FROM orders)', 'CREATE TABLE t (id INT) (SELECT 1 AS id)', 'CREATE TABLE t ((SELECT 1))'])
      expect(classify('mysql', sql), sql).toMatchObject({ action: 'refuse', why: 'data' })
    expect(classify('mysql', 'ALTER TABLE orders REORGANIZE PARTITION p0 INTO (PARTITION p1 VALUES LESS THAN (10))')).toMatchObject({ action: 'run' })
  })

  it('skips events: they run statements of their own on a schedule', () => {
    for (const sql of ['CREATE EVENT e ON SCHEDULE AT CURRENT_TIMESTAMP DO DELETE FROM orders', 'DROP EVENT IF EXISTS e', 'ALTER EVENT e DISABLE', '/*!50106 CREATE*/ /*!50117 DEFINER=`root`@`%`*/ /*!50106 EVENT `nightly` ON SCHEDULE EVERY 1 DAY DO DELETE FROM orders WHERE 1 = 0 */'])
      expect(classify('mysql', sql), sql).toMatchObject({ action: 'skip', why: 'event' })
  })

  it('counts OWNER TO only as an action of its own, and refuses one mixed with other actions', () => {
    expect(classify('postgres', 'ALTER TABLE t RENAME owner TO x')).toMatchObject({ action: 'run' })
    expect(classify('postgres', 'ALTER TABLE t RENAME COLUMN owner TO x')).toMatchObject({ action: 'run' })
    expect(classify('postgres', 'ALTER TYPE t RENAME ATTRIBUTE owner TO x')).toMatchObject({ action: 'run' })
    expect(classify('postgres', 'ALTER FUNCTION app.f(integer, text) OWNER TO alice')).toMatchObject({ action: 'skip', why: 'owner' })
    expect(classify('postgres', 'ALTER TABLE t OWNER TO x, ADD COLUMN y int')).toMatchObject({ action: 'refuse', why: 'owner-mixed' })
  })
})

describe('quoting a name', () => {
  it('quotes as each dialect does, doubling the quote', () => {
    expect(quoteName('mysql', 'a`b')).toBe('`a``b`')
    expect(quoteName('postgres', 'a"b')).toBe('"a""b"')
  })
})
