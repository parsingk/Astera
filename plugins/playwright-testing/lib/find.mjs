// @ts-check
// Finding a project's Playwright (PE-06). Everything the panel names, a folder or a test, is checked here before it
// reaches a command line: a folder is resolved through links and kept inside the open project; a test becomes the
// absolute path of its file, kept inside the config's folder and regex-escaped, with an integer line.
import { isIP } from 'node:net'
import path from 'node:path'

export const CONFIG_NAMES = ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cjs', 'playwright.config.mts', 'playwright.config.cts']
/** The first Playwright with `--last-failed`, which Run failed needs. */
export const MIN_VERSION = '1.44.0'
const LINE_MAX = 1_000_000

/**
 * @typedef {{ realpath(p: string): Promise<string>, stat(p: string): Promise<{ isFile(): boolean, isDirectory(): boolean }>, readFile(p: string, enc: 'utf8'): Promise<string> }} FindFs
 */

/**
 * The path functions for a path of this computer: Windows paths start with a drive or are UNC paths.
 * @param {string} p
 */
const flavour = (p) => (/^[A-Za-z]:[\\/]|^\\\\/.test(p) ? path.win32 : path.posix)

/**
 * Whether `child` is `parent` or inside it, after both are absolute and normal.
 * @param {typeof path.win32} p
 * @param {string} parent
 * @param {string} child
 */
const within = (p, parent, child) => {
  const rel = p.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel))
}

/**
 * The folder a config is in: `dir` relative to the open project's root, with either slash (`''` is the root), resolved
 * through links and checked inside the root's real path (case-insensitively on Windows).
 * @param {string} root
 * @param {string} dir
 * @param {FindFs} fs
 * @param {string} platform
 * @returns {Promise<{ ok: true, folder: string, dir: string, realRoot: string } | { ok: false, problem: 'outside' | 'not-found' }>}
 */
export async function resolveFolder(root, dir, fs, platform) {
  if (typeof dir !== 'string' || typeof root !== 'string' || root === '') return { ok: false, problem: 'outside' }
  const slashed = dir.replaceAll('\\', '/')
  if (path.win32.isAbsolute(dir) || path.posix.isAbsolute(slashed) || /^[A-Za-z]:/.test(dir)) return { ok: false, problem: 'outside' }
  const parts = slashed.split('/').filter((s) => s !== '' && s !== '.')
  if (parts.includes('..')) return { ok: false, problem: 'outside' }
  const p = platform === 'win32' ? path.win32 : path.posix
  let realRoot
  let real
  try {
    realRoot = await fs.realpath(root)
    real = await fs.realpath(p.join(realRoot, ...parts))
    if (!(await fs.stat(real)).isDirectory()) return { ok: false, problem: 'not-found' }
  } catch {
    return { ok: false, problem: 'not-found' }
  }
  const fold = (/** @type {string} */ s) => (platform === 'win32' ? s.toLowerCase() : s)
  if (!within(p, fold(realRoot), fold(real))) return { ok: false, problem: 'outside' }
  return { ok: true, folder: real, dir: p.relative(realRoot, real).split(p.sep).join('/'), realRoot }
}

/**
 * The first of CONFIG_NAMES that is a file in `folder`, as a full path.
 * @param {string} folder
 * @param {FindFs} fs
 * @returns {Promise<string | null>}
 */
export async function findConfig(folder, fs) {
  for (const name of CONFIG_NAMES) {
    const file = path.join(folder, name)
    try {
      if ((await fs.stat(file)).isFile()) return file
    } catch {
      // not this one
    }
  }
  return null
}

/**
 * A version's numbers, a prerelease counting as its release.
 * @param {string} v
 */
const numbers = (v) => v.split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0)

/**
 * @param {string} a
 * @param {string} b
 * @returns {number} negative when a is older
 */
function compare(a, b) {
  const x = numbers(a)
  const y = numbers(b)
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

/**
 * The project's own @playwright/test: from `folder` up to the file system's root, the first whose package.json names a
 * version and whose cli.js is a file.
 * @param {string} folder
 * @param {FindFs} fs
 * @returns {Promise<{ version: string, cli: string, packageDir: string, supported: boolean } | null>}
 */
export async function findPlaywright(folder, fs) {
  let dir = folder
  for (;;) {
    const packageDir = path.join(dir, 'node_modules', '@playwright', 'test')
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(packageDir, 'package.json'), 'utf8'))
      const cli = path.join(packageDir, 'cli.js')
      if (typeof pkg?.version === 'string' && (await fs.stat(cli)).isFile())
        return { version: pkg.version, cli, packageDir, supported: compare(pkg.version, MIN_VERSION) >= 0 }
    } catch {
      // none here
    }
    const up = path.dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

/** @param {string} s */
export const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * A test, a group or a file as Playwright's command line filter: `file` (relative to the config's `rootDir`, as the
 * list gives it) joined to it, with `/`, regex-escaped and ended with `$` (an unended `a\.spec\.ts` also matches
 * `a.spec.tsx`), then `:<line>` for a test or a group. Which files and lines may be targets is the server's check: only
 * those its list of the folder gave (a project's testDir can lie outside the config's rootDir, so `../` is allowed
 * here). An absolute file, in either system's form whatever the rootDir's, is refused.
 * @param {string} rootDir
 * @param {string} file
 * @param {number} [line]
 * @returns {string | null}
 */
export function targetFilter(rootDir, file, line) {
  if (typeof file !== 'string' || file === '' || typeof rootDir !== 'string' || rootDir === '') return null
  if (line !== undefined && !(typeof line === 'number' && Number.isInteger(line) && line >= 1 && line <= LINE_MAX)) return null
  if (path.win32.isAbsolute(file) || /^[A-Za-z]:/.test(file) || path.posix.isAbsolute(file.replaceAll('\\', '/'))) return null
  const p = flavour(rootDir)
  const full = p.resolve(rootDir, file)
  const filter = `${escapeRegex(full.replaceAll('\\', '/'))}$`
  return line === undefined ? filter : `${filter}:${line}`
}

/**
 * @param {string} v4
 * @returns {boolean}
 */
function localV4(v4) {
  const [a, b] = v4.split('.').map(Number)
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
}

/**
 * Whether an address's host is this computer or its local network: localhost and `.localhost` or `.local` names,
 * 127/8, ::1, 10/8, 172.16/12, 192.168/16, 169.254/16, fc00::/7 and fe80::/10, an IPv4-mapped IPv6 read as IPv4.
 * @param {string} host
 */
export function isLocalHost(host) {
  if (typeof host !== 'string') return false
  const h = host.toLowerCase().replace(/^\[(.*)\]$/, '$1')
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true
  const kind = isIP(h)
  if (kind === 4) return localV4(h)
  if (kind !== 6) return false
  const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(h)
  if (mapped) {
    if (mapped[1] !== undefined) return localV4(mapped[1])
    const hi = Number.parseInt(mapped[2], 16)
    const lo = Number.parseInt(mapped[3], 16)
    return localV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
  }
  if (h === '::1') return true
  const first = h.startsWith('::') ? 0 : Number.parseInt(h.split(':')[0], 16)
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80
}
