// The catalog at its largest (PE-J design §5, spec §9.1): 1,000 entries, the most an index may hold, read and verified
// as the Host's store reads them. Discover's search over them is timed in
// src/renderer/src/components/PluginCatalog.scale.test.ts. The spec proposes no bound for this, so the bound is ten
// times what this PC measured (2026-12-07): a regression of an order of magnitude fails, runner noise does not.
import { describe, it, expect } from 'vitest'
import { parseCatalog } from '../../core/plugins/catalog'
import { generateCatalogKey, signIndex, verifyIndex } from './catalogVerify'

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

/** The 95th percentile: of 20 runs the second slowest, not the slowest (final review M5). */
const p95 = (times: number[]): number => [...times].sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]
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
    // One run first, not counted: the cold start (final review M5)
    parseCatalog(text)
    const times = Array.from({ length: 20 }, () =>
      timed(() => {
        expect(verifyIndex(Buffer.from(text), sig, [{ id: 'main', publicKey: key.publicKey }]).ok).toBe(true)
        read = parseCatalog(text)
      })
    )
    expect(read && (read as { ok: boolean }).ok).toBe(true)
    console.log(`parse + verify, 1,000 entries: p95 ${p95(times).toFixed(1)} ms (${text.length} bytes)`)
    expect(p95(times)).toBeLessThan(PARSE_BOUND_MS)
  })
})

/** Measured on this PC (2026-12-07, five runs): p95 20 to 34 ms for a 1,075 KB index; ten times the high end, rounded. */
const PARSE_BOUND_MS = 350
