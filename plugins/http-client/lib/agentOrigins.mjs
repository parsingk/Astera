// @ts-check
// The origins agents may reach (HTTP Client agent tools design §3), kept in the plugin's storage for the whole plugin, as
// grants and secrets are the plugin's, not a project's. An allowance keeps the grant it was given under (its `private`
// and when it was granted): a grant removed and given again, or one that now reaches this computer or the local network
// when it did not, switches it off, as Docker Explorer drops a context's allowance when its endpoint changes. Send access
// added later leaves it on: a send still waits for the person's card.

/** @typedef {import('@astera-app/plugin-sdk').PluginNetOrigin} Held */
/** @typedef {{ origin: string, private: boolean, grantedAt: number }} Allowed */
/** @typedef {{ get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void> }} Storage */

export const AGENTS_KEY = 'agents:origins'

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)

/** The allowances kept, well-formed ones only. @param {Storage} storage @returns {Promise<Allowed[]>} */
export async function readAllowed(storage) {
  const v = await storage.get(AGENTS_KEY)
  if (!Array.isArray(v)) return []
  /** @type {Allowed[]} */
  const out = []
  for (const x of v)
    if (isObject(x) && typeof x.origin === 'string' && typeof x.private === 'boolean' && typeof x.grantedAt === 'number')
      out.push({ origin: x.origin, private: x.private, grantedAt: x.grantedAt })
  return out
}

/** Whether an allowance still holds under the grant now held (none: the grant is gone). @param {Allowed} e @param {Held | undefined} g */
const holds = (e, g) => g !== undefined && g.grantedAt === e.grantedAt && !(g.private && !e.private)

/** The origins agents may reach now. @param {Allowed[]} entries @param {Held[]} grants @returns {string[]} */
export function allowedNow(entries, grants) {
  return entries.filter((e) => holds(e, grants.find((g) => g.origin === e.origin))).map((e) => e.origin)
}

/**
 * Every origin the plugin holds, as the panel lists it: allowed, and `dropped` when an allowance was kept for it that its
 * grant no longer matches.
 * @param {Allowed[]} entries @param {Held[]} grants
 */
export function originRows(entries, grants) {
  return grants.map((g) => {
    const e = entries.find((x) => x.origin === g.origin)
    const allowed = e !== undefined && holds(e, g)
    return { origin: g.origin, access: g.access, local: g.private, allowed, dropped: e !== undefined && !allowed }
  })
}

/**
 * Turns an origin's allowance on (under the grant it is held by now) or off. An origin the plugin does not hold cannot be
 * turned on: `Error('not-held')`.
 * @param {Storage} storage @param {Held[]} grants @param {string} origin @param {boolean} on
 */
export async function setAllowed(storage, grants, origin, on) {
  const entries = (await readAllowed(storage)).filter((e) => e.origin !== origin)
  if (on) {
    const g = grants.find((x) => x.origin === origin)
    if (g === undefined) throw new Error('not-held')
    entries.push({ origin, private: g.private, grantedAt: g.grantedAt })
  }
  await storage.set(AGENTS_KEY, entries)
}
