// Playwright Testing's manifest (PE-G, PE-06): trusted code with a panel under the official scope, asking Astera only for
// its panel, its command and the open project, with no capability, no setting and no package of its own.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest } from '../../../src/core/plugins/manifest'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))

describe('Playwright Testing’s manifest', () => {
  it('is trusted code with a panel under the official scope that needs Astera 1.5.7', () => {
    const parsed = parseManifest(json('package.json'))
    if (!parsed.ok) throw new Error(parsed.problems.join('; '))
    const m = parsed.manifest
    expect(m).toMatchObject({
      name: '@astera-app/playwright-testing',
      version: '0.1.1',
      apiVersion: '2',
      entry: 'index.mjs',
      ui: 'ui/index.html',
      trust: 'trusted',
      minAsteraVersion: '1.5.7',
      capabilities: []
    })
    expect(m.permissions).toEqual(['commands.register', 'panels.register', 'workspace.read'])
    expect(m.settings).toEqual([])
    expect(json('package.json').astera.contributes).toEqual({
      panels: [{ id: 'tests', title: 'Playwright' }],
      commands: [{ id: 'open', title: 'Open Playwright Testing', panel: 'tests' }],
      sidebar: [{ id: 'side', title: 'Playwright', panel: 'tests', icon: 'flask' }]
    })
  })

  it('has no package, no script and no build, is private, names its source, and packs its code, page and release notes', () => {
    const pkg = json('package.json')
    expect([pkg.dependencies, pkg.devDependencies, pkg.scripts]).toEqual([undefined, undefined, undefined])
    expect(pkg.private).toBe(true)
    expect(pkg.license).toBe('Apache-2.0')
    expect(pkg.type).toBe('module')
    expect(pkg.files).toEqual(['index.mjs', 'lib', 'ui', 'CHANGELOG.md'])
    expect(pkg.repository).toEqual({ type: 'git', url: 'https://github.com/parsingk/Astera', directory: 'plugins/playwright-testing' })
  })

  it('locks nothing', () => {
    expect(Object.keys(json('package-lock.json').packages)).toEqual([''])
  })

  it('imports only Node’s own modules and its own files', () => {
    const lib = existsSync(path.join(dir, 'lib')) ? readdirSync(path.join(dir, 'lib'), { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.mjs')) : []
    const files = ['index.mjs', ...lib.map((e) => `lib/${e.name}`)]
    const specifiers = files.flatMap((file) => {
      const code = readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      // `from 'x'`, `import 'x'` and `import('x')`, in any quotes, as sonarqube-check's test reads them
      return [...code.matchAll(/(?<![.\w$])(?:from|import)\s*\(?\s*(['"`])([^'"`]+)\1/g)].map((m) => `${file}: ${m[2]}`)
    })
    expect(specifiers.filter((s) => !/: (node:|\.\/|\.\.\/)/.test(s))).toEqual([])
  })
})
