// @ts-check
// Finding the person's Trivy and checking it (batch D design §10). Trivy is the person's own program: on PATH, or the
// absolute path in the plugin's setting. `trivy version --format json` says its version and the vulnerability database
// it holds. The release compromised on 2026-03-19 (GHSA-69fq-xp46-6x23, CVE-2026-33634) is refused by name, as is any
// version below the minimum and a version that cannot be read.
import path from 'node:path'

/** The Trivy release whose binaries were replaced with malicious ones on 2026-03-19 (GHSA-69fq-xp46-6x23). */
export const COMPROMISED = ['0.69.4']
/** The oldest Trivy this plugin runs: the version its real run used (batch D Task 15, 2026-12-07). */
export const TRIVY_MIN = '0.77.0'

/** The advisory a refusal of the compromised release names. */
export const ADVISORY = 'GHSA-69fq-xp46-6x23'

/** Where Trivy downloads its vulnerability database from by default, and where when that fails, as the panel says
 *  before an update: addresses only, the panel words the rest (the real run saw Trivy 0.77.0 reach mirror.gcr.io). */
export const DB_SOURCE = 'mirror.gcr.io/aquasec/trivy-db'
export const DB_FALLBACK = 'ghcr.io/aquasecurity/trivy-db'
/** What an update downloads and what the database takes once unpacked (the real run: 150,701,730 bytes down, a
 *  1,929,953,280 byte trivy.db). */
export const DB_SIZE_MB = 151
export const DB_DISK_GB = 2

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {Record<string, unknown>} o @param {string} k */
const text = (o, k) => (typeof o[k] === 'string' && o[k] !== '' ? /** @type {string} */ (o[k]) : undefined)

/**
 * Trivy's version and its vulnerability database, from `trivy version --format json`; null for what is not that answer.
 * @param {string} json
 * @returns {{ version: string, db: { version: number, updatedAt: string, nextUpdate?: string, downloadedAt?: string } | null } | null}
 */
export function parseVersion(json) {
  /** @type {unknown} */
  let v
  try {
    v = JSON.parse(json)
  } catch {
    return null
  }
  if (!isObject(v) || typeof v.Version !== 'string' || v.Version === '') return null
  const d = isObject(v.VulnerabilityDB) ? v.VulnerabilityDB : null
  const updatedAt = d ? text(d, 'UpdatedAt') : undefined
  if (!d || typeof d.Version !== 'number' || updatedAt === undefined) return { version: v.Version, db: null }
  const nextUpdate = text(d, 'NextUpdate')
  const downloadedAt = text(d, 'DownloadedAt')
  return { version: v.Version, db: { version: d.Version, updatedAt, ...(nextUpdate ? { nextUpdate } : {}), ...(downloadedAt ? { downloadedAt } : {}) } }
}

/** A version's three numbers, a leading `v` allowed and anything after them (`-dev`) ignored; null when it has none. @param {string} v */
function numbers(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/**
 * Why this Trivy is not run: the compromised release, a version below `min`, or one that cannot be read; null to run it.
 * @param {string | null} v
 * @param {string} min
 * @returns {'compromised' | 'tooOld' | 'unreadable' | null}
 */
export function versionProblem(v, min) {
  if (v === null) return 'unreadable'
  const n = numbers(v)
  if (n === null) return 'unreadable'
  if (COMPROMISED.includes(n.join('.'))) return 'compromised'
  const m = numbers(min)
  if (m === null) return 'unreadable'
  for (let i = 0; i < 3; i++) {
    if (n[i] < m[i]) return 'tooOld'
    if (n[i] > m[i]) return null
  }
  return null
}

/**
 * The trivy program to run: the setting when it is an absolute path to a program, else the first `trivy` (`trivy.exe`
 * on Windows) on PATH. A relative setting, or a set path that is not a program, finds nothing: the person picked that
 * Trivy, and another one is never run in its place.
 * @param {string | undefined} setting
 * @param {{ platform: NodeJS.Platform, env: Record<string, string | undefined>, isExecutable: (p: string) => boolean }} o
 * @returns {string | null}
 */
export function findTrivy(setting, o) {
  const p = o.platform === 'win32' ? path.win32 : path.posix
  const set = typeof setting === 'string' ? setting.trim() : ''
  if (set !== '') return p.isAbsolute(set) && o.isExecutable(set) ? set : null
  const key = Object.keys(o.env).find((k) => (o.platform === 'win32' ? k.toUpperCase() === 'PATH' : k === 'PATH'))
  const dirs = (key ? o.env[key] ?? '' : '').split(o.platform === 'win32' ? ';' : ':').filter((d) => d !== '')
  const name = o.platform === 'win32' ? 'trivy.exe' : 'trivy'
  for (const d of dirs) {
    const candidate = p.join(d, name)
    if (o.isExecutable(candidate)) return candidate
  }
  return null
}
