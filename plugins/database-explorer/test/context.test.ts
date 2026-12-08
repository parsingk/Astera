// Save for agent (PE-05: "Agent Context에 선택된 schema/EXPLAIN/샘플을 전달하기 전 범위와 redaction을 표시한다"): the
// Markdown the panel shows before writing it: no host, user or password, secret-looking columns masked, at most 50 rows.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { context, grid } = loadUi(['lib/grid.js', 'lib/context.js'])

const profile = { name: 'Shop (local)', kind: 'mysql', database: 'shop' }
const schema = {
  tables: [
    {
      name: 'items',
      columns: [
        { name: 'id', type: 'int', nullable: 'NO' },
        { name: 'secret_token', type: 'varchar(64)', nullable: 'YES' }
      ],
      indexes: ['PRIMARY (id)']
    }
  ]
}

describe('the context file for an agent', () => {
  it('writes no host, user or password and masks secret-looking columns', () => {
    const md = context.contextMarkdown({
      profile: { ...profile, host: 'db.internal', user: 'admin', password: 'hunter2' },
      schema,
      plan: '-> Table scan on items',
      rows: { columns: ['id', 'secret_token', 'Email', 'password_hash', 'note'], rows: [['1', 'tok-1', 'a@b.c', '$2y$xx', 'hello | world']] }
    })
    for (const leak of ['db.internal', 'admin', 'hunter2', 'tok-1', 'a@b.c', '$2y$xx']) expect(md, leak).not.toContain(leak)
    expect(md).toContain('# Shop (local)')
    expect(md).toContain('MySQL')
    expect(md).toContain('`items`')
    expect(md).toContain('secret_token')
    expect(md).toContain('-> Table scan on items')
    expect(md).toContain('hello \\| world')
    expect(md).toContain('••••')
  })

  it('keeps at most 50 rows and says how many there were', () => {
    const rows = Array.from({ length: 80 }, (_, i) => [String(i)])
    const md = context.contextMarkdown({ profile, rows: { columns: ['n'], rows } })
    expect(md).toContain('| 49 |')
    expect(md).not.toContain('| 50 |')
    expect(md).toMatch(/50 of 80/)
  })

  // The real run: the rows were those of the page shown, and "of" counted the page, not the result
  it('says how many rows the whole result had', () => {
    const md = context.contextMarkdown({ profile, rows: { columns: ['n'], rows: [['1'], ['2']], total: 5000 } })
    expect(md).toContain('## Rows (2 of 5000)')
  })

  // The real run: a MySQL plan was saved as its values alone, its column names gone
  it('keeps a plan’s column names when it has more than one column', () => {
    expect(context.planText(['QUERY PLAN'], [['Seq Scan on items'], ['  Filter: (id = 3)']])).toBe('Seq Scan on items\n  Filter: (id = 3)')
    expect(context.planText(['id', 'select_type', 'table'], [['1', 'SIMPLE', 'items'], ['2', null, 'x']])).toBe('id\tselect_type\ttable\n1\tSIMPLE\titems\n2\t\tx')
  })

  // Final review M7: a PostgreSQL plan carries the statement's literals ("Filter: (token = '…')")
  it('masks a plan’s string literals', () => {
    expect(context.planText(['QUERY PLAN'], [['Index Scan using t_pkey on t  (cost=0.15..8.17 rows=1)'], ["  Filter: (token = 'abc''d'::text)"]])).toBe(
      "Index Scan using t_pkey on t  (cost=0.15..8.17 rows=1)\n  Filter: (token = '••••'::text)"
    )
  })

  // Final review M7: a binary cell was written as NULL
  it('writes a binary cell by its size, not as NULL', () => {
    expect(context.cellValues([[{ text: '1' }, { text: null }, { text: null, binary: 2048 }]], grid.formatBytes)).toEqual([['1', null, '(binary, 2.0 KiB)']])
  })

  it('fences text holding backticks with a longer fence', () => {
    const md = context.contextMarkdown({ profile, plan: 'a ```` b' })
    expect(md).toContain('`````\na ```` b\n`````')
  })

  it('names a column masked when its name looks secret or personal', () => {
    for (const n of ['password', 'PWD', 'api_secret', 'token', 'apikey', 'pass_hash', 'salt', 'email', 'phone_no']) expect(context.MASKED.test(n), n).toBe(true)
    for (const n of ['id', 'name', 'created_at', 'note']) expect(context.MASKED.test(n), n).toBe(false)
  })
})
