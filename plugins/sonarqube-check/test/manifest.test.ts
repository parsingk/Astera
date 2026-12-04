// The SonarQube Quality Gate's manifest (PE-F, PE-03): a completion check under the official scope, trusted code with no
// permission, its settings the person's only guide, and no package of its own.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest } from '../../../src/core/plugins/manifest'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))

describe('the SonarQube Quality Gate’s manifest', () => {
  it('is a completion check under the official scope that needs Astera 1.5.7 and no permission', () => {
    const parsed = parseManifest(json('package.json'))
    if (!parsed.ok) throw new Error(parsed.problems.join('; '))
    const m = parsed.manifest
    expect(m).toMatchObject({
      name: '@astera-app/sonarqube-check',
      version: '0.1.0',
      apiVersion: '1',
      entry: 'index.mjs',
      trust: 'trusted',
      minAsteraVersion: '1.5.7',
      permissions: [],
      capabilities: ['completion-check']
    })
    expect(m.settings.map((s) => [s.key, s.type, s.secret === true, s.required, s.default])).toEqual([
      ['serverUrl', 'string', false, true, undefined],
      ['token', 'string', true, false, undefined],
      ['projectKey', 'string', false, false, undefined],
      ['warnFails', 'boolean', false, false, false]
    ])
    // SonarQube forces authentication unless an admin turns it off (seen on 26.12): a token is the rule, not the exception
    const token = m.settings.find((s) => s.key === 'token')
    expect(token?.description).toMatch(/only for a server that lets anyone browse/)
  })

  it('has no package, no script and no build, is private, and packs its code and release notes', () => {
    const pkg = json('package.json')
    expect([pkg.dependencies, pkg.devDependencies, pkg.scripts]).toEqual([undefined, undefined, undefined])
    expect(pkg.private).toBe(true)
    expect(pkg.license).toBe('Apache-2.0')
    expect(pkg.type).toBe('module')
    expect(pkg.files).toEqual(['index.mjs', 'lib', 'CHANGELOG.md'])
  })

  it('locks nothing', () => {
    expect(Object.keys(json('package-lock.json').packages)).toEqual([''])
  })

  it('imports only Node’s own modules and its own files', () => {
    const lib = existsSync(path.join(dir, 'lib')) ? readdirSync(path.join(dir, 'lib'), { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.mjs')) : []
    const files = ['index.mjs', ...lib.map((e) => `lib/${e.name}`)]
    const specifiers = files.flatMap((file) => {
      const code = readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      // `from 'x'`, `import 'x'` and `import('x')`, in any quotes, as examples/plugins/plugins.test.ts reads them; not a
      // method of that name (`Buffer.from(`…`)`)
      return [...code.matchAll(/(?<![.\w$])(?:from|import)\s*\(?\s*(['"`])([^'"`]+)\1/g)].map((m) => `${file}: ${m[2]}`)
    })
    expect(specifiers.filter((s) => !/: (node:|\.\/|\.\.\/)/.test(s))).toEqual([])
  })
})
