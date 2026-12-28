import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs, type watch as fsWatch } from 'node:fs'
import os from 'node:os'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import type { Account } from '../types'
import type { TranscriptMessage } from '../types'
import { HistoryIndex } from './index'
import { PREVIEW_TURNS } from './parser'
import { AGENT_SOURCE_IDS, type AgentHistorySource } from '../agentHistory/sources'
import type { AgentConversation } from '../agentHistory/types'

let tmp: string
let index: HistoryIndex | null = null

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-agent-hist-'))
})
afterEach(async () => {
  await index?.stop()
  index = null
  await fs.rm(tmp, { recursive: true, force: true })
})

function account(id: string): Account {
  return { id, label: id, configDir: path.join(tmp, id), color: '#fff', createdAt: '2026-07-20T00:00:00Z' }
}

/** A Claude transcript whose cwd is `cwd`, so the Claude project lands in a chosen folder. */
async function claudeSession(acc: Account, cwd: string, sessionId: string): Promise<string> {
  const dir = path.join(acc.configDir, 'projects', 'slug-' + sessionId)
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, `${sessionId}.jsonl`)
  await fs.writeFile(file, JSON.stringify({ type: 'user', sessionId, cwd, message: { role: 'user', content: `hello ${sessionId}` } }), 'utf8')
  return file
}

const conv = (id: string, folder: string, updatedAt: string): AgentConversation => ({
  kind: 'antigravity',
  store: 'agy',
  id,
  title: `title ${id}`,
  folder,
  updatedAt
})

function fakeSource(
  list: () => Promise<AgentConversation[]>,
  extra: Partial<AgentHistorySource> = {}
): AgentHistorySource & { listCalls: number } {
  const s = {
    id: AGENT_SOURCE_IDS.antigravity,
    kind: 'antigravity' as const,
    listCalls: 0,
    list: () => {
      s.listCalls++
      return list()
    },
    preview: async () => ({ messages: [], truncated: false }),
    watch: () => [],
    ...extra
  }
  return s
}

/** `F:/w/a` written another way, as far as this platform takes two spellings for one folder (comparablePath): other
 *  separators and another case on win32, another case on darwin, and on linux only the same text. */
const FWA_OTHER_SPELLING = process.platform === 'win32' ? 'f:\\w\\a' : process.platform === 'darwin' ? 'f:/w/a' : 'F:/w/a'

describe('HistoryIndex with agent sources', () => {
  it('shows an agent project, merged with a Claude project in the same folder, and none under a Claude account filter', async () => {
    const a = account('acc-a')
    await claudeSession(a, 'F:/w/a', 's1')
    const src = fakeSource(async () => [conv('c1', FWA_OTHER_SPELLING, '2099-01-01T00:00:00.000Z'), conv('c2', '/only/agent', '2098-01-01T00:00:00.000Z')])
    index = new HistoryIndex(() => [a], undefined, undefined, {}, [src])
    const all = await index.projectsPage()
    // one row for the shared folder, one for the agent-only folder
    expect(all.total).toBe(2)
    expect(all.projects.map((p) => p.accountId)).toEqual([AGENT_SOURCE_IDS.antigravity, AGENT_SOURCE_IDS.antigravity])
    expect((await index.projectsPage({ accountId: 'acc-a' })).projects.map((p) => p.accountId)).toEqual(['acc-a'])
    expect((await index.projectsPage({ accountId: AGENT_SOURCE_IDS.antigravity })).total).toBe(2)
  })

  it('drops an agent project whose path is hidden', async () => {
    const src = fakeSource(async () => [conv('c1', '/w/a', '2099-01-01T00:00:00Z'), conv('c2', '/w/b', '2098-01-01T00:00:00Z')])
    index = new HistoryIndex(() => [], undefined, undefined, {}, [src])
    const r = await index.projectsPage({ hiddenPaths: ['/w/a'] })
    expect(r.projects.map((p) => p.projectPath)).toEqual(['/w/b'])
  })

  it('lists Claude and agent rows of one folder by updatedAt, and knows agent folders', async () => {
    const a = account('acc-a')
    await claudeSession(a, '/w/a', 's1')
    const src = fakeSource(async () => [conv('c1', '/w/a', '2000-01-01T00:00:00Z'), conv('c2', '/w/a', '2999-01-01T00:00:00Z'), conv('c3', '/w/x', '2999-01-01T00:00:00Z')])
    index = new HistoryIndex(() => [a], undefined, undefined, {}, [src])
    const page = await index.page({ projectPath: '/w/a' })
    expect(page.entries.map((e) => e.id)).toEqual(['agent:antigravity:c2', 'acc-a:s1', 'agent:antigravity:c1'])
    expect(page.entries[0].agent).toEqual({ kind: 'antigravity', store: 'agy', steps: undefined })
    expect(await index.knownProjectPaths()).toEqual(expect.arrayContaining(['/w/a', '/w/x']))
    expect((await index.page({ accountId: 'acc-a' })).entries.map((e) => e.id)).toEqual(['acc-a:s1'])
  })

  it('accountProjectPaths leaves out a folder only an agent store records, which knownProjectPaths lists', async () => {
    const a = account('acc-a')
    await claudeSession(a, '/w/a', 's1')
    const src = fakeSource(async () => [conv('c1', '/w/a', '2000-01-01T00:00:00Z'), conv('c3', '/w/agent-only', '2999-01-01T00:00:00Z')])
    index = new HistoryIndex(() => [a], undefined, undefined, {}, [src])
    expect(await index.knownProjectPaths()).toEqual(expect.arrayContaining(['/w/a', '/w/agent-only']))
    expect(await index.accountProjectPaths()).toEqual(['/w/a'])
  })

  it('main resolves a Run project from the account projects, not the guard list', async () => {
    const ipc = await fs.readFile(path.join(__dirname, '..', '..', 'main', 'ipc.ts'), 'utf8')
    const at = ipc.indexOf('resolveProjectRoot: async')
    expect(at).toBeGreaterThan(-1)
    const body = ipc.slice(at, at + 800)
    expect(body).toContain('core.history.accountProjectPaths()')
    expect(body).not.toContain('knownProjectPaths')
  })

  it('previews an agent row through its source, keeping the last turns', async () => {
    const msgs: TranscriptMessage[] = []
    for (let i = 0; i < PREVIEW_TURNS + 3; i++) {
      msgs.push({ role: 'user', text: `q${i}` }, { role: 'assistant', text: `a${i}` })
    }
    const asked: string[] = []
    const src = fakeSource(async () => [conv('c1', '/w/a', '2099-01-01T00:00:00Z')], {
      preview: async (id) => {
        asked.push(id)
        return { messages: msgs, truncated: false }
      }
    })
    index = new HistoryIndex(() => [], undefined, undefined, {}, [src])
    // Before any listing: located through the source
    const p = await index.preview('agent:antigravity:c1')
    expect(asked).toEqual(['c1'])
    expect(p.entryId).toBe('agent:antigravity:c1')
    expect(p.messages).toHaveLength(PREVIEW_TURNS * 2)
    expect(p.messages[0].text).toBe('q3')
    expect(p.truncated).toBe(true)
    await expect(index.preview('agent:antigravity:nope')).rejects.toThrow(/unknown history entry/)
    await expect(index.preview('agent:opencode:c1')).rejects.toThrow(/unknown history entry/)
  })

  // Release step 7, Task 5: the continue memo looks its row up by id, as preview does
  it('finds a row by its id, an agent one and a Claude one, before any listing; null for one it does not know', async () => {
    const a = account('acc-a')
    await claudeSession(a, 'F:/w/a', 's1')
    const src = fakeSource(async () => [conv('c1', '/w/a', '2099-01-01T00:00:00Z')])
    index = new HistoryIndex(() => [a], undefined, undefined, {}, [src])
    expect(await index.entry('agent:antigravity:c1')).toMatchObject({ id: 'agent:antigravity:c1', sessionId: 'c1', agent: { kind: 'antigravity', store: 'agy' } })
    expect(await index.entry('acc-a:s1')).toMatchObject({ id: 'acc-a:s1', accountId: 'acc-a', sessionId: 's1' })
    expect(await index.entry('agent:antigravity:nope')).toBeNull()
    expect(await index.entry('acc-gone:s1')).toBeNull()
    expect(await index.entry('no-colon')).toBeNull()
  })

  it('keeps the reader truncation flag in the preview', async () => {
    const src = fakeSource(async () => [conv('c1', '/w/a', '2099-01-01T00:00:00Z')], {
      preview: async () => ({ messages: [{ role: 'user', text: 'x' }], truncated: true })
    })
    index = new HistoryIndex(() => [], undefined, undefined, {}, [src])
    expect((await index.preview('agent:antigravity:c1')).truncated).toBe(true)
  })

  it('never offers an agent row or store to deletion, and the scan roots stay the accounts', async () => {
    const a = account('acc-a')
    const file = await claudeSession(a, '/w/a', 's1')
    const without = new HistoryIndex(() => [a])
    const base = await without.deletionTargets('/w/a')
    const src = fakeSource(async () => [conv('c1', '/w/a', '2999-01-01T00:00:00Z')])
    index = new HistoryIndex(() => [a], undefined, undefined, {}, [src])
    const t = await index.deletionTargets('/w/a')
    expect(t.files).toEqual([file])
    expect(t.files).not.toContain('')
    expect(t).toEqual(base)
    // an agent-only folder has nothing to delete
    const onlyAgent = new HistoryIndex(() => [], undefined, undefined, {}, [fakeSource(async () => [conv('c1', '/w/q', '2999-01-01T00:00:00Z')])])
    expect(await onlyAgent.deletionTargets('/w/q')).toEqual({ files: [], dirs: [], scanRoots: [] })
  })

  // An Antigravity account added or removed (agy accounts design): its folder is a source from the next reload on
  it('reads its sources afresh at a reload, so an account added since is listed and watched', async () => {
    const one = fakeSource(async () => [conv('c1', '/w/a', '2099-01-01T00:00:00Z')])
    const watched: string[] = []
    const two = fakeSource(async () => [conv('c2', '/w/b', '2098-01-01T00:00:00Z')], { id: 'agent:antigravity@x', home: '/h/x', watch: () => [{ dir: '/h/x', names: /./ }] })
    let sources: AgentHistorySource[] = [one]
    const watch = ((dir: string) => {
      watched.push(dir)
      return { on: () => undefined, close: () => undefined }
    }) as unknown as typeof fsWatch
    index = new HistoryIndex(() => [], undefined, undefined, { watch }, () => sources)
    expect((await index.page()).entries.map((e) => e.sessionId)).toEqual(['c1'])
    sources = [one, two]
    await index.reload()
    expect((await index.page()).entries.map((e) => e.sessionId)).toEqual(['c1', 'c2'])
    expect(watched).toEqual(['/h/x'])
  })

  // What "숨긴 프로젝트 기록 삭제" asks before it reports a folder as cleared: an agent row would bring it back.
  it('hasAgentHistory says whether a folder still has agent rows, comparing paths as the list does', async () => {
    const a = account('acc-a')
    await claudeSession(a, '/w/claude', 's1')
    const src = fakeSource(async () => [conv('c1', 'F:/w/a', '2099-01-01T00:00:00Z')])
    index = new HistoryIndex(() => [a], undefined, undefined, {}, [src])
    expect(await index.hasAgentHistory(FWA_OTHER_SPELLING)).toBe(true)
    expect(await index.hasAgentHistory('/w/claude')).toBe(false)
    expect(await new HistoryIndex(() => [a]).hasAgentHistory('F:/w/a')).toBe(false)
  })

  it('a source that rejects contributes nothing, is logged once, and leaves the others and the accounts', async () => {
    const a = account('acc-a')
    await claudeSession(a, '/w/a', 's1')
    const bad = fakeSource(async () => {
      throw new Error('locked')
    })
    const good = fakeSource(async () => [{ ...conv('o1', '/w/o', '2999-01-01T00:00:00Z'), kind: 'opencode', store: 'opencode-v2' }], { id: AGENT_SOURCE_IDS.opencode, kind: 'opencode' })
    const logs: string[] = []
    index = new HistoryIndex(() => [a], undefined, undefined, { log: (m) => logs.push(m) }, [bad, good])
    expect((await index.projectsPage()).projects.map((p) => p.projectPath).sort()).toEqual(['/w/a', '/w/o'])
    await index.page({ projectPath: '/w/a' })
    expect(bad.listCalls).toBe(1)
    expect(logs.filter((m) => m.includes('locked'))).toHaveLength(1)
  })

  // Final re-review N1: an agent store that could not be read is not "no conversations". 숨긴 프로젝트 기록 삭제 asks this
  // before it un-hides a folder, and a folder whose agent rows could not be checked must stay hidden.
  it('hasAgentHistory rejects when a source could not be read and no readable source lists the folder, and the list leaves its rows out', async () => {
    const bad = fakeSource(async () => {
      throw new Error('ENOSPC')
    })
    const good = fakeSource(async () => [{ ...conv('o1', '/w/o', '2999-01-01T00:00:00Z'), kind: 'opencode', store: 'opencode-v2' }], { id: AGENT_SOURCE_IDS.opencode, kind: 'opencode' })
    index = new HistoryIndex(() => [], undefined, undefined, { log: () => {} }, [bad, good])
    await expect(index.hasAgentHistory('/w/a')).rejects.toThrow(/agent:antigravity/)
    // A readable source that lists the folder answers for it, whatever the other could not say
    expect(await index.hasAgentHistory('/w/o')).toBe(true)
    // The panel's list is as it was: a failed source's rows are simply absent. The question read it, and once more before it
    // said it could not tell (review M5); the list reads what the question last read
    expect((await index.projectsPage()).projects.map((p) => p.projectPath)).toEqual(['/w/o'])
    expect(bad.listCalls).toBe(2)
  })

  // Review M5: one failed read (a store locked for a moment) is not remembered as "could not check" until the store changes
  it('hasAgentHistory reads a source that failed once more before it says it could not tell', async () => {
    let calls = 0
    const src = fakeSource(async () => {
      calls++
      if (calls === 1) throw new Error('EBUSY')
      return [conv('c1', '/w/a', '2099-01-01T00:00:00Z')]
    })
    index = new HistoryIndex(() => [], undefined, undefined, { log: () => {} }, [src])
    // The panel read it first and failed: that failure is cached
    expect((await index.projectsPage()).total).toBe(0)
    expect(src.listCalls).toBe(1)
    // The question reads it again rather than answer from the failure, and the list takes that read
    expect(await index.hasAgentHistory('/w/a')).toBe(true)
    expect(await index.hasAgentHistory('/w/b')).toBe(false)
    expect(src.listCalls).toBe(2)
    expect((await index.projectsPage()).total).toBe(1)
  })

  it('hasAgentHistory reads a failed source only once more, then says it could not tell', async () => {
    const src = fakeSource(async () => {
      throw new Error('EBUSY')
    })
    index = new HistoryIndex(() => [], undefined, undefined, { log: () => {} }, [src])
    await expect(index.hasAgentHistory('/w/a')).rejects.toThrow(/agent:antigravity/)
    expect(src.listCalls).toBe(2)
  })

  it('hasAgentHistory answers again once the source reads', async () => {
    let fail = true
    const src = fakeSource(async () => {
      if (fail) throw new Error('ENOSPC')
      return []
    })
    index = new HistoryIndex(() => [], undefined, undefined, { log: () => {} }, [src])
    await expect(index.hasAgentHistory('/w/a')).rejects.toThrow()
    fail = false
    await index.refresh()
    expect(await index.hasAgentHistory('/w/a')).toBe(false)
  })

  it('a refresh lists the sources again', async () => {
    let list = [conv('c1', '/w/a', '2099-01-01T00:00:00Z')]
    const src = fakeSource(async () => list)
    index = new HistoryIndex(() => [], undefined, undefined, {}, [src])
    expect((await index.projectsPage()).total).toBe(1)
    list = []
    expect((await index.projectsPage()).total).toBe(1) // cached
    await index.refresh()
    expect((await index.projectsPage()).total).toBe(0)
  })

  describe('watching a source', () => {
    function fakeWatch() {
      const made: Array<{ dir: string; opts: unknown; closes: number; fire(name: string | null): void }> = []
      const watch = ((dir: string, opts: unknown, listener: (ev: string, name: string | null) => void) => {
        if (dir.includes('missing')) throw Object.assign(new Error('nope'), { code: 'ENOENT' })
        const w = Object.assign(new EventEmitter(), {
          dir,
          opts,
          closes: 0,
          close() {
            w.closes++
          },
          fire: (name: string | null) => listener('change', name)
        })
        made.push(w)
        return w
      }) as unknown as typeof fsWatch
      return { made, watch }
    }

    it('watches every folder below one that is said to be so, and no other', async () => {
      const src = fakeSource(async () => [], { watch: () => [{ dir: path.join(tmp, 'deep'), names: /\.jsonl$/, recursive: true }, { dir: path.join(tmp, 'flat'), names: /./ }] })
      const { made, watch } = fakeWatch()
      index = new HistoryIndex(() => [], undefined, undefined, { watch }, [src])
      await index.startBackground()
      expect(made.map((m) => m.opts)).toEqual([{ recursive: true }, {}])
    })

    // watchedDir.ts: a win32 watch whose folder is gone tells so without a pause until it is closed
    it('closes the watch of a folder that went, tells it once, and looks for the folder again', async () => {
      vi.useFakeTimers()
      try {
        const dir = path.join(tmp, 'gone')
        await fs.mkdir(dir)
        const src = fakeSource(async () => [], { watch: () => [{ dir, names: /\.jsonl$/, recursive: true }] })
        const { made, watch } = fakeWatch()
        const logs: string[] = []
        let updates = 0
        index = new HistoryIndex(() => [], undefined, undefined, { watch, log: (m: string) => void logs.push(m) }, [src])
        index.onUpdated = () => void updates++
        await index.startBackground()
        made[0].fire(`\\\\?\\${dir}`)
        expect(made[0].closes).toBe(0) // still the folder it opened
        await fs.rm(dir, { recursive: true })
        for (let i = 0; i < 1000; i++) made[0].fire(`\\\\?\\${dir}`)
        expect(made[0].closes).toBe(1)
        expect(logs.filter((l) => l.includes('was removed or replaced'))).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(1000)
        expect(updates).toBe(1)
        await fs.mkdir(dir)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(made).toHaveLength(2)
      } finally {
        vi.useRealTimers()
      }
    })

    it('does not cache a list that was read before a change the watch reported meanwhile', async () => {
      let release: (() => void) | null = null
      let first = true
      const src = fakeSource(
        async () => {
          if (first) {
            first = false
            await new Promise<void>((r) => (release = r))
            return [conv('old', '/w/old', '2099-01-01T00:00:00Z')]
          }
          return [conv('new', '/w/new', '2099-01-01T00:00:00Z')]
        },
        { watch: () => [{ dir: path.join(tmp, 'agy'), names: /./ }] }
      )
      const { made, watch } = fakeWatch()
      index = new HistoryIndex(() => [], undefined, undefined, { watch }, [src])
      await index.startBackground()
      const racing = index.projectsPage()
      await new Promise((r) => setTimeout(r, 20))
      made[0].fire('conversation_summaries.db') // the store changed while the read was copying it
      release!()
      expect((await racing).projects.map((p) => p.projectPath)).toEqual(['/w/old'])
      expect((await index.projectsPage()).projects.map((p) => p.projectPath)).toEqual(['/w/new'])
      expect((await index.page({ projectPath: '/w/new' })).total).toBe(1)
      expect(src.listCalls).toBe(2)
    })

    // After an update the renderer asks for the project list and every expanded project's sessions at once: one copy
    // of the store serves them all.
    it('one watch event, then concurrent projectsPage, knownProjectPaths and page calls read the source once', async () => {
      let list = [conv('c1', '/w/a', '2099-01-01T00:00:00Z')]
      const src = fakeSource(
        async () => {
          await new Promise((r) => setTimeout(r, 10))
          return list
        },
        { watch: () => [{ dir: path.join(tmp, 'oc'), names: /./ }] }
      )
      const { made, watch } = fakeWatch()
      index = new HistoryIndex(() => [], undefined, undefined, { watch }, [src])
      await index.startBackground()
      expect((await index.projectsPage()).total).toBe(1)
      list = [conv('c1', '/w/a', '2099-01-01T00:00:00Z'), conv('c2', '/w/b', '2098-01-01T00:00:00Z')]
      made[0].fire('opencode.db-wal')
      const [projects, known, a, b, again] = await Promise.all([
        index.projectsPage(),
        index.knownProjectPaths(),
        index.page({ projectPath: '/w/a' }),
        index.page({ projectPath: '/w/b' }),
        index.projectsPage()
      ])
      expect(src.listCalls).toBe(2) // the first list, then one read after the change
      expect(projects.total).toBe(2)
      expect(again.total).toBe(2)
      expect(known).toEqual(expect.arrayContaining(['/w/a', '/w/b']))
      expect([a.total, b.total]).toEqual([1, 1])
    })

    // A running agent writes its store about once a second; each write must not mean another copy of the whole store.
    it('a 3 s burst of watch events reads the source at most twice, and the last state lands after the trailing re-read', async () => {
      vi.useFakeTimers()
      try {
        let n = 0
        const src = fakeSource(async () => [conv(`c${n}`, `/w/${n}`, '2099-01-01T00:00:00Z')], {
          watch: () => [{ dir: path.join(tmp, 'oc'), names: /^opencode\.db(-wal)?$/ }]
        })
        const { made, watch } = fakeWatch()
        index = new HistoryIndex(() => [], undefined, undefined, { watch }, [src])
        let updates = 0
        index.onUpdated = () => void updates++
        await index.startBackground()
        await index.projectsPage()
        const before = src.listCalls
        for (let t = 0; t < 3000; t += 100) {
          n++
          made[0].fire('opencode.db-wal')
          await vi.advanceTimersByTimeAsync(100)
          await index.projectsPage() // the renderer re-queries meanwhile
        }
        expect(src.listCalls - before).toBe(1) // the first event's re-read; the rest of the burst is served from it
        await vi.advanceTimersByTimeAsync(5000)
        expect((await index.projectsPage()).projects.map((p) => p.projectPath)).toEqual([`/w/${n}`])
        expect(src.listCalls - before).toBe(2)
        expect(updates).toBe(2)
      } finally {
        vi.useRealTimers()
      }
    })

    describe('a folder that appears later', () => {
      function lateWatch() {
        const absent = new Set<string>()
        const made: Array<{ dir: string; closes: number; fire(name: string | null): void }> = []
        const watch = ((dir: string, _opts: unknown, listener: (ev: string, name: string | null) => void) => {
          if (absent.has(dir)) throw Object.assign(new Error('nope'), { code: 'ENOENT' })
          const w = Object.assign(new EventEmitter(), {
            dir,
            closes: 0,
            close() {
              w.closes++
            },
            fire: (name: string | null) => listener('change', name)
          })
          made.push(w)
          return w
        }) as unknown as typeof fsWatch
        return { absent, made, watch, exists: (dir: string) => !absent.has(dir) }
      }
      const later = () => path.join(tmp, 'later')

      it('watches a folder that was missing at start once the check finds it, and a change in it re-lists', async () => {
        vi.useFakeTimers()
        try {
          let list: AgentConversation[] = []
          const src = fakeSource(async () => list, { watch: () => [{ dir: later(), names: /./ }] })
          const { absent, made, watch, exists } = lateWatch()
          absent.add(later())
          index = new HistoryIndex(() => [], undefined, undefined, { watch, exists }, [src])
          let updates = 0
          index.onUpdated = () => void updates++
          await index.startBackground()
          expect(made).toHaveLength(0)
          expect((await index.projectsPage()).total).toBe(0)
          absent.delete(later())
          await vi.advanceTimersByTimeAsync(60_000)
          expect(made).toHaveLength(1)
          expect(updates).toBeGreaterThan(0) // the folder appearing is itself a change
          list = [conv('c1', '/w/a', '2099-01-01T00:00:00Z')]
          const seen = updates
          made[0].fire('x')
          await vi.advanceTimersByTimeAsync(6000)
          expect(updates).toBeGreaterThan(seen)
          expect((await index.projectsPage()).total).toBe(1)
          await vi.advanceTimersByTimeAsync(60_000)
          expect(made).toHaveLength(1) // nothing missing now: no second watch
          expect(vi.getTimerCount()).toBe(0) // and the check is off
        } finally {
          vi.useRealTimers()
        }
      })

      it('a folder that appears but cannot be watched is logged once and no longer checked', async () => {
        vi.useFakeTimers()
        try {
          const src = fakeSource(async () => [], { watch: () => [{ dir: later(), names: /./ }] })
          const { absent, watch: lateWatcher, exists } = lateWatch()
          absent.add(later())
          let attempts = 0
          const watch = ((dir: string, opts: unknown, listener: (ev: string, name: string | null) => void) => {
            if (!absent.has(dir)) {
              attempts++
              throw Object.assign(new Error('denied'), { code: 'EPERM' })
            }
            return (lateWatcher as unknown as (...a: unknown[]) => unknown)(dir, opts, listener)
          }) as unknown as typeof fsWatch
          const logs: string[] = []
          index = new HistoryIndex(() => [], undefined, undefined, { watch, exists, log: (m: string) => void logs.push(m) }, [src])
          await index.startBackground()
          expect(logs).toEqual([])
          absent.delete(later())
          await vi.advanceTimersByTimeAsync(5 * 60_000)
          expect(attempts).toBe(1)
          expect(logs).toHaveLength(1)
          expect(logs[0]).toContain('could not watch')
          expect(vi.getTimerCount()).toBe(0) // the check is off: the manual refresh stays the fallback
        } finally {
          vi.useRealTimers()
        }
      })

      it('refresh() retries a missing folder at once', async () => {
        vi.useFakeTimers()
        try {
          const src = fakeSource(async () => [], { watch: () => [{ dir: later(), names: /./ }] })
          const { absent, made, watch, exists } = lateWatch()
          absent.add(later())
          index = new HistoryIndex(() => [], undefined, undefined, { watch, exists }, [src])
          await index.startBackground()
          absent.delete(later())
          await index.refresh()
          expect(made).toHaveLength(1)
          await vi.advanceTimersByTimeAsync(1000)
          expect(vi.getTimerCount()).toBe(0)
        } finally {
          vi.useRealTimers()
        }
      })

      it('stop() and reload() stop the check and leave no pending timer', async () => {
        vi.useFakeTimers()
        try {
          const src = fakeSource(async () => [], { watch: () => [{ dir: later(), names: /./ }] })
          const { absent, made, watch, exists } = lateWatch()
          absent.add(later())
          index = new HistoryIndex(() => [], undefined, undefined, { watch, exists }, [src])
          await index.startBackground()
          expect(vi.getTimerCount()).toBe(1) // the check
          absent.delete(later())
          const reloading = index.reload()
          await vi.advanceTimersByTimeAsync(1000)
          await reloading
          expect(made).toHaveLength(1) // reload watched it, so nothing is missing any more
          expect(vi.getTimerCount()).toBe(0)
          absent.add(path.join(tmp, 'x')) // unrelated
          await index.stop()
          expect(vi.getTimerCount()).toBe(0)
          // stop while still missing
          absent.add(later())
          const idx2 = new HistoryIndex(() => [], undefined, undefined, { watch, exists }, [src])
          await idx2.startBackground()
          expect(vi.getTimerCount()).toBe(1)
          await idx2.stop()
          expect(vi.getTimerCount()).toBe(0)
        } finally {
          vi.useRealTimers()
        }
      })
    })

    it('a change still re-reads within AGENT_SOURCE_REREAD_MS after the clock was set back 1 h, and stop() leaves no pending timer', async () => {
      vi.useFakeTimers()
      try {
        let n = 0
        const src = fakeSource(async () => [conv(`c${n}`, `/w/${n}`, '2099-01-01T00:00:00Z')], {
          watch: () => [{ dir: path.join(tmp, 'oc'), names: /./ }]
        })
        const { made, watch } = fakeWatch()
        index = new HistoryIndex(() => [], undefined, undefined, { watch }, [src])
        await index.startBackground()
        await index.projectsPage()
        made[0].fire('a') // the first drop, stamped at the current time
        await vi.advanceTimersByTimeAsync(10)
        await index.projectsPage()
        const before = src.listCalls
        vi.setSystemTime(Date.now() - 3_600_000)
        n++
        made[0].fire('b')
        await vi.advanceTimersByTimeAsync(5100)
        await index.projectsPage()
        expect(src.listCalls - before).toBe(1)
        made[0].fire('c') // a trailing drop is pending
        await index.stop()
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    })

    it('re-lists and notifies on a watched name only, skips a missing folder, and closes with the others', async () => {
      vi.useFakeTimers()
      try {
        let list = [conv('c1', '/w/a', '2099-01-01T00:00:00Z')]
        const src = fakeSource(async () => list, {
          watch: () => [
            { dir: path.join(tmp, 'agy'), names: /^conversation_summaries\.db(-wal)?$/ },
            { dir: path.join(tmp, 'missing'), names: /./ }
          ]
        })
        const { made, watch } = fakeWatch()
        index = new HistoryIndex(() => [], undefined, undefined, { watch }, [src])
        let updates = 0
        index.onUpdated = () => void updates++
        await index.startBackground()
        expect(made).toHaveLength(1)
        expect(made[0].opts).not.toMatchObject({ recursive: true })
        expect((await index.projectsPage()).total).toBe(1)
        list = []
        made[0].fire('other.txt')
        await vi.advanceTimersByTimeAsync(500)
        expect(updates).toBe(0)
        expect((await index.projectsPage()).total).toBe(1) // still cached
        made[0].fire('conversation_summaries.db-wal')
        await vi.advanceTimersByTimeAsync(500)
        expect(updates).toBe(1)
        expect((await index.projectsPage()).total).toBe(0)
        await index.stop()
        expect(made[0].closes).toBe(1)
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
