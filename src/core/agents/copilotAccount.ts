// A Copilot account of its own (Copilot design, 2026-12-16): Copilot started on a folder of its own in place of ~/.copilot.
// The folder keeps who is signed in, its settings and its conversations; the token itself is in the operating system's
// store, under that user, where every folder shares it (measured, Copilot CLI 1.0.128). Node-free: the renderer reads it too.
import type { ExternalReviewer } from '../settings/externalReviewers'

export const COPILOT_HOME_ENV = 'COPILOT_HOME'
/** Where the accounts' folders are, beside `.claude-accounts` in the home folder. */
export const COPILOT_ACCOUNTS_ROOT = '.copilot-accounts'
/** The PC's own. */
export const COPILOT_PC_DIR = '.copilot'
/** Who is signed in; where the operating system has no store, their token too. */
export const COPILOT_SIGN_IN_FILE = 'config.json'

/** Variables that have Copilot approve by itself: whether a session asks is Astera's to say (and its `--acp` does not start
 *  at all with the second one set; measured, 1.0.128). */
export const COPILOT_APPROVES = ['COPILOT_ALLOW_ALL', 'COPILOT_ASSISTED_APPROVAL']
/** What Copilot takes a GitHub user from before the sign-in its folder keeps. */
export const COPILOT_TOKENS = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']

/** What a registration of the account in `dir` starts Copilot with. */
export const copilotAccountFields = (dir: string): Pick<ExternalReviewer, 'args' | 'env'> => ({
  args: ['--acp'],
  env: [{ name: COPILOT_HOME_ENV, secret: false, value: dir }]
})

/** The folder a registration's Copilot runs on; null for one on the PC's own. Windows takes the name in any case. */
export function copilotAccountDirOf(r: Pick<ExternalReviewer, 'env'>): string | null {
  const v = r.env?.find((x) => x.name.toUpperCase() === COPILOT_HOME_ENV)
  return v !== undefined && !v.secret && v.value !== '' ? v.value : null
}
