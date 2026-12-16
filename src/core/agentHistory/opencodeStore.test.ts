import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listOpencodeSessions, opencodeDbPath, opencodeLastAnswer, readOpencodeSession } from './opencodeStore'

let dir: string
let dbPath: string
beforeEach(async () => {
  dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'astera-oc-'))
  dbPath = path.join(dir, 'opencode.db')
})
afterEach(async () => {
  await fs.promises.rm(dir, { recursive: true, force: true })
})

const J = JSON.stringify

function v2(db: DatabaseSync): void {
  db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER, time_archived INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, session_id TEXT, type TEXT, data TEXT, PRIMARY KEY (message_id, ordinal))`)
}
function v1(db: DatabaseSync): void {
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER, time_archived INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)`)
}

function seedV2(): void {
  const db = new DatabaseSync(dbPath)
  v2(db)
  db.exec('BEGIN') // one transaction: a commit per row is what made these seeds slow
  const s = db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)')
  s.run('ses_a', null, 'F:/a/b', 'Title A', 1796871072832, null)
  s.run('ses_arch', null, 'F:/a/c', 'archived', 1796871072000, 1796871073000)
  s.run('ses_child', 'ses_a', 'F:/a/d', 'child', 1796871072000, null)
  s.run('ses_notitle', null, 'C:/x', '', 1796871000000, null)
  const m = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)')
  m.run('msg_1', 'ses_a', 'user', 1, 1796871000000, 0, J({ text: 'hello' }))
  m.run('msg_2', 'ses_a', 'assistant', 2, 1796871001000, 0, J({ content: [] }))
  m.run('msg_3', 'ses_a', 'idle', 3, 1796871002000, 0, J({ outcome: 'succeeded' }))
  m.run('msg_4', 'ses_a', 'user', 4, 1796871003000, 0, J({ text: 'again' }))
  m.run('msg_5', 'ses_a', 'assistant', 5, 1796871004000, 0, J({}))
  const p = db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?)')
  p.run('msg_2', 0, 'ses_a', 'reasoning', J({ text: 'thinking' }))
  p.run('msg_2', 2, 'ses_a', 'text', J({ text: 'second part' }))
  p.run('msg_2', 1, 'ses_a', 'text', J({ text: 'first part' }))
  p.run('msg_5', 0, 'ses_a', 'tool', J({ name: 'shell' }))
  db.exec('COMMIT')
  db.close()
}

describe('opencodeDbPath', () => {
  it('uses an absolute OPENCODE_DB as it is', () => {
    expect(opencodeDbPath({ OPENCODE_DB: 'C:\\x\\a.db' }, 'h')).toBe('C:\\x\\a.db')
  })
  it('puts a relative OPENCODE_DB in the data folder of XDG_DATA_HOME', () => {
    expect(opencodeDbPath({ OPENCODE_DB: 'b.db', XDG_DATA_HOME: 'F:\\d' }, 'h')).toBe(path.join('F:\\d', 'opencode', 'b.db'))
  })
  it('defaults to ~/.local/share/opencode/opencode.db', () => {
    expect(opencodeDbPath({}, 'h')).toBe(path.join('h', '.local', 'share', 'opencode', 'opencode.db'))
  })
})

describe('2.x store', () => {
  it('lists live top-level sessions', async () => {
    seedV2()
    const list = await listOpencodeSessions(dbPath)
    expect(list.map((c) => c.id)).toEqual(['ses_a', 'ses_notitle'])
    const a = list[0]
    expect(a).toMatchObject({ kind: 'opencode', store: 'opencode-v2', title: 'Title A', updatedAt: new Date(1796871072832).toISOString() })
    expect(a.folder).toBe(process.platform === 'win32' ? 'F:\\a\\b' : 'F:/a/b')
    expect(list[1].title).toBe('ses_notitle')
  })

  it('titles an untitled conversation by its first user message on one line, cut at 80 characters, else its id', async () => {
    const db = new DatabaseSync(dbPath)
    v2(db)
    db.exec('BEGIN') // one transaction: a commit per row is what made these seeds slow
    const s = db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)')
    s.run('ses_blank', null, 'C:/x', '  ', 5, null)
    s.run('ses_long', null, 'C:/x', null, 4, null)
    s.run('ses_none', null, 'C:/x', '', 3, null)
    const m = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)')
    m.run('m1', 'ses_blank', 'assistant', 1, 1, 0, J({}))
    m.run('m2', 'ses_blank', 'user', 2, 2, 0, J({ text: '  fix the\n  bug\there ' }))
    m.run('m3', 'ses_blank', 'user', 3, 3, 0, J({ text: 'second' }))
    m.run('m4', 'ses_long', 'user', 1, 1, 0, J({ text: 'x'.repeat(100) }))
    db.exec('COMMIT')
    db.close()
    const t = Object.fromEntries((await listOpencodeSessions(dbPath)).map((c) => [c.id, c.title]))
    expect(t).toEqual({ ses_blank: 'fix the bug here', ses_long: `${'x'.repeat(80)}…`, ses_none: 'ses_none' })
  })

  it('never cuts a title through an emoji, and the platform passed in decides the folder separators', async () => {
    const db = new DatabaseSync(dbPath)
    v2(db)
    db.exec('BEGIN') // one transaction: a commit per row is what made these seeds slow
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)').run('ses_emoji', null, 'C:/x/y', '', 5, null)
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run('m1', 'ses_emoji', 'user', 1, 1, 0, J({ text: `${'x'.repeat(79)}\u{1F600}tail` }))
    db.exec('COMMIT')
    db.close()
    const [c] = await listOpencodeSessions(dbPath, { platform: 'linux' })
    expect(c.title).not.toMatch(/[\uD800-\uDBFF]…?$/)
    expect(c.title).toBe(`${'x'.repeat(79)}…`)
    expect(c.folder).toBe('C:/x/y')
    expect((await listOpencodeSessions(dbPath, { platform: 'win32' }))[0].folder).toBe('C:\\x\\y')
  })

  it('still lists its rows under their ids when the first-message query fails', async () => {
    const db = new DatabaseSync(dbPath)
    v2(db)
    db.exec('BEGIN') // one transaction: a commit per row is what made these seeds slow
    db.exec('DROP TABLE session_message')
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)').run('ses_x', null, 'C:/x', '', 5, null)
    db.exec('COMMIT')
    db.close()
    expect((await listOpencodeSessions(dbPath)).map((c) => c.title)).toEqual(['ses_x'])
  })

  it('reads user text from the message and assistant text from its text parts in order', async () => {
    seedV2()
    const t = await readOpencodeSession(dbPath, 'ses_a', 50)
    expect(t.truncated).toBe(false)
    expect(t.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'hello'], ['assistant', 'first part\nsecond part'], ['user', 'again']
    ])
    const cut = await readOpencodeSession(dbPath, 'ses_a', 1)
    expect(cut.messages.map((m) => m.text)).toEqual(['again'])
    expect(cut.truncated).toBe(true)
  })

  it('takes the last answer from the last assistant message, null when it has no text', async () => {
    seedV2()
    expect(await opencodeLastAnswer(dbPath, 'ses_a')).toBeNull() // msg_5 only ran a tool
    const db = new DatabaseSync(dbPath)
    db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?)').run('msg_5', 1, 'ses_a', 'text', J({ text: 'done' }))
    db.close()
    expect(await opencodeLastAnswer(dbPath, 'ses_a')).toBe('done')
    expect(await opencodeLastAnswer(dbPath, 'ses_none')).toBeNull()
  })
})

describe('1.x store', () => {
  it('lists sessions and joins text parts to the message role', async () => {
    const db = new DatabaseSync(dbPath)
    v1(db)
    db.exec('BEGIN') // one transaction: a commit per row is what made these seeds slow
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)').run('ses_o', null, 'F:/old', 'Old one', 1796871072832, null)
    const m = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
    m.run('msg_1', 'ses_o', 1000, 0, J({ role: 'user' }))
    m.run('msg_2', 'ses_o', 2000, 0, J({ role: 'assistant' }))
    const p = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
    p.run('prt_1', 'msg_1', 'ses_o', 1000, 0, J({ type: 'text', text: 'question' }))
    p.run('prt_2', 'msg_2', 'ses_o', 2000, 0, J({ type: 'step-start' }))
    p.run('prt_3', 'msg_2', 'ses_o', 2001, 0, J({ type: 'text', text: 'one' }))
    p.run('prt_4', 'msg_2', 'ses_o', 2002, 0, J({ type: 'text', text: 'two' }))
    db.exec('COMMIT')
    db.close()
    const list = await listOpencodeSessions(dbPath)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ store: 'opencode-v1', id: 'ses_o', title: 'Old one' })
    const t = await readOpencodeSession(dbPath, 'ses_o', 10)
    expect(t.messages.map((x) => [x.role, x.text])).toEqual([['user', 'question'], ['assistant', 'one\ntwo']])
    expect(await opencodeLastAnswer(dbPath, 'ses_o')).toBe('one\ntwo')
  })
})

describe('mixed and unknown stores', () => {
  it('reads v2 only when both table sets exist', async () => {
    seedV2()
    const db = new DatabaseSync(dbPath)
    v1(db)
    db.exec('BEGIN') // one transaction: a commit per row is what made these seeds slow
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)').run('ses_legacy', null, 'F:/old', 'legacy', 1796871072832, null)
    db.exec('COMMIT')
    db.close()
    const list = await listOpencodeSessions(dbPath)
    expect(list.every((c) => c.store === 'opencode-v2')).toBe(true)
    expect(list.map((c) => c.id)).not.toContain('ses_legacy')
  })

  // Final re-review N1: a store this reader cannot read says nothing about the conversations it holds, so it is not "none"
  it('rejects for a db with neither, naming it', async () => {
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE other (x INTEGER)')
    db.close()
    await expect(listOpencodeSessions(dbPath)).rejects.toThrow(/opencode\.db has no session tables this reader knows/)
  })

  it('rejects for a db that cannot be read', async () => {
    fs.writeFileSync(dbPath, 'this is not a database, just text that is long enough to look like a header'.repeat(20))
    await expect(listOpencodeSessions(dbPath)).rejects.toThrow(/could not read opencode\.db/)
  })

  it('answers [] for a missing db', async () => {
    expect(await listOpencodeSessions(path.join(dir, 'none.db'))).toEqual([])
  })

  it('the session readers tell a db they cannot read through the log they are given, once a read', async () => {
    fs.writeFileSync(dbPath, 'this is not a database, just text that is long enough to look like a header'.repeat(20))
    const logs: string[] = []
    const log = (m: string): void => void logs.push(m)
    expect(await readOpencodeSession(dbPath, 'ses_a', 5, { log })).toEqual({ messages: [], truncated: false })
    expect(await opencodeLastAnswer(dbPath, 'ses_a', { log })).toBeNull()
    expect(logs).toHaveLength(2)
    expect(logs.every((m) => m.includes('opencode.db'))).toBe(true)
  })
})

// The quote is this turn's answer or nothing: an earlier turn's answer posted as "응답 완료" reads as this one's.
describe('opencodeLastAnswer stops at the newest question', () => {
  type Msg = { role: 'user' | 'assistant'; text?: string; tool?: boolean }
  function turnsV2(msgs: Msg[]): void {
    const db = new DatabaseSync(dbPath)
    v2(db)
    db.exec('BEGIN') // one transaction: a commit per row is what made these seeds slow
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)').run('ses_t', null, 'C:/x', 'T', 1, null)
    const m = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)')
    const p = db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?)')
    msgs.forEach((x, i) => {
      m.run(`msg_${i}`, 'ses_t', x.role, i + 1, 1000 + i, 0, J(x.role === 'user' ? { text: x.text } : {}))
      if (x.tool) p.run(`msg_${i}`, 0, 'ses_t', 'tool', J({ name: 'shell' }))
      if (x.role === 'assistant' && x.text) p.run(`msg_${i}`, 1, 'ses_t', 'text', J({ text: x.text }))
    })
    db.exec('COMMIT')
    db.close()
  }
  function turnsV1(msgs: Msg[]): void {
    const db = new DatabaseSync(dbPath)
    v1(db)
    db.exec('BEGIN') // one transaction: a commit per row is what made these seeds slow
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)').run('ses_t', null, 'C:/x', 'T', 1, null)
    const m = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
    const p = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
    msgs.forEach((x, i) => {
      m.run(`msg_${i}`, 'ses_t', 1000 + i, 0, J({ role: x.role }))
      if (x.tool) p.run(`prt_${i}_t`, `msg_${i}`, 'ses_t', 1000 + i, 0, J({ type: 'tool' }))
      if (x.text) p.run(`prt_${i}_x`, `msg_${i}`, 'ses_t', 1000 + i, 0, J({ type: 'text', text: x.text }))
    })
    db.exec('COMMIT')
    db.close()
  }

  it('is null for a stored question with no answer after it, not the answer before it (2.x and 1.x)', async () => {
    const msgs: Msg[] = [{ role: 'user', text: 'one' }, { role: 'assistant', text: 'answer one' }, { role: 'user', text: 'two' }]
    turnsV2(msgs)
    expect(await opencodeLastAnswer(dbPath, 'ses_t')).toBeNull()
    await fs.promises.rm(dbPath, { force: true })
    turnsV1(msgs)
    expect(await opencodeLastAnswer(dbPath, 'ses_t')).toBeNull()
  })
  it('is null when turn 2 only ran tools after a turn-1 answer', async () => {
    turnsV2([{ role: 'user', text: 'one' }, { role: 'assistant', text: 'answer one' }, { role: 'user', text: 'two' }, { role: 'assistant', tool: true }])
    expect(await opencodeLastAnswer(dbPath, 'ses_t')).toBeNull()
  })
  it("is turn 2's text once turn 2 is answered", async () => {
    turnsV2([
      { role: 'user', text: 'one' },
      { role: 'assistant', text: 'answer one' },
      { role: 'user', text: 'two' },
      { role: 'assistant', tool: true },
      { role: 'assistant', text: 'answer two' }
    ])
    expect(await opencodeLastAnswer(dbPath, 'ses_t')).toBe('answer two')
  })
})

describe('1.x store untitled conversations', () => {
  it('titles them by the first user message, else the id', async () => {
    const db = new DatabaseSync(dbPath)
    v1(db)
    db.exec('BEGIN') // one transaction: a commit per row is what made these seeds slow
    const s = db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)')
    s.run('ses_u', null, 'C:/x', '', 5, null)
    s.run('ses_n', null, 'C:/x', '', 4, null)
    const m = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
    m.run('m0', 'ses_u', 1, 0, J({ role: 'assistant' }))
    m.run('m1', 'ses_u', 2, 0, J({ role: 'user' }))
    m.run('m2', 'ses_u', 3, 0, J({ role: 'user' }))
    const p = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
    p.run('p0', 'm0', 'ses_u', 1, 0, J({ type: 'text', text: 'answer' }))
    p.run('p1', 'm1', 'ses_u', 2, 0, J({ type: 'tool' }))
    p.run('p2', 'm1', 'ses_u', 3, 0, J({ type: 'text', text: 'hello\nthere' }))
    p.run('p3', 'm2', 'ses_u', 4, 0, J({ type: 'text', text: 'later' }))
    db.exec('COMMIT')
    db.close()
    const t = Object.fromEntries((await listOpencodeSessions(dbPath)).map((c) => [c.id, c.title]))
    expect(t).toEqual({ ses_u: 'hello there', ses_n: 'ses_n' })
  })
})
