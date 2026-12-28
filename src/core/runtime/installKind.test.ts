import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { HOST_MANIFEST, installOf } from './installKind'

const root = path.join(path.sep, 'opt', 'astera-host')
const cliEntry = path.join(root, 'app', 'out', 'main', 'cli.js')
const manifestAt = path.join(root, HOST_MANIFEST)
const base = { cliEntry, version: '1.5.11', nodeVersion: '24.15.0', arch: 'x64' }

describe('installOf: what kind of install runs this CLI (Host package design §4)', () => {
  it('is the Host package when the tree root holds its manifest, at the manifest version', () => {
    const files: Record<string, string> = {
      [manifestAt]: JSON.stringify({ kind: 'host-package', version: '1.5.12', node: '24.15.0', arch: 'x64', glibc: '2.35', hostProtocol: 4, cliProtocol: 1 })
    }
    expect(installOf({ ...base, electron: false, readFile: (p) => files[p] ?? null })).toEqual({
      kind: 'host-package',
      version: '1.5.12',
      node: '24.15.0',
      arch: 'x64'
    })
  })

  it('is the app with no manifest under Electron, and a source build with neither', () => {
    expect(installOf({ ...base, electron: true, readFile: () => null })).toEqual({ kind: 'app', version: '1.5.11', node: '24.15.0', arch: 'x64' })
    expect(installOf({ ...base, electron: false, readFile: () => null })).toEqual({ kind: 'source', version: '1.5.11', node: '24.15.0', arch: 'x64' })
  })

  it('a manifest that does not parse, or names another kind, is not the Host package', () => {
    for (const text of ['{not json', JSON.stringify({ kind: 'app', version: '9' }), JSON.stringify({ kind: 'host-package' })]) {
      expect(installOf({ ...base, electron: false, readFile: (p) => (p === manifestAt ? text : null) }).kind).toBe('source')
    }
  })
})
