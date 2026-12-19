import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { AGENT_SOURCE_IDS, agentEntryOf, agentHistorySources, agentProjectsOf } from './sources'
import { agyHome } from './agyStore'
import { opencodeDbPath } from './opencodeStore'
import { AGENT_HISTORY_KINDS } from './types'
import { DatabaseSync } from 'node:sqlite'

const make = (env: Record<string, string | undefined> = {}) =>
  agentHistorySources({ env, homedir: path.join('/h', 'me'), platform: 'linux' })

describe('agentHistorySources', () => {
  it('has a source for each agent under ids that are not accounts', () => {
    expect(make().map((s) => [s.id, s.kind])).toEqual(AGENT_HISTORY_KINDS.map((k) => [`agent:${k}`, k]))
    expect(AGENT_SOURCE_IDS.copilot).toBe('agent:copilot')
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
    expect(s.filter((x) => x.kind === 'antigravity').map((x) => x.home)).toEqual([undefined, dir])
    expect(s[1].watch()[0].dir).toBe(path.join(dir, 'antigravity-cli'))
    expect(new Set(s.map((x) => x.id)).size).toBe(AGENT_HISTORY_KINDS.length + 1)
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

  // Hermes keeps a profile's conversations in its state.db: the PC's is the profile its root has in use (hermesHome.ts)
  it('has a Hermes source for the PC and one for each account\u2019s profile, watched by its database', () => {
    // Its root is reckoned for the platform asked about, whichever this runs on
    const dir = '/h/me/.hermes/profiles/astera-work'
    const s = agentHistorySources({ env: {}, homedir: '/h/me', platform: 'linux', accountDirs: { hermes: [dir] } }).filter((x) => x.kind === 'hermes')
    expect(s.map((x) => [x.home, x.watch()[0].dir])).toEqual([[undefined, '/h/me/.hermes'], [dir, dir]])
    expect(s[0].watch()[0].names.test('state.db-wal')).toBe(true)
  })

  // Grok Build, Kimi Code, Qwen Code and Pi keep each conversation in a folder or a file of its own, some levels down
  it.each([
    ['grok', '.grok', 'sessions', ['F%3A%5Cwork/id/summary.json', 'F%3A%5Cwork/id/updates.jsonl'], ['F%3A%5Cwork/id/summary.json.lock', 'session_search.sqlite']],
    ['kimi', '.kimi-code', 'sessions', ['wd_w/session_1/state.json', 'wd_w/session_1/agents/main/wire.jsonl'], ['wd_w/session_1/logs/x.log']],
    ['qwen', '.qwen', 'projects', ['f--w/chats/id.jsonl', 'f--w/chats/id.title.json'], ['f--w/chats/id.runtime.json', 'f--w/memory/a.jsonl']],
    ['pi', path.join('.pi', 'agent'), 'sessions', ['--w--/t_id.jsonl'], ['--w--/t_id.jsonl.tmp']],
    ['deepseek-harness', '.dsh', 'sessions', ['--F-w--/id/session.v4.jsonl.zstd', '--F-w--/id/session.jsonl'], ['--F-w--/id/session.v4.jsonl.zstd.tmp', '--F-w--/id/meta.json']]
  ] as const)('watches what %s keeps, for the PC and for each account folder', (kind, own, folder, yes, no) => {
    const dir = path.join('/h', 'me', `.${kind}-accounts`, 'work')
    const s = agentHistorySources({ env: {}, homedir: path.join('/h', 'me'), platform: 'linux', accountDirs: { [kind]: [dir] } }).filter((x) => x.kind === kind)
    expect(s.map((x) => [x.home, x.watch()[0].dir])).toEqual([[undefined, path.join('/h', 'me', own, folder)], [dir, path.join(dir, folder)]])
    const [w] = s[0].watch()
    expect(w.recursive).toBe(true)
    for (const sep of ['/', '\\']) {
      for (const n of yes) expect(w.names.test(n.replaceAll('/', sep)), n).toBe(true)
      for (const n of no) expect(w.names.test(n.replaceAll('/', sep)), n).toBe(false)
    }
  })

  it('watches the OpenCode database where opencodeDbPath says, with its -wal', () => {
    const [w] = make().at(-1)!.watch()
    const db = opencodeDbPath({}, path.join('/h', 'me'))
    expect(w.dir).toBe(path.dirname(db))
    expect(w.names.test('opencode.db')).toBe(true)
    expect(w.names.test('opencode.db-wal')).toBe(true)
    expect(w.names.test('opencode.db-shm')).toBe(false)
  })

  it('follows OPENCODE_DB and escapes its name', () => {
    const [w] = make({ OPENCODE_DB: 'my.db+x' }).at(-1)!.watch()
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
      const sources = agentHistorySources({ env: { OPENCODE_DB: db }, homedir: home, platform: process.platform, log: (m) => logs.push(m) })
      expect((await sources[0].preview('c1')).messages).toEqual([])
      expect((await sources.at(-1)!.preview('ses_x')).messages).toEqual([])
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
      const oc = agentHistorySources({ env: { OPENCODE_DB: db }, homedir: home, platform: process.platform, tmpdirs: [tmp] }).at(-1)!
      const list = await oc.list()
      expect(list.map((c) => c.id)).toEqual(['ses_work'])
      expect(agentProjectsOf(oc, list).map((p) => p.name)).toEqual(['work'])
    } finally {
      await fs.promises.rm(home, { recursive: true, force: true })
    }
  })
})

