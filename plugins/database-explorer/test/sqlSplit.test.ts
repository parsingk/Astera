// Splitting a .sql file into statements as `mysql` and `psql` read it (schema export and import design, "Splitting"):
// a terminator inside a string, an identifier, a comment or a function body never ends a statement.
import { describe, it, expect } from 'vitest'

const { splitSql } = await import('../lib/sqlSplit.mjs')
const texts = (r: { statements: Array<{ text: string }> }) => r.statements.map((s) => s.text)
const BOM = String.fromCharCode(0xfeff)

describe('splitting a MySQL file', () => {
  it('keeps a ; inside strings, identifiers and comments, and drops the comments before a statement', () => {
    const r = splitSql('mysql', "-- a ; comment\nCREATE TABLE `a;b` (c VARCHAR(9) DEFAULT 'it\\'s; ok' /* x; */); # y;\nSET @x = \"q;\"")
    expect(texts(r)).toEqual(["CREATE TABLE `a;b` (c VARCHAR(9) DEFAULT 'it\\'s; ok' /* x; */)", 'SET @x = "q;"'])
    expect(r.statements.map((s: { line: number }) => s.line)).toEqual([2, 3])
  })

  it('reads --x as no comment, as mysql does', () => {
    expect(texts(splitSql('mysql', 'SELECT 1--1;'))).toEqual(['SELECT 1--1'])
  })

  it('follows DELIMITER lines and says the delimiter of each statement', () => {
    const r = splitSql('mysql', 'DELIMITER ;;\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END ;;\ndelimiter ;\nSET @a = 1;')
    expect(r.statements).toEqual([
      { text: 'CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END', line: 2, delimiter: ';;' },
      { text: 'SET @a = 1', line: 4, delimiter: ';' }
    ])
  })

  it('keeps executable comments as statement text', () => {
    expect(texts(splitSql('mysql', '/*!40101 SET NAMES utf8mb4 */;\n/*!50001 CREATE VIEW v AS SELECT 1 */;'))).toEqual(['/*!40101 SET NAMES utf8mb4 */', '/*!50001 CREATE VIEW v AS SELECT 1 */'])
  })

  it('reads a Windows file: BOM, CRLF, a delimiter line ending in CR', () => {
    const r = splitSql('mysql', `${BOM}-- head\r\nDELIMITER ;;\r\nCREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW SET NEW.x = 1;;\r\nDELIMITER ;\r\nSET @b = 2;\r\n`)
    expect(r.statements.map((s: { text: string; line: number; delimiter: string }) => [s.text, s.line, s.delimiter])).toEqual([
      ['CREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW SET NEW.x = 1', 3, ';;'],
      ['SET @b = 2', 5, ';']
    ])
  })

  it('runs a last statement with no terminator, and names a string left open', () => {
    expect(texts(splitSql('mysql', 'SET @a = 1;\nSET @b = 2'))).toEqual(['SET @a = 1', 'SET @b = 2'])
    expect(splitSql('mysql', "SET @a = 1;\nSET @b = 'open").problems).toEqual([{ line: 2, why: 'unclosed-string' }])
  })

  it('names an identifier and a comment left open', () => {
    expect(splitSql('mysql', 'CREATE TABLE `open (a INT);').problems).toEqual([{ line: 1, why: 'unclosed-identifier' }])
    expect(splitSql('mysql', 'SET @a = 1;\n\n/* never closed').problems).toEqual([{ line: 3, why: 'unclosed-comment' }])
  })
})

describe('splitting a PostgreSQL file', () => {
  it('keeps dollar-quoted bodies whole, nested tags included, and does not read $1 as a quote', () => {
    const fn = 'CREATE FUNCTION f(int) RETURNS text LANGUAGE plpgsql AS $body$ BEGIN RETURN $$a;b$$ || $1; END $body$'
    expect(texts(splitSql('postgres', `${fn};\nSELECT $1;`))).toEqual([fn, 'SELECT $1'])
  })

  it('reads E strings with backslash escapes, plain strings without, nested comments', () => {
    const r = splitSql('postgres', "COMMENT ON TABLE t IS E'it\\'s; fine';\nCOMMENT ON TABLE u IS 'a\\';\n/* x /* y; */ z; */ SET a = 1;")
    expect(texts(r)).toEqual(["COMMENT ON TABLE t IS E'it\\'s; fine'", "COMMENT ON TABLE u IS 'a\\'", 'SET a = 1'])
  })

  it('takes backslash commands out as metas, with their lines', () => {
    const r = splitSql('postgres', '\\restrict abc\nSET a = 1;\n\\unrestrict abc\n')
    expect(r.metas).toEqual([
      { text: '\\restrict abc', line: 1 },
      { text: '\\unrestrict abc', line: 3 }
    ])
    expect(texts(r)).toEqual(['SET a = 1'])
  })

  // Final review: PostgreSQL takes letters past ASCII in a dollar tag
  it('reads a dollar tag with letters past ASCII', () => {
    expect(texts(splitSql('postgres', 'SELECT $ä$ ; $ä$;\nSET a = 1;'))).toEqual(['SELECT $ä$ ; $ä$', 'SET a = 1'])
  })

  // Final review: a 5 MiB file of `a;` held 2.6 million statements in memory before the limit refused it
  it('stops after the statements asked for, and says there were more', () => {
    const r = splitSql('mysql', 'SET @a = 1;'.repeat(50), { max: 10 })
    expect(r.statements).toHaveLength(10)
    expect(r.more).toBe(true)
    expect(splitSql('mysql', 'SET @a = 1;'.repeat(5), { max: 10 }).more).toBe(false)
  })

  it('names a dollar quote left open at the line it opened', () => {
    expect(splitSql('postgres', 'SET a = 1;\nCREATE FUNCTION f() RETURNS int AS $$ SELECT 1').problems).toEqual([{ line: 2, why: 'unclosed-dollar' }])
  })

  it('counts the lines of strings and comments that span several, and reads a quoted identifier with a ; in it', () => {
    const r = splitSql('postgres', "COMMENT ON TABLE t IS 'one\ntwo';\n-- note\nCREATE TABLE \"a;b\" (x int);")
    expect(r.statements.map((s: { text: string; line: number }) => [s.text, s.line])).toEqual([
      ["COMMENT ON TABLE t IS 'one\ntwo'", 1],
      ['CREATE TABLE "a;b" (x int)', 4]
    ])
  })
})
