// Storage, per project (PE-02 and the spec's workspace isolation): history, collections and environments are kept in
// the panel's storage under keys of the project the panel was opened in, masked, each within one storage write
// (64 KiB as JSON), so one project's requests never show in another's and no credential is kept in plain text.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { request, store } = loadUi(['lib/request.js', 'lib/mask.js', 'lib/store.js'])
const row = (name: string, value: string, on = true) => ({ name, value, on })
const draft = (over: Record<string, unknown> = {}) => ({ ...request.emptyDraft(), url: 'https://a.example/x', ...over })

describe('storage, per project', () => {
  // Review Focus 4
  it('keeps each project apart, in keys of at most 128 characters', () => {
    expect(store.projectKey(null)).toBe('none')
    const a = store.projectKey('/work/a')
    const b = store.projectKey('/work/b')
    expect(a).toMatch(/^p[0-9a-f]{8}$/)
    expect(a).not.toBe(b)
    expect(store.projectKey('C:\\Work\\A')).toBe(store.projectKey('c:\\work\\a'))
    expect(store.projectKey('/Work/A')).not.toBe(store.projectKey('/work/a'))
    const long = store.projectKey('/x'.repeat(1000))
    const k = store.keys(long)
    const all = [k.history, k.entry('lzx91k2a-3f9c'), k.collections, k.collection('lzx91k2a-3f9c'), k.environments, k.environment]
    for (const key of all) {
      expect(key.length).toBeLessThanOrEqual(128)
      expect(key).toContain(long)
    }
    expect(new Set(all).size).toBe(6)
    expect(store.keys(a).history).not.toBe(store.keys(b).history)
  })

  // Review Focus 3
  it('keeps an entry too large for one write, without its body', () => {
    const big = draft({ method: 'POST', bodyKind: 'text', body: 'x'.repeat(10 * 1024 * 1024) })
    const e = store.historyEntry({ id: 'h1', at: 1000, draft: big, response: { status: 201, ms: 12, size: 2, headers: {} } })
    expect(e.bodyDropped).toBe(true)
    expect(JSON.stringify(e.value).length).toBeLessThanOrEqual(store.ENTRY_MAX_JSON)
    expect(e.value.draft.method).toBe('POST')
    expect(e.value.draft.url).toBe('https://a.example/x')
    expect(e.item).toEqual({ id: 'h1', at: 1000, method: 'POST', url: 'https://a.example/x', status: 201, ms: 12 })
    const small = store.historyEntry({ id: 'h2', at: 1, draft: draft(), response: null })
    expect(small.bodyDropped).toBe(false)
    expect(small.item.status).toBeNull()
  })

  // Review Focus 1
  it('keeps no credential in history, a collection or an export', () => {
    const d = draft({ url: 'https://a.example/x?token=zzz', headers: [row('Authorization', 'Bearer abc123')] })
    const e = store.historyEntry({ id: 'h1', at: 1, draft: d, response: { status: 200, ms: 5, size: 1, headers: { 'Set-Cookie': 's=1' } } })
    const c = { id: 'c1', name: 'Mine', requests: [{ id: 'r1', name: 'one', draft: d }] }
    const col = store.collectionValue(c)
    expect(col.ok).toBe(true)
    for (const text of [JSON.stringify(e.value), JSON.stringify(e.item), JSON.stringify(col.value), store.exportCollection(c)])
      for (const leak of ['abc123', 'zzz', 's=1']) expect(text, leak).not.toContain(leak)
    expect(e.value.response.headers['Set-Cookie']).toBe('••••')
  })

  it('refuses an environment variable named like a secret, or a name a variable cannot have', () => {
    const env = (vars: Array<{ name: string; value: string }>) => ({ id: 'e1', name: 'Local', vars })
    expect(store.checkEnvironment(env([{ name: 'api_token', value: 'x' }]))).toEqual({ ok: false, reason: 'secret-name', names: ['api_token'] })
    expect(store.checkEnvironment(env([{ name: 'base_url', value: 'https://a.example' }]))).toEqual({ ok: true })
    expect(store.checkEnvironment(env([{ name: '1x', value: 'y' }]))).toEqual({ ok: false, reason: 'bad-name', names: ['1x'] })
  })

  it('keeps environments within one write', () => {
    const one = { id: 'e1', name: 'Local', vars: [{ name: 'base_url', value: 'https://a.example' }] }
    expect(store.environmentsValue([one])).toEqual({ ok: true, value: [one] })
    expect(store.environmentsValue([{ ...one, vars: [{ name: 'blob', value: 'x'.repeat(70000) }] }])).toEqual({ ok: false, reason: 'too-large' })
  })

  it('keeps the last 50 requests, newest first', () => {
    let list: unknown[] = []
    for (let i = 0; i < 50; i++) list = store.historyAfterAdd(list, { id: `h${i}`, at: i, method: 'GET', url: 'u', status: 200, ms: 1 }).list
    const next = store.historyAfterAdd(list, { id: 'new', at: 99, method: 'GET', url: 'u', status: 200, ms: 1 })
    expect(next.list).toHaveLength(50)
    expect(next.list[0].id).toBe('new')
    expect(next.drop).toEqual(['h0'])
  })

  it('refuses to keep a collection too large for one write', () => {
    const c = { id: 'c1', name: 'Big', requests: [{ id: 'r1', name: 'one', draft: draft({ method: 'POST', bodyKind: 'text', body: 'x'.repeat(70000) }) }] }
    expect(store.collectionValue(c)).toEqual({ ok: false, reason: 'too-large' })
  })

  it('exports a collection and imports it back', () => {
    const c = { id: 'c1', name: 'Mine', requests: [{ id: 'r1', name: 'list', draft: draft({ params: [row('page', '2')] }) }, { id: 'r2', name: 'add', draft: draft({ method: 'POST', bodyKind: 'json', body: '{"a": 1}' }) }] }
    const text = store.exportCollection(c)
    expect(text.endsWith('}\n')).toBe(true)
    expect(JSON.parse(text)).toMatchObject({ format: 'astera-http-collection', version: 1, name: 'Mine' })
    let n = 0
    const back = store.importCollection(text, () => `n${++n}`)
    expect(back.ok).toBe(true)
    expect(back.collection.name).toBe('Mine')
    expect(back.collection.id).toBe('n1')
    // The body comes back as written: re-serialising it would change a number such as 9007199254740993 (final review I2)
    expect(back.collection.requests.map((r: { name: string; draft: unknown }) => [r.name, r.draft])).toEqual([
      ['list', c.requests[0].draft],
      ['add', c.requests[1].draft]
    ])
    expect(store.importCollection('{', () => 'x')).toEqual({ ok: false, reason: 'not-json' })
    expect(store.importCollection('{"format":"other"}', () => 'x')).toEqual({ ok: false, reason: 'not-a-collection' })
    expect(store.importCollection(JSON.stringify({ format: 'astera-http-collection', version: 2, name: 'x', requests: [] }), () => 'x')).toEqual({ ok: false, reason: 'newer' })
    const trace = JSON.stringify({ format: 'astera-http-collection', version: 1, name: 'x', requests: [{ name: 't', draft: { ...draft(), method: 'TRACE' } }] })
    expect(store.importCollection(trace, () => 'x')).toEqual({ ok: false, reason: 'not-a-collection' })
    // Unknown fields go; missing ones take the empty draft's
    const loose = JSON.stringify({ format: 'astera-http-collection', version: 1, name: 'x', requests: [{ name: 'l', draft: { method: 'GET', url: 'https://a.example/', extra: 1 } }] })
    expect(store.importCollection(loose, () => 'x').collection.requests[0].draft).toEqual(draft({ url: 'https://a.example/' }))
  })

  it('reads a kept draft back field by field, refusing a method the panel does not send', () => {
    expect(store.readDraft({ method: 'get', url: 'https://a.example/', junk: 1 })).toEqual(draft({ url: 'https://a.example/' }))
    expect(store.readDraft({ method: 'TRACE', url: 'x' })).toBeNull()
    expect(store.readDraft(null)).toBeNull()
  })

  // The tab and the sidebar view can each have changed a collection since the other read it: a move names the request,
  // not the row it was drawn in
  it('moves a request by its id, leaving the order alone at an end or when it is gone', () => {
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    const ids = (l: Array<{ id: string }>) => l.map((r) => r.id)
    expect(ids(store.movedRequest(list, 'b', -1))).toEqual(['b', 'a', 'c'])
    expect(ids(store.movedRequest(list, 'b', 1))).toEqual(['a', 'c', 'b'])
    expect(ids(store.movedRequest(list, 'a', -1))).toEqual(['a', 'b', 'c'])
    expect(ids(store.movedRequest(list, 'c', 1))).toEqual(['a', 'b', 'c'])
    expect(ids(store.movedRequest(list, 'gone', 1))).toEqual(['a', 'b', 'c'])
    expect(ids(list)).toEqual(['a', 'b', 'c'])
  })

  // The bridge answers at most 20 calls a second for a panel: Clear on a full history (50 entries) went past it in the
  // real run, deleting 17 entries and leaving the list naming them
  it('tries a storage call again a second later when the bridge refused it for coming too fast, and only then', async () => {
    const waits: number[] = []
    const pause = async (ms: number) => {
      waits.push(ms)
    }
    let n = 0
    const flaky = async () => {
      if (++n < 3) throw new Error('TOO_MANY_CALLS: at most 20 a second')
      return 'ok'
    }
    expect(await store.paced(flaky, pause)).toBe('ok')
    expect([n, waits]).toEqual([3, [1000, 1000]])
    await expect(store.paced(async () => Promise.reject(new Error('STORAGE_FULL: at most 5 MiB')), pause)).rejects.toThrow('STORAGE_FULL')
    expect(waits).toHaveLength(2)
    let m = 0
    const always = async () => {
      m++
      throw new Error('TOO_MANY_CALLS: at most 20 a second')
    }
    await expect(store.paced(always, pause)).rejects.toThrow('TOO_MANY_CALLS')
    expect(m).toBe(5)
  })

  it('reads a missing or malformed list as empty', () => {
    const isItem = (x: unknown) => typeof x === 'object' && x !== null && typeof (x as { id?: unknown }).id === 'string'
    expect(store.readList(undefined, isItem)).toEqual([])
    expect(store.readList({}, isItem)).toEqual([])
    expect(store.readList([{ id: 'a' }, { id: 1 }, null], isItem)).toEqual([{ id: 'a' }])
  })
})
