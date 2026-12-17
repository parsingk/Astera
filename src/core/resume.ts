import type { Account } from './types'
import { providerOf } from './providers/meta'

/**
 * Computes the candidate accounts for the history resume modal (pure function).
 * Keeps only logged-in accounts and puts the original (owning) account first — the rest keep their
 * original order. The original account is excluded if it is not logged in: the transcript file is on
 * disk, so the conversation can also be continued on another logged-in account (copy the transcript
 * into that account's configDir, then --resume), and being logged in only decides whether
 * authentication is possible.
 *
 * Only accounts on the same provider as the original are candidates — the session file format
 * differs per CLI, so cross-provider resume is impossible (codex cannot read a claude transcript,
 * and vice versa).
 *
 * The owner arrives as an object rather than an id because a session can belong to an unregistered
 * account (a ghost, see accounts/ghosts.ts): looking it up in `accounts` would never find it, and the
 * provider would fall back to claude — offering claude accounts for a codex transcript. The caller
 * already knows which source the entry came from, so it hands it over. `undefined` means the owner is
 * unknown even to detection (an old entry whose directory is gone); claude is assumed there, which
 * beats offering nothing.
 *
 * `accounts` must contain only registered accounts. A ghost cannot authenticate, so it must never come
 * back as a candidate — passing ghosts in here would put one in the picker.
 */
export function resumeAccountOptions(
  accounts: Account[],
  loggedInIds: Set<string>,
  owner: Account | undefined
): Account[] {
  const ownerProvider = owner ? providerOf(owner) : 'claude'
  const candidates = accounts.filter((a) => providerOf(a) === ownerProvider && loggedInIds.has(a.id))
  const ownerCandidate = owner ? candidates.find((a) => a.id === owner.id) : undefined
  const others = candidates.filter((a) => a.id !== owner?.id)
  return ownerCandidate ? [ownerCandidate, ...others] : others
}

/**
 * Whether the resume modal may offer 대화 (a chat session) right now (pure function).
 *
 * Since slice 4c the chat spawn path copies the transcript into the chosen account's config dir
 * exactly as the terminal path does (spec §8.4), so a 대화 no longer needs to stay on the transcript's
 * own account — any logged-in account of the transcript's provider can continue it (Ruling S3-9
 * superseded). `resumeAccountOptions` already narrows the picker to that set, so whatever is selected
 * here is already an eligible account; the only things left to check are `chatEnabled` (the Host's own
 * answer, from useChatAvailability) and that something is actually selected.
 */
export function resumeChatAllowed(a: { chatEnabled: boolean; selectedId: string }): boolean {
  return a.chatEnabled && a.selectedId !== ''
}

/**
 * Computes the roll account order to restore on a history resume (pure function).
 * Removes accounts that no longer exist from the saved order and cyclically reorders it so the
 * resume target account comes first (because --resume has to run on the account that holds the
 * newest transcript). If no account is left, an empty array (nothing is restored).
 *
 * This moved here from rolling/config.ts — that file imports node:fs, so the renderer cannot import
 * it as a value, and the main-side use (the automatic restore in ipc.ts) is gone.
 */
export function restoreRollAccountIds(
  saved: string[],
  resumeAccountId: string,
  existingIds: string[]
): string[] {
  const exist = new Set(existingIds)
  const filtered = saved.filter((id) => exist.has(id))
  if (filtered.length === 0) return []
  const i = filtered.indexOf(resumeAccountId)
  if (i === -1) return [resumeAccountId, ...filtered] // a target account absent from the saved list goes first
  return [...filtered.slice(i), ...filtered.slice(0, i)] // cyclic reorder
}

/**
 * Computes the roll chain the resume modal passes to spawn (pure function).
 * It narrows the candidates to the same provider as the selected account before handing them to
 * restoreRollAccountIds — the manager rejects a mixed chain with ROLL_MIXED_PROVIDER
 * (core/sessions/manager.ts), so without filtering here the spawn itself fails whenever the saved
 * value has another provider mixed in.
 * If there is no saved value, or all of it is gone, [the selected account] — with the rolling
 * checkbox on, at least a single automatic resume is guaranteed (passing an empty array silently
 * registers no rolling at all).
 */
export function resumeRollAccountIds(
  savedIds: string[] | null,
  accounts: Account[],
  selectedId: string
): string[] {
  if (!savedIds || savedIds.length === 0) return [selectedId]
  const selected = accounts.find((a) => a.id === selectedId)
  const provider = selected ? providerOf(selected) : 'claude'
  const sameProvider = accounts.filter((a) => providerOf(a) === provider).map((a) => a.id)
  const chain = restoreRollAccountIds(savedIds, selectedId, sameProvider)
  return chain.length > 0 ? chain : [selectedId]
}

/** The most accounts the New Session and resume dialogs take for one session. The dialogs' layout only: core and the CLI
 *  have no limit. */
export const MAX_ROLL_ACCOUNTS = 3

/** The chain of the resume modal once the person picks another account to resume on: one already in it goes first with the
 *  others after it in their order, as a restored chain's (restoreRollAccountIds); one that is not takes the first one's
 *  place, as the New Session dialog's account 1 does. */
export function rollChainAfterPick(chain: string[], picked: string): string[] {
  const i = chain.indexOf(picked)
  return i === -1 ? [picked, ...chain.slice(1)] : [...chain.slice(i), ...chain.slice(0, i)]
}

/** The roll-chain slots a dialog may offer: every account except one the login probe has answered
 *  "no" for. An account the probe has not answered yet (undefined) is kept — the map is empty on the
 *  first render, and hiding on unknown would blank the list before any answer arrives. Only the chain
 *  slots use this; the primary account stays the user's own choice (spec §15.4). */
export function rollChainCandidates(
  ids: string[],
  loginMap: Record<string, boolean | undefined>
): string[] {
  return ids.filter((id) => loginMap[id] !== false)
}
