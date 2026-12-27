// What is checked before a release is public (release checks design §5.9), on a made release: small files under the real
// names, with feeds shaped as v1.5.11's were.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { SIGNING_KEY, assetProblems, expectedAssets, packageProblems, signatureProblems, uploadedProblems } from './release-assets.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const V = '1.5.12'
const hash = (algorithm, text, as) => createHash(algorithm).update(text).digest(as)
const FEEDS = {
  'latest.yml': [`astera-${V}-setup.exe`],
  'latest-mac.yml': [`Astera-${V}-universal-mac.zip`, `astera-${V}-universal.dmg`],
  'latest-linux.yml': [`astera-${V}-x86_64.AppImage`, `astera-${V}-amd64.deb`]
}

let dir = ''
const put = (name, text) => writeFileSync(join(dir, name), text)
const get = (name) => readFileSync(join(dir, name), 'utf8')
const feed = (names, version = V) => {
  const files = names.map((n) => `  - url: ${n}\n    sha512: ${hash('sha512', get(n), 'base64')}\n    size: ${get(n).length}\n`)
  return `version: ${version}\nfiles:\n${files.join('')}path: ${names[0]}\nsha512: ${hash('sha512', get(names[0]), 'base64')}\nreleaseDate: '2026-12-26T00:00:00.000Z'\n`
}
const sums = () => {
  const names = expectedAssets(V).map((a) => a.name).filter((n) => n.startsWith('astera-host'))
  put('SHA256SUMS', names.sort().map((n) => `${hash('sha256', get(n), 'hex')}  ${n}\n`).join(''))
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'astera-release-'))
  for (const a of expectedAssets(V)) if (a.from !== 'repository' && a.from !== 'signature') put(a.name, `the bytes of ${a.name}\n`)
  for (const [name, names] of Object.entries(FEEDS)) put(name, feed(names))
  sums()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const problems = (over = {}) => assetProblems({ dir, version: V, signed: false, ...over })

describe('expectedAssets', () => {
  it('is what a release page holds: seventeen files, by where each is made', () => {
    const all = expectedAssets(V)
    expect(all).toHaveLength(17)
    const count = (from) => all.filter((a) => a.from === from).length
    expect(['windows', 'macos', 'linux', 'signature', 'repository'].map(count)).toEqual([3, 5, 7, 1, 1])
    expect(all.map((a) => a.name)).toEqual(expect.arrayContaining([`astera-host-${V}-linux-x64.spdx.json`, 'SHA256SUMS', 'SHA256SUMS.asc', 'policy.json']))
  })
})

describe('assetProblems', () => {
  it('finds none in a whole release', async () => {
    expect(await problems()).toEqual([])
  })
  it('names a file that is missing, one nobody expects, and one that is empty', async () => {
    rmSync(join(dir, `astera-${V}-setup.exe.blockmap`))
    put('unsigned-binaries.zip', 'x')
    put(`astera-${V}-universal.dmg.blockmap`, '')
    expect(await problems()).toEqual([`astera-${V}-setup.exe.blockmap is missing`, `astera-${V}-universal.dmg.blockmap is empty`, 'unsigned-binaries.zip does not belong to a release'])
  })
  it('names a feed of another version', async () => {
    put('latest.yml', feed(FEEDS['latest.yml'], '1.5.11'))
    expect(await problems()).toEqual([`latest.yml is of version 1.5.11, not ${V}`])
  })
  it('names a feed that lists other files than the ones an installed app looks for', async () => {
    put('latest-linux.yml', feed([`astera-${V}-x86_64.AppImage`]))
    expect(await problems()).toEqual([`latest-linux.yml lists astera-${V}-x86_64.AppImage, not astera-${V}-x86_64.AppImage and astera-${V}-amd64.deb`])
  })
  it('names a file whose bytes or size are not the feed’s, as after a signing that did not patch it', async () => {
    appendFileSync(join(dir, `astera-${V}-setup.exe`), 'a certificate')
    expect(await problems()).toEqual([`astera-${V}-setup.exe is not the file latest.yml lists: another sha512, another size`])
  })
  it('names a feed whose main file is not one it lists', async () => {
    put('latest-mac.yml', get('latest-mac.yml').replace(/^path: .*$/m, 'path: astera-other.zip'))
    expect(await problems()).toEqual(['latest-mac.yml says its main file is astera-other.zip, with a sha512 it does not list for it'])
  })
  it('names a feed that is not YAML', async () => {
    put('latest.yml', '{ not')
    const [one, ...rest] = await problems()
    expect(one).toMatch(/^latest\.yml cannot be read: /)
    expect(rest).toEqual([])
  })
  it('names a line SHA256SUMS lacks, and a file that is not the one it lists', async () => {
    const sbom = `astera-host-${V}-linux-x64.spdx.json`
    put('SHA256SUMS', get('SHA256SUMS').split('\n').filter((l) => !l.endsWith(sbom)).join('\n'))
    appendFileSync(join(dir, `astera-host-${V}-linux-x64.tar.gz`), 'x')
    expect(await problems()).toEqual([`SHA256SUMS does not list ${sbom}`, `astera-host-${V}-linux-x64.tar.gz is not the file SHA256SUMS lists`])
  })
  it('a release that is to be signed holds the signature, and one that is not holds none', async () => {
    expect(await problems({ signed: true })).toEqual(['SHA256SUMS.asc is missing'])
    put('SHA256SUMS.asc', 'a signature')
    expect(await problems({ signed: true })).toEqual([])
    expect(await problems()).toEqual(['SHA256SUMS.asc does not belong to a release'])
  })
  it('looks at the Linux files alone when told to', async () => {
    for (const a of expectedAssets(V)) if (a.from === 'windows' || a.from === 'macos') rmSync(join(dir, a.name))
    expect(await problems({ only: 'linux' })).toEqual([])
    expect((await problems()).length).toBe(8)
  })
})

describe('packageProblems', () => {
  const said = (over = {}) => (file, args) => {
    const v = { control: `Package: astera-host\nVersion: ${V}\nArchitecture: amd64\n`, app: `Package: astera\nVersion: ${V}\nArchitecture: amd64\n`, manifest: JSON.stringify({ kind: 'host-package', version: V }), ...over }
    if (file === 'dpkg-deb') return { code: 0, stdout: args.at(-1).includes('astera-host') ? v.control : v.app, stderr: '' }
    if (file === 'tar') return { code: 0, stdout: v.manifest, stderr: '' }
    throw new Error(file)
  }
  it('finds none when every package says the version it is named by', () => {
    expect(packageProblems(dir, V, said())).toEqual([])
  })
  it('names a package of another version, name or architecture, and a manifest of another version', () => {
    expect(packageProblems(dir, V, said({ control: 'Package: astera-host\nVersion: 1.5.11\nArchitecture: arm64\n' }))).toEqual([
      `astera-host_${V}_amd64.deb says Version 1.5.11, not ${V}`,
      `astera-host_${V}_amd64.deb says Architecture arm64, not amd64`
    ])
    expect(packageProblems(dir, V, said({ manifest: '{"kind":"host-package","version":"1.5.11"}' }))).toEqual([`astera-host-${V}-linux-x64.tar.gz holds version 1.5.11, not ${V}`])
  })
  it('a package that cannot be read is a problem', () => {
    expect(packageProblems(dir, V, () => ({ code: 2, stdout: '', stderr: 'not a Debian format archive' }))[0]).toBe(`astera-${V}-amd64.deb cannot be read: not a Debian format archive`)
  })
})

const run = (file, args, o = {}) => {
  const r = spawnSync(file, args, { encoding: 'utf8', ...o })
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}
const hasGpg = run('gpg', ['--version']).code === 0
// gpg-agent's socket path is capped near 100 characters, and a test's temp folder on macOS and Windows is longer
describe.runIf(hasGpg && process.platform === 'linux')('signatureProblems, with gpg', () => {
  const homes = []
  afterEach(() => homes.splice(0).forEach((h) => rmSync(h, { recursive: true, force: true })))
  const key = (name) => {
    const home = mkdtempSync('/tmp/agpg-')
    homes.push(home)
    const env = { ...process.env, GNUPGHOME: home }
    expect(run('gpg', ['--batch', '--passphrase', '', '--quick-generate-key', name, 'ed25519', 'sign', '1d'], { env }).code).toBe(0)
    const fingerprint = /^fpr:+([0-9A-F]{40}):/m.exec(run('gpg', ['--batch', '--with-colons', '--fingerprint'], { env }).stdout)[1]
    const file = join(home, 'public.asc')
    writeFileSync(file, run('gpg', ['--batch', '--armor', '--export'], { env }).stdout)
    const sign = () => expect(run('gpg', ['--batch', '--yes', '--armor', '--detach-sign', 'SHA256SUMS'], { env, cwd: dir }).code).toBe(0)
    return { file, fingerprint, sign }
  }
  it('is empty for a signature by the key, and by that key alone', () => {
    const [ours, other] = [key('ours'), key('other')]
    ours.sign()
    expect(signatureProblems(dir, ours.file, { run, fingerprint: ours.fingerprint })).toEqual([])
    // The file of the key is there, and it is not the key the page prints
    expect(signatureProblems(dir, ours.file, { run, fingerprint: other.fingerprint })[0]).toMatch(/^SHA256SUMS\.asc is signed by [0-9A-F]{40}, not /)
    other.sign()
    expect(signatureProblems(dir, ours.file, { run, fingerprint: ours.fingerprint })[0]).toMatch(/^SHA256SUMS\.asc is no good signature of SHA256SUMS: /)
  }, 60_000)
  it('names a changed byte in the sums', () => {
    const ours = key('ours')
    ours.sign()
    put('SHA256SUMS', get('SHA256SUMS').replace(/^./, (c) => (c === 'a' ? 'b' : 'a')))
    expect(signatureProblems(dir, ours.file, { run, fingerprint: ours.fingerprint })[0]).toMatch(/no good signature/)
  }, 60_000)
  it('the key in the repository is the one the fingerprint is of', () => {
    const home = mkdtempSync('/tmp/agpg-')
    homes.push(home)
    const shown = run('gpg', ['--batch', '--with-colons', '--show-keys', join(root, 'docs/keys/astera-linux-signing.asc')], { env: { ...process.env, GNUPGHOME: home } })
    expect(/^fpr:+([0-9A-F]{40}):/m.exec(shown.stdout)?.[1]).toBe(SIGNING_KEY)
  })
})

describe('uploadedProblems', () => {
  const uploaded = () => ['SHA256SUMS', 'latest.yml'].map((name) => ({ name, size: statSync(join(dir, name)).size, digest: `sha256:${hash('sha256', get(name), 'hex')}` }))
  const files = () => [join(dir, 'SHA256SUMS'), join(dir, 'latest.yml')]
  it('is empty when what the page holds is what was checked', async () => {
    expect(await uploadedProblems(files(), uploaded())).toEqual([])
  })
  // A publish run again over a draft: a file that was not replaced is still the first run's
  it('names a file with other bytes, one that is not there, and one that was not checked', async () => {
    const u = uploaded()
    u[0].digest = `sha256:${'0'.repeat(64)}`
    u.push({ name: 'old.exe', size: 1, digest: 'sha256:00' })
    expect(await uploadedProblems(files(), u)).toEqual(['SHA256SUMS on the release page is not the file that was checked', 'old.exe is on the release page and was not checked'])
    expect(await uploadedProblems(files(), uploaded().slice(1))).toEqual(['SHA256SUMS is not on the release page'])
  })
  // A draft's file may have none yet: what the page holds is fetched and read instead (final review)
  it('reads the bytes of a file GitHub gives no digest for', async () => {
    const [sumsFile, feedFile] = uploaded()
    const without = [{ ...sumsFile, digest: null }, feedFile]
    const asked = []
    const held = (text) => async (name) => (asked.push(name), hash('sha256', text, 'hex'))
    expect(await uploadedProblems(files(), without, held(get('SHA256SUMS')))).toEqual([])
    expect(await uploadedProblems(files(), without, held('other'))).toEqual(['SHA256SUMS on the release page is not the file that was checked'])
    expect(asked).toEqual(['SHA256SUMS', 'SHA256SUMS'])
  })
})

describe('docs/releasing.md', () => {
  const doc = readFileSync(join(root, 'docs/releasing.md'), 'utf8').replace(/\r\n/g, '\n')
  // The step a person confirms a release page by
  const step = /\n5\. \*\*Check\*\*[\s\S]*?\n\n/.exec(doc)[0]
  it('names every file of a release and says how many there are', () => {
    for (const { name } of expectedAssets('<version>')) {
      const said = name.endsWith('.blockmap') ? '.blockmap' : name
      expect(step, name).toContain(`\`${said}\``)
    }
    expect(expectedAssets('1.0.0')).toHaveLength(17)
    expect(step).toContain('all seventeen assets')
  })
  it('says what a release waits for, and how to run it before there is a tag', () => {
    const part = doc.slice(doc.indexOf('\n### What a release waits for\n'), doc.indexOf('\n## Linux releases\n'))
    for (const job of ['service', 'windows-client', 'not-x64', 'check', 'attest']) expect(part, job).toContain(`\`${job}\``)
    expect(part).toContain('gh workflow run linux-package.yml --ref <branch>')
  })
  it('no longer says that nothing on Linux is signed', () => {
    expect(doc).not.toMatch(/There is no signing step/)
    expect(doc).toContain('LINUX_GPG_PRIVATE_KEY')
  })
})

describe('the command', () => {
  const cli = (...args) => run(process.execPath, [join(root, 'scripts/release-assets.mjs'), ...args])
  it('prints each problem and leaves with 1, and says what it does not know with 2', () => {
    mkdirSync(join(dir, 'x'))
    const r = cli('check', join(dir, 'x'), '--version', V, '--only', 'linux')
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('SHA256SUMS is missing')
    expect(cli('check', dir).code).toBe(2)
    expect(cli('chekc', dir, '--version', V).code).toBe(2)
  })
  // The publish job may write to the repository, so it installs no package: `uploaded` runs on Node alone
  it('runs with nothing installed', () => {
    mkdirSync(join(dir, 'scripts'))
    for (const f of ['release-assets.mjs', 'host-package-files.mjs', 'build-packages.mjs']) copyFileSync(join(root, 'scripts', f), join(dir, 'scripts', f))
    const r = run(process.execPath, [join(dir, 'scripts', 'release-assets.mjs'), 'uploaded', dir])
    expect([r.code, r.stderr]).toEqual([2, expect.stringContaining('usage:')])
  })
})

describe('release.yml checks and attests a release before it is public (release checks design §5.9)', () => {
  const doc = parse(readFileSync(join(root, '.github/workflows/release.yml'), 'utf8'))
  const { check, attest, publish } = doc.jobs
  const text = (step) => step.run ?? ''
  const uses = (job, name) => job.steps.filter((s) => String(s.uses ?? '').startsWith(name))
  const fromEveryBuild = (job) => expect(uses(job, 'actions/download-artifact').map((s) => s.with)).toEqual([{ path: 'release-assets', pattern: 'release-*', 'merge-multiple': true }])

  it('checks every platform’s files once all are made and signed, as one that may only read', () => {
    expect([check.needs].flat().sort()).toEqual(['linux', 'macos', 'sign-linux', 'windows'])
    expect(check.permissions).toBeUndefined()
    fromEveryBuild(check)
    const run = check.steps.map(text).join('\n')
    expect(run).toContain('npm ci --ignore-scripts')
    expect(run).toContain('release-assets.mjs check release-assets --version')
    // A release that was to be signed and is not fails here: whether it was to be is the signing job's to say
    expect(doc.jobs['sign-linux'].outputs.signed).toBe('${{ env.LINUX_SIGNING }}')
    expect(JSON.stringify(check)).toContain('needs.sign-linux.outputs.signed')
    expect(run).toContain('--signed')
    // What it checked, by hash, for the jobs that take the files again
    expect(check.outputs.sums).toBe('${{ steps.sums.outputs.sums }}')
    expect(text(check.steps.find((s) => s.id === 'sums'))).toContain('sha256sum')
  })
  // Each job downloads the files anew, and a job run again a day later finds only the artifacts that are left
  it('the files that are attested and published are the ones that were checked, all of them and no other', () => {
    for (const [job, before] of [[attest, 'actions/attest@'], [publish, 'gh release create']]) {
      const at = job.steps.findIndex((s) => text(s).includes('sha256sum -c --strict'))
      expect(at).toBeGreaterThan(job.steps.findIndex((s) => String(s.uses).startsWith('actions/download-artifact')))
      expect(at).toBeLessThan(job.steps.findIndex((s) => String(s.uses ?? '').startsWith(before) || text(s).includes(before)))
      expect(job.steps[at].env.SUMS).toBe('${{ needs.check.outputs.sums }}')
      expect(text(job.steps[at])).toContain('ls release-assets | wc -l')
    }
  })
  it('attests every file and what is in the Host package, in a job that holds only the files', () => {
    expect([attest.needs].flat()).toEqual(['check'])
    expect(attest.permissions).toEqual({ actions: 'read', 'id-token': 'write', attestations: 'write' })
    fromEveryBuild(attest)
    expect(uses(attest, 'actions/checkout')).toEqual([])
    expect(attest.steps.map(text).join('\n')).not.toMatch(/\bnpm\b/)
    const [all, sbom] = uses(attest, 'actions/attest@').map((s) => s.with)
    expect(all).toEqual({ 'subject-path': 'release-assets/*' })
    expect(sbom['subject-path']).toMatch(/astera-host-\*\.tar\.gz\s+release-assets\/astera-host_\*\.deb/)
    // By its name and not by a search: an `echo "$(ls …)"` that finds nothing is a green step
    expect(sbom['sbom-path']).toBe('release-assets/astera-host-${{ steps.version.outputs.version }}-linux-x64.spdx.json')
    for (const [name, job] of Object.entries(doc.jobs)) if (name !== 'attest') expect(JSON.stringify(job.permissions ?? {}), name).not.toMatch(/id-token|attestations/)
  })
  it('publishes only after both, and makes the draft public once GitHub holds what was checked', () => {
    expect([publish.needs].flat()).toEqual(expect.arrayContaining(['check', 'attest', 'sign-linux']))
    expect(publish.steps.map(text).join('\n')).not.toMatch(/\bnpm\b/)
    const at = (part) => publish.steps.findIndex((s) => text(s).includes(part))
    expect(at('gh release upload')).toBeGreaterThan(0)
    expect(at('release-assets.mjs uploaded release-assets')).toBeGreaterThan(at('gh release upload'))
    expect(at('--draft=false')).toBeGreaterThan(at('release-assets.mjs uploaded release-assets'))
    expect(text(publish.steps[at('release-assets.mjs uploaded release-assets')])).toContain('--with policy.json')
  })
  it('a run on a branch or main builds and checks the Linux packages as a release does', () => {
    const ci = parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'))
    // The one thing it asks for that a release does not: the app itself played on a remote (remote verification design §5)
    expect(ci.jobs['linux-package']).toEqual({ uses: './.github/workflows/linux-package.yml', with: { app: true } })
    expect(doc.jobs.linux.uses).toBe('./.github/workflows/linux-package.yml')
    expect(doc.jobs.linux.with).toBeUndefined()
  })
})
