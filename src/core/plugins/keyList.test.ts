import { describe, it, expect } from 'vitest'
import { parseKeyList } from './keyList'

const PUB = 'MCowBQYDK2VwAyEA' + 'A'.repeat(43) + '='
const list = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ schemaVersion: 1, version: 3, expires: '2027-12-01T00:00:00Z', minIndexSequence: 40, catalogKeys: [{ id: 'catalog-2026', publicKey: PUB }], ...over })
const problems = (text: string): string[] => {
  const r = parseKeyList(text)
  if (r.ok) throw new Error('expected problems')
  return r.problems
}

// PE-C: keys.json, signed by a root key, names the catalog keys that may sign the index
describe('parseKeyList', () => {
  it('reads a key list', () => {
    expect(parseKeyList(list())).toEqual({
      ok: true,
      list: { version: 3, expires: Date.parse('2027-12-01T00:00:00Z'), minIndexSequence: 40, catalogKeys: [{ id: 'catalog-2026', publicKey: PUB }] }
    })
  })

  it('refuses a missing or unsafe version or minIndexSequence', () => {
    for (const bad of [0, 1.5, 1e300, '3', undefined]) {
      expect(problems(list({ version: bad })).join(' ')).toContain('version')
      expect(problems(list({ minIndexSequence: bad })).join(' ')).toContain('minIndexSequence')
    }
  })

  it('refuses a missing expiry', () => {
    expect(problems(list({ expires: 'soon' })).join(' ')).toContain('expires')
  })

  it('refuses 0 or more than 8 catalog keys, and one id named twice', () => {
    expect(problems(list({ catalogKeys: [] })).join(' ')).toContain('catalogKeys')
    const nine = Array.from({ length: 9 }, (_, i) => ({ id: `k${i}`, publicKey: PUB }))
    expect(problems(list({ catalogKeys: nine })).join(' ')).toContain('catalogKeys')
    expect(problems(list({ catalogKeys: [{ id: 'k', publicKey: PUB }, { id: 'k', publicKey: PUB }] })).join(' ')).toContain('twice')
    expect(problems(list({ catalogKeys: [{ id: 'bad id', publicKey: PUB }] })).join(' ')).toContain('id')
    expect(problems(list({ catalogKeys: [{ id: 'k', publicKey: 'not base64!' }] })).join(' ')).toContain('publicKey')
  })

  it('refuses schemaVersion 2', () => {
    expect(problems(list({ schemaVersion: 2 })).join(' ')).toContain('schemaVersion')
  })

  it('refuses a key named twice in the JSON, and what is not JSON', () => {
    expect(problems(list().replace('"version":3', '"version":3,"version":4')).join(' ')).toContain('appears twice')
    expect(problems('{')).toEqual(['the key list is not JSON'])
  })
})
