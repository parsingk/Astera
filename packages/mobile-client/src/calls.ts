// Calls and their answers over whatever connection there is now (Mobile M2 design §5). Every call ends: with its answer, with
// the connection, or with its time. What it was not answered is said apart from a refusal, since for a change the two are far
// from the same (changes.ts).
import type { ControllerFrame } from '../../../src/core/remote/frames'
import type { Platform } from './platform'
import { isRecord, type PhoneIn } from './wire'

export type Reply =
  | { ok: true; body: unknown }
  | { ok: false; status: number; body: Record<string, unknown> }
  /** Nobody said: it was never sent, or it was and its connection went, or its time did. */
  | { ok: null; why: 'not-live' | 'ended' | 'late' }

/** How long an answer may take, unless a call says otherwise. */
export const ANSWER_MS = 20_000

export interface Calls {
  call(cmd: string, args: Record<string, unknown>, over?: { request?: string; ms?: number }): Promise<Reply>
  /** A frame of the connection. */
  frame(f: PhoneIn): void
  /** The connection went, and with it every answer still to come. */
  ended(): void
}

export function createCalls(o: { send(f: ControllerFrame): boolean; platform: Pick<Platform, 'after'> }): Calls {
  const open = new Map<string, (r: Reply) => void>()
  let seq = 0
  return {
    call: (cmd, args, { request, ms = ANSWER_MS } = {}) =>
      new Promise((give) => {
        // Never the same twice, so an answer of the connection before is nobody's on this one
        const id = `k${++seq}`
        const end = (r: Reply): void => {
          stop()
          open.delete(id)
          give(r)
        }
        const stop = o.platform.after(ms, () => end({ ok: null, why: 'late' }))
        // Open before it is sent: the connection may go with it
        open.set(id, end)
        if (!o.send({ t: 'call', id, cmd, args, ...(request !== undefined ? { request } : {}) })) end({ ok: null, why: 'not-live' })
      }),
    frame: (f) => {
      if (f.t === 'result') open.get(f.id)?.(f.status === 200 ? { ok: true, body: f.body } : { ok: false, status: f.status, body: isRecord(f.body) ? f.body : {} })
      // The Gateway would not take it: nothing ran
      else if (f.t === 'error' && f.id !== undefined) open.get(f.id)?.({ ok: false, status: 503, body: { error: f.message, code: f.code } })
    },
    ended: () => {
      for (const end of [...open.values()]) end({ ok: null, why: 'ended' })
    }
  }
}
