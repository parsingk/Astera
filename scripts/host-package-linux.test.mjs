// The Linux Host package's assembler (docs/superpowers/specs/2026-12-21-headless-host-package-design.md): its pure parts
// here; the tree itself is built and started in clean Ubuntu containers by .github/workflows/linux-package.yml.
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { NODE_LINUX, cliProtocol, debControl, hostManifest, hostProtocol, maintainerOf, outFolder, sha256sums, shimScript, unitFile } from './host-package-linux.mjs'
import { packageFiles } from './host-package-files.mjs'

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

  it('the shim says how it was called, as an absolute path, before it execs (remote update design §5.1)', () => {
    const lines = shimScript().split('\n')
    const said = lines.findIndex((l) => l.startsWith('export ASTERA_LAUNCHED_AS'))
    expect(said).toBeGreaterThan(0)
    expect(said).toBeLessThan(lines.findIndex((l) => l.startsWith('exec ')))
    expect(shimScript()).toContain('/*) ASTERA_LAUNCHED_AS=$0 ;;')
    expect(shimScript()).toContain('*) ASTERA_LAUNCHED_AS=$PWD/$0 ;;')
  })

  // The page says serve is not started again after 78 (no Host can start here); with Restart=on-failure alone it was,
  // every 5 seconds (remote update design §5.9)
  it('the shim asks what computer this is before it looks for its Node (release checks design §5.7)', () => {
    const lines = shimScript().split('\n')
    const asked = lines.findIndex((l) => l.includes('uname -m'))
    expect(asked).toBeGreaterThan(0)
    expect(asked).toBeLessThan(lines.findIndex((l) => l.startsWith('SELF=')))
  })

  // The shim itself, from a tree of its own with a stand-in Node, and a `uname` that says what each case needs
  describe.runIf(process.platform !== 'win32')('the shim, run', () => {
    const run = (machine) => {
      const dir = mkdtempSync(join(tmpdir(), 'astera-shim-'))
      try {
        const put = (rel, text) => {
          const f = join(dir, 'a tree', ...rel.split('/'))
          mkdirSync(dirname(f), { recursive: true })
          writeFileSync(f, text)
          chmodSync(f, 0o755)
          return f
        }
        const shim = put('bin/astera', shimScript())
        put('node/bin/node', '#!/bin/sh\nshift\nprintf "%s|" "$@"\n')
        const fake = dirname(put('fake/uname', `#!/bin/sh\necho ${machine}\n`))
        return spawnSync(shim, ['jobs', 'list', '--name', 'a b'], { encoding: 'utf8', env: { ...process.env, PATH: `${fake}:${process.env.PATH}` } })
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    it('says in one line that it is for x64, and leaves with 78, which the unit does not start again', () => {
      const r = run('aarch64')
      expect([r.status, r.stdout, r.stderr]).toEqual([78, '', 'astera: this package is for x64 computers, and this one is aarch64\n'])
    })
    it('runs on x64 by either of its names, the arguments as they were given', () => {
      for (const m of ['x86_64', 'amd64']) expect(run(m)).toMatchObject({ status: 0, stdout: 'jobs|list|--name|a b|', stderr: '' })
    })
  })

  it('the unit stays stopped after exit 78', () => {
    expect(unitFile('/usr/bin/astera runtime serve').split('\n')).toContain('RestartPreventExitStatus=78')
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

  // Final review: the deb's unit sits in /usr/lib/systemd/user, which an upgrade overwrites; an edit made there is lost.
  it('the unit says to change its PATH with systemctl --user edit, not in this file', () => {
    const comments = unitFile('/usr/bin/astera runtime serve')
      .split('\n')
      .filter((l) => l.startsWith('#'))
      .join(' ')
    expect(comments).toContain('systemctl --user edit astera-runtime')
    expect(comments).toMatch(/upgrade/)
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

  // Final review: the app's deb (Package: astera) makes /usr/bin/astera its own in its postinst, so the two would take
  // the command, and the unit's ExecStart, from each other.
  it('the deb conflicts with the app deb, which claims /usr/bin/astera too', () => {
    const lines = debControl({ version: '1.5.11', installedSizeKb: 1, maintainer: 'm' }).split('\n')
    expect(lines).toContain('Conflicts: astera')
  })

  // Final review: the design's manifest carries the Host protocol; `astera version`'s CLI protocol is another number.
  // Both, each named, so a reader never takes one for the other.
  it('the manifest says what this install is, with the Host protocol and the CLI protocol each named', () => {
    expect(hostManifest({ version: '1.5.11', node: '24.15.0', glibc: '2.35', hostProtocol: 4, cliProtocol: 1 })).toEqual({
      kind: 'host-package',
      version: '1.5.11',
      node: '24.15.0',
      arch: 'x64',
      glibc: '2.35',
      hostProtocol: 4,
      cliProtocol: 1
    })
  })

  it("the manifest's Host protocol is the SDK package's HOST_PROTOCOL", () => {
    const src = readFileSync(join(root, 'packages', 'client', 'src', 'protocol.ts'), 'utf8')
    expect(hostProtocol(src)).toBe(Number(/export const HOST_PROTOCOL = (\d+)/.exec(src)[1]))
    expect(() => hostProtocol('nothing here')).toThrow(/HOST_PROTOCOL/)
  })

  it('SHA256SUMS is the sha256sum format, sorted by name', () => {
    expect(sha256sums([{ name: 'b', sha256: '2' }, { name: 'a', sha256: '1' }])).toBe('1  a\n2  b\n')
  })

  it('writes where it is told, and lists the SBOM beside the two packages (release checks design §5.1, §5.8)', () => {
    expect(outFolder(['--force'], '/repo')).toBe(join('/repo', 'dist-installer'))
    expect(outFolder(['--out', 'dist-next'], '/repo')).toBe(join('/repo', 'dist-next'))
    expect(() => outFolder(['--out'], '/repo')).toThrow(/--out/)
    expect(packageFiles('1.5.12')).toEqual({
      tar: 'astera-host-1.5.12-linux-x64.tar.gz',
      deb: 'astera-host_1.5.12_amd64.deb',
      sbom: 'astera-host-1.5.12-linux-x64.spdx.json'
    })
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
    // What goes up is the folder that was checked, and nothing beside it (release checks design §5.9)
    const check = steps.findIndex((s) => runOf(s).includes('release-assets.mjs check release-files'))
    expect(check).toBeGreaterThan(host)
    expect(runOf(steps[check])).toContain('--only linux')
    for (const f of ['astera-host*', 'SHA256SUMS', 'latest-linux.yml', '*.AppImage']) expect(runOf(steps[check])).toContain(`dist-installer/${f}`)
    const upload = steps.findIndex((s) => s.with?.name === 'release-linux')
    expect(upload).toBeGreaterThan(check)
    expect(steps[upload].with).toMatchObject({ path: 'release-files/', 'if-no-files-found': 'error' })
  })

  // Release checks design §5.1: what the checks change to is this commit under the next version, and never a release file
  it('the build job makes the next version after the release files are up, under a name no release takes', () => {
    const steps = doc.jobs.build.steps
    const next = steps.findIndex((s) => runOf(s).includes('--out dist-installer/next'))
    expect(next).toBeGreaterThan(steps.findIndex((s) => s.with?.name === 'release-linux'))
    expect(runOf(steps[next])).toContain('npm version')
    expect(steps.slice(next).find((s) => s.with?.name === 'check-host-next').with).toMatchObject({ path: 'dist-installer/next/', 'if-no-files-found': 'error' })
    const uploads = Object.values(doc.jobs).flatMap((j) => (j.steps ?? []).filter((s) => String(s.uses ?? '').startsWith('actions/upload-artifact')))
    expect(uploads.map((s) => s.with.name).filter((n) => n.startsWith('release-'))).toEqual(['release-linux'])
  })

  it('the service job plays the package’s life on Ubuntu 22.04 and 24.04 with systemd, and keeps the logs of a failure', () => {
    const job = doc.jobs.service
    expect([job.needs].flat()).toEqual(['build'])
    expect(job.strategy).toMatchObject({ 'fail-fast': false, matrix: { image: ['ubuntu:22.04', 'ubuntu:24.04'] } })
    expect(job['timeout-minutes']).toBe(30)
    expect(job.steps.map(runOf).join('\n')).toContain('scripts/release-check/service.mjs --this')
    expect(job.steps.map((s) => s.with?.name)).toEqual(expect.arrayContaining(['release-linux', 'check-host-next']))
    expect(job.steps.at(-1)).toMatchObject({ if: 'failure()' })
  })

  it('the windows-client job drives that package from this commit built on a real Windows', () => {
    const job = doc.jobs['windows-client']
    expect([job.needs].flat()).toEqual(['build'])
    expect(job['runs-on']).toBe('windows-latest')
    // With the app's own check behind it when it is asked for
    expect(job['timeout-minutes']).toBe(45)
    const run = job.steps.map(runOf).join('\n')
    expect(run).toContain('npm ci')
    expect(run).toContain('npx electron-vite build')
    expect(run).toContain('scripts/release-check/windows.mjs --this')
    // Windows' own ssh: Git's, which Git Bash puts first, reads another known_hosts and another agent
    expect(job.steps.find((s) => runOf(s).includes('windows.mjs')).shell).toBe('pwsh')
    expect(job.steps.map((s) => s.with?.name)).toContain('release-linux')
    expect(job.steps.at(-1)).toMatchObject({ if: 'failure()' })
  })

  it('the not-x64 job runs the package on a real ARM computer, which must be told', () => {
    const job = doc.jobs['not-x64']
    expect([job.needs, job['runs-on'], job['timeout-minutes']]).toEqual(['build', 'ubuntu-24.04-arm', 10])
    const run = job.steps.map(runOf).join('\n')
    expect(run).toContain('astera: this package is for x64 computers, and this one is aarch64')
    expect(run).toContain('-eq 78')
  })

  it('reads the repository and nothing more, with no secret of it', () => {
    expect(doc.permissions).toEqual({ contents: 'read' })
    for (const j of Object.values(doc.jobs)) expect(j.permissions).toBeUndefined()
    expect(text).not.toMatch(/\$\{\{\s*secrets\./)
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
    // By the page's own commands, with a changed package first (remote verification design F6)
    expect(sh.indexOf('flip "$(ls /tmp/changed-deb/')).toBeGreaterThan(0)
    expect(sh.indexOf('flip "$(ls /tmp/changed-deb/')).toBeLessThan(sh.indexOf('cd /tmp/deb && DEBIAN_FRONTEND=noninteractive bash "$BLOCKS/deb.sh"'))
    expect(sh).toContain("bash '$BLOCKS/tarball.sh'")
    expect(sh).toContain('/usr/bin/astera')
    for (const cmd of ['version', 'runtime status', 'runtime start', 'runtime stop', 'host stop']) expect(sh).toContain(cmd)
  })
  it('unpacks the tarball under a folder with a space in its name and runs it through a link', () => {
    expect(sh).toContain('my tools')
    expect(sh).toContain('.local/bin/astera')
  })
  it('sees the refusal on another architecture', () => {
    expect(sh).toContain('this package is for x64 computers, and this one is aarch64')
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

  // Final review: the key in the job's env reached the download and upload actions too. Only the step that signs holds it;
  // the job carries a yes/no, as the macOS job's SIGNING does.
  it('only the signing step holds the key and the passphrase; the job and the other steps never see them', () => {
    // A yes/no made from a secret is not the secret; a value that is the secret itself is.
    for (const v of Object.values(sign.env ?? {})) expect(String(v)).not.toMatch(/^\$\{\{\s*secrets\.\w+\s*\}\}$/)
    const holders = sign.steps.filter((s) => JSON.stringify(s.env ?? {}).includes('secrets.LINUX_GPG'))
    expect(holders.map((s) => s.name)).toEqual(['Sign SHA256SUMS'])
    for (const s of sign.steps) if (s.uses) expect(JSON.stringify(s)).not.toContain('secrets.')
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
