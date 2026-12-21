// The Linux Host package's assembler (docs/superpowers/specs/2026-12-21-headless-host-package-design.md): its pure parts
// here; the tree itself is built and started in clean Ubuntu containers by .github/workflows/linux-package.yml.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { NODE_LINUX, cliProtocol, debControl, hostManifest, maintainerOf, sha256sums, shimScript, unitFile } from './host-package-linux.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

describe('the Linux Host package (Host package design §1, §2)', () => {
  it('the shim finds its own folder through a symlink, quotes every path, and execs the pinned Node on cli.js', () => {
    const sh = shimScript()
    expect(sh.startsWith('#!/bin/sh\n')).toBe(true)
    expect(sh).toContain('readlink -f "$0"')
    expect(sh).toContain('"$ROOT/node/bin/node" "$ROOT/app/out/main/cli.js" "$@"')
    const last = sh.trimEnd().split('\n').pop()
    expect(last.startsWith('exec ')).toBe(true)
  })

  it('the unit runs the given command, restarts on failure, sets a PATH, and says to add the folders of claude and codex', () => {
    const unit = unitFile('/usr/bin/astera runtime serve')
    const lines = unit.split('\n')
    expect(lines).toContain('ExecStart=/usr/bin/astera runtime serve')
    expect(lines).toContain('Restart=on-failure')
    expect(lines).toContain('WantedBy=default.target')
    expect(lines.some((l) => l.startsWith('Environment=PATH='))).toBe(true)
    expect(lines.some((l) => l.startsWith('#') && l.includes('claude') && l.includes('codex'))).toBe(true)
  })

  it("the deb's control names the package, its floor, what the sandbox runs on, and the app deb's maintainer", () => {
    const maintainer = maintainerOf(readFileSync(join(root, 'electron-builder.yml'), 'utf8'))
    expect(maintainer).toBe(parse(readFileSync(join(root, 'electron-builder.yml'), 'utf8')).linux.maintainer)
    const control = debControl({ version: '1.5.11', installedSizeKb: 123, maintainer })
    const lines = control.split('\n')
    expect(lines).toContain('Package: astera-host')
    expect(lines).toContain('Version: 1.5.11')
    expect(lines).toContain('Architecture: amd64')
    expect(lines).toContain('Depends: libc6 (>= 2.35), libstdc++6')
    expect(lines).toContain('Recommends: git, bubblewrap, socat, ripgrep')
    expect(lines).toContain('Installed-Size: 123')
    expect(lines).toContain(`Maintainer: ${maintainer}`)
    expect(lines.some((l) => l.startsWith('Description: '))).toBe(true)
    expect(control.endsWith('\n')).toBe(true)
  })

  it('the manifest says what this install is', () => {
    expect(hostManifest({ version: '1.5.11', node: '24.15.0', glibc: '2.35', protocol: 1 })).toEqual({
      kind: 'host-package',
      version: '1.5.11',
      node: '24.15.0',
      arch: 'x64',
      glibc: '2.35',
      protocol: 1
    })
  })

  it('SHA256SUMS is the sha256sum format, sorted by name', () => {
    expect(sha256sums([{ name: 'b', sha256: '2' }, { name: 'a', sha256: '1' }])).toBe('1  a\n2  b\n')
  })

  it("the manifest's protocol is the one `astera version` reports", () => {
    const n = cliProtocol(readFileSync(join(root, 'src', 'core', 'orchestration', 'cliOutput.ts'), 'utf8'))
    expect(Number.isInteger(n) && n > 0).toBe(true)
  })

  it("the Node it pins is the Windows Host runtime's, so both Hosts run one Node", () => {
    const win = readFileSync(join(here, 'host-runtime.mjs'), 'utf8')
    expect(win).toContain(`version: '${NODE_LINUX.version}'`)
    expect(NODE_LINUX.url).toBe(`https://nodejs.org/dist/v${NODE_LINUX.version}/node-v${NODE_LINUX.version}-linux-x64.tar.xz`)
    expect(NODE_LINUX.sha256).toBe('472655581fb851559730c48763e0c9d3bc25975c59d518003fc0849d3e4ba0f6')
  })
})
