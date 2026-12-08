import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { removeFixture } from '../core/testFixtures'
import { addToIndex, indexDiff, pullRequestDraft, serialise, type PublishEntry } from './registryPatch'

// PE-B part 3 (spec publish): the index a registry submission would make, as a patch of index.json and a pull request
// draft, built from the clone's own index and changing nothing else in it
let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'registry-patch-'))
})
afterEach(async () => {
  await removeFixture(dir)
})

const SHA = 'b'.repeat(64)
const version = (v: string, permissions = ['commands.register']) => ({ version: v, asteraRange: '>=1.6.0', artifactUrl: `https://x.invalid/${v}.tgz`, sha256: SHA, sizeBytes: 10, permissions })
const listed = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  publisher: 'acme',
  name: id,
  category: 'development',
  trustLevel: 'restricted-ui',
  license: 'MIT',
  versions: [version('1.0.0')],
  ...over
})
const index = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaVersion: 1,
  sequence: 4,
  generatedAt: '2026-12-01T00:00:00Z',
  expires: '2027-03-01T00:00:00Z',
  publishers: [{ id: 'acme', name: 'Acme', ids: ['acme-a'] }],
  plugins: [listed('acme-a')],
  revoked: [],
  ...over
})
const publishing = (over: Partial<PublishEntry> = {}, v = version('2.0.0')): PublishEntry => ({
  id: 'acme-a',
  publisher: 'acme',
  name: 'acme-a',
  category: 'development',
  trustLevel: 'restricted-ui',
  license: 'MIT',
  versions: [v],
  ...over
})
const ok = (r: ReturnType<typeof addToIndex>) => {
  if (!r.ok) throw new Error(r.problem)
  return r
}
const plugins = (i: Record<string, unknown>) => i.plugins as Record<string, unknown>[]
const publishers = (i: Record<string, unknown>) => i.publishers as { id: string; name: string; ids: string[] }[]

describe('addToIndex', () => {
  it('adds a new plugin and its publisher', () => {
    const r = ok(addToIndex(index(), publishing({ id: 'zeta-x', publisher: 'zeta', name: 'Zeta' }, version('0.1.0')), { publisherName: 'Zeta Inc.' }))
    expect(plugins(r.index).map((p) => p.id)).toEqual(['acme-a', 'zeta-x'])
    expect(publishers(r.index)).toEqual([{ id: 'acme', name: 'Acme', ids: ['acme-a'] }, { id: 'zeta', name: 'Zeta Inc.', ids: ['zeta-x'] }])
    expect(r.changes).toEqual(expect.arrayContaining([expect.stringMatching(/^new plugin zeta-x 0\.1\.0/), expect.stringMatching(/^new publisher zeta/)]))
    expect(r.namespaceClaim).toBeUndefined()
  })

  it('names a new publisher by its id when no name is given', () => {
    const r = ok(addToIndex(index(), publishing({ id: 'zeta-x', publisher: 'zeta' }, version('0.1.0'))))
    expect(publishers(r.index)[1]).toEqual({ id: 'zeta', name: 'zeta', ids: ['zeta-x'] })
  })

  it('adds the id to a listed publisher whose ids do not cover it, as a namespace claim', () => {
    const r = ok(addToIndex(index(), publishing({ id: 'acme-b' }, version('0.1.0'))))
    expect(publishers(r.index)[0].ids).toEqual(['acme-a', 'acme-b'])
    expect(r.namespaceClaim).toMatch(/acme.*acme-b/)
    // A scope the publisher owns covers it already: no claim
    const scoped = ok(addToIndex(index({ publishers: [{ id: 'acme', name: 'Acme', ids: ['@acme/*', 'acme-a'] }] }), publishing({ id: '@acme/tool' }, version('0.1.0'))))
    expect(scoped.namespaceClaim).toBeUndefined()
    expect(publishers(scoped.index)[0].ids).toEqual(['@acme/*', 'acme-a'])
  })

  it("adds a new version of a known plugin, keeping the entry's order of versions", () => {
    const up = ok(addToIndex(index({ plugins: [listed('acme-a', { versions: [version('1.0.0'), version('1.1.0')] })] }), publishing()))
    expect((plugins(up.index)[0].versions as { version: string }[]).map((v) => v.version)).toEqual(['1.0.0', '1.1.0', '2.0.0'])
    const down = ok(addToIndex(index({ plugins: [listed('acme-a', { versions: [version('1.1.0'), version('1.0.0')] })] }), publishing()))
    expect((plugins(down.index)[0].versions as { version: string }[]).map((v) => v.version)).toEqual(['2.0.0', '1.1.0', '1.0.0'])
    expect(up.changes).toEqual(expect.arrayContaining([expect.stringMatching(/^new version 2\.0\.0 of acme-a/)]))
  })

  it('lists the permissions a new version asks for beyond the one before it', () => {
    const r = ok(addToIndex(index(), publishing({}, version('2.0.0', ['commands.register', 'workspace.read']))))
    expect(r.changes).toEqual(expect.arrayContaining(['acme-a 2.0.0 asks for workspace.read beyond 1.0.0']))
    expect(r.newPermissions).toEqual(['workspace.read'])
    expect(ok(addToIndex(index(), publishing({ id: 'acme-b' }, version('0.1.0')))).newPermissions).toBeNull()
  })

  it('refuses another publisher for a known plugin, naming both', () => {
    const r = addToIndex(index(), publishing({ publisher: 'zeta' }))
    expect(r).toEqual({ ok: false, problem: expect.stringMatching(/acme.*zeta|zeta.*acme/) })
  })

  it('refuses a version already listed', () => {
    expect(addToIndex(index(), publishing({}, version('1.0.0')))).toEqual({ ok: false, problem: expect.stringMatching(/1\.0\.0 is already/) })
  })

  it('refuses a trust level change', () => {
    expect(addToIndex(index(), publishing({ trustLevel: 'trusted' }))).toEqual({ ok: false, problem: expect.stringMatching(/restricted-ui/) })
  })

  it('takes the new name, description, license and source, and lists each change', () => {
    const r = ok(addToIndex(index(), publishing({ name: 'Acme A', description: 'Now with more', license: 'Apache-2.0', sourceUrl: 'https://github.com/acme/a' })))
    expect(plugins(r.index)[0]).toMatchObject({ name: 'Acme A', description: 'Now with more', license: 'Apache-2.0', sourceUrl: 'https://github.com/acme/a' })
    expect(r.changes).toEqual(
      expect.arrayContaining([
        'acme-a: name changed from "acme-a" to "Acme A"',
        'acme-a: description set to "Now with more"',
        'acme-a: license changed from "MIT" to "Apache-2.0"',
        'acme-a: sourceUrl set to "https://github.com/acme/a"'
      ])
    )
  })

  // The person, 2026-12-08: the catalog card's icon comes from the version published, as the name does
  it('takes the plugin’s icon, and drops one the new version no longer names', () => {
    const r = ok(addToIndex(index(), publishing({ icon: 'database' })))
    expect(plugins(r.index)[0].icon).toBe('database')
    expect(r.changes).toContain('acme-a: icon set to "database"')
    const gone = ok(addToIndex(index({ plugins: [listed('acme-a', { icon: 'database' })] }), publishing()))
    expect('icon' in plugins(gone.index)[0]).toBe(false)
    expect(gone.changes).toContain('acme-a: icon removed (it was "database")')
  })

  // Final review minor: a listed plugin keeps its category, and the draft says the one given was not applied
  it('keeps a listed plugin in its category, saying so when another was given', () => {
    const r = ok(addToIndex(index(), publishing({ category: 'agents' })))
    expect(plugins(r.index)[0].category).toBe('development')
    expect(r.changes).toEqual(expect.arrayContaining([expect.stringMatching(/stays in the development category[\s\S]*agents/)]))
  })

  it('leaves sequence, generatedAt, expires and every other plugin as they were', () => {
    const before = index({ plugins: [listed('acme-a'), listed('acme-c', { publisher: 'acme' })], publishers: [{ id: 'acme', name: 'Acme', ids: ['acme-a', 'acme-c'] }] })
    const r = ok(addToIndex(before, publishing()))
    expect({ sequence: r.index.sequence, generatedAt: r.index.generatedAt, expires: r.index.expires }).toEqual({ sequence: 4, generatedAt: '2026-12-01T00:00:00Z', expires: '2027-03-01T00:00:00Z' })
    expect(plugins(r.index)[1]).toEqual(listed('acme-c', { publisher: 'acme' }))
    // The index given is not changed in place
    expect(plugins(before)[0].versions).toHaveLength(1)
  })
})

describe('indexDiff', () => {
  it('gives a patch git apply takes at the top of a clone holding the old index.json', async () => {
    const before = serialise(index())
    const after = serialise(ok(addToIndex(index(), publishing())).index)
    const patch = await indexDiff(before, after)
    expect(patch).toMatch(/^diff --git a\/index\.json b\/index\.json\n/)
    expect(patch).toContain('--- a/index.json\n+++ b/index.json\n')
    const git = (...args: string[]) => promisify(execFile)('git', args, { cwd: dir })
    await git('init', '-q')
    // As the registry keeps its catalog files: no line-ending conversion, whatever the person's git says
    await fs.writeFile(path.join(dir, '.gitattributes'), '* -text\n')
    await fs.writeFile(path.join(dir, 'index.json'), before)
    await fs.writeFile(path.join(dir, 'registry.patch'), patch)
    await git('apply', '--check', 'registry.patch')
    await git('apply', 'registry.patch')
    expect(await fs.readFile(path.join(dir, 'index.json'), 'utf8')).toBe(after)
  })
})

describe('pullRequestDraft', () => {
  const template = [
    '## Plugin',
    '',
    '- id and version:',
    '- source repository:',
    '- trust level (restricted-ui, declarative, trusted):',
    '- permissions, each with why it is needed:',
    '- new permissions or trust level since the last version (maintainers review these by hand):',
    '',
    'The package is the one `astera plugins publish` made.',
    ''
  ].join('\n')

  it("fills the registry's own template, keeping its headings and text", () => {
    const text = pullRequestDraft({
      template,
      entry: publishing({ sourceUrl: 'https://github.com/acme/a' }, version('2.0.0', ['commands.register', 'workspace.read'])),
      changes: ['new version 2.0.0 of acme-a', 'acme-a 2.0.0 asks for workspace.read beyond 1.0.0'],
      newPermissions: ['workspace.read']
    })
    expect(text.split('\n')[0]).toBe('Add acme-a 2.0.0')
    expect(text).toContain('## Plugin')
    expect(text).toContain('- id and version: acme-a 2.0.0')
    expect(text).toContain('- source repository: https://github.com/acme/a')
    expect(text).toContain('- trust level (restricted-ui, declarative, trusted): restricted-ui')
    expect(text).toMatch(/- permissions, each with why it is needed:\n {2}- commands\.register: \n {2}- workspace\.read: /)
    expect(text).toContain('- new permissions or trust level since the last version (maintainers review these by hand): workspace.read')
    expect(text).toContain('The package is the one `astera plugins publish` made.')
  })

  it('writes the plugin, its package and what changes, without a template, and names a namespace claim', () => {
    const text = pullRequestDraft({ entry: publishing({ id: 'acme-b' }, version('0.1.0')), changes: ['new plugin acme-b 0.1.0'], newPermissions: null, namespaceClaim: 'acme claims acme-b, which its ids did not cover' })
    for (const part of ['acme-b', '0.1.0', 'https://x.invalid/0.1.0.tgz', SHA, 'restricted-ui', 'MIT', 'commands.register', 'acme claims acme-b'])
      expect(text).toContain(part)
  })
})
