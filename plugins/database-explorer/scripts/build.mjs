// @ts-check
// Database Explorer's build (PE-G design: the drivers ship inside the package, bundleDependencies). It checks that
// every dependency is installed at the exact version package.json pins, refuses a package in their tree whose license
// is not one it allows, and writes THIRD_PARTY_NOTICES.txt beside package.json: each package's name, version, license,
// where its source is, its license file's text and its NOTICE file's. The package carries that file (`files`).
//
//   npm ci --ignore-scripts && npm run build
//
// The notices code is the Mermaid editor's (plugins/mermaid-editor/scripts/build.mjs), for several roots.
import { promises as fs, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The licenses a package in the bundled tree may have (or be used under, for `A OR B`). */
export const ALLOWED_LICENSES = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD'])

const EXACT = /^\d+\.\d+\.\d+$/
const LICENSE_FILE = /^licen[cs]e(?:\..*)?$/i
const NOTICE_FILE = /^notice(?:\..*)?$/i

/** @param {string} file */
const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'))
/** @param {string} file */
const exists = (file) => fs.stat(file).then(() => true, () => false)
/** @param {unknown} deps */
const namesOf = (deps) => (deps !== null && typeof deps === 'object' ? Object.keys(deps) : [])
/** @param {any} pkg */
const licenseOf = (pkg) =>
  typeof pkg.license === 'string' && pkg.license.trim() !== '' ? pkg.license : typeof pkg.license?.type === 'string' ? pkg.license.type : 'not stated'

/**
 * Where `dep` is for a package in `from`: its own node_modules first, then each one above it up to `nodeModules`, as
 * Node finds it. Null when it is not installed (an optional dependency of another platform).
 * @param {string} from
 * @param {string} dep
 * @param {string} nodeModules
 */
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
/** @param {string} id */
const rank = (id) => (PREFERRED.includes(id) ? PREFERRED.indexOf(id) : PREFERRED.length)
/** @param {string} license */
function usedUnder(license) {
  if (!/\sOR\s/.test(license)) return null
  return license
    .replace(/[()]/g, '')
    .split(/\s+OR\s+/)
    .map((s) => s.trim())
    .sort((a, b) => rank(a) - rank(b))[0]
}

/**
 * Where the package's source is: its repository as a web address, else the package as npm published it.
 * @param {any} pkg
 */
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
  return `https://registry.npmjs.org/${pkg.name}/-/${String(pkg.name).split('/').pop()}-${pkg.version}.tgz`
}

/**
 * One package's section: its name and version, its license (and the one of two it is used under), where its source is,
 * its license file's text, and its NOTICE file's when it has one.
 * @param {string} dir
 * @param {any} pkg
 */
async function section(dir, pkg) {
  const entries = (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isFile())
  /** @param {RegExp} pattern */
  const named = (pattern) =>
    entries
      .filter((e) => pattern.test(e.name))
      .map((e) => e.name)
      .sort()
  const licenses = named(LICENSE_FILE)
  const text = licenses.length > 0 ? (await fs.readFile(path.join(dir, licenses[0]), 'utf8')).trim() : 'The package has no license file.'
  const license = licenseOf(pkg)
  const used = usedUnder(license)
  const lines = [`${pkg.name} ${pkg.version}`, `License: ${license}`]
  if (used !== null) lines.push(`Used under: ${used}`)
  lines.push(`Source: ${sourceOf(pkg)}`)
  const notices = named(NOTICE_FILE)
  const notice = notices.length > 0 ? `\n\nNOTICE:\n${(await fs.readFile(path.join(dir, notices[0]), 'utf8')).trim()}` : ''
  return `${lines.join('\n')}\n\n${text}${notice}\n`
}

/**
 * The notices of `roots` and their production dependencies (not @types/*, which carry no code), each name and version
 * once: `packages` names them, roots first (in their order) and then by name; `refused` names each package, with its
 * license, whose license (or the one it is used under) is not allowed.
 * @param {string} nodeModules
 * @param {string[]} roots
 * @returns {Promise<{ text: string, packages: string[], refused: string[] }>}
 */
export async function noticesOf(nodeModules, roots) {
  /** @type {Map<string, { name: string, root: number, text: string, license: string }>} */
  const found = new Map()
  const queue = roots.map((r, i) => ({ dir: path.join(nodeModules, ...r.split('/')), root: i }))
  const visited = new Set()
  while (queue.length > 0) {
    const { dir, root } = /** @type {{ dir: string, root: number }} */ (queue.shift())
    if (visited.has(dir)) continue
    visited.add(dir)
    const pkg = await readJson(path.join(dir, 'package.json'))
    const id = `${pkg.name} ${pkg.version}`
    if (!found.has(id)) found.set(id, { name: pkg.name, root, text: await section(dir, pkg), license: licenseOf(pkg) })
    for (const dep of [...namesOf(pkg.dependencies), ...namesOf(pkg.optionalDependencies)]) {
      if (dep.startsWith('@types/')) continue
      const at = await resolve(dir, dep, nodeModules)
      if (at !== null) queue.push({ dir: at, root: roots.length })
    }
  }
  const ids = [...found.keys()].sort((a, b) => {
    const x = /** @type {{ name: string, root: number }} */ (found.get(a))
    const y = /** @type {{ name: string, root: number }} */ (found.get(b))
    if (x.root !== y.root) return x.root - y.root
    return x.name === y.name ? a.localeCompare(b) : x.name < y.name ? -1 : 1
  })
  const refused = ids.filter((id) => {
    const license = /** @type {{ license: string }} */ (found.get(id)).license
    return !ALLOWED_LICENSES.has(usedUnder(license) ?? license)
  })
  const head =
    `Database Explorer carries the packages below in its own node_modules: its database drivers and what they need.\n` +
    `The versions are the ones its package-lock.json pins; the licenses are each package's own.\n`
  const rule = `\n${'='.repeat(78)}\n\n`
  return {
    text: head + rule + ids.map((id) => /** @type {{ text: string }} */ (found.get(id)).text).join(rule),
    packages: ids,
    refused: refused.map((id) => `${id} (${/** @type {{ license: string }} */ (found.get(id)).license})`)
  }
}

/**
 * Checks the installed dependencies against package.json's exact pins and their licenses, then writes the notices into
 * `pluginDir`/THIRD_PARTY_NOTICES.txt. Refuses, writing nothing, on a range, a missing or other version, or a license
 * it does not allow.
 * @param {string} pluginDir
 * @returns {Promise<{ packages: string[] }>}
 */
export async function build(pluginDir) {
  const pkg = await readJson(path.join(pluginDir, 'package.json'))
  const nodeModules = path.join(pluginDir, 'node_modules')
  const roots = namesOf(pkg.dependencies)
  for (const name of roots) {
    const pin = pkg.dependencies[name]
    if (!EXACT.test(pin)) throw new Error(`package.json pins ${name} as a range (${pin}): pin the exact version`)
    const installed = await readJson(path.join(nodeModules, ...name.split('/'), 'package.json')).catch(() => null)
    if (installed === null) throw new Error(`node_modules/${name} is not installed: run npm ci`)
    if (installed.version !== pin) throw new Error(`node_modules/${name} is ${installed.version}, package.json pins ${pin}: run npm ci`)
  }
  const notices = await noticesOf(nodeModules, roots)
  if (notices.refused.length > 0) throw new Error(`licenses Database Explorer does not ship: ${notices.refused.join(', ')}`)
  await fs.writeFile(path.join(pluginDir, 'THIRD_PARTY_NOTICES.txt'), notices.text)
  return { packages: notices.packages }
}

/**
 * Whether the script Node was started with is this module, both sides resolved through links (the Mermaid editor's
 * final review: through a junction a plain comparison said no, and the build did nothing and exited 0).
 * @param {string | undefined} argv1
 * @param {string} metaUrl
 */
export function isMain(argv1, metaUrl) {
  if (!argv1) return false
  /** @param {string} p */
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
    (r) => console.log(`THIRD_PARTY_NOTICES.txt: ${r.packages.length} packages`),
    (e) => {
      console.error(e instanceof Error ? e.message : String(e))
      process.exit(1)
    }
  )
}
