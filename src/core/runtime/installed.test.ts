import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { HOST_MANIFEST } from './installKind'
import { installedAt } from './installed'

const at = (...parts: string[]): string => path.join(path.sep, ...parts)
const link = at('home', 'u', '.local', 'bin', 'astera')
const treeA = at('home', 'u', '.local', 'opt', 'astera-host-1.6.0')
const treeB = at('home', 'u', '.local', 'opt', 'astera-host-1.7.0')
const manifest = (version: string, kind = 'host-package'): string => JSON.stringify({ kind, version, node: '24.15.0', arch: 'x64' })
const files: Record<string, string> = {
  [path.join(treeA, HOST_MANIFEST)]: manifest('1.6.0'),
  [path.join(treeB, HOST_MANIFEST)]: manifest('1.7.0')
}
const readFile = (p: string): string | null => files[p] ?? null
const shimOf = (tree: string): string => path.join(tree, 'bin', 'astera')

describe('installedAt: the version installed where this Astera was launched from (remote update design §5.1)', () => {
  it('reads the manifest where the launch path leads now', () => {
    let leads = shimOf(treeA)
    const ask = (): unknown => installedAt({ launchedAs: link, ownRoot: treeA, realpath: (p) => (p === link ? leads : null), readFile })
    expect(ask()).toEqual({ version: '1.6.0', root: treeA })
    // The tarball's upgrade: the link is pointed at another folder, under a program that goes on running
    leads = shimOf(treeB)
    expect(ask()).toEqual({ version: '1.7.0', root: treeB })
  })

  it('reads a package replaced in place, as the deb does it', () => {
    const inPlace: Record<string, string> = { [path.join(treeA, HOST_MANIFEST)]: manifest('1.8.0') }
    expect(installedAt({ launchedAs: link, ownRoot: treeA, realpath: () => shimOf(treeA), readFile: (p) => inPlace[p] ?? null })?.version).toBe('1.8.0')
  })

  it('falls back to its own root with no launch path, and with one that leads nowhere', () => {
    expect(installedAt({ launchedAs: null, ownRoot: treeA, realpath: () => null, readFile })).toEqual({ version: '1.6.0', root: treeA })
    expect(installedAt({ launchedAs: link, ownRoot: treeA, realpath: () => null, readFile })).toEqual({ version: '1.6.0', root: treeA })
  })

  it('is null for a tree that is no Host package: no manifest, one that does not parse, one of another kind', () => {
    for (const text of [null, '{not json', manifest('9.0.0', 'app'), JSON.stringify({ kind: 'host-package' })])
      expect(installedAt({ launchedAs: link, ownRoot: treeA, realpath: () => shimOf(treeB), readFile: () => text })).toBeNull()
  })
})
