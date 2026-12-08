// The Mermaid editor's build (PE-F design): Mermaid is a devDependency, and its prebuilt dist/mermaid.min.js is copied
// into the panel's ui/vendor/, the folder the package carries. Only the version package.json pins is copied, so the
// file a release ships is the one its lockfile names. The notices of every package that file carries go beside it:
// Mermaid's MIT license and the licenses of the code it bundles, which the minified file no longer states.
//
//   npm ci --ignore-scripts && npm run build
import { promises as fs, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const EXACT = /^\d+\.\d+\.\d+$/
const LICENSE_FILE = /^licen[cs]e(?:\..*)?$/i

const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'))
const exists = (file) => fs.stat(file).then(() => true, () => false)
const namesOf = (deps) => (deps !== null && typeof deps === 'object' ? Object.keys(deps) : [])
const licenseOf = (pkg) =>
  typeof pkg.license === 'string' ? pkg.license : typeof pkg.license?.type === 'string' ? pkg.license.type : 'not stated'

/** Where `dep` is for a package in `from`: its own node_modules first, then each one above it up to `nodeModules`, as
 *  Node finds it. Null when it is not installed (an optional dependency of another platform). */
async function resolve(from, dep, nodeModules) {
  const top = path.dirname(path.resolve(nodeModules))
  for (let at = path.resolve(from); ; at = path.dirname(at)) {
    const candidate = path.join(at, 'node_modules', ...dep.split('/'))
    if (await exists(path.join(candidate, 'package.json'))) return candidate
    if (at === top || path.dirname(at) === at) return null
  }
}

/** Of a dual license (`A OR B`), the one the package is used under: the most permissive. */
const PREFERRED = ['MIT', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'Unlicense', 'MPL-2.0', 'EPL-2.0', 'LGPL-3.0-or-later', 'GPL-3.0-or-later']
const rank = (id) => (PREFERRED.includes(id) ? PREFERRED.indexOf(id) : PREFERRED.length)
function usedUnder(license) {
  if (!/\sOR\s/.test(license)) return null
  return license
    .replace(/[()]/g, '')
    .split(/\s+OR\s+/)
    .map((s) => s.trim())
    .sort((a, b) => rank(a) - rank(b))[0]
}
/** A license that asks whoever passes the code on to say where its source is (EPL-2.0 §3.1, MPL-2.0 §3.2, the GPLs). */
const COPYLEFT = /^(?:EPL|MPL|LGPL|GPL|AGPL|CDDL)-/

/** Where the package's source is: its repository as a web address, else the package as npm published it. */
function sourceOf(pkg) {
  const r = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  if (typeof r === 'string' && r.trim() !== '') {
    const short = /^(?:github:)?([\w.-]+\/[\w.-]+)$/.exec(r.trim())
    if (short !== null) return `https://github.com/${short[1]}`
    return r
      .trim()
      .replace(/^git\+/, '')
      .replace(/^git:\/\//, 'https://')
      .replace(/^ssh:\/\/git@/, 'https://')
      .replace(/^git@([^:]+):/, 'https://$1/')
      .replace(/\.git$/, '')
  }
  return `https://registry.npmjs.org/${pkg.name}/-/${pkg.name.split('/').pop()}-${pkg.version}.tgz`
}

const NOTICE_FILE = /^notice(?:\..*)?$/i

/** One package's section: its name and version, its license (and the one of two it is used under), where its source
 *  is (said in a sentence for a copyleft license), its license file's text, and its NOTICE file's when it has one. */
async function section(dir, pkg) {
  const entries = (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isFile())
  const named = (pattern) =>
    entries
      .filter((e) => pattern.test(e.name))
      .map((e) => e.name)
      .sort()
  const licenses = named(LICENSE_FILE)
  const text = licenses.length > 0 ? (await fs.readFile(path.join(dir, licenses[0]), 'utf8')).trim() : 'The package has no license file.'
  const license = licenseOf(pkg)
  const used = usedUnder(license)
  const source = sourceOf(pkg)
  const effective = used ?? license
  const lines = [`${pkg.name} ${pkg.version}`, `License: ${license}`]
  if (used !== null) lines.push(`Used under: ${used}`)
  lines.push(`Source: ${source}`)
  if (COPYLEFT.test(effective)) lines.push(`The source code of ${pkg.name} ${pkg.version} is available under ${effective} at ${source}.`)
  const notices = named(NOTICE_FILE)
  const notice = notices.length > 0 ? `\n\nNOTICE:\n${(await fs.readFile(path.join(dir, notices[0]), 'utf8')).trim()}` : ''
  return `${lines.join('\n')}\n\n${text}${notice}\n`
}

/** The notices of `root` and its production dependencies (not @types/*, which carry no code), each name and version
 *  once: `packages` names them, `root` first and then by name, and `text` holds their sections in that order. */
export async function noticesOf(nodeModules, root) {
  const found = new Map()
  const queue = [path.join(nodeModules, ...root.split('/'))]
  const visited = new Set()
  while (queue.length > 0) {
    const dir = queue.shift()
    if (visited.has(dir)) continue
    visited.add(dir)
    const pkg = await readJson(path.join(dir, 'package.json'))
    const id = `${pkg.name} ${pkg.version}`
    if (!found.has(id)) found.set(id, { name: pkg.name, root: found.size === 0, text: await section(dir, pkg) })
    for (const dep of [...namesOf(pkg.dependencies), ...namesOf(pkg.optionalDependencies)]) {
      if (dep.startsWith('@types/')) continue
      const at = await resolve(dir, dep, nodeModules)
      if (at !== null) queue.push(at)
    }
  }
  const ids = [...found.keys()].sort((a, b) => {
    const x = found.get(a)
    const y = found.get(b)
    if (x.root !== y.root) return x.root ? -1 : 1
    return x.name === y.name ? a.localeCompare(b) : x.name < y.name ? -1 : 1
  })
  const head =
    `Mermaid's prebuilt file (dist/mermaid.min.js) carries code from the packages below. The versions are the ones npm\n` +
    `installed for this build from the ranges Mermaid declares; the licenses are each package's own.\n`
  const rule = `\n${'='.repeat(78)}\n\n`
  return { text: head + rule + ids.map((id) => found.get(id).text).join(rule), packages: ids }
}

/** Copies the pinned Mermaid's prebuilt file and writes the notices into `pluginDir`/ui/vendor. Refuses, writing
 *  nothing, when package.json does not pin an exact version or node_modules holds another one. */
export async function build(pluginDir) {
  const pkg = await readJson(path.join(pluginDir, 'package.json'))
  const pin = pkg.devDependencies?.mermaid
  if (typeof pin !== 'string') throw new Error('package.json names no Mermaid in devDependencies')
  if (!EXACT.test(pin)) throw new Error(`package.json pins Mermaid as a range (${pin}): pin the exact version`)
  const nodeModules = path.join(pluginDir, 'node_modules')
  const installed = await readJson(path.join(nodeModules, 'mermaid', 'package.json')).catch(() => null)
  if (installed === null) throw new Error('node_modules/mermaid is not installed: run npm ci')
  if (installed.version !== pin) throw new Error(`node_modules/mermaid is ${installed.version}, package.json pins ${pin}: run npm ci`)
  const notices = await noticesOf(nodeModules, 'mermaid')
  // What an older build left goes first, so the folder holds this build's files only
  const vendor = path.join(pluginDir, 'ui', 'vendor')
  await fs.rm(vendor, { recursive: true, force: true })
  await fs.mkdir(vendor, { recursive: true })
  await fs.copyFile(path.join(nodeModules, 'mermaid', 'dist', 'mermaid.min.js'), path.join(vendor, 'mermaid.min.js'))
  await fs.writeFile(path.join(vendor, 'THIRD_PARTY_NOTICES.txt'), notices.text)
  return { mermaid: pin, packages: notices.packages }
}

/** Whether the script Node was started with is this module. Both sides are resolved through links: started through a
 *  junction or a symlink, a plain comparison said no, and the build copied nothing and exited 0 (as the app's
 *  scripts/build-packages.mjs once did), which would pack the plugin without Mermaid. */
export function isMain(argv1, metaUrl) {
  if (!argv1) return false
  const real = (p) => {
    try {
      return realpathSync(p)
    } catch {
      return path.resolve(p)
    }
  }
  return real(argv1) === real(fileURLToPath(metaUrl))
}

if (isMain(process.argv[1], import.meta.url)) {
  const pluginDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
  build(pluginDir).then(
    (r) => console.log(`ui/vendor: Mermaid ${r.mermaid}, notices of ${r.packages.length} packages`),
    (e) => {
      console.error(e instanceof Error ? e.message : String(e))
      process.exit(1)
    }
  )
}
