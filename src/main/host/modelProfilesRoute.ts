// Settings' way to the Host for model profiles: the Host's own `model-profiles-*` commands, sent over the app's
// `orch-call` as the app, one method a command the screens use. The Host owns the store and checks everything; this only
// says what it answered.
import type { ModelProfilesApi } from '../../core/types'
import { hostSender } from './pluginsRoute'

type Call = Parameters<typeof hostSender>[0]['call']

export function createModelProfilesRoute(d: { call: Call }): ModelProfilesApi {
  const send = hostSender(d)
  return {
    list: () => send('model-profiles-list', {}),
    create: (fields) => send('model-profiles-create', { ...fields }),
    update: (id, changes) => send('model-profiles-update', { id, ...changes }),
    archive: (id) => send('model-profiles-archive', { id }),
    restore: (id) => send('model-profiles-restore', { id }),
    models: (baseUrl) => send('model-profiles-models', { baseUrl }),
    check: (args) => send('model-profiles-check', { ...args }),
    setEndpoints: (endpoints) => send('model-profiles-endpoints-set', { endpoints })
  }
}
