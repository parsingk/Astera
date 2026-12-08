// The Mermaid editor's manifest (PE-F, PE-01): a restricted UI plugin under the official scope, which an install reads
// as Astera reads any plugin's, and whose only third-party package is Mermaid, pinned for its build.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest } from '../../../src/core/plugins/manifest'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))

describe('the Mermaid editor’s manifest', () => {
  it('is a restricted UI plugin under the official scope that needs Astera 1.5.7', () => {
    const parsed = parseManifest(json('package.json'))
    if (!parsed.ok) throw new Error(parsed.problems.join('; '))
    const m = parsed.manifest
    expect(m.name).toBe('@astera-app/mermaid-editor')
    expect(m.version).toBe('0.2.1')
    expect(m.trust).toBe('restricted-ui')
    expect(m.entry).toBeUndefined()
    expect(m.ui).toBe('ui/index.html')
    expect(m.minAsteraVersion).toBe('1.5.7')
    expect(m.permissions).toEqual(['commands.register', 'files.read', 'files.write', 'panels.register'])
    expect(m.contributes).toEqual({
      panels: [{ id: 'editor', title: 'Mermaid', fileTypes: ['mmd', 'mermaid', 'md'] }],
      commands: [{ id: 'open', title: 'Open Mermaid editor', panel: 'editor' }],
      sidebar: [{ id: 'side', title: 'Mermaid', panel: 'editor', icon: 'workflow' }]
    })
  })

  it('pins Mermaid 12.3.0 for its build only, is private, and packs its page and release notes', () => {
    const pkg = json('package.json')
    expect(pkg.devDependencies).toEqual({ mermaid: '12.3.0' })
    expect(pkg.dependencies).toBeUndefined()
    expect(pkg.private).toBe(true)
    expect(pkg.license).toBe('Apache-2.0')
    expect(pkg.files).toEqual(['ui', 'CHANGELOG.md'])
    expect(pkg.scripts.build).toBe('node scripts/build.mjs')
  })

  // Mac check 2026-12-08: publish --registry drafted 0.2.0 with its source address removed, as the package named no
  // repository; the other official plugins name theirs
  it('names its source as the other official plugins do', () => {
    expect(json('package.json').repository).toEqual({ type: 'git', url: 'https://github.com/parsingk/Astera', directory: 'plugins/mermaid-editor' })
  })

  it('locks that same Mermaid', () => {
    expect(json('package-lock.json').packages['node_modules/mermaid'].version).toBe('12.3.0')
  })
})
