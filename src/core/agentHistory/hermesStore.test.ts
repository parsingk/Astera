// Hermes Agent 1.0.7's store as its stand-in model runs left it on 2026-12-18 (a profile's state.db, cut down to the columns
// read, with values copied from those rows), and its display rules as its source says (persistence/sqlite/conversation).
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HOME_STORES, homeLastAnswer, readHomeTranscript } from './homeStores'

let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-hermes-'))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const CHAT = `local-${'5'.repeat(64)}`
const TUI = `local-${'7'.repeat(64)}`
const STARTED = 1797603204.072368
const at = (s: number): string => new Date((STARTED + s) * 1000).toISOString()

interface Said {
  role: string
  content: string | null
  s: number
  active?: number
  compacted?: number
  summary?: number
  meta?: string
  uid?: string
}

/** The profile's state.db, its sessions and their messages. */
function store(sessions: Array<Record<string, unknown>>, messages: Record<string, Said[]>): void {
  const db = new DatabaseSync(path.join(home, 'state.db'))
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, created_source TEXT, display_name TEXT, title TEXT,
      parent_session_id TEXT, started_at REAL NOT NULL, ended_at REAL, cwd TEXT, message_count INTEGER DEFAULT 0);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT,
      tool_calls TEXT, timestamp REAL NOT NULL, _compressed_summary INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
      compacted INTEGER NOT NULL DEFAULT 0, display_kind TEXT, display_metadata TEXT, message_uid TEXT)`)
  const s = db.prepare('INSERT INTO sessions (id, source, created_source, display_name, title, parent_session_id, started_at, ended_at, cwd, message_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  for (const r of sessions) s.run(r.id as string, (r.source as string) ?? 'local', (r.created_source as string) ?? null, null, (r.title as string) ?? null, (r.parent as string) ?? null, (r.started as number) ?? STARTED, STARTED + 600, (r.cwd as string) ?? 'F:/astera-work/scratch/hermes/work', 0)
  const m = db.prepare('INSERT INTO messages (session_id, role, content, timestamp, active, compacted, _compressed_summary, display_metadata, message_uid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  for (const [id, list] of Object.entries(messages))
    for (const x of list) m.run(id, x.role, x.content, STARTED + x.s, x.active ?? 1, x.compacted ?? 0, x.summary ?? 0, x.meta ?? null, x.uid ?? null)
  db.close()
}

const said = async (id: string): Promise<string[]> => (await readHomeTranscript('hermes', home, id, 100)).messages.map((m) => `${m.role}: ${m.text}`)

describe('Hermes Agent', () => {
  it('lists a chat\u2019s and a terminal\u2019s conversations, saying which opened each, and leaves out a sub-agent\u2019s and one nothing was asked in', async () => {
    store(
      [
        { id: CHAT, created_source: 'acp', title: 'PONG: hello there' },
        { id: TUI, created_source: 'tui', started: STARTED + 800, cwd: 'F:\\astera-work\\scratch\\hermes\\work' },
        { id: `local-${'8'.repeat(64)}`, created_source: 'acp', parent: CHAT, title: 'a sub-agent' },
        { id: `local-${'9'.repeat(64)}`, source: 'tui', created_source: 'tui', started: STARTED + 900 }
      ],
      {
        [CHAT]: [{ role: 'user', content: 'hello there', s: 14.6 }, { role: 'assistant', content: 'PONG: hello there', s: 22 }],
        [TUI]: [{ role: 'user', content: '  WRITE tui1.txt\nhi ', s: 816.4 }, { role: 'assistant', content: '', s: 817 }, { role: 'tool', content: '{"bytes_written": 3}', s: 818 }, { role: 'assistant', content: 'DONE', s: 820 }],
        [`local-${'8'.repeat(64)}`]: [{ role: 'user', content: 'look', s: 30 }]
      }
    )
    const row = { kind: 'hermes', store: 'hermes', title: '', folder: 'F:\\astera-work\\scratch\\hermes\\work' }
    expect(await HOME_STORES.hermes.list(home, { platform: 'win32' })).toEqual([
      { ...row, id: CHAT, title: 'PONG: hello there', updatedAt: at(22), createdAt: at(0), openedIn: 'chat' },
      { ...row, id: TUI, title: 'WRITE tui1.txt hi', updatedAt: at(820), createdAt: at(800), openedIn: 'terminal' }
    ])
  })

  it('reads the person\u2019s words and the answers as Hermes shows them: no tool row, nothing rewound, no summary, a compacted original once', async () => {
    store([{ id: CHAT, created_source: 'acp' }], {
      [CHAT]: [
        // Summarized away, still shown; then its later copy, which a compaction re-sequenced after the summary
        { role: 'user', content: 'one ', s: 1, active: 0, compacted: 1, uid: 'u1' },
        { role: 'assistant', content: 'first', s: 2, active: 0, compacted: 1, uid: 'a1' },
        { role: 'user', content: '[CONTEXT SUMMARY]: they said one', s: 3, summary: 1 },
        { role: 'user', content: 'one', s: 1, uid: 'u1' },
        { role: 'user', content: 'one two', s: 4, meta: '{"model_only": true}' },
        // Rewound: out of the model's context and of the display
        { role: 'user', content: 'gone', s: 5, active: 0 },
        { role: 'tool', content: '{"output": ""}', s: 6 },
        { role: 'user', content: 'two', s: 7, meta: 'not json' },
        { role: 'assistant', content: 'last', s: 8 }
      ]
    })
    expect(await said(CHAT)).toEqual(['user: one', 'assistant: first', 'user: two', 'assistant: last'])
    expect(await homeLastAnswer('hermes', home, CHAT)).toBe('last')
    expect((await readHomeTranscript('hermes', home, CHAT, 100)).messages[0].timestamp).toBe(at(1))
  })

  it('has no conversations where there is no state.db, and tells a store it cannot read', async () => {
    expect(await HOME_STORES.hermes.list(home)).toEqual([])
    expect(await said(CHAT)).toEqual([])
    const db = new DatabaseSync(path.join(home, 'state.db'))
    db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY)')
    db.close()
    await expect(HOME_STORES.hermes.list(home)).rejects.toThrow(/state\.db/)
  })

  it('is watched where its database and its write-ahead log are', () => {
    const [w] = HOME_STORES.hermes.watch(home)
    expect(w.dir).toBe(home)
    for (const n of ['state.db', 'state.db-wal']) expect(w.names.test(n)).toBe(true)
    for (const n of ['state.db-shm', 'config.yaml', 'sessions']) expect(w.names.test(n)).toBe(false)
  })
})
