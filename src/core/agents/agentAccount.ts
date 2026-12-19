// An account of an agent that is no Claude or Codex: a registration whose agent runs on a folder of its own, or on the
// sign-in this PC has. What each agent's is made of is in agyAccount.ts and homeAgents.ts; OpenCode needs none.
// Node-free: the renderer reads it too.
import { MAX_REVIEWER_NAME, presetOf, REVIEWER_PRESETS, type ExternalReviewer, type ReviewerSettings } from '../settings/externalReviewers'
import { AGY_ACCOUNTS_ROOT, agyAccountDirOf, agyAccountFields } from './agyAccount'
import { DETECTED_NAME } from './detect'
import { HOME_AGENTS, HOME_PRESETS, homeDirOf, isHomePreset, type HomePreset } from './homeAgents'
import { declaredAgentOf } from './declared'
import { declaredAccountDirOf } from './declaredAccount'

export type AccountPreset = 'antigravity' | HomePreset
export const ACCOUNT_PRESETS: readonly AccountPreset[] = ['antigravity', ...HOME_PRESETS]
export const isAccountPreset = (preset: string | null | undefined): preset is AccountPreset => (ACCOUNT_PRESETS as readonly unknown[]).includes(preset)

/** Where each agent's account folders are, in the home folder. */
export const ACCOUNT_ROOT = Object.fromEntries(
  ACCOUNT_PRESETS.map((p) => [p, isHomePreset(p) ? HOME_AGENTS[p].root : AGY_ACCOUNTS_ROOT])
) as Record<AccountPreset, string>

type Registered = Pick<ExternalReviewer, 'command' | 'args' | 'preset' | 'env' | 'plugin'>

/** What a registration of the account in `dir` starts its agent with. */
export const accountFields = (preset: AccountPreset, dir: string): Pick<ExternalReviewer, 'args' | 'env'> =>
  isHomePreset(preset)
    ? { args: [...(REVIEWER_PRESETS.find((p) => p.key === preset)?.args ?? [])], env: [{ name: HOME_AGENTS[preset].env, secret: false, value: dir }] }
    : agyAccountFields(dir)

/** The folder a registration's agent runs on; null for one on the PC's own, and for an agent without accounts. */
export function accountDirOf(r: Registered): string | null {
  if (r.plugin !== undefined) return declaredAccountDirOf(r)
  const preset = presetOf(r)
  return preset === 'antigravity' ? agyAccountDirOf(r) : isHomePreset(preset) ? homeDirOf(preset, r) : null
}

/** Whether a registration is the sign-in its agent has on this PC, outside Astera too. */
export const isPcLogin = (r: Registered): boolean =>
  // A declared agent's, when its plugin declares accounts (provider plugin SDK D2); one that declares none has no PC login row
  r.plugin !== undefined ? declaredAgentOf(r.plugin)?.account !== undefined && accountDirOf(r) === null : isAccountPreset(presetOf(r)) && accountDirOf(r) === null

/** Whether an agent of that kind signs in from a sign-in tab of its own the app opens for an account
 *  (agentAccounts.signInTerminal): DeepSeek's `dsh web`, Hermes's `hermes model`, as Orca does. */
export const signsInByTerminal = (preset: string | null): preset is 'deepseek-harness' | 'hermes' => preset === 'deepseek-harness' || preset === 'hermes'

/** The same of a catalog id (a chat's agent, a refusal's `agentId`): the kind whose sign-in tab it is, else null. */
export const terminalSignInOf = (catalogId: unknown): 'deepseek-harness' | 'hermes' | null =>
  catalogId === 'deepseek-harness' ? 'deepseek-harness' : catalogId === 'hermes-agent' ? 'hermes' : null

/** The command line a declared agent's account signs in with in the tab the app opens for it, when its plugin declares a
 *  terminal sign-in (provider plugin SDK D2): the program as a person knows it, then the declared args. Null for any other
 *  catalog id (a declared agent's is its key, catalogIdOf). */
export const declaredSignInCommandOf = (catalogId: unknown): string | null => {
  const a = typeof catalogId === 'string' ? declaredAgentOf(catalogId) : undefined
  const signIn = a?.account?.signIn
  return a !== undefined && signIn?.in === 'terminal' ? [a.command ?? a.name, ...signIn.args].join(' ') : null
}

/** Whether the agent of a catalog id is one whose account signs in from a session of its own. */
export const signsInInSession = (catalogId: unknown): catalogId is string => (ACCOUNT_CATALOG_IDS as readonly unknown[]).includes(catalogId)
const ACCOUNT_CATALOG_IDS = ['google-antigravity', 'github-copilot-cli', 'grok-build', 'kimi-code', 'qwen-code', 'pi', 'deepseek-harness', 'hermes-agent']

/** What a person does about a sign-in the agent `r` asks for, in English for a Task's record. An account signs in from a
 *  session of its own: its CLI typed in any other terminal signs in the PC's. DeepSeek's with `dsh web`, in the sign-in tab
 *  the app opens for that account (agentAccounts.signInTerminal), as Orca does. */
export const signInStep = (r: Pick<ExternalReviewer, 'command' | 'args' | 'preset' | 'plugin'>): string => {
  // A declared agent signs in as its plugin declares (provider plugin SDK D2)
  const command = declaredSignInCommandOf(r.plugin)
  if (command !== null) return `Run \`${command}\` in a terminal with that account in Astera and sign in there first.`
  if (r.plugin !== undefined && declaredAgentOf(r.plugin)?.account?.signIn.in === 'session') return 'Open a terminal session with it in Astera and sign in there first.'
  if (r.plugin !== undefined) return "Sign in with that agent's own CLI in a terminal first."
  const preset = presetOf(r)
  if (preset === 'deepseek-harness') return 'Run `dsh web` in a terminal with that account in Astera and sign in there first.'
  if (preset === 'hermes') return 'Run `hermes model` in a terminal with that account in Astera and sign in there first.'
  return isAccountPreset(preset) ? 'Open a terminal session with it in Astera and sign in there first.' : "Sign in with that agent's own CLI in a terminal first."
}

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
