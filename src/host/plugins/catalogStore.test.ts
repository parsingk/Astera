import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { catalogSourceProblem, createCatalogStore } from './catalogStore'
import { generateCatalogKey, signIndex } from './catalogVerify'
import { OFFICIAL_CATALOG, type OfficialCatalog } from './trustRoot'
import { removeFixture } from '../../core/testFixtures'

let dir: string
let root: string
let registry: string
const key = generateCatalogKey()
const ARTIFACT = Buffer.from('fake package bytes')
const SHA = createHash('sha256').update(ARTIFACT).digest('hex')

const indexText = (over: Record<string, unknown> = {}, version: Record<string, unknown> = {}): string =>
  JSON.stringify({
    schemaVersion: 1,
    sequence: 1,
    expires: '2099-01-01T00:00:00Z',
    plugins: [
      {
        id: 'astera-hello-panel',
        publisher: 'example',
        name: 'Hello Panel',
        category: 'development',
        trustLevel: 'restricted-ui',
        versions: [{ version: '0.1.0', asteraRange: '>=1.0.0', artifactUrl: 'artifacts/hello.tgz', sha256: SHA, sizeBytes: ARTIFACT.length, permissions: ['panels.register'], ...version }]
      }
    ],
    ...over
  })
/** Writes a local registry: index.json, its signature, and the artifact beside it. */
const publish = async (text: string, sigOf: (b: Buffer) => string = (b) => signIndex(b, 'main', key.privateKeyPem)): Promise<string> => {
  await fs.mkdir(path.join(registry, 'artifacts'), { recursive: true })
  await fs.writeFile(path.join(registry, 'artifacts', 'hello.tgz'), ARTIFACT)
  await fs.writeFile(path.join(registry, 'index.json'), text)
  await fs.writeFile(path.join(registry, 'index.json.sig'), sigOf(Buffer.from(text)))
  return path.join(registry, 'index.json')
}
const SOURCE = (url: string): { url: string; keys: { id: string; publicKey: string }[] } => ({ url, keys: [{ id: 'main', publicKey: key.publicKey }] })

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'catalog-'))
  root = path.join(dir, 'plugins')
  registry = path.join(dir, 'registry')
  await fs.mkdir(root, { recursive: true })
})
afterEach(async () => {
  await removeFixture(dir)
})

// Phase 4: where the catalog is, and the keys it is checked with
describe('catalogSourceProblem', () => {
  it('takes an https address or an absolute path to a .json index, with one to eight keys', () => {
    expect(catalogSourceProblem(SOURCE('https://example.invalid/index.json'))).toBeNull()
    expect(catalogSourceProblem(SOURCE(path.resolve('registry', 'index.json')))).toBeNull()
    expect(catalogSourceProblem(SOURCE('http://example.invalid/index.json'))).toBe('url must be an https address or the absolute path of a .json index on this computer')
    expect(catalogSourceProblem(SOURCE('relative/index.json'))).toBe('url must be an https address or the absolute path of a .json index on this computer')
    expect(catalogSourceProblem({ url: 'https://example.invalid/index.json', keys: [] })).toBe('keys must list 1 to 8 keys')
    expect(catalogSourceProblem({ url: 'https://example.invalid/index.json', keys: [{ id: 'main', publicKey: 'bm90' }] })).toBe('key main is not an Ed25519 public key')
  })
})

describe('createCatalogStore', () => {
  it('uses the official catalog until a source is set, and forgets the own copy with the source', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    expect(await store.current()).toEqual({ official: true, url: OFFICIAL_CATALOG.url, catalog: null })
    await store.setSource(SOURCE(await publish(indexText())))
    expect(await store.refresh()).toEqual({ ok: true })
    expect((await store.current()).official).toBe(false)
    await store.clearSource()
    expect(await store.current()).toEqual({ official: true, url: OFFICIAL_CATALOG.url, catalog: null })
    await expect(fs.stat(path.join(root, 'catalog-cache.json'))).rejects.toThrow()
  })

  it('reads a signed local index, keeps it, and shows the kept copy with when it was read', async () => {
    let clock = 1000
    const store = createCatalogStore({ root, now: () => clock })
    await store.setSource(SOURCE(await publish(indexText())))
    expect(await store.refresh()).toEqual({ ok: true })
    clock = 5000
    const c = await store.current()
    if (!c.catalog) throw new Error(JSON.stringify(c))
    expect(c.catalog.plugins.map((p) => p.id)).toEqual(['astera-hello-panel'])
    expect(c.fetchedAt).toBe(1000)
    expect(c.expired).toBe(false)
  })

  // PE-E part 2: a snapshot for astera.run names the exact index bytes it was taken from
  it('the view names the sha256 of the index it kept', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    const text = indexText()
    await store.setSource(SOURCE(await publish(text)))
    expect((await store.current()).sha256).toBeUndefined()
    expect(await store.refresh()).toEqual({ ok: true })
    expect((await store.current()).sha256).toBe(createHash('sha256').update(Buffer.from(text)).digest('hex'))
  })

  it('refuses an index whose signature does not match, keeping the copy it had', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    await store.setSource(SOURCE(await publish(indexText())))
    await store.refresh()
    await publish(indexText({ sequence: 2 }), () => `main:${Buffer.alloc(64).toString('base64')}`)
    expect(await store.refresh()).toEqual({ ok: false, problem: 'the signature does not match the index' })
    const c = await store.current()
    expect(c.catalog?.sequence).toBe(1)
  })

  it('refuses an older index after a newer one, and another of the same number', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    await store.setSource(SOURCE(await publish(indexText({ sequence: 5 }))))
    await store.refresh()
    await publish(indexText({ sequence: 4 }))
    expect(await store.refresh()).toEqual({ ok: false, problem: 'the index is number 4, older than number 5 already read: an older index is not taken back' })
    await publish(indexText({ sequence: 5, expires: '2098-01-01T00:00:00Z' }))
    expect((await store.refresh()).ok).toBe(false)
  })

  // PE-D part 2a final review minor 14: the plugin list reads the kept index every few seconds; one unchanged since the
  // last read is not verified and parsed again, and its expiry is still judged against the clock
  it('reuses the kept index it verified while it is unchanged, and reads a new one after a refresh', async () => {
    let clock = 0
    const store = createCatalogStore({ root, now: () => clock })
    await store.setSource(SOURCE(await publish(indexText({ expires: '2029-01-01T00:00:00Z' }))))
    await store.refresh()
    const first = await store.current()
    expect((await store.current()).catalog).toBe(first.catalog)
    clock = Date.parse('2030-01-01T00:00:00Z')
    expect((await store.current()).expired).toBe(true)
    clock = 0
    await publish(indexText({ sequence: 2, expires: '2029-01-01T00:00:00Z' }))
    await store.refresh()
    const next = await store.current()
    expect(next.catalog).not.toBe(first.catalog)
    expect(next.catalog?.sequence).toBe(2)
  })

  it('says an index past its expiry is expired', async () => {
    const store = createCatalogStore({ root, now: () => Date.parse('2030-01-01T00:00:00Z') })
    await store.setSource(SOURCE(await publish(indexText({ expires: '2029-01-01T00:00:00Z' }))))
    await store.refresh()
    const c = await store.current()
    expect(c.expired).toBe(true)
  })

  it('downloads an artifact beside a local index once, checked against its sha256 and size', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    await store.setSource(SOURCE(await publish(indexText())))
    await store.refresh()
    const c = await store.current()
    if (!c.catalog) throw new Error('no catalog')
    const file = await store.download(c.catalog.plugins[0].versions[0])
    expect(await fs.readFile(file)).toEqual(ARTIFACT)
    expect(path.dirname(file)).toBe(path.join(root, '.downloads'))
  })

  it('refuses an artifact whose bytes are not the ones the index names', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    await store.setSource(SOURCE(await publish(indexText({}, { sha256: 'b'.repeat(64) }))))
    await store.refresh()
    const c = await store.current()
    if (!c.catalog) throw new Error('no catalog')
    await expect(store.download(c.catalog.plugins[0].versions[0])).rejects.toThrow('artifacts/hello.tgz is not the package the catalog names: its sha256 differs')
  })

  it('reads an https index and artifact through fetch, refusing a body over its size and a redirect away from https', async () => {
    const text = indexText({}, { artifactUrl: 'https://cdn.example.invalid/hello.tgz' })
    const answers: Record<string, { body: Buffer; url?: string }> = {
      'https://example.invalid/index.json': { body: Buffer.from(text) },
      'https://example.invalid/index.json.sig': { body: Buffer.from(signIndex(Buffer.from(text), 'main', key.privateKeyPem)) },
      'https://cdn.example.invalid/hello.tgz': { body: ARTIFACT }
    }
    const fetchFake = (async (url: string) => {
      const a = answers[url]
      return a ? new Response(new Uint8Array(a.body), { status: 200 }) : new Response('no', { status: 404 })
    }) as unknown as typeof fetch
    const store = createCatalogStore({ root, now: () => 0, fetch: fetchFake })
    await store.setSource(SOURCE('https://example.invalid/index.json'))
    expect(await store.refresh()).toEqual({ ok: true })
    const c = await store.current()
    if (!c.catalog) throw new Error('no catalog')
    const v = c.catalog.plugins[0].versions[0]
    expect(await fs.readFile(await store.download(v))).toEqual(ARTIFACT)
    answers['https://cdn.example.invalid/hello.tgz'] = { body: Buffer.concat([ARTIFACT, Buffer.from('more')]) }
    await fs.rm(path.join(root, '.downloads'), { recursive: true, force: true })
    await expect(store.download(v)).rejects.toThrow(`is larger than the ${ARTIFACT.length} bytes the catalog names`)
    const redirected = (async () => Object.defineProperty(new Response(new Uint8Array(ARTIFACT), { status: 200 }), 'url', { value: 'http://evil.invalid/hello.tgz' })) as unknown as typeof fetch
    const store2 = createCatalogStore({ root, now: () => 0, fetch: redirected })
    await expect(store2.download(v)).rejects.toThrow('was answered from http://evil.invalid/hello.tgz, not an https address')
  })

  it('never reads an artifact path that leaves the folder of a local index', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    await store.setSource(SOURCE(await publish(indexText())))
    await store.refresh()
    await expect(store.download({ version: '0.1.0', asteraRange: '>=1.0.0', artifactUrl: '../outside.tgz', sha256: SHA, sizeBytes: 1, permissions: [] })).rejects.toThrow('is not beside the index')
  })
})

// Phase 4 final review: I2, I3, m1, m2, m18
describe('createCatalogStore, final review fixes', () => {
  const other = generateCatalogKey()

  // PE-C (trust root design, "The floor"): the floor is its own record by address, so taking a key away no longer lets an
  // older index back; only forgetting the source starts it over (this replaces the Phase 4 I2 rule)
  it('keeps an own source’s floor when its key is removed, and starts again only after it is cleared', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    await store.setSource(SOURCE(await publish(indexText({ sequence: 5 }))))
    expect(await store.refresh()).toEqual({ ok: true })
    await publish(indexText({ sequence: 2 }), (b) => signIndex(b, 'next', other.privateKeyPem))
    const next = { url: path.join(registry, 'index.json'), keys: [{ id: 'next', publicKey: other.publicKey }] }
    await store.setSource(next)
    expect(await store.refresh()).toEqual({ ok: false, problem: 'the index is number 2, older than number 5 already read: an older index is not taken back' })
    expect(await store.clearSource()).toEqual({ changed: true })
    expect(await store.clearSource()).toEqual({ changed: false })
    await store.setSource(next)
    expect(await store.refresh()).toEqual({ ok: true })
  })

  it('seeds the floor from a kept copy that still verifies, as an install from before this release has', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    await store.setSource(SOURCE(await publish(indexText({ sequence: 3 }))))
    await store.refresh()
    await fs.rm(path.join(root, 'catalog-floor.json'), { force: true })
    await publish(indexText({ sequence: 1 }))
    expect(await store.refresh()).toEqual({ ok: false, problem: 'the index is number 1, older than number 3 already read: an older index is not taken back' })
  })

  it('reseeds an unreadable floor file and ignores a wrong-shaped entry, never reading it as 0', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    const url = await publish(indexText({ sequence: 3 }))
    await store.setSource(SOURCE(url))
    await store.refresh()
    await publish(indexText({ sequence: 2 }))
    for (const text of ['{', JSON.stringify({ [url]: { indexSequence: 'x' } }), JSON.stringify({ [url]: { indexSequence: 0, indexSha256: 'a'.repeat(64) } })]) {
      await fs.writeFile(path.join(root, 'catalog-floor.json'), text)
      expect(await store.refresh()).toEqual({ ok: false, problem: 'the index is number 2, older than number 3 already read: an older index is not taken back' })
    }
  })

  it('reads artifacts beside a local index named with forward slashes or . and .. parts (I3)', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    await publish(indexText())
    for (const url of [path.join(registry, 'index.json').split(path.sep).join('/'), path.join(registry, 'sub', '..', 'index.json'), `${registry}${path.sep}.${path.sep}index.json`]) {
      await store.setSource(SOURCE(url))
      expect(await store.refresh(), url).toEqual({ ok: true })
      const c = await store.current()
      if (!c.catalog) throw new Error(url)
      await fs.rm(path.join(root, '.downloads'), { recursive: true, force: true })
      expect(await fs.readFile(await store.download(c.catalog.plugins[0].versions[0])), url).toEqual(ARTIFACT)
      await store.clearSource()
    }
  })

  it('follows a redirect only to https, hop by hop (m1)', async () => {
    const text = indexText({}, { artifactUrl: 'https://a.invalid/hello.tgz' })
    const answers: Record<string, () => Response> = {
      'https://example.invalid/index.json': () => new Response(text, { status: 200 }),
      'https://example.invalid/index.json.sig': () => new Response(signIndex(Buffer.from(text), 'main', key.privateKeyPem), { status: 200 }),
      'https://a.invalid/hello.tgz': () => new Response(null, { status: 302, headers: { location: 'http://b.invalid/hello.tgz' } }),
      'http://b.invalid/hello.tgz': () => new Response(null, { status: 302, headers: { location: 'https://c.invalid/hello.tgz' } }),
      'https://c.invalid/hello.tgz': () => new Response(new Uint8Array(ARTIFACT), { status: 200 })
    }
    const seen: string[] = []
    const fetchFake = (async (url: string) => {
      seen.push(url)
      return answers[url]?.() ?? new Response('no', { status: 404 })
    }) as unknown as typeof fetch
    const store = createCatalogStore({ root, now: () => 0, fetch: fetchFake })
    await store.setSource(SOURCE('https://example.invalid/index.json'))
    await store.refresh()
    const c = await store.current()
    if (!c.catalog) throw new Error('no catalog')
    await expect(store.download(c.catalog.plugins[0].versions[0])).rejects.toThrow('https://a.invalid/hello.tgz redirects to http://b.invalid/hello.tgz, not an https address')
    expect(seen).not.toContain('http://b.invalid/hello.tgz')
    // PE-D part 2a: an https hop to another host is refused too; one to the same host is followed
    answers['https://a.invalid/hello.tgz'] = () => new Response(null, { status: 302, headers: { location: 'https://c.invalid/hello.tgz' } })
    await expect(store.download(c.catalog.plugins[0].versions[0])).rejects.toThrow('which is neither a.invalid nor a host Astera accepts plugin files from')
    answers['https://a.invalid/hello.tgz'] = () => new Response(null, { status: 302, headers: { location: 'https://a.invalid/files/hello.tgz' } })
    answers['https://a.invalid/files/hello.tgz'] = () => new Response(new Uint8Array(ARTIFACT), { status: 200 })
    expect(await fs.readFile(await store.download(c.catalog.plugins[0].versions[0]))).toEqual(ARTIFACT)
  })

  it('gives up on a download that stops sending, however large it is (m2)', async () => {
    const stalled = (async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array([1, 2, 3]))
          }
        }),
        { status: 200 }
      )) as unknown as typeof fetch
    const store = createCatalogStore({ root, now: () => 0, fetch: stalled, idleMs: 50 })
    await store.setSource(SOURCE('https://example.invalid/index.json'))
    await expect(store.download({ version: '0.1.0', asteraRange: '>=1.0.0', artifactUrl: 'https://a.invalid/x.tgz', sha256: SHA, sizeBytes: 100, permissions: [] })).rejects.toThrow(
      'https://a.invalid/x.tgz stopped sending for 50 ms'
    )
  })

  it('lets a download that keeps coming take longer than the wait for it to start', async () => {
    // Node's own fetch, not a fake: its body is cut by the signal it was given, and a fake that does not do that is how
    // a 20 s limit on the whole download went unnoticed
    const chunks = 8
    const everyMs = 150
    // A second for the answer to start, so a busy machine still makes it; the chunks take longer than that in all
    const startMs = 1000
    const body = Buffer.alloc(chunks * 1024, 7)
    const sha = createHash('sha256').update(body).digest('hex')
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      // The answer starts now. Left alone, Node sends the head with the first chunk, and the wait for a start then
      // hangs on the chunks' pace: with 100 ms to start and a first chunk at 40, a loaded Windows runner missed it
      // (2026-12-24)
      res.flushHeaders()
      let n = 0
      const t = setInterval(() => {
        res.write(body.subarray(n * 1024, (n + 1) * 1024))
        if (++n === chunks) {
          clearInterval(t)
          res.end()
        }
      }, everyMs)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    // The store sees an https address; the bytes come from the local server, through the signal the store passed
    const viaLocal = (async (_url: string, init?: RequestInit) => {
      const r = await fetch(local, init)
      return new Response(r.body, { status: r.status, headers: r.headers })
    }) as unknown as typeof fetch
    try {
      const store = createCatalogStore({ root, now: () => 0, fetch: viaLocal, startMs, idleMs: 10_000 })
      await store.setSource(SOURCE('https://example.invalid/index.json'))
      const began = Date.now()
      const file = await store.download({ version: '0.1.0', asteraRange: '>=1.0.0', artifactUrl: 'https://a.invalid/x.tgz', sha256: sha, sizeBytes: body.length, permissions: [] })
      // What the case is about: the download outlasted the wait for its start, and was not cut for it
      expect(Date.now() - began).toBeGreaterThan(startMs)
      expect(await fs.readFile(file)).toEqual(body)
    } finally {
      server.close()
    }
  })

  it('still gives up on an answer that does not start in time', async () => {
    const silent = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })) as unknown as typeof fetch
    const store = createCatalogStore({ root, now: () => 0, fetch: silent, startMs: 50 })
    await store.setSource(SOURCE('https://example.invalid/index.json'))
    await expect(store.download({ version: '0.1.0', asteraRange: '>=1.0.0', artifactUrl: 'https://a.invalid/x.tgz', sha256: SHA, sizeBytes: 100, permissions: [] })).rejects.toThrow(
      /timeout/i
    )
  })

  it('asks for the signature beside an index address with a query (m18)', async () => {
    const text = indexText()
    const seen: string[] = []
    const fetchFake = (async (url: string) => {
      seen.push(url)
      if (url === 'https://example.invalid/index.json?ref=main') return new Response(text, { status: 200 })
      if (url === 'https://example.invalid/index.json.sig?ref=main') return new Response(signIndex(Buffer.from(text), 'main', key.privateKeyPem), { status: 200 })
      return new Response('no', { status: 404 })
    }) as unknown as typeof fetch
    const store = createCatalogStore({ root, now: () => 0, fetch: fetchFake })
    await store.setSource(SOURCE('https://example.invalid/index.json?ref=main'))
    expect(await store.refresh()).toEqual({ ok: true })
    expect(seen).toEqual(['https://example.invalid/index.json?ref=main', 'https://example.invalid/index.json.sig?ref=main'])
  })
})

// PE-C (trust root design): the official catalog Astera trusts with no setup. Root keys sign keys.json, which names the
// catalog keys that sign index.json; the floor survives rotation and is recovered by a new key list
describe('the official catalog', () => {
  const rootA = generateCatalogKey()
  const rootB = generateCatalogKey()
  const cat1 = generateCatalogKey()
  const cat2 = generateCatalogKey()
  const NOW = Date.parse('2026-12-02T00:00:00Z')
  let official: string
  beforeEach(async () => {
    official = path.join(dir, 'official')
    await fs.mkdir(path.join(official, 'artifacts'), { recursive: true })
    await fs.writeFile(path.join(official, 'artifacts', 'hello.tgz'), ARTIFACT)
  })
  const OFFICIAL = (over: Partial<OfficialCatalog> = {}): OfficialCatalog => ({
    url: path.join(official, 'index.json'),
    rootEpoch: 1,
    rootKeys: [
      { id: 'root-a', publicKey: rootA.publicKey },
      { id: 'root-b', publicKey: rootB.publicKey }
    ],
    ...over
  })
  const CAT = { 'cat-1': cat1, 'cat-2': cat2 } as const
  const keysText = (over: Record<string, unknown> = {}, names: (keyof typeof CAT)[] = ['cat-1']): string =>
    JSON.stringify({ schemaVersion: 1, version: 1, expires: '2099-01-01T00:00:00Z', minIndexSequence: 1, catalogKeys: names.map((id) => ({ id, publicKey: CAT[id].publicKey })), ...over })
  const officialIndex = (over: Record<string, unknown> = {}): string =>
    indexText({ generatedAt: '2026-12-01T00:00:00Z', expires: '2027-03-01T00:00:00Z', publishers: [{ id: 'example', name: 'Example', ids: ['astera-hello-panel'] }], ...over })
  const withPlugin = (text: string, over: Record<string, unknown>): string => {
    const v = JSON.parse(text) as { plugins: Record<string, unknown>[] }
    v.plugins[0] = { ...v.plugins[0], ...over }
    return JSON.stringify(v)
  }
  /** Writes the official registry: keys.json signed by `keysBy`, index.json signed by `indexBy`. */
  const publishOfficial = async (a: { keys?: string; keysBy?: [string, string]; index?: string; indexBy?: keyof typeof CAT | [string, string] } = {}): Promise<void> => {
    const keys = a.keys ?? keysText()
    const [kid, kpem] = a.keysBy ?? ['root-a', rootA.privateKeyPem]
    await fs.writeFile(path.join(official, 'keys.json'), keys)
    await fs.writeFile(path.join(official, 'keys.json.sig'), signIndex(Buffer.from(keys), kid, kpem))
    const index = a.index ?? officialIndex()
    const by = a.indexBy ?? 'cat-1'
    const [iid, ipem] = typeof by === 'string' ? [by, CAT[by].privateKeyPem] : by
    await fs.writeFile(path.join(official, 'index.json'), index)
    await fs.writeFile(path.join(official, 'index.json.sig'), signIndex(Buffer.from(index), iid, ipem))
  }
  const officialStore = (over: Partial<OfficialCatalog> = {}): ReturnType<typeof createCatalogStore> => createCatalogStore({ root, now: () => NOW, official: OFFICIAL(over) })
  const older = (n: number, than: number): string => `the index is number ${n}, older than number ${than} already read: an older index is not taken back`

  it('is the source when none is set, and a set source replaces it until it is cleared', async () => {
    const store = officialStore()
    expect(await store.source()).toMatchObject({ kind: 'official', url: path.join(official, 'index.json') })
    await store.setSource(SOURCE(await publish(indexText())))
    expect(await store.source()).toMatchObject({ kind: 'own', url: path.join(registry, 'index.json') })
    expect(await store.clearSource()).toEqual({ changed: true })
    expect((await store.source()).kind).toBe('official')
  })

  it('takes a root-signed key list and an index signed by a key it names', async () => {
    await publishOfficial()
    const store = officialStore()
    expect(await store.refresh()).toEqual({ ok: true })
    const c = await store.current()
    expect(c).toMatchObject({ official: true, url: path.join(official, 'index.json'), expired: false })
    expect(c.catalog?.sequence).toBe(1)
  })

  it('refuses a key list signed by a catalog key or an unknown key, and an index signed by a key the list does not name', async () => {
    const store = officialStore()
    await publishOfficial({ keysBy: ['cat-1', cat1.privateKeyPem] })
    expect(await store.refresh()).toEqual({ ok: false, problem: 'the key list is signed by key cat-1, which is not one this Astera trusts' })
    await publishOfficial({ keysBy: ['root-a', generateCatalogKey().privateKeyPem] })
    expect(await store.refresh()).toEqual({ ok: false, problem: 'the signature does not match the key list' })
    await publishOfficial({ indexBy: 'cat-2' })
    expect(await store.refresh()).toEqual({ ok: false, problem: 'the index is signed by key cat-2, which is not one this Astera trusts' })
    expect((await store.current()).catalog).toBeNull()
  })

  it('refuses a lower or forked key-list version, and takes a lower one after rootEpoch is raised', async () => {
    const store = officialStore()
    await publishOfficial({ keys: keysText({ version: 3 }) })
    expect(await store.refresh()).toEqual({ ok: true })
    await publishOfficial({ keys: keysText({ version: 2 }), index: officialIndex({ sequence: 2 }) })
    expect(await store.refresh()).toEqual({ ok: false, problem: 'the key list is version 2, older than version 3 already read: an older key list is not taken back' })
    await publishOfficial({ keys: keysText({ version: 3, expires: '2098-01-01T00:00:00Z' }), index: officialIndex({ sequence: 2 }) })
    expect(await store.refresh()).toEqual({ ok: false, problem: 'the key list is version 3, as the one already read, but not the same: refused' })
    await publishOfficial({ keys: keysText({ version: 1 }), index: officialIndex({ sequence: 2 }) })
    expect(await officialStore({ rootEpoch: 2 }).refresh()).toEqual({ ok: true })
  })

  it('stops an index signed by a key removed from a newer key list', async () => {
    const store = officialStore()
    await publishOfficial({ keys: keysText({}, ['cat-1', 'cat-2']), indexBy: 'cat-2' })
    expect(await store.refresh()).toEqual({ ok: true })
    await publishOfficial({ keys: keysText({ version: 2 }, ['cat-1']), index: officialIndex({ sequence: 2 }), indexBy: 'cat-2' })
    expect(await store.refresh()).toEqual({ ok: false, problem: 'the index is signed by key cat-2, which is not one this Astera trusts' })
  })

  it('keeps the index floor across a catalog-key rotation inside one key list (PE-T19)', async () => {
    const store = officialStore()
    const both = keysText({}, ['cat-1', 'cat-2'])
    await publishOfficial({ keys: both, index: officialIndex({ sequence: 5 }), indexBy: 'cat-1' })
    expect(await store.refresh()).toEqual({ ok: true })
    await publishOfficial({ keys: both, index: officialIndex({ sequence: 4 }), indexBy: 'cat-2' })
    expect(await store.refresh()).toEqual({ ok: false, problem: older(4, 5) })
    await publishOfficial({ keys: both, index: officialIndex({ sequence: 6 }), indexBy: 'cat-2' })
    expect(await store.refresh()).toEqual({ ok: true })
  })

  it('recovers from a pushed-up sequence with a new key list’s minIndexSequence', async () => {
    const store = officialStore()
    const both = keysText({}, ['cat-1', 'cat-2'])
    await publishOfficial({ keys: both, index: officialIndex({ sequence: 1_000_000 }), indexBy: 'cat-2' })
    expect(await store.refresh()).toEqual({ ok: true })
    await publishOfficial({ keys: both, index: officialIndex({ sequence: 7 }) })
    expect(await store.refresh()).toEqual({ ok: false, problem: older(7, 1_000_000) })
    await publishOfficial({ keys: keysText({ version: 2, minIndexSequence: 7 }), index: officialIndex({ sequence: 7 }) })
    expect(await store.refresh()).toEqual({ ok: true })
    expect((await store.current()).catalog?.sequence).toBe(7)
    await publishOfficial({ keys: keysText({ version: 3, minIndexSequence: 10 }), index: officialIndex({ sequence: 8 }) })
    expect(await store.refresh()).toEqual({ ok: false, problem: 'the index is number 8, below number 10 its key list starts from' })
  })

  it('keeps the official floor when switching to an own source and back', async () => {
    const store = officialStore()
    await publishOfficial({ index: officialIndex({ sequence: 5 }) })
    expect(await store.refresh()).toEqual({ ok: true })
    await store.setSource(SOURCE(await publish(indexText())))
    expect(await store.refresh()).toEqual({ ok: true })
    await store.clearSource()
    await publishOfficial({ index: officialIndex({ sequence: 4 }) })
    expect(await store.refresh()).toEqual({ ok: false, problem: older(4, 5) })
  })

  it('says expired when the key list expired, so nothing is installed from it', async () => {
    const store = officialStore()
    await publishOfficial({ keys: keysText({ expires: '2026-12-01T00:00:00Z' }) })
    expect(await store.refresh()).toEqual({ ok: true })
    expect(await store.current()).toMatchObject({ official: true, expired: true })
  })

  it('refuses an index good for over 180 days, or with no publishers, from the official source only', async () => {
    const store = officialStore()
    const long = officialIndex({ expires: '2027-12-01T00:00:00Z' })
    await publishOfficial({ index: long })
    const r1 = await store.refresh()
    expect(r1.ok === false && r1.problem).toContain('180 days')
    await publishOfficial({ index: officialIndex({ publishers: undefined }) })
    const r2 = await store.refresh()
    expect(r2.ok === false && r2.problem).toContain('publishers')
    const own = createCatalogStore({ root: path.join(dir, 'own-root'), now: () => NOW })
    await own.setSource(SOURCE(await publish(indexText({ generatedAt: '2026-12-01T00:00:00Z', expires: '2027-12-01T00:00:00Z' }))))
    expect(await own.refresh()).toEqual({ ok: true })
  })

  it('refuses an index generated more than a day in the future, from any source', async () => {
    await publishOfficial({ index: officialIndex({ generatedAt: '2026-12-04T00:00:00Z' }) })
    const r1 = await officialStore().refresh()
    expect(r1.ok === false && r1.problem).toContain('in the future')
    const own = createCatalogStore({ root: path.join(dir, 'own-root'), now: () => NOW })
    await own.setSource(SOURCE(await publish(indexText({ generatedAt: '2026-12-04T00:00:00Z' }))))
    const r2 = await own.refresh()
    expect(r2.ok === false && r2.problem).toContain('in the future')
  })

  it('honours official only from the official source', async () => {
    await publishOfficial({ index: withPlugin(officialIndex(), { official: true }) })
    const store = officialStore()
    expect(await store.refresh()).toEqual({ ok: true })
    expect((await store.current()).catalog?.plugins[0].official).toBe(true)
    const own = createCatalogStore({ root: path.join(dir, 'own-root'), now: () => NOW })
    await own.setSource(SOURCE(await publish(withPlugin(indexText(), { official: true }))))
    expect(await own.refresh()).toEqual({ ok: true })
    expect((await own.current()).catalog?.plugins[0].official).toBeUndefined()
  })

  it('keeps the copy and both floors when keys.json verifies but index.json cannot be read', async () => {
    const store = officialStore()
    await publishOfficial({ index: officialIndex({ sequence: 3 }) })
    expect(await store.refresh()).toEqual({ ok: true })
    await publishOfficial({ keys: keysText({ version: 2 }), index: officialIndex({ sequence: 9 }) })
    await fs.rm(path.join(official, 'index.json'))
    const r = await store.refresh()
    expect(r.ok === false && r.problem).toContain('is not a file')
    expect((await store.current()).catalog?.sequence).toBe(3)
    // Neither the key list's version 2 nor anything else was recorded: version 1 is still taken, and index 2 still is not
    await publishOfficial({ index: officialIndex({ sequence: 2 }) })
    expect(await store.refresh()).toEqual({ ok: false, problem: older(2, 3) })
    await publishOfficial({ index: officialIndex({ sequence: 4 }) })
    expect(await store.refresh()).toEqual({ ok: true })
  })

  it('shows no kept copy whose key list a removed root key signed, once rootEpoch is raised', async () => {
    await publishOfficial()
    expect(await officialStore().refresh()).toEqual({ ok: true })
    const next = officialStore({ rootEpoch: 2, rootKeys: [{ id: 'root-b', publicKey: rootB.publicKey }] })
    const c = await next.current()
    expect(c.catalog).toBeNull()
    expect(c.problem).toContain('root-a')
    await publishOfficial({ keysBy: ['root-b', rootB.privateKeyPem] })
    expect(await next.refresh()).toEqual({ ok: true })
    expect((await next.current()).catalog?.sequence).toBe(1)
  })

  it('refuses a keys.json over its size before reading it', async () => {
    await publishOfficial({ keys: keysText() + ' '.repeat(65 * 1024) })
    const r = await officialStore().refresh()
    expect(r.ok === false && r.problem).toContain('larger than')
  })

  // Final review m1: a floor file that could not be read (antivirus holding it, for one) fails the refresh; it is never
  // rewritten from nothing, which would drop the official entry
  it('fails a refresh rather than rewrite a floor file it could not read, keeping the official entry', async () => {
    await publishOfficial({ index: officialIndex({ sequence: 5 }) })
    const store = officialStore()
    expect(await store.refresh()).toEqual({ ok: true })
    await store.setSource(SOURCE(await publish(indexText())))
    const floorFile = path.join(root, 'catalog-floor.json')
    const real = fs.readFile.bind(fs) as (...a: unknown[]) => Promise<unknown>
    const spy = vi.spyOn(fs, 'readFile').mockImplementation((async (...a: unknown[]) => {
      if (String(a[0]) === floorFile) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      return real(...a)
    }) as unknown as typeof fs.readFile)
    let r: Awaited<ReturnType<typeof store.refresh>>
    try {
      r = await store.refresh()
    } finally {
      spy.mockRestore()
    }
    expect(r.ok).toBe(false)
    expect(Object.keys(JSON.parse(await fs.readFile(floorFile, 'utf8')))).toContain(path.join(official, 'index.json'))
  })

  it('reseeds a damaged official floor entry from the kept copy, never reading it as 0', async () => {
    const store = officialStore()
    await publishOfficial({ index: officialIndex({ sequence: 5 }) })
    expect(await store.refresh()).toEqual({ ok: true })
    await fs.writeFile(path.join(root, 'catalog-floor.json'), JSON.stringify({ [path.join(official, 'index.json')]: { indexSequence: 5, keysVersion: 'x' } }))
    await publishOfficial({ index: officialIndex({ sequence: 4 }) })
    expect(await store.refresh()).toEqual({ ok: false, problem: older(4, 5) })
  })

  it('refuses a keys.json signature over its size before reading it', async () => {
    await publishOfficial()
    await fs.writeFile(path.join(official, 'keys.json.sig'), 'x'.repeat(5000))
    const r = await officialStore().refresh()
    expect(r.ok === false && r.problem).toContain('larger than')
  })

  // PE-C review follow-up m5: an older Astera reading the catalog does not lower the stored root epoch
  it('never lowers the stored root epoch when an older Astera reads the catalog, so the next upgrade keeps the floor', async () => {
    await publishOfficial({ keysBy: ['root-b', rootB.privateKeyPem], index: officialIndex({ sequence: 5 }) })
    const newer = officialStore({ rootEpoch: 2, rootKeys: [{ id: 'root-b', publicKey: rootB.publicKey }] })
    expect(await newer.refresh()).toEqual({ ok: true })
    expect(await officialStore().refresh()).toEqual({ ok: true })
    await publishOfficial({ keysBy: ['root-b', rootB.privateKeyPem], index: officialIndex({ sequence: 4 }) })
    expect(await newer.refresh()).toEqual({ ok: false, problem: older(4, 5) })
  })

  it('refuses the official url as an own source', async () => {
    const store = officialStore()
    await expect(store.setSource({ url: path.join(official, 'index.json'), keys: [{ id: 'main', publicKey: key.publicKey }] })).rejects.toThrow('that is the official catalog')
  })
})

// PE-C review follow-up m2: what reads and writes the floor runs one at a time, and a refresh whose source changed while
// its index was on the way is dropped, so a source cleared meanwhile does not come back with a floor
describe('the catalog store, one change at a time', () => {
  it('drops a refresh whose source was cleared while its index was being read, leaving no floor behind', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const text = indexText({ sequence: 3 })
    const sig = signIndex(Buffer.from(text), 'main', key.privateKeyPem)
    const slow = (async (input: string | URL | Request) => {
      if (String(input).endsWith('.sig')) return new Response(sig, { status: 200 })
      await gate
      return new Response(text, { status: 200 })
    }) as typeof fetch
    const url = 'https://own.invalid/index.json'
    const store = createCatalogStore({ root, now: () => 0, fetch: slow, official: { url: 'https://o.invalid/index.json', rootEpoch: 1, rootKeys: [{ id: 'r', publicKey: key.publicKey }] } })
    await store.setSource({ url, keys: [{ id: 'main', publicKey: key.publicKey }] })
    const pending = store.refresh()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await store.clearSource()).toEqual({ changed: true })
    release()
    const r = await pending
    expect(r.ok).toBe(false)
    const floors = JSON.parse(await fs.readFile(path.join(root, 'catalog-floor.json'), 'utf8').catch(() => '{}')) as Record<string, unknown>
    expect(Object.keys(floors)).not.toContain(url)
  })
})

// PE-E part 1 (Review Focus 2): a cancelled package download writes nothing, and the next one downloads again
describe('a cancelled package download', () => {
  it('a cancelled download leaves no file', async () => {
    const text = indexText({}, { artifactUrl: 'https://cdn.example.invalid/hello.tgz' })
    let hang = true
    const fetchFake = (async (url: string) => {
      if (url === 'https://example.invalid/index.json') return new Response(new Uint8Array(Buffer.from(text)), { status: 200 })
      if (url === 'https://example.invalid/index.json.sig') return new Response(signIndex(Buffer.from(text), 'main', key.privateKeyPem), { status: 200 })
      if (!hang) return new Response(new Uint8Array(ARTIFACT), { status: 200 })
      let pulls = 0
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(c) {
            pulls++
            if (pulls === 1) return void c.enqueue(new Uint8Array(ARTIFACT.subarray(0, 4)))
            return new Promise<void>(() => {})
          }
        }),
        { status: 200 }
      )
    }) as unknown as typeof fetch
    const store = createCatalogStore({ root, now: () => 0, fetch: fetchFake })
    await store.setSource(SOURCE('https://example.invalid/index.json'))
    expect(await store.refresh()).toEqual({ ok: true })
    const c = await store.current()
    if (!c.catalog) throw new Error('no catalog')
    const v = c.catalog.plugins[0].versions[0]
    const ctl = new AbortController()
    const got: number[] = []
    const downloading = store.download(v, { signal: ctl.signal, onBytes: (n) => void got.push(n) })
    await vi.waitFor(() => expect(got).toEqual([4]))
    ctl.abort(new Error('astera-hello-panel: cancelled'))
    await expect(downloading).rejects.toThrow('astera-hello-panel: cancelled')
    expect(await fs.readdir(path.join(root, '.downloads')).catch(() => [] as string[])).toEqual([])
    hang = false
    expect(await fs.readFile(await store.download(v))).toEqual(ARTIFACT)
  })
})

// A check that lost its rename to a file Windows held open for a moment (a scanner, another reader of the copy) changed
// nothing until the next check: the CI run that found it waited ten seconds for an index it had already read.
describe('the copy and the floor are written through a rename Windows may refuse for a moment', () => {
  for (const target of ['catalog-cache.json', 'catalog-floor.json']) {
    it(`a refresh still lands when the first rename onto ${target} is refused as busy`, async () => {
      const store = createCatalogStore({ root, now: () => 0 })
      await store.setSource(SOURCE(await publish(indexText({ sequence: 7 }))))
      const realRename = fs.rename.bind(fs)
      let refused = 0
      const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        if (refused === 0 && path.basename(String(to)) === target) {
          refused++
          throw Object.assign(new Error(`EPERM: operation not permitted, rename '${String(from)}'`), { code: 'EPERM' })
        }
        return realRename(from, to)
      })
      try {
        expect(await store.refresh()).toEqual({ ok: true })
      } finally {
        spy.mockRestore()
      }
      expect(refused).toBe(1)
      expect((await store.current()).catalog?.sequence).toBe(7)
      expect((await fs.readdir(root)).filter((f) => f.endsWith('.tmp'))).toEqual([])
    })
  }

  it('a download still lands when the first rename onto the package is refused as busy', async () => {
    const store = createCatalogStore({ root, now: () => 0 })
    await store.setSource(SOURCE(await publish(indexText())))
    expect(await store.refresh()).toEqual({ ok: true })
    const c = await store.current()
    if (!c.catalog) throw new Error('no catalog')
    const v = c.catalog.plugins[0].versions[0]
    const realRename = fs.rename.bind(fs)
    let refused = 0
    const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (refused === 0 && String(to).endsWith(`${SHA}.tgz`)) {
        refused++
        throw Object.assign(new Error(`EPERM: operation not permitted, rename '${String(from)}'`), { code: 'EPERM' })
      }
      return realRename(from, to)
    })
    let file: string
    try {
      file = await store.download(v)
    } finally {
      spy.mockRestore()
    }
    expect(refused).toBe(1)
    expect(await fs.readFile(file)).toEqual(ARTIFACT)
    expect((await fs.readdir(path.dirname(file))).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })
})
