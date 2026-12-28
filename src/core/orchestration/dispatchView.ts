// A Dispatch as a person or an agent reads it (`dispatch-show`, `worker-show`). An external agent's attempt is stored with
// a placeholder provider `claude` and an empty account (command.ts `external-work-start`), which the types need and
// nothing real stands behind: shown as it is, the record reads as a Claude account's work. An external reviewer's review
// attempt stores the implementer's provider and no account, which reads as that provider's account reviewing. So a public
// view gives such an attempt its `externalAgent` or `externalReviewer` and leaves `provider` and `accountId` out. Everything else reads the stored record.
//
// A Task another computer works (`remote-work-start`) has the same placeholders. Which computer, and the session there, are its
// `remote`; the key its order goes by is between the two Hosts and is left out.
import type { Dispatch, RemoteWork } from './types'

export function dispatchView(
  d: Dispatch
): Omit<Dispatch, 'provider' | 'accountId' | 'remote'> & Partial<Pick<Dispatch, 'provider' | 'accountId'>> & { remote?: Omit<RemoteWork, 'key'> } {
  if (d.externalAgent === undefined && d.externalReviewer === undefined && d.remote === undefined) return d
  const { provider: _provider, accountId: _accountId, remote, ...rest } = d
  if (remote === undefined) return rest
  const { key: _key, ...where } = remote
  return { ...rest, remote: where }
}
