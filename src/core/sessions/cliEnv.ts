import type { Account } from '../types'
import { isAmbientDir, type ProviderDescriptor } from '../providers/descriptor'
import { MANAGED_ENV_KEYS, INHERITED_AGENT_ENV_KEYS } from './cliEnvKeys'

export { MANAGED_ENV_KEYS, INHERITED_AGENT_ENV_KEYS }

/** The environment a CLI child gets: a copy of `base` without the app-managed and inherited-agent keys,
 *  with the provider's config-dir variable set to the account's dir — or deleted when that dir is the
 *  ambient one (`isAmbientDir`). Exactly what SessionManager.spawn did inline. */
export function cliEnvFor(a: {
  base: NodeJS.ProcessEnv
  account: Account
  descriptor: ProviderDescriptor
  homeDir: string
}): Record<string, string | undefined> {
  // The default account (configDir is the home default dir) gets no isolation environment variable.
  // claude's main state (onboarding, oauthAccount, folder trust) lives in the home-root
  // ~/.claude.json and is only used when CLAUDE_CONFIG_DIR is unset, so forcing it on the default
  // account makes claude read a config with none of that and ask for onboarding, login and trust
  // all over again. codex applies the same rule to CODEX_HOME/~/.codex.
  const env: Record<string, string | undefined> = { ...a.base }
  if (isAmbientDir(a.descriptor, a.homeDir, a.account.configDir)) delete env[a.descriptor.configDirEnv]
  else env[a.descriptor.configDirEnv] = a.account.configDir
  // Every variable this app plants into a session is cleared before the branches below decide which
  // ones to plant. **Not setting one is not the same as clearing it**: this env starts as a copy of
  // the app process's, and launching Astera from the shell of an Astera session — which is what
  // `npm run dev` from a session terminal is — means the app itself inherits another instance's
  // ASTERA_*. Passed on, a session spawned with the orchestration, work-unit-tracking and
  // agent-browser toggles all off hands its agent a live CLI path and profile folder aimed at that
  // other instance, an inherited ASTERA_SESSION makes it report under another session's identity, and inherited
  // capture paths mix this session's statusLine and hook output into another instance's files.
  // Same rule as configDirEnv on the line above, and as runAccountLogout in main/core.ts.
  for (const k of MANAGED_ENV_KEYS) delete env[k]
  // ...and the same for the marks a Claude Code session leaves on its own environment, whose
  // consequence is a session that writes no transcript. See that list's own note.
  for (const k of INHERITED_AGENT_ENV_KEYS) delete env[k]
  return env
}
