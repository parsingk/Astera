import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { AGENT_SOURCE_IDS, agentEntryOf, agentHistorySources, agentProjectsOf } from './sources'
import { agyHome } from './agyStore'
import { opencodeDbPath } from './opencodeStore'
import { DatabaseSync } from 'node:sqlite'

const make = (env: Record<string, string | undefined> = {}) =>
  agentHistorySources({ env, homedir: path.join('/h', 'me'), platform: 'linux' })

describe('agentHistorySources', () => {
  it('has the three sources under ids that are not accounts', () => {
    expect(make().map((s) => [s.id, s.kind])).toEqual([
      [AGENT_SOURCE_IDS.antigravity, 'antigravity'],
      [AGENT_SOURCE_IDS.copilot, 'copilot'],
      [AGENT_SOURCE_IDS.opencode, 'opencode']
    ])
  })

  it('watches the Antigravity summaries database in its own folder', () => {
    const [w] = make()[0].watch()
    expect(w.dir).toBe(agyHome(path.join('/h', 'me')))
    for (const n of ['conversation_summaries.db', 'conversation_summaries.db-wal']) expect(w.names.test(n)).toBe(true)
    for (const n of ['conversation_summaries.db-shm', 'x_conversation_summaries.db', 'other.db']) expect(w.names.test(n)).toBe(false)
  })

  // Antigravity accounts of their own (agyAccount.ts) keep their conversations in their own folders
  it('has one more Antigravity source for each account folder, which its rows name', () => {
    const dir = path.join('/h', 'me', '.antigravity-accounts', 'work')
    const s = agentHistorySources({ env: {}, homedir: path.join('/h', 'me'), platform: 'linux', accountDirs: { antigravity: [dir] } })
    expect(s.map((x) => [x.kind, x.home])).toEqual([['antigravity', undefined], ['antigravity', dir], ['copilot', undefined], ['opencode', undefined]])
    expect(s[1].watch()[0].dir).toBe(path.join(dir, 'antigravity-cli'))
    expect(new Set(s.map((x) => x.id)).size).toBe(4)
    // No source's ids begin as another's do: a row is looked up by its source's id as a prefix
    for (const a of s) for (const b of s) if (a !== b) expect(a.id.startsWith(`${b.id}:`)).toBe(false)
    const c = { kind: 'antigravity' as const, store: 'agy' as const, id: 'c1', title: 'T', folder: '/w/a', updatedAt: '2026-01-02T00:00:00Z' }
    expect(agentEntryOf(s[1], c).agent).toEqual({ kind: 'antigravity', store: 'agy', steps: undefined, home: dir })
    expect(agentEntryOf(s[0], c).agent).not.toHaveProperty('home')
  })

  it('has a Copilot source for the PC and one for each account folder, watched by the index Copilot keeps', () => {
    const dir = path.join('/h', 'me', '.copilot-accounts', 'work')
    const s = agentHistorySources({ env: {}, homedir: path.join('/h', 'me'), platform: 'linux', accountDirs: { copilot: [dir] } }).filter((x) => x.kind === 'copilot')
    expect(s.map((x) => [x.home, x.watch()[0].dir])).toEqual([[undefined, path.join('/h', 'me', '.copilot')], [dir, dir]])
    for (const n of ['session-store.db', 'session-store.db-wal']) expect(s[0].watch()[0].names.test(n)).toBe(true)
    expect(s[0].watch()[0].names.test('config.json')).toBe(false)
  })

  it('watches the OpenCode database where opencodeDbPath says, with its -wal', () => {
    const [w] = make()[2].watch()
    const db = opencodeDbPath({}, path.join('/h', 'me'))
    expect(w.dir).toBe(path.dirname(db))
    expect(w.names.test('opencode.db')).toBe(true)
    expect(w.names.test('opencode.db-wal')).toBe(true)
    expect(w.names.test('opencode.db-shm')).toBe(false)
  })

  it('follows OPENCODE_DB and escapes its name', () => {
    const [w] = make({ OPENCODE_DB: 'my.db+x' })[2].watch()
    expect(w.names.test('my.db+x')).toBe(true)
    expect(w.names.test('my.db+x-wal')).toBe(true)
    expect(w.names.test('myxdb+x')).toBe(false)
    expect(w.names.test('opencode.db')).toBe(false)
  })
})

describe("the sources' log", () => {
  it('reaches the preview readers: a store that cannot be read is told, not only for the list', async () => {
    const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'astera-src-'))
    try {
      const db = path.join(home, 'oc.db')
      fs.writeFileSync(db, 'this is not a database, just text that is long enough to look like a header'.repeat(20))
      fs.mkdirSync(path.join(agyHome(home), 'brain', 'c1', '.system_generated', 'logs', 'transcript.jsonl'), { recursive: true })
      const logs: string[] = []
      const [agy, , oc] = agentHistorySources({ env: { OPENCODE_DB: db }, homedir: home, platform: process.platform, log: (m) => logs.push(m) })
      expect((await agy.preview('c1')).messages).toEqual([])
      expect((await oc.preview('ses_x')).messages).toEqual([])
      expect(logs).toHaveLength(2)
    } finally {
      await fs.promises.rm(home, { recursive: true, force: true })
    }
  })
})

describe('agent rows', () => {
  const source = make()[0]
  const c = { kind: 'antigravity' as const, store: 'agy' as const, id: 'c1', title: 'T', folder: '/w/a', updatedAt: '2026-01-02T00:00:00Z', steps: 3 }

  it('builds a row with no file and an agent tag', () => {
    expect(agentEntryOf(source, c)).toEqual({
      id: 'agent:antigravity:c1',
      accountId: 'agent:antigravity',
      sessionId: 'c1',
      projectPath: '/w/a',
      title: 'T',
      updatedAt: c.updatedAt,
      filePath: '',
      awaitingReply: false,
      rootUuid: null,
      agent: { kind: 'antigravity', store: 'agy', steps: 3 }
    })
  })

  it('builds one project per folder dated by its newest conversation', () => {
    const list = [c, { ...c, id: 'c2', updatedAt: '2026-02-01T00:00:00Z' }, { ...c, id: 'c3', folder: '/w/b' }]
    expect(agentProjectsOf(source, list)).toEqual([
      { accountId: 'agent:antigravity', projectPath: '/w/a', name: 'a', updatedAt: '2026-02-01T00:00:00Z' },
      { accountId: 'agent:antigravity', projectPath: '/w/b', name: 'b', updatedAt: c.updatedAt }
    ])
  })
})

// A probe of an agent (Settings' Test, `agents doctor --probe`) opens a session in a temporary folder of its own, which the
// agent records in its store and the probe then removes: not a project, so no list shows it (mac check of 1.5.9+)
describe("a probe's session", () => {
  it('is left out of the list, so no History row or project names its gone folder', async () => {
    const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'astera-src-'))
    try {
      const tmp = path.join(home, 'T')
      const db = path.join(home, 'oc.db')
      const d = new DatabaseSync(db)
      d.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER, time_archived INTEGER);
        CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
        CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, session_id TEXT, type TEXT, data TEXT, PRIMARY KEY (message_id, ordinal))`)
      const s = d.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)')
      s.run('ses_work', null, path.join(home, 'work'), 'Work', 1796871072832, null)
      s.run('ses_test', null, path.join(tmp, 'astera-reviewer-test-b41WIs'), '', 1796871072000, null)
      s.run('ses_doctor', null, path.join(tmp, 'astera-agent-doctor-OXOneE'), '', 1796871071000, null)
      d.close()
      const oc = agentHistorySources({ env: { OPENCODE_DB: db }, homedir: home, platform: process.platform, tmpdirs: [tmp] })[2]
      const list = await oc.list()
      expect(list.map((c) => c.id)).toEqual(['ses_work'])
      expect(agentProjectsOf(oc, list).map((p) => p.name)).toEqual(['work'])
    } finally {
      await fs.promises.rm(home, { recursive: true, force: true })
    }
  })
})

