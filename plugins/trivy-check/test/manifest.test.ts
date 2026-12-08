// Trivy Security Scanner's manifest (batch D design §9): a trusted completion check under the official scope with one
// panel, no network permission (Trivy itself reaches its database, and only when the person presses Update), and the
// settings the person picks: where Trivy is, the threshold that fails a Task, and how old a database may be.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest } from '../../../src/core/plugins/manifest'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))

const parsed = (): NonNullable<Extract<ReturnType<typeof parseManifest>, { ok: true }>['manifest']> => {
  const p = parseManifest(json('package.json'))
  if (!p.ok) throw new Error(p.problems.join('; '))
  return p.manifest
}

describe('Trivy Security Scanner’s manifest', () => {
  it('is a trusted completion check under the official scope that needs Astera 1.5.7', () => {
    const m = parsed()
    expect(m).toMatchObject({
      name: '@astera-app/trivy-check',
      version: '0.1.1',
      apiVersion: '2',
      trust: 'trusted',
      entry: 'index.mjs',
      ui: 'ui/index.html',
      minAsteraVersion: '1.5.7',
      capabilities: ['completion-check']
    })
    expect(json('package.json').private).toBe(true)
    expect(json('package.json').license).toBe('Apache-2.0')
  })

  it('asks for the panel’s permissions and no network: Trivy reaches its database itself, on a press', () => {
    const m = parsed()
    expect(m.permissions).toEqual(['commands.register', 'panels.register', 'workspace.read'])
    expect(m.network).toBeUndefined()
  })

  it('lets the person set where Trivy is, the threshold (HIGH by default) and the database’s age limit (7 days)', () => {
    expect(parsed().settings.map((s) => [s.key, s.type, s.required, s.default, s.enum])).toEqual([
      ['trivyPath', 'string', false, undefined, undefined],
      ['threshold', 'string', false, 'HIGH', ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']],
      ['staleDays', 'integer', false, 7, undefined]
    ])
  })

  it('contributes one panel, its sidebar view and the command that opens it', () => {
    expect(parsed().contributes).toEqual({
      panels: [{ id: 'trivy', title: 'Trivy' }],
      commands: [{ id: 'open', title: 'Open Trivy Security Scanner', panel: 'trivy' }],
      sidebar: [{ id: 'side', title: 'Trivy', panel: 'trivy', icon: 'shield-check' }]
    })
  })

  it('has no dependency, so its folder installs as it is, and a lock file for npm ci', () => {
    const pkg = json('package.json')
    expect([pkg.dependencies, pkg.devDependencies, pkg.scripts]).toEqual([undefined, undefined, undefined])
    expect(json('package-lock.json').packages[''].version).toBe('0.1.1')
  })
})
