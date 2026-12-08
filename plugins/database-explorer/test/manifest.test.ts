// Database Explorer's manifest (PE-G, PE-05): trusted code with a panel under the official scope, its three drivers
// bundled in its package at exact versions, and nothing loaded but Node's own modules, its own files, and those drivers
// by import() where they are used.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest } from '../../../src/core/plugins/manifest'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))
const PINS = { mysql2: '3.24.6', pg: '8.23.1', '@redis/client': '6.3.1' }

/** Every .mjs file under `sub`, as paths relative to the plugin. */
function mjsUnder(sub: string): string[] {
  const at = path.join(dir, sub)
  if (!existsSync(at)) return []
  return readdirSync(at, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? mjsUnder(`${sub}/${e.name}`) : e.name.endsWith('.mjs') ? [`${sub}/${e.name}`] : []
  )
}
const code = (file: string): string =>
  readFileSync(path.join(dir, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')

describe('Database Explorer’s manifest', () => {
  it('is trusted code with a panel under the official scope that needs Astera 1.5.7', () => {
    const parsed = parseManifest(json('package.json'))
    if (!parsed.ok) throw new Error(parsed.problems.join('; '))
    expect(parsed.manifest).toMatchObject({
      name: '@astera-app/database-explorer',
      version: '0.1.1',
      apiVersion: '2',
      entry: 'index.mjs',
      ui: 'ui/index.html',
      trust: 'trusted',
      minAsteraVersion: '1.5.7',
      capabilities: ['agent-tool']
    })
    expect(parsed.manifest.permissions).toEqual(['commands.register', 'files.read', 'files.write', 'panels.register', 'workspace.read'])
    expect(parsed.manifest.settings).toEqual([])
    expect(json('package.json').astera.contributes).toEqual({
      panels: [{ id: 'explorer', title: 'Database' }],
      commands: [{ id: 'open', title: 'Open Database Explorer', panel: 'explorer' }],
      sidebar: [{ id: 'side', title: 'Database', panel: 'explorer', icon: 'database' }]
    })
  })

  // Plugin agent tools design §6: the seven tools, each answered by the Host code, every one but connections naming one
  it('offers agents the seven tools of the design, each one its Host code answers', async () => {
    const parsed = parseManifest(json('package.json'))
    if (!parsed.ok) throw new Error(parsed.problems.join('; '))
    const tools = parsed.manifest.agentTools ?? []
    expect(tools.map((t) => [t.name, t.effect])).toEqual([
      ['connections', 'read'],
      ['schema', 'read'],
      ['query', 'read'],
      ['explain', 'read'],
      ['write', 'change'],
      ['keys', 'read'],
      ['value', 'read']
    ])
    for (const t of tools) if (t.name !== 'connections') expect(t.input.required, t.name).toContain('connection')
    expect(tools.find((t) => t.name === 'schema')?.input.properties.level).toMatchObject({ enum: ['databases', 'tables', 'columns', 'indexes'] })
    const { serverRig } = await import('./serverRig')
    const rig = serverRig()
    const call = { id: 'c', effect: 'read', approveBy: null, project: null, agent: null }
    for (const t of tools) expect(await rig.tool(t.name, {}, call), t.name).not.toMatchObject({ refused: { problem: 'unknown-tool' } })
  })

  it('bundles its three drivers at exact versions, builds their notices, is private and names its source', () => {
    const pkg = json('package.json')
    expect(pkg.dependencies).toEqual(PINS)
    expect(pkg.bundleDependencies).toEqual(['mysql2', 'pg', '@redis/client'])
    expect(pkg.devDependencies).toBeUndefined()
    expect(pkg.scripts).toEqual({ build: 'node scripts/build.mjs' })
    expect(pkg.private).toBe(true)
    expect(pkg.license).toBe('Apache-2.0')
    expect(pkg.type).toBe('module')
    expect(pkg.files).toEqual(['index.mjs', 'lib', 'ui', 'CHANGELOG.md', 'THIRD_PARTY_NOTICES.txt'])
    expect(pkg.repository).toEqual({ type: 'git', url: 'https://github.com/parsingk/Astera', directory: 'plugins/database-explorer' })
  })

  it('locks the drivers at their pins and no native package', () => {
    const packages = json('package-lock.json').packages as Record<string, { version?: string }>
    expect(packages['node_modules/mysql2']?.version).toBe('3.24.6')
    expect(packages['node_modules/pg']?.version).toBe('8.23.1')
    expect(packages['node_modules/@redis/client']?.version).toBe('6.3.1')
    for (const native of ['node_modules/pg-native', 'node_modules/@node-rs/xxhash', 'node_modules/@opentelemetry/api']) expect(packages[native], native).toBeUndefined()
  })

  it('imports only Node’s own modules, its own files, and the three drivers by import() in lib/drivers', () => {
    const files = ['index.mjs', ...mjsUnder('lib'), ...mjsUnder('scripts')]
    const problems: string[] = []
    for (const file of files) {
      const c = code(file)
      // Static imports and re-exports: Node's own or relative only
      for (const m of c.matchAll(/(?<![.\w$])(?:import|export)\s+(?:[^'"`;()]*?\s+from\s+)?(['"`])([^'"`]+)\1/g))
        if (!/^(node:|\.\/|\.\.\/)/.test(m[2])) problems.push(`${file}: ${m[2]}`)
      // Dynamic imports of a bare name: the three drivers, in lib/drivers only
      for (const m of c.matchAll(/(?<![.\w$])import\s*\(\s*(['"`])([^'"`]+)\1/g)) {
        if (/^(node:|\.\/|\.\.\/)/.test(m[2])) continue
        if (!file.startsWith('lib/drivers/') || !['mysql2/promise', 'pg', '@redis/client'].includes(m[2])) problems.push(`${file}: import(${m[2]})`)
      }
    }
    expect(problems).toEqual([])
  })
})
