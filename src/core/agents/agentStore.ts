// The owner-only secret store of registered agents: the trust key and fingerprints (`trust-key`, `t.<id>`) and secret
// environment values (`e.<id>.<NAME>`). Values never leave the Host.
import { openSecretStore, type SecretStore } from '../secrets/secretStore'
import { profilePaths } from '../profile/paths'

const stores = new Map<string, SecretStore>()

/** One store per folder, so every caller in this process shares the same object. */
export function agentSecretStore(profileDir: string): SecretStore {
  const dir = profilePaths(profileDir).agentSecrets
  let store = stores.get(dir)
  if (!store) {
    store = openSecretStore({ dir, profileDir })
    stores.set(dir, store)
  }
  return store
}
