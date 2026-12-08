// The HTTP API client's manifest (PE-F, PE-02, HTTP Client agent tools design §2): a plugin under the official scope
// whose Host code answers agents' tools, reaching the network only through the broker, every origin the person's to
// allow, with no package of its own.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest } from '../../../src/core/plugins/manifest'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))

describe('the HTTP API client’s manifest', () => {
  it('is a plugin with Host code under the official scope that needs Astera 1.5.7 and declares no origin', () => {
    const parsed = parseManifest(json('package.json'))
    if (!parsed.ok) throw new Error(parsed.problems.join('; '))
    const m = parsed.manifest
    expect(m.name).toBe('@astera-app/http-client')
    expect(m.version).toBe('0.2.1')
    expect(m.trust).toBe('trusted')
    expect(m.entry).toBe('index.mjs')
    expect(m.ui).toBe('ui/index.html')
    expect(m.minAsteraVersion).toBe('1.5.7')
    expect(m.permissions).toEqual(['commands.register', 'files.read', 'files.write', 'network.request', 'panels.register', 'workspace.read'])
    expect(m.contributes).toEqual({
      panels: [{ id: 'client', title: 'HTTP' }],
      commands: [{ id: 'open', title: 'Open HTTP client', panel: 'client' }],
      sidebar: [{ id: 'side', title: 'HTTP', panel: 'client', icon: 'globe' }]
    })
    expect(m.network).toBeUndefined()
  })

  it('offers agents four tools, one of which changes things', () => {
    const parsed = parseManifest(json('package.json'))
    if (!parsed.ok) throw new Error(parsed.problems.join('; '))
    const m = parsed.manifest
    expect(m.capabilities).toEqual(['agent-tool'])
    expect(m.agentTools?.map((t) => [t.name, t.effect])).toEqual([
      ['origins', 'read'],
      ['saved', 'read'],
      ['get', 'read'],
      ['send', 'change']
    ])
    const input = (name: string) => m.agentTools?.find((t) => t.name === name)?.input as { properties: Record<string, any> }
    expect(input('get').properties.method.enum).toEqual(['GET', 'HEAD'])
    expect(input('get').properties.timeoutS).toMatchObject({ type: 'integer', minimum: 1, maximum: 25 })
    expect(input('send').properties.method.enum).toEqual(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
    expect(input('send').properties.timeoutS).toMatchObject({ type: 'integer', minimum: 1, maximum: 120 })
    expect(input('send').properties.body).toMatchObject({ type: 'string', maxLength: 20000 })
    expect(input('send').properties.bodyKind.enum).toEqual(['json', 'text'])
    for (const name of ['get', 'send']) {
      expect(input(name).properties.query).toMatchObject({ type: 'array', maxItems: 50 })
      expect(input(name).properties.headers).toMatchObject({ type: 'array', maxItems: 30 })
      expect(Object.keys(input(name).properties)).toEqual(expect.arrayContaining(['url', 'environment', 'collection', 'request']))
    }
  })

  it('has no package, no script and no build, is private, and packs its Host code, page and release notes', () => {
    const pkg = json('package.json')
    expect(pkg.dependencies).toBeUndefined()
    expect(pkg.devDependencies).toBeUndefined()
    expect(pkg.scripts).toBeUndefined()
    expect(pkg.private).toBe(true)
    expect(pkg.license).toBe('Apache-2.0')
    expect(pkg.files).toEqual(['index.mjs', 'lib', 'ui', 'CHANGELOG.md'])
  })

  it('locks nothing', () => {
    expect(Object.keys(json('package-lock.json').packages)).toEqual([''])
  })
})
