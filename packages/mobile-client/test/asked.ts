// Calls whose answers the test gives, one by one and in any order.
import type { Calls, Reply } from '../src/calls'
import { settled } from './fakes'

export interface Asked {
  cmd: string
  args: Record<string, unknown>
  ms?: number
  give(body: unknown): Promise<void>
  refuse(status: number, body?: Record<string, unknown>): Promise<void>
  none(why: 'ended' | 'late'): Promise<void>
}

export function askedCalls() {
  const all: Asked[] = []
  const open = new Set<Asked>()
  const at = { live: true }
  const calls: Pick<Calls, 'call'> = {
    call: (cmd, args, over = {}) => {
      if (!at.live) return Promise.resolve({ ok: null, why: 'not-live' })
      return new Promise<Reply>((give) => {
        const end = async (r: Reply): Promise<void> => {
          open.delete(a)
          give(r)
          await settled()
        }
        const a: Asked = {
          cmd, args, ...(over.ms !== undefined ? { ms: over.ms } : {}),
          give: (body) => end({ ok: true, body }),
          refuse: (status, body = {}) => end({ ok: false, status, body }),
          none: (why) => end({ ok: null, why })
        }
        all.push(a)
        open.add(a)
      })
    }
  }
  return {
    calls,
    at,
    all,
    of: (cmd: string) => all.filter((a) => a.cmd === cmd),
    last: (cmd: string) => all.filter((a) => a.cmd === cmd).at(-1)!,
    names: () => all.map((a) => a.cmd),
    /** The connection goes: every open one ends with it. */
    drop: async () => {
      at.live = false
      for (const a of [...open]) await a.none('ended')
    }
  }
}
