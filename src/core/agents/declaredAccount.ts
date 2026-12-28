// A declared agent's accounts (provider plugin SDK design §4, D2): what an account of it is made of. An account is a
// registration whose `env` sets the variable the plugin declares (`account.homeEnv`) to a folder of its own under
// DECLARED_ACCOUNTS_ROOT; a registration that sets none runs on the PC's own sign-in. Node-free: the renderer reads it too.
import type { ExternalReviewer } from '../settings/externalReviewers'
import { DECLARED_ACCOUNTS_ROOT, declaredAgentOf, type DeclaredAgent } from './declared'

/** Where the agent's accounts are, from the home folder (`/`-separated). */
export const declaredAccountRoot = (a: Pick<DeclaredAgent, 'id' | 'plugin'>): string => `${DECLARED_ACCOUNTS_ROOT}/${a.plugin.folder}+${a.id}`

/** What a registration of the account in `dir` starts the agent with. */
export const declaredAccountFields = (a: DeclaredAgent, dir: string): Pick<ExternalReviewer, 'args' | 'env'> => ({
  args: [],
  env: [{ name: (a.account as NonNullable<DeclaredAgent['account']>).homeEnv, secret: false, value: dir }]
})

/** The folder a declared registration's agent runs on: the value its env gives the declared variable. Null for the PC's own
 *  sign-in, for an agent without accounts, and for one the list does not hold. */
export function declaredAccountDirOf(r: Pick<ExternalReviewer, 'plugin' | 'env'>): string | null {
  const account = r.plugin === undefined ? undefined : declaredAgentOf(r.plugin)?.account
  if (account === undefined) return null
  const v = (r.env ?? []).find((e) => e.name === account.homeEnv)
  return v !== undefined && !v.secret && v.value !== '' ? v.value : null
}

/** Whether an account (or the PC's own folder) of `a` is signed in: a file it declares is there and not empty. `sizeOf`
 *  gives the size of a file named from the folder, null for none. Null when the plugin declares no such file. */
export function declaredSignedIn(a: DeclaredAgent, sizeOf: (file: string) => number | null): boolean | null {
  const files = a.account?.signedIn?.files
  if (files === undefined) return null
  return files.some((f) => (sizeOf(f) ?? 0) > 0)
}
