// The catalog at its largest (PE-J design §5, spec §9.1): 1,000 entries, the most an index may hold, read and verified
// as the Host reads them, and searched as Discover searches them. Each bound is the larger of the spec's proposal and
// ten times what this PC measured (2026-12-07), so a regression of an order of magnitude fails and runner noise does not.
import { describe, it, expect, vi } from 'vitest'
import { parseCatalog } from '../../../core/plugins/catalog'
import { generateCatalogKey, signIndex, verifyIndex } from '../../../host/plugins/catalogVerify'

vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', t: (k: string) => k, tm: (m: unknown) => String(m) }) }))
const { filterCatalog, DEFAULT_CATALOG_FILTER } = await import('./PluginCatalog')

const WORDS = ['git', 'docker', 'lint', 'test', 'deploy', 'theme', 'agent', 'sql', 'http', 'cloud', 'review', 'chart']
const TRUST = ['trusted', 'restricted-ui', 'declarative'] as const
const CATEGORY = ['development', 'agents', 'devops', 'themes', 'quality'] as const

/** An index of `n` entries, three versions each, up to eight tags, every trust level and category, a tenth official. */
function bigIndex(n: number): string {
  const plugins = Array.from({ length: n }, (_, i) => ({
    id: `astera-plugin-${i}`,
    publisher: `publisher-${i % 40}`,
    name: `Plugin ${i} ${WORDS[i % WORDS.length]}`,
    category: CATEGORY[i % CATEGORY.length],
    trustLevel: TRUST[i % TRUST.length],
    description: `A plugin that helps with ${WORDS[i % WORDS.length]} and ${WORDS[(i * 7) % WORDS.length]} in a project, number ${i}.`,
    license: 'Apache-2.0',
    sourceUrl: `https://example.invalid/p/${i}`,
    ...(i % 10 === 0 ? { official: true } : {}),
    tags: WORDS.slice(i % 4, (i % 4) + 1 + (i % 8)),
    versions: ['1.0.0', '1.1.0', '2.0.0'].map((version) => ({
      version,
      asteraRange: '>=1.5.7',
      artifactUrl: `https://example.invalid/p/${i}-${version}.tgz`,
      sha256: 'a'.repeat(64),
      sizeBytes: 4096,
      permissions: ['commands.register', 'panels.register']
    }))
  }))
  return JSON.stringify({ schemaVersion: 1, sequence: 1, expires: '2099-01-01T00:00:00Z', plugins })
}

const p95 = (times: number[]): number => [...times].sort((a, b) => a - b)[Math.floor(times.length * 0.95)]
const timed = (f: () => unknown): number => {
  const t0 = performance.now()
  f()
  return performance.now() - t0
}

describe('the catalog at 1,000 entries (PE-J design §5)', () => {
  const text = bigIndex(1000)
  const key = generateCatalogKey()
  const sig = signIndex(Buffer.from(text), 'main', key.privateKeyPem)

  it('reads and verifies the index within its bound', () => {
    let read: ReturnType<typeof parseCatalog> | null = null
    const times = Array.from({ length: 10 }, () =>
      timed(() => {
        expect(verifyIndex(Buffer.from(text), sig, [{ id: 'main', publicKey: key.publicKey }]).ok).toBe(true)
        read = parseCatalog(text)
      })
    )
    expect(read && (read as { ok: boolean }).ok).toBe(true)
    console.log(`parse + verify, 1,000 entries: p95 ${p95(times).toFixed(1)} ms (${text.length} bytes)`)
    expect(p95(times)).toBeLessThan(PARSE_BOUND_MS)
  })

  it('searches the rows Discover shows within the spec’s proposal', () => {
    const r = parseCatalog(text)
    if (!r.ok) throw new Error(r.problems.join('; '))
    // The Host's rows: each entry with its newest version and nothing installed
    const rows = r.catalog.plugins.map((e) => ({ ...e, latest: e.versions[e.versions.length - 1], installed: null })) as unknown as Record<string, unknown>[]
    const filters = [
      { ...DEFAULT_CATALOG_FILTER, query: 'docker' },
      { ...DEFAULT_CATALOG_FILTER, query: 'plugin 99' },
      { ...DEFAULT_CATALOG_FILTER, query: 'nothing matches this' },
      { ...DEFAULT_CATALOG_FILTER, category: 'devops', trust: 'trusted' as const },
      { ...DEFAULT_CATALOG_FILTER, source: 'official' as const, query: 'lint' }
    ]
    const times = filters.flatMap((f) => Array.from({ length: 50 }, () => timed(() => filterCatalog(rows, f))))
    console.log(`search, 1,000 rows: p95 ${p95(times).toFixed(2)} ms over ${times.length} runs`)
    expect(filterCatalog(rows, filters[1]).length).toBeGreaterThan(0)
    expect(p95(times)).toBeLessThan(SEARCH_BOUND_MS)
  })
})

/** Measured on this PC (2026-12-07, five runs): parse and verify p95 20 to 24 ms for a 1,075 KB index, search p95 0.3 to
 *  0.5 ms. Parse has no proposal in the spec, so ten times the measure; search keeps the spec's 100 ms, above ten times. */
const PARSE_BOUND_MS = 250
const SEARCH_BOUND_MS = 100
