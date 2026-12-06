// @ts-check
// The connections an agent may use (plugin agent tools design §4, §6): the project's profiles, kept by the panel under
// `p:<projectKey>` (ui/lib/profiles.js), whose "Allow AI agents" switch is on and that are not production. A profile
// switched to production after it was allowed is no longer one (Review Focus 5). The panel's switch is the only way on.
import { checkProfile } from './profile.mjs'

/** @typedef {import('./profile.mjs').Profile} Profile */

/** @param {string} text */
function fnv1a32(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * The project a panel's storage is kept under, as ui/lib/profiles.js keys it: 'none' with no project; a Windows path
 * read in any case.
 * @param {string | null} root
 */
export function projectKey(root) {
  if (typeof root !== 'string' || root === '') return 'none'
  return `p${fnv1a32(/^[A-Za-z]:\\/.test(root) ? root.toLowerCase() : root)}`
}

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)

/**
 * The project's profiles agents may use: allowed and not production, each with only the fields a profile holds.
 * @param {{ get(key: string): Promise<unknown> }} storage the plugin's store (ctx.storage), the panel's own
 * @param {string | null} root the calling session's project, or the one the person's own terminal named
 * @returns {Promise<Profile[]>}
 */
export async function allowedProfiles(storage, root) {
  const kept = await storage.get(`p:${projectKey(root)}`)
  if (!Array.isArray(kept)) return []
  /** @type {Profile[]} */
  const out = []
  for (const p of kept) {
    if (!isObject(p) || p.agents !== true) continue
    const checked = checkProfile(p)
    if (checked.ok && !checked.profile.production) out.push(checked.profile)
  }
  return out
}
