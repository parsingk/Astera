// An Antigravity account of its own (agy accounts design, 2026-12-16): agy started on a folder of its own in place of
// ~/.gemini, with its sign-in kept in a file there instead of the one place the operating system keeps agy's. Both are
// needed (measured, agy 1.5.32): the folder alone still reads the PC's sign-in. A registration is an account, so sessions,
// chats, workers and reviews run on it with nothing more to say; the folder is in its ACP args and the file in its env,
// which a person's confirmation covers. Google documents neither. Node-free: the renderer reads it too.
import { MAX_REVIEWER_NAME, presetOf, type AgentEnvVar, type ExternalReviewer, type ReviewerSettings } from '../settings/externalReviewers'
import { DETECTED_NAME } from './detect'

const DIR_FLAG = '--gemini_dir='
const FILE_SIGN_IN: AgentEnvVar = { name: 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', secret: false, value: '1' }

/** Where the accounts' folders are, beside `.claude-accounts` and `.codex-accounts` in the home folder. */
export const AGY_ACCOUNTS_ROOT = '.antigravity-accounts'
/** Where in its folder agy keeps a sign-in it keeps in a file, and whether a file there is one. Google documents no name for
 *  it (`antigravity-oauth-token` as measured), so it is told by how it ends. */
export const AGY_SIGN_IN_DIR = 'antigravity-cli'
export const isAgySignInFile = (name: string): boolean => name.endsWith('-oauth-token')
/** The first agy with `login` and `logout`: an older one would take the word for a prompt. */
export const AGY_LOGIN_MIN_VERSION = '1.5.28'

/** What a registration of the account in `dir` starts agy with. */
export const agyAccountFields = (dir: string): Pick<ExternalReviewer, 'args' | 'env'> => ({ args: ['acp', agyDirFlag(dir)], env: [FILE_SIGN_IN] })

/** agy's flag for the folder, which goes before everything else on its command line. */
export const agyDirFlag = (dir: string): string => DIR_FLAG + dir

/** The folder a registration's agy runs on; null for one on the PC's own ~/.gemini. */
export function agyAccountDirOf(r: Pick<ExternalReviewer, 'args'>): string | null {
  return r.args.find((a) => a.startsWith(DIR_FLAG))?.slice(DIR_FLAG.length) || null
}

/** Whether a registration is the agy signed in on this PC, outside Astera too. */
export const isPcLogin = (r: Pick<ExternalReviewer, 'command' | 'args' | 'preset'>): boolean => presetOf(r) === 'antigravity' && agyAccountDirOf(r) === null

/** What a person does about a sign-in the agent `r` asks for, in English for a Task's record. An Antigravity account signs in
 *  from a session of its own: `agy` typed in any other terminal signs in the PC's. */
export const signInStep = (r: Pick<ExternalReviewer, 'command' | 'args' | 'preset'>): string =>
  presetOf(r) === 'antigravity' ? 'Open a terminal session with it in Astera and sign in there first.' : "Sign in with that agent's own CLI in a terminal first."

/** The email in what `agy login --status` prints ("Signed in as a@b.c (Google OAuth)."); null when it names none. */
export function agyEmailOf(out: string): string | null {
  return /Signed in as ([^\s()]+@[^\s()]+)/.exec(out)?.[1] ?? null
}

/** An email as an account's name: whole when the settings keep it, else what is before the @. */
export const agyNameOfEmail = (email: string): string => (email.length <= MAX_REVIEWER_NAME ? email : (email.split('@')[0] ?? email).slice(0, MAX_REVIEWER_NAME))

/** `s` with each PC login still named as the search once named it ("Antigravity") under its email, as a Claude account's
 *  placeholder is (registry.ts syncPlaceholderLabels). `s` itself when none is. */
export function namedByEmail(s: ReviewerSettings, emails: ReadonlyMap<string, string>): ReviewerSettings {
  let changed = false
  const reviewers = s.reviewers.map((r) => {
    const email = emails.get(r.id)
    if (email === undefined || r.name !== DETECTED_NAME.antigravity || !isPcLogin(r)) return r
    changed = true
    return { ...r, name: agyNameOfEmail(email) }
  })
  return changed ? { ...s, reviewers } : s
}
