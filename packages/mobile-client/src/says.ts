// What a refusal means to the person holding the phone (Mobile M2 design §10): the few things a screen can say. The words are
// the app's. A code nobody here knows is `unknown` with the code beside it, for a report.
import { phoneRefusal } from '../../../src/core/host/phoneGate'
import type { PhoneGrant } from '../../../src/core/remote/phoneGrant'

export interface Said {
  say:
    /** This phone was not given that. */
    | 'not-allowed'
    /** It is given names and states only. */
    | 'names-only'
    | 'busy'
    /** The session takes no message now: it works, a prompt is open, or nobody can tell. */
    | 'not-waiting'
    /** The words are in the session's input on the computer, and were not entered. They must not be sent again. */
    | 'left-in-input'
    /** Somebody answered it before, or it is not asked any more. */
    | 'answered-before'
    | 'gone'
    /** The Astera there does not know this yet. */
    | 'older-astera'
    | 'unknown'
  reason?: 'working' | 'prompt' | 'unknown'
  code?: string
}

const CODES: Readonly<Record<string, Said['say']>> = {
  PHONE_NOT_ALLOWED: 'not-allowed',
  NAMES_ONLY: 'names-only',
  RUNTIME_BUSY: 'busy',
  BUSY: 'busy',
  SESSION_NOT_WAITING: 'not-waiting',
  SESSION_TEXT_LEFT: 'left-in-input'
}

export function said(r: { status: number; body: Record<string, unknown> }): Said {
  const { code, reason } = r.body
  if (typeof code === 'string' && Object.hasOwn(CODES, code)) {
    const say = CODES[code]
    if (say !== 'not-waiting' && say !== 'left-in-input') return { say }
    return { say, reason: reason === 'working' || reason === 'prompt' ? reason : 'unknown' }
  }
  if (r.status === 409 && reason === 'not-open') return { say: 'answered-before' }
  if (r.status === 404) return { say: 'gone' }
  if (r.status === 501) return { say: 'older-astera' }
  return { say: 'unknown', ...(typeof code === 'string' ? { code } : {}) }
}

/** Why this phone may not send a command, before it is pressed; null when it may. */
export function mayAsk(cmd: string, grant: PhoneGrant): Said | null {
  const refused = phoneRefusal(cmd, {}, grant)
  return refused ? said(refused) : null
}
