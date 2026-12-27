// The link failures a person can act on, each with its catalog sentence (ruling R17-1): the other side answered, so none
// of them is "does not answer", and a retry does not mend them. Settings › Remote Runtimes says them, and `astera runtimes
// ping` ends with them (final review F9). No node imports: the renderer reads this module.
import type { MessageKey } from '../i18n'

export const LINK_FAILURE_KEYS: Readonly<Record<string, MessageKey>> = {
  RUNTIME_AUTH_FAILED: 'settings.remote.link.authFailed',
  RUNTIME_IDENTITY_CHANGED: 'settings.remote.link.identityChanged',
  RUNTIME_PROTOCOL_MISMATCH: 'settings.remote.link.protocolMismatch'
}

/** What is said of a failure: one sentence, or what happened and, apart from it, what to do. */
export interface LinkFailure {
  title: MessageKey
  body?: MessageKey
}

const BY_CODE: Readonly<Record<string, LinkFailure>> = Object.fromEntries(Object.entries(LINK_FAILURE_KEYS).map(([code, title]) => [code, { title }]))

/** Why ssh itself did not get to the Runtime, in the connect screen's words. It shares its codes with the Runtime's own
 *  refusals (sshRoute.ts SSH_REASON_CODE): a key that is not in ssh-agent is a login refused and no pairing taken back,
 *  and pairing again would fail for the same want of a key. */
const BY_SSH_REASON: Readonly<Record<string, LinkFailure>> = {
  'ssh-auth': { title: 'settings.remote.connect.fail.ssh-auth.title', body: 'settings.remote.connect.fail.ssh-auth.body' },
  'ssh-host-key-unknown': { title: 'settings.remote.connect.hostKey.unknownTitle', body: 'settings.remote.connect.hostKey.unknownBody' },
  'ssh-host-key-changed': { title: 'settings.remote.connect.hostKey.changedTitle', body: 'settings.remote.connect.hostKey.changedBody' },
  'ssh-forwarding-refused': { title: 'settings.remote.connect.fail.ssh-forwarding-refused.title', body: 'settings.remote.connect.fail.ssh-forwarding-refused.body' }
}

/** The failure a code and its reason name, or null when they name none: the Runtime did not answer, or it did and refused
 *  what was asked. The same object for the same failure. */
export function linkFailureOf(code: string, reason?: string | null): LinkFailure | null {
  if (reason && Object.hasOwn(BY_SSH_REASON, reason)) return BY_SSH_REASON[reason]
  return Object.hasOwn(BY_CODE, code) ? BY_CODE[code] : null
}

/** All of it on one line. */
export const linkFailureText = (f: LinkFailure, t: (key: MessageKey) => string): string => (f.body === undefined ? t(f.title) : `${t(f.title)}. ${t(f.body)}`)
