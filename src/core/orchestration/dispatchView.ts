// A Dispatch as a person or an agent reads it (`dispatch-show`, `worker-show`). An external agent's attempt is stored with
// a placeholder provider `claude` and an empty account (command.ts `external-work-start`), which the types need and
// nothing real stands behind: shown as it is, the record reads as a Claude account's work. So a public view gives such an
// attempt its `externalAgent` and leaves `provider` and `accountId` out. Everything else reads the stored record.
import type { Dispatch } from './types'

export function dispatchView(d: Dispatch): Omit<Dispatch, 'provider' | 'accountId'> & Partial<Pick<Dispatch, 'provider' | 'accountId'>> {
  if (d.externalAgent === undefined) return d
  const { provider: _provider, accountId: _accountId, ...rest } = d
  return rest
}
