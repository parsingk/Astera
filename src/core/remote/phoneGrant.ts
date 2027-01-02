// What one phone was allowed (Mobile M1 design §8): the actions switched on for it, the projects it may see, and whether it
// is given names and states only. Seeing is always on, so it is no action here. Nothing of Node is imported: the phone app
// reads its own grant with the same words.

export const PHONE_ACTIONS = ['reply', 'approve', 'control', 'start'] as const
export type PhoneAction = (typeof PHONE_ACTIONS)[number]

export interface PhoneGrant {
  actions: PhoneAction[]
  /** Project ids, at least one: a phone that may see nothing is not paired at all. */
  projects: string[]
  namesOnly: boolean
}

const isAction = (v: unknown): v is PhoneAction => (PHONE_ACTIONS as readonly unknown[]).includes(v)

/** A grant as a person's own app or shell sent it. */
export function grantOf(v: unknown): PhoneGrant | { error: string } {
  const g = (typeof v === 'object' && v !== null ? v : {}) as { actions?: unknown; projects?: unknown; namesOnly?: unknown }
  const actions = g.actions ?? []
  if (!Array.isArray(actions) || !actions.every(isAction)) return { error: `the actions of a phone are any of ${PHONE_ACTIONS.join(', ')}` }
  if (!Array.isArray(g.projects) || g.projects.length === 0 || !g.projects.every((p) => typeof p === 'string' && p !== '')) return { error: 'a phone needs at least one project it may see' }
  if (g.namesOnly !== undefined && typeof g.namesOnly !== 'boolean') return { error: 'namesOnly is true or false' }
  return { actions: [...new Set(actions)], projects: [...new Set(g.projects as string[])], namesOnly: g.namesOnly === true }
}

/** A grant read back from the file, or null when it is none. An action a newer version wrote is left out, not guessed at. */
export function savedGrant(v: unknown): PhoneGrant | null {
  const actions = (v as { actions?: unknown } | null)?.actions
  const g = grantOf(typeof v === 'object' && v !== null && Array.isArray(actions) ? { ...v, actions: actions.filter(isAction) } : v)
  return 'error' in g ? null : g
}
