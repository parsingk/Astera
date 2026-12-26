#!/usr/bin/env node
// What a release holds, checked before it is public (release checks design §5.9): the files, the update feeds against
// them, the Host package's sums and their signature, and after the upload that the page holds what was checked.
// release.yml runs `check` before anything is attested and `uploaded` before the draft is made public; linux-package.yml
// runs `check` over the Linux files alone, so its reading of real files is rehearsed on every CI run.
//
//   node scripts/release-assets.mjs check <folder> --version <v> [--only linux] [--signed]
//   node scripts/release-assets.mjs uploaded <folder> --tag <tag> [--with <file>]
//
// Exits 1 with one line a problem, 2 for a command it does not know.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { isMain } from './build-packages.mjs'
import { packageFiles } from './host-package-files.mjs'

/** The primary key that signs the Host package's SHA256SUMS: docs/keys/astera-linux-signing.asc, printed on the install
 *  page (docs/remote-runtime.md), where a person compares it. */
export const SIGNING_KEY = '76DCF5D11BF50EB7F7599EFBD8F77D17A38B2F09'

/** The files of a release and who makes each. docs/releasing.md lists the same (its test reads both). */
export function expectedAssets(version) {
  const host = packageFiles(version)
  return [
    ...[`astera-${version}-setup.exe`, `astera-${version}-setup.exe.blockmap`, 'latest.yml'].map((name) => ({ name, from: 'windows' })),
    ...[
      `Astera-${version}-universal-mac.zip`,
      `Astera-${version}-universal-mac.zip.blockmap`,
      `astera-${version}-universal.dmg`,
      `astera-${version}-universal.dmg.blockmap`,
      'latest-mac.yml'
    ].map((name) => ({ name, from: 'macos' })),
    ...[`astera-${version}-x86_64.AppImage`, `astera-${version}-amd64.deb`, 'latest-linux.yml', host.tar, host.deb, host.sbom, 'SHA256SUMS'].map((name) => ({ name, from: 'linux' })),
    { name: 'SHA256SUMS.asc', from: 'signature' },
    { name: 'policy.json', from: 'repository' }
  ]
}

/** What each feed offers an installed app: a feed without one of them leaves its users where they are. */
const feedFiles = (version) => ({
  'latest.yml': [`astera-${version}-setup.exe`],
  'latest-mac.yml': [`Astera-${version}-universal-mac.zip`, `astera-${version}-universal.dmg`],
  'latest-linux.yml': [`astera-${version}-x86_64.AppImage`, `astera-${version}-amd64.deb`]
})

const digestOf = (file, algorithm, as) =>
  new Promise((resolve, reject) => {
    const h = createHash(algorithm)
    createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest(as)))
  })
const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

/** What is wrong with the files in `dir`, one line each: names and sizes, the feeds, the sums. `policy.json` is the
 *  repository's file and is not looked for here. */
export async function assetProblems({ dir, version, only, signed }) {
  const expected = expectedAssets(version).filter((a) => a.from !== 'repository' && (a.from !== 'signature' || signed) && (!only || a.from === only || (only === 'linux' && a.from === 'signature')))
  const problems = []
  const there = new Set()
  for (const { name } of expected) {
    const s = statSync(join(dir, name), { throwIfNoEntry: false })
    if (!s) problems.push(`${name} is missing`)
    else if (s.size === 0) problems.push(`${name} is empty`)
    else there.add(name)
  }
  const names = new Set(expected.map((a) => a.name))
  for (const name of readdirSync(dir).sort()) if (!names.has(name)) problems.push(`${name} does not belong to a release`)

  for (const [feed, offers] of Object.entries(feedFiles(version))) if (there.has(feed)) problems.push(...(await feedProblems(dir, feed, offers, version, there)))
  if (there.has('SHA256SUMS')) problems.push(...(await sumsProblems(dir, Object.values(packageFiles(version)), there)))
  return problems
}

async function feedProblems(dir, feed, offers, version, there) {
  // Read here and not at the top: `uploaded` runs in the publish job, which installs no package
  const { parse } = await import('yaml')
  let f
  try {
    f = parse(readFileSync(join(dir, feed), 'utf8'))
  } catch (e) {
    return [`${feed} cannot be read: ${String(e.message).split('\n')[0]}`]
  }
  if (f?.version !== version) return [`${feed} is of version ${f?.version}, not ${version}`]
  const files = Array.isArray(f.files) ? f.files : []
  const urls = files.map((x) => x?.url)
  if (offers.some((o) => !urls.includes(o)) || urls.length !== offers.length) return [`${feed} lists ${list(urls) || 'no file'}, not ${list(offers)}`]
  const problems = []
  for (const x of files) {
    if (!there.has(x.url)) continue
    const other = []
    if ((await digestOf(join(dir, x.url), 'sha512', 'base64')) !== x.sha512) other.push('another sha512')
    if (statSync(join(dir, x.url)).size !== x.size) other.push('another size')
    if (other.length > 0) problems.push(`${x.url} is not the file ${feed} lists: ${other.join(', ')}`)
  }
  // The top pair is what an updater from before `files` reads
  if (files.find((x) => x.url === f.path)?.sha512 !== f.sha512 || f.path !== offers[0]) problems.push(`${feed} says its main file is ${f.path}, with a sha512 it does not list for it`)
  return problems
}

async function sumsProblems(dir, names, there) {
  const listed = new Map(
    readFileSync(join(dir, 'SHA256SUMS'), 'utf8')
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => [l.slice(66), l.slice(0, 64)])
  )
  const problems = names.filter((n) => !listed.has(n)).map((n) => `SHA256SUMS does not list ${n}`)
  for (const [name, sum] of listed) {
    if (!names.includes(name)) problems.push(`SHA256SUMS lists ${name}, which is not the Host package's`)
    else if (there.has(name) && (await digestOf(join(dir, name), 'sha256', 'hex')) !== sum) problems.push(`${name} is not the file SHA256SUMS lists`)
  }
  return problems
}

const firstLine = (s) => s.trim().split('\n')[0] ?? ''

/** Whether each Linux package says inside what its name says outside. `run(file, args)` answers `{ code, stdout, stderr }`. */
export function packageProblems(dir, version, run) {
  const host = packageFiles(version)
  const problems = []
  for (const [deb, name] of [
    [`astera-${version}-amd64.deb`, 'astera'],
    [host.deb, 'astera-host']
  ]) {
    const r = run('dpkg-deb', ['--field', join(dir, deb)])
    if (r.code !== 0) {
      problems.push(`${deb} cannot be read: ${firstLine(r.stderr)}`)
      continue
    }
    const field = (k) => new RegExp(`^${k}: (.*)$`, 'm').exec(r.stdout)?.[1]
    for (const [k, want] of Object.entries({ Package: name, Version: version, Architecture: 'amd64' })) if (field(k) !== want) problems.push(`${deb} says ${k} ${field(k)}, not ${want}`)
  }
  const m = run('tar', ['-xzOf', join(dir, host.tar), `${host.tar.slice(0, -'.tar.gz'.length)}/host-manifest.json`])
  if (m.code !== 0) return [...problems, `${host.tar} cannot be read: ${firstLine(m.stderr)}`]
  const held = JSON.parse(m.stdout).version
  return held === version ? problems : [...problems, `${host.tar} holds version ${held}, not ${version}`]
}

/** Whether SHA256SUMS.asc is a signature of SHA256SUMS by the key a person is told to use, with nothing but the
 *  repository's public key at hand, as that person has. */
export function signatureProblems(dir, keyFile, { run, fingerprint = SIGNING_KEY }) {
  // Under /tmp where there is one: gpg-agent's socket lives in the home, and its path is capped near 100 characters
  const home = mkdtempSync(join(existsSync('/tmp') ? '/tmp' : tmpdir(), 'agpg-'))
  try {
    const env = { ...process.env, GNUPGHOME: home }
    const got = run('gpg', ['--batch', '--import', keyFile], { env })
    if (got.code !== 0) return [`${basename(keyFile)} cannot be read as a key: ${firstLine(got.stderr)}`]
    const r = run('gpg', ['--batch', '--status-fd', '1', '--verify', 'SHA256SUMS.asc', 'SHA256SUMS'], { env, cwd: dir })
    // VALIDSIG's last field is the primary key's fingerprint, whichever subkey signed
    const by = /^\[GNUPG:\] VALIDSIG .*\b([0-9A-F]{40})$/m.exec(r.stdout)?.[1]
    if (r.code !== 0 || by === undefined) return [`SHA256SUMS.asc is no good signature of SHA256SUMS: ${firstLine(r.stderr.replace(/^gpg: (?:Signature made|\s+using).*\n/gm, ''))}`]
    return by === fingerprint ? [] : [`SHA256SUMS.asc is signed by ${by}, not ${fingerprint}`]
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

/** Whether the release page holds the files that were checked, and no other. `uploaded` is `gh release view --json
 *  assets`: GitHub's own digest of what it holds, or none, and then `held(name)` gives the SHA-256 of the bytes there. */
export async function uploadedProblems(files, uploaded, held) {
  const problems = []
  const page = new Map(uploaded.map((a) => [a.name, a]))
  for (const f of files) {
    const a = page.get(basename(f))
    if (!a) problems.push(`${basename(f)} is not on the release page`)
    else if ((a.digest || `sha256:${await held(a.name)}`) !== `sha256:${await digestOf(f, 'sha256', 'hex')}`) problems.push(`${a.name} on the release page is not the file that was checked`)
  }
  const checked = new Set(files.map((f) => basename(f)))
  for (const name of page.keys()) if (!checked.has(name)) problems.push(`${name} is on the release page and was not checked`)
  return problems
}

const run = (file, args, o = {}) => {
  const r = spawnSync(file, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...o })
  return { code: r.error ? 127 : r.status, stdout: r.stdout ?? '', stderr: r.error ? String(r.error.message) : (r.stderr ?? '') }
}

const USAGE = `usage: release-assets.mjs check <folder> --version <v> [--only linux] [--signed]
       release-assets.mjs uploaded <folder> --tag <tag> [--with <file>]`

async function main([command, dir, ...rest]) {
  const opt = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined)
  const only = opt('--only')
  if (command === 'check' && dir && opt('--version') && (only === undefined || only === 'linux')) {
    const version = opt('--version')
    const signed = rest.includes('--signed')
    const problems = await assetProblems({ dir, version, only, signed })
    // What is inside is read only from files that are the right ones
    if (problems.length === 0) problems.push(...packageProblems(dir, version, run))
    if (problems.length === 0 && signed) problems.push(...signatureProblems(dir, join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'keys', 'astera-linux-signing.asc'), { run }))
    return { problems, done: `${readdirSync(dir).length} files, as a release of ${version} holds${signed ? ', signed' : ''}` }
  }
  if (command === 'uploaded' && dir && opt('--tag')) {
    const files = [...readdirSync(dir).map((f) => join(dir, f)), ...(opt('--with') ? [opt('--with')] : [])]
    const gh = async (args) => {
      for (let i = 1; ; i++) {
        const r = run('gh', args)
        if (r.code === 0) return r.stdout
        if (i === 3) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed 3 times: ${firstLine(r.stderr)}`)
        await new Promise((resolve) => setTimeout(resolve, 5_000 * i))
      }
    }
    const back = mkdtempSync(join(tmpdir(), 'uploaded-'))
    const held = async (name) => {
      await gh(['release', 'download', opt('--tag'), '--pattern', name, '--dir', back, '--clobber'])
      return digestOf(join(back, name), 'sha256', 'hex')
    }
    const { assets } = JSON.parse(await gh(['release', 'view', opt('--tag'), '--json', 'assets']))
    const problems = await uploadedProblems(files, assets, held)
    return { problems, done: `the release page of ${opt('--tag')} holds the ${files.length} files that were checked` }
  }
  return null
}

if (isMain(process.argv[1], import.meta.url)) {
  main(process.argv.slice(2)).then(
    (r) => {
      if (r === null) {
        console.error(USAGE)
        process.exit(2)
      }
      for (const p of r.problems) console.error(`release-assets: ${p}`)
      if (r.problems.length > 0) process.exit(1)
      console.log(`release-assets: ${r.done}`)
    },
    (e) => {
      console.error(`release-assets: ${e.message}`)
      process.exit(1)
    }
  )
}
