// The HTTP API client's storage (PE-02 and the spec's workspace isolation): history, collections and environments
// live in the panel's storage under keys of the project the panel was opened in (context().project, which needs
// workspace.read; a panel with no project keeps one set of its own), so one project's requests never show in another's.
// Everything kept is masked first (lib/mask.js), and each value fits one storage write (64 KiB as JSON). A classic
// script with no DOM, using httpClient.mask and httpClient.request: tested in Node (test/store.test.ts).
'use strict'
;(() => {
  const ENTRY_MAX_JSON = 60000
  const HISTORY_KEPT = 50
  const FORMAT = 'astera-http-collection'
  const VERSION = 1
  const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/
  const mask = () => globalThis.httpClient.mask
  const request = () => globalThis.httpClient.request
  const fits = (value) => JSON.stringify(value).length <= ENTRY_MAX_JSON

  /** FNV-1a, 32 bits, over UTF-16 code units, as 8 hex digits. */
  function fnv1a32(text) {
    let h = 0x811c9dc5
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 0x01000193) >>> 0
    }
    return h.toString(16).padStart(8, '0')
  }

  /** The project a panel's storage is kept under: 'none' with no project; a Windows path read in any case. */
  function projectKey(root) {
    if (typeof root !== 'string' || root === '') return 'none'
    return `p${fnv1a32(/^[A-Za-z]:\\/.test(root) ? root.toLowerCase() : root)}`
  }

  /** The storage keys of a project; an id is the panel's own, short, so every key stays under 128 characters. */
  const keys = (project) => ({
    history: `h:${project}`,
    entry: (id) => `he:${project}:${id}`,
    collections: `c:${project}`,
    collection: (id) => `ce:${project}:${id}`,
    environments: `e:${project}`,
    environment: `ec:${project}`
  })

  /** A history entry to keep: the draft masked, the answer's status, time, size and masked headers, never its body;
   *  past one storage write the request body is left out (and said), and past that only the method and URL stay. */
  function historyEntry(d) {
    const draft = mask().maskDraft(d.draft)
    const response = d.response === null ? null : { status: d.response.status, ms: d.response.ms, size: d.response.size, headers: mask().maskHeaderObject(d.response.headers) }
    const item = { id: d.id, at: d.at, method: draft.method, url: draft.url.slice(0, 500), status: response?.status ?? null, ms: response?.ms ?? null }
    let value = { v: 1, id: d.id, at: d.at, draft, response, bodyDropped: false }
    if (fits(value)) return { item, value, bodyDropped: false }
    value = { ...value, draft: { ...draft, body: '' }, bodyDropped: true }
    if (!fits(value)) value = { ...value, draft: { ...request().emptyDraft(), method: draft.method, url: draft.url.slice(0, 2000) }, response: response === null ? null : { ...response, headers: {} } }
    return { item, value, bodyDropped: true }
  }

  /** The history list with `item` first, at most HISTORY_KEPT; `drop` names the entries pushed out. */
  function historyAfterAdd(list, item) {
    const all = [item, ...list.filter((x) => x.id !== item.id)]
    return { list: all.slice(0, HISTORY_KEPT), drop: all.slice(HISTORY_KEPT).map((x) => x.id) }
  }

  /** Whether an environment may be kept: a variable named like a credential is refused, so a token is kept as a
   *  secret and written {{secret:name}}; a name a {{variable}} cannot have is refused too. */
  function checkEnvironment(env) {
    const names = env.vars.map((v) => v.name)
    const secretNames = names.filter((n) => mask().isSensitive(n))
    if (secretNames.length > 0) return { ok: false, reason: 'secret-name', names: secretNames }
    const bad = names.filter((n) => !VARIABLE_NAME.test(n))
    if (bad.length > 0) return { ok: false, reason: 'bad-name', names: bad }
    return { ok: true }
  }

  const environmentsValue = (list) => (fits(list) ? { ok: true, value: list } : { ok: false, reason: 'too-large' })

  /** A collection to keep, its drafts masked, or too large for one storage write (it can be exported instead). */
  function collectionValue(c) {
    const value = { v: 1, id: c.id, name: c.name, requests: c.requests.map((r) => ({ id: r.id, name: r.name, draft: mask().maskDraft(r.draft) })) }
    return fits(value) ? { ok: true, value } : { ok: false, reason: 'too-large' }
  }

  /** A collection as a file, masked. */
  const exportCollection = (c) =>
    `${JSON.stringify({ format: FORMAT, version: VERSION, name: c.name, requests: c.requests.map((r) => ({ name: r.name, draft: mask().maskDraft(r.draft) })) }, null, 2)}\n`

  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  const readRows = (v) =>
    Array.isArray(v)
      ? v.filter((r) => isObject(r) && typeof r.name === 'string' && typeof r.value === 'string').map((r) => ({ name: r.name, value: r.value, on: r.on !== false }))
      : []

  /** A draft read from a file field by field, unknown fields dropped and missing ones the empty draft's; null when its
   *  method is not one the panel sends. */
  function readDraft(d) {
    if (!isObject(d)) return null
    const empty = request().emptyDraft()
    const method = typeof d.method === 'string' ? d.method.toUpperCase() : empty.method
    if (!request().METHODS.includes(method)) return null
    const timeoutS = typeof d.timeoutS === 'number' && d.timeoutS >= 1 && d.timeoutS <= 120 ? d.timeoutS : empty.timeoutS
    return {
      method,
      url: typeof d.url === 'string' ? d.url : '',
      params: readRows(d.params),
      headers: readRows(d.headers),
      bodyKind: d.bodyKind === 'json' || d.bodyKind === 'text' ? d.bodyKind : 'none',
      body: typeof d.body === 'string' ? d.body : '',
      timeoutS
    }
  }

  /** A collection read from a file, or why not. */
  function importCollection(text, newId) {
    let v
    try {
      v = JSON.parse(text)
    } catch {
      return { ok: false, reason: 'not-json' }
    }
    if (!isObject(v) || v.format !== FORMAT || !Number.isInteger(v.version) || !Array.isArray(v.requests)) return { ok: false, reason: 'not-a-collection' }
    if (v.version > VERSION) return { ok: false, reason: 'newer' }
    const id = newId()
    const requests = []
    for (const r of v.requests) {
      const draft = isObject(r) ? readDraft(r.draft) : null
      if (draft === null) return { ok: false, reason: 'not-a-collection' }
      requests.push({ id: newId(), name: typeof r.name === 'string' && r.name.trim() !== '' ? r.name.trim() : draft.url, draft })
    }
    return { ok: true, collection: { id, name: typeof v.name === 'string' && v.name.trim() !== '' ? v.name.trim() : 'Imported', requests } }
  }

  /** What storage answered for a list, which may be missing or written by another version: its well-formed items. */
  const readList = (value, isItem) => (Array.isArray(value) ? value.filter(isItem) : [])

  /** One bridge call, tried again a second later (at most five times in all) when the bridge refused it for coming too
   *  fast: a panel's bridge answers at most 20 calls a second. Any other refusal is thrown at once. */
  async function paced(call, pause) {
    for (let tries = 1; ; tries++) {
      try {
        return await call()
      } catch (e) {
        if (!String(e?.message ?? e).startsWith('TOO_MANY_CALLS') || tries === 5) throw e
        await pause(1000)
      }
    }
  }

  /** A new list with the request named by id moved one place up (-1) or down (1); the same order at an end or when it is gone. */
  function movedRequest(list, id, delta) {
    const next = [...list]
    const i = next.findIndex((r) => r.id === id)
    const j = i + delta
    if (i < 0 || j < 0 || j >= next.length) return next
    ;[next[i], next[j]] = [next[j], next[i]]
    return next
  }

  ;(globalThis.httpClient ??= {}).store = {
    ENTRY_MAX_JSON,
    HISTORY_KEPT,
    FORMAT,
    VERSION,
    projectKey,
    keys,
    historyEntry,
    historyAfterAdd,
    checkEnvironment,
    environmentsValue,
    collectionValue,
    exportCollection,
    importCollection,
    readDraft,
    readList,
    paced,
    movedRequest
  }
})()
