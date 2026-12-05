// The HTTP API client's manifest (PE-F, PE-02): a restricted UI plugin under the official scope that reaches the
// network only through the broker, every origin the person's to allow, with no package of its own.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest } from '../../../src/core/plugins/manifest'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))

describe('the HTTP API client’s manifest', () => {
  it('is a restricted UI plugin under the official scope that needs Astera 1.5.7 and declares no origin', () => {
    const parsed = parseManifest(json('package.json'))
    if (!parsed.ok) throw new Error(parsed.problems.join('; '))
    const m = parsed.manifest
    expect(m.name).toBe('@astera-app/http-client')
    expect(m.version).toBe('0.2.0')
    expect(m.trust).toBe('restricted-ui')
    expect(m.entry).toBeUndefined()
    expect(m.ui).toBe('ui/index.html')
    expect(m.minAsteraVersion).toBe('1.5.7')
    expect(m.permissions).toEqual(['commands.register', 'files.read', 'files.write', 'network.request', 'panels.register', 'workspace.read'])
    expect(m.contributes).toEqual({
      panels: [{ id: 'client', title: 'HTTP' }],
      commands: [{ id: 'open', title: 'Open HTTP client', panel: 'client' }],
      sidebar: [{ id: 'side', title: 'HTTP', panel: 'client' }]
    })
    expect(m.network).toBeUndefined()
  })

  it('has no package, no script and no build, is private, and packs its page and release notes', () => {
    const pkg = json('package.json')
    expect(pkg.dependencies).toBeUndefined()
    expect(pkg.devDependencies).toBeUndefined()
    expect(pkg.scripts).toBeUndefined()
    expect(pkg.private).toBe(true)
    expect(pkg.license).toBe('Apache-2.0')
    expect(pkg.files).toEqual(['ui', 'CHANGELOG.md'])
  })

  it('locks nothing', () => {
    expect(Object.keys(json('package-lock.json').packages)).toEqual([''])
  })
})
