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

const workflow = (file) => {
  const text = readFileSync(join(root, '.github', 'workflows', file), 'utf8')
  return { text, doc: parse(text) }
}
const runOf = (step) => (typeof step.run === 'string' ? step.run : '')

describe('linux-package.yml builds the Host package and starts it in clean containers (design §6)', () => {
  const { text, doc } = workflow('linux-package.yml')

  it('the build job assembles it after the app packages, and uploads it with them', () => {
    const steps = doc.jobs.build.steps
    const app = steps.findIndex((s) => runOf(s).includes('npm run dist:linux'))
    const host = steps.findIndex((s) => runOf(s).includes('npm run host-package:linux'))
    expect(app).toBeGreaterThanOrEqual(0)
    expect(host).toBeGreaterThan(app)
    const upload = steps.find((s) => String(s.uses ?? '').startsWith('actions/upload-artifact'))
    expect(upload.with.path).toContain('dist-installer/astera-host*')
    expect(upload.with.path).toContain('dist-installer/SHA256SUMS')
  })

  it('a rehearsal never sees the signing key', () => {
    expect(text).not.toContain('LINUX_GPG')
  })

  it('the verify job runs the smoke script on Ubuntu 22.04 and 24.04, and the app check installs the app deb alone', () => {
    const steps = doc.jobs.verify.steps
    const smoke = steps.find((s) => runOf(s).includes('host-package-smoke.sh'))
    expect(smoke).toBeDefined()
    expect(runOf(smoke)).toContain('ubuntu:22.04')
    expect(runOf(smoke)).toContain('ubuntu:24.04')
    const links = steps.find((s) => runOf(s).includes('check-links.sh'))
    expect(runOf(links)).not.toContain('/artifacts/*.deb')
  })
})

describe('host-package-smoke.sh (design §6)', () => {
  const sh = readFileSync(join(here, 'host-package-smoke.sh'), 'utf8')
  it('checks the sums, installs with apt, and runs the CLI as a user through /usr/bin/astera', () => {
    expect(sh).toContain('sha256sum -c SHA256SUMS')
    expect(sh).toMatch(/apt-get install[^\n]*astera-host_\*\.deb/)
    expect(sh).toContain('/usr/bin/astera')
    for (const cmd of ['version', 'runtime status', 'runtime start', 'runtime stop', 'host stop']) expect(sh).toContain(cmd)
  })
  it('unpacks the tarball under a folder with a space in its name and runs it through a link', () => {
    expect(sh).toContain('my tools')
    expect(sh).toContain('.local/bin/astera')
  })
  it('links every ELF of the install', () => {
    expect(sh).toContain('ldd')
    expect(sh).toContain('/opt/astera-host')
  })
})

describe('release.yml signs SHA256SUMS in a job of its own (design §3)', () => {
  const { text, doc } = workflow('release.yml')
  const sign = doc.jobs['sign-linux']

  it('after the Linux build, holding only the built files: no checkout, no npm', () => {
    expect(sign).toBeDefined()
    expect([sign.needs].flat()).toContain('linux')
    for (const s of sign.steps) {
      expect(String(s.uses ?? '')).not.toMatch(/^actions\/checkout/)
      expect(runOf(s)).not.toMatch(/\bnpm\b/)
    }
  })

  it('reads the key and its passphrase from repository secrets, and checks the sums before it signs', () => {
    const env = { ...(sign.env ?? {}), ...Object.assign({}, ...sign.steps.map((s) => s.env ?? {})) }
    expect(Object.values(env)).toContain('${{ secrets.LINUX_GPG_PRIVATE_KEY }}')
    expect(Object.values(env)).toContain('${{ secrets.LINUX_GPG_PASSPHRASE }}')
    const script = sign.steps.map(runOf).join('\n')
    expect(script.indexOf('sha256sum -c SHA256SUMS')).toBeGreaterThanOrEqual(0)
    expect(script.indexOf('sha256sum -c SHA256SUMS')).toBeLessThan(script.indexOf('--detach-sign'))
    expect(script).toContain('--passphrase-fd 0')
    expect(script).toContain('gpg --batch --verify SHA256SUMS.asc SHA256SUMS')
  })

  it('without the key it says it skipped; publish waits for it; no other job reads the key', () => {
    expect(sign.steps.map(runOf).join('\n')).toContain('Linux signing skipped')
    expect([doc.jobs.publish.needs].flat()).toContain('sign-linux')
    for (const [name, job] of Object.entries(doc.jobs)) {
      if (name !== 'sign-linux') expect(JSON.stringify(job)).not.toContain('LINUX_GPG')
    }
    expect(text.split('LINUX_GPG_PRIVATE_KEY').length).toBeGreaterThan(1)
  })
})
