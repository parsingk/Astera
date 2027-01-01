// What a refusal means to the person holding the phone (Mobile M2 design §10): the few things a screen can say. The words are
// the app's. A code nobody here knows is `unknown` with the code beside it, for a report.
import { phoneRefusal } from '../../../src/core/host/phoneGate'
import type { PhoneGrant } from '../../../src/core/remote/phoneGrant'

/** Why finished work cannot be sent back now, and why its checks cannot run again: the computer's own words for it
 *  (orchestration/revise.ts, recheck.ts). */
export const ASK_WHYS = ['merged', 'github', 'built-on', 'folder-gone', 'nobody', 'not-over', 'busy', 'cancelled', 'no-more'] as const
export const RECHECK_WHYS = ['not-over', 'busy', 'no-checks', 'folder-gone', 'elsewhere', 'github'] as const
export type AskWhy = (typeof ASK_WHYS)[number]
export type RecheckWhy = (typeof RECHECK_WHYS)[number]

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
    /** The work cannot be sent back, or checked again, or a session started, as it stands: `why`. */
    | 'not-now'
    /** The file is not the one that was being read any more. */
    | 'changed'
    /** The computer did not answer: the connection to it went, or the time did. */
    | 'not-reached'
    /** The Astera there does not know this yet. */
    | 'older-astera'
    | 'unknown'
  reason?: 'working' | 'prompt' | 'unknown'
  why?: AskWhy | RecheckWhy
  /** Another computer than the one asked, which has to answer for it: it is the one that is not reached, or older. */
  on?: string
  code?: string
}

const CODES: Readonly<Record<string, Said['say']>> = {
  PHONE_NOT_ALLOWED: 'not-allowed',
  NAMES_ONLY: 'names-only',
  RUNTIME_BUSY: 'busy',
  BUSY: 'busy',
  SESSION_NOT_WAITING: 'not-waiting',
  SESSION_TEXT_LEFT: 'left-in-input',
  FILE_REPLACED: 'changed',
  FILE_SHRANK: 'changed'
}

const WHYS: readonly unknown[] = [...ASK_WHYS, ...RECHECK_WHYS]

export function said(r: { status: number; body: Record<string, unknown> }): Said {
  const { code, reason, on } = r.body
  if (typeof code === 'string' && Object.hasOwn(CODES, code)) {
    const say = CODES[code]
    if (say !== 'not-waiting' && say !== 'left-in-input') return { say }
    return { say, reason: reason === 'working' || reason === 'prompt' ? reason : 'unknown' }
  }
  if (r.status === 409 && reason === 'not-open') return { say: 'answered-before' }
  if (r.status === 409 && WHYS.includes(reason)) return { say: 'not-now', why: reason as Said['why'] }
  // What a session was to start in: a project stays registered when its folder is deleted
  if (code === 'CWD_MISSING') return { say: 'not-now', why: 'folder-gone' }
  if (r.status === 404) return { say: 'gone' }
  const other = typeof on === 'string' ? { on } : {}
  if (r.status === 501) return { say: 'older-astera', ...other }
  if (code === 'RUNTIME_OFFLINE' && typeof on === 'string') return { say: 'not-reached', on }
  return { say: 'unknown', ...(typeof code === 'string' ? { code } : {}) }
}

/** Why this phone may not send a command, before it is pressed; null when it may. */
export function mayAsk(cmd: string, grant: PhoneGrant): Said | null {
  const refused = phoneRefusal(cmd, {}, grant)
  return refused ? said(refused) : null
}
