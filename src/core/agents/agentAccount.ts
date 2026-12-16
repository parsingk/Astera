// An account of an agent that is no Claude or Codex: a registration whose agent runs on a folder of its own, or on the
// sign-in this PC has. What each agent's is made of is in agyAccount.ts and copilotAccount.ts; OpenCode needs none.
// Node-free: the renderer reads it too.
import { MAX_REVIEWER_NAME, presetOf, type ExternalReviewer, type ReviewerSettings } from '../settings/externalReviewers'
import { AGY_ACCOUNTS_ROOT, agyAccountDirOf, agyAccountFields } from './agyAccount'
import { COPILOT_ACCOUNTS_ROOT, copilotAccountDirOf, copilotAccountFields } from './copilotAccount'
import { DETECTED_NAME } from './detect'

export type AccountPreset = 'antigravity' | 'copilot'
export const ACCOUNT_PRESETS: readonly AccountPreset[] = ['antigravity', 'copilot']
export const isAccountPreset = (preset: string | null | undefined): preset is AccountPreset => (ACCOUNT_PRESETS as readonly unknown[]).includes(preset)

/** Where each agent's account folders are, in the home folder. */
export const ACCOUNT_ROOT: Record<AccountPreset, string> = { antigravity: AGY_ACCOUNTS_ROOT, copilot: COPILOT_ACCOUNTS_ROOT }

type Registered = Pick<ExternalReviewer, 'command' | 'args' | 'preset' | 'env'>

/** What a registration of the account in `dir` starts its agent with. */
export const accountFields = (preset: AccountPreset, dir: string): Pick<ExternalReviewer, 'args' | 'env'> =>
  preset === 'antigravity' ? agyAccountFields(dir) : copilotAccountFields(dir)

/** The folder a registration's agent runs on; null for one on the PC's own, and for an agent without accounts. */
export function accountDirOf(r: Registered): string | null {
  const preset = presetOf(r)
  return preset === 'antigravity' ? agyAccountDirOf(r) : preset === 'copilot' ? copilotAccountDirOf(r) : null
}

/** Whether a registration is the sign-in its agent has on this PC, outside Astera too. */
export const isPcLogin = (r: Registered): boolean => isAccountPreset(presetOf(r)) && accountDirOf(r) === null

/** Whether the agent of a catalog id is one whose account signs in from a session of its own. */
export const signsInInSession = (catalogId: unknown): catalogId is string => catalogId === 'google-antigravity' || catalogId === 'github-copilot-cli'

/** What a person does about a sign-in the agent `r` asks for, in English for a Task's record. An account signs in from a
 *  session of its own: its CLI typed in any other terminal signs in the PC's. */
export const signInStep = (r: Pick<ExternalReviewer, 'command' | 'args' | 'preset'>): string =>
  isAccountPreset(presetOf(r)) ? 'Open a terminal session with it in Astera and sign in there first.' : "Sign in with that agent's own CLI in a terminal first."

/** Who is signed in as an account's name: whole when the settings keep it, else what is before an email's @. */
export const nameOfSignIn = (who: string): string => (who.length <= MAX_REVIEWER_NAME ? who : (who.split('@')[0] ?? who).slice(0, MAX_REVIEWER_NAME))

/** `s` with each PC login still under its agent's own name ("Antigravity") named by who is signed in, as a Claude
 *  account's placeholder is (registry.ts syncPlaceholderLabels). `s` itself when none is. */
export function namedBySignIn(s: ReviewerSettings, who: ReadonlyMap<string, string>): ReviewerSettings {
  let changed = false
  const reviewers = s.reviewers.map((r) => {
    const name = who.get(r.id)
    const preset = presetOf(r)
    if (name === undefined || !isAccountPreset(preset) || r.name !== DETECTED_NAME[preset] || !isPcLogin(r)) return r
    changed = true
    return { ...r, name: nameOfSignIn(name) }
  })
  return changed ? { ...s, reviewers } : s
}
