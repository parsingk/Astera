import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { AGENT_SOURCE_IDS, agentEntryOf, agentHistorySources, agentProjectsOf } from './sources'
import { agyHome } from './agyStore'
import { opencodeDbPath } from './opencodeStore'

const make = (env: Record<string, string | undefined> = {}) =>
  agentHistorySources({ env, homedir: path.join('/h', 'me'), platform: 'linux' })

describe('agentHistorySources', () => {
  it('has the two sources under ids that are not accounts', () => {
    expect(make().map((s) => [s.id, s.kind])).toEqual([
      [AGENT_SOURCE_IDS.antigravity, 'antigravity'],
      [AGENT_SOURCE_IDS.opencode, 'opencode']
    ])
  })

  it('watches the Antigravity summaries database in its own folder', () => {
    const [w] = make()[0].watch()
    expect(w.dir).toBe(agyHome(path.join('/h', 'me')))
    for (const n of ['conversation_summaries.db', 'conversation_summaries.db-wal']) expect(w.names.test(n)).toBe(true)
    for (const n of ['conversation_summaries.db-shm', 'x_conversation_summaries.db', 'other.db']) expect(w.names.test(n)).toBe(false)
  })

  it('watches the OpenCode database where opencodeDbPath says, with its -wal', () => {
    const [w] = make()[1].watch()
    const db = opencodeDbPath({}, path.join('/h', 'me'))
    expect(w.dir).toBe(path.dirname(db))
    expect(w.names.test('opencode.db')).toBe(true)
    expect(w.names.test('opencode.db-wal')).toBe(true)
    expect(w.names.test('opencode.db-shm')).toBe(false)
  })

  it('follows OPENCODE_DB and escapes its name', () => {
    const [w] = make({ OPENCODE_DB: 'my.db+x' })[1].watch()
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
      const [agy, oc] = agentHistorySources({ env: { OPENCODE_DB: db }, homedir: home, platform: process.platform, log: (m) => logs.push(m) })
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
