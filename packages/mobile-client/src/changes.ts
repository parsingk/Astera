// Changes that never run twice (Mobile M2 design §7). Each has an id made here, written down before it is sent, and the
// computer keeps what it answered under that id. So an answer that was lost is asked for, and the change itself is never sent
// again, by this id or by another: whether it should be, minutes later, is the person's to say.
//
// **"No receipt" is not "it did not happen".** The computer forgets its receipts when it starts again and after an hour, and
// keeps them under the grant the phone had. So a change is said not to have landed only where none of that can be the reason,
// and otherwise nobody can tell, which is said too.
import { ANSWER_MS, type Calls, type Reply } from './calls'
import type { Platform } from './platform'
import { said, type Said } from './says'
import { isRecord } from './wire'

export type ChangeEnd =
  | { at: 'done'; body: unknown }
  | { at: 'refused'; said: Said; body: Record<string, unknown> }
  /** Somebody answered first: what they said, where the computer tells. */
  | { at: 'answered-before'; answer?: string }
  /** There was no connection, or no way to write it down. */
  | { at: 'not-sent' }
  /** It was sent and nothing was done with it: it never reached the computer, or was refused there. */
  | { at: 'not-landed' }
  /** Nobody can tell any more whether it ran; where Astera there started again meanwhile, that is why. */
  | { at: 'lost'; restarted?: true }

/** A change with no known answer, as it is kept. Its words are not. */
export interface OpenChange {
  id: string
  cmd: string
  /** The id of what it acts on. */
  target: string
  at: number
  /** The computer's boot and this phone's grant when it was sent. */
  boot: string
  grant: string
}

/** The waits between two questions about a change that still runs. */
const ASK_AGAIN_MS = [2_000, 4_000, 8_000, 15_000]
/** Before a missing receipt is asked for a second time: a frame of the connection that went may still be on its way. */
const SURE_MS = 5_000
/** The computer keeps a receipt for an hour. */
const RECEIPT_MS = 55 * 60_000
/** A store that has not said by then that it wrote something is taken for one that did not. */
const WRITTEN_MS = 10_000

export const written = (platform: Pick<Platform, 'after'>, write: Promise<unknown>): Promise<void> =>
  new Promise((ok, no) => {
    const stop = platform.after(WRITTEN_MS, () => no(new Error('the store did not answer')))
    write.then(() => ok(), no).finally(stop)
  })

interface Held extends OpenChange {
  /** Same press, same change. */
  press: string
  /** What an answer is compared with, while the app that sent it runs. */
  answer?: unknown
  unknown: boolean
  /** How often it was asked about on this connection, and how often there was no receipt. */
  asks: number
  absent: number
  asking: boolean
  stop(): void
  end: Promise<ChangeEnd>
  give(e: ChangeEnd): void
}

export interface Changes {
  /** Sends it, unless the same is on its way already. */
  run(cmd: string, args: Record<string, unknown>): { id: string; end: Promise<ChangeEnd> }
  /** Those whose answer was lost. */
  unknown(): OpenChange[]
  /** The connection is live: what is unknown is asked about. */
  live(): void
  ended(): void
  load(): Promise<void>
  /** Forgets them all, with the computer. */
  clear(): Promise<void>
  /** Told of every end, that of a change sent before the app was started too. */
  onSettled(cb: (c: OpenChange, e: ChangeEnd) => void): () => void
}

const recordOf = ({ id, cmd, target, at, boot, grant }: OpenChange): OpenChange => ({ id, cmd, target, at, boot, grant })
const isOpenChange = (v: unknown): v is OpenChange => isRecord(v) && typeof v.at === 'number' && ['id', 'cmd', 'target', 'boot', 'grant'].every((k) => typeof v[k] === 'string')

export function createChanges(o: {
  runtimeId: string
  calls: Pick<Calls, 'call'>
  platform: Pick<Platform, 'store' | 'newId' | 'now' | 'after'>
  /** The computer's boot and this phone's grant now; null while there is no connection. */
  standing(): { boot: string; grant: string } | null
  /** The list of the unknown changed. */
  onChange(): void
}): Changes {
  const { platform } = o
  const key = `changes:${o.runtimeId}`
  let held: Held[] = []
  let writes: Promise<unknown> = Promise.resolve()
  /** How many connections went. */
  let gone = 0
  const listeners = new Set<(c: OpenChange, e: ChangeEnd) => void>()

  /** One write after another, each of what is held by then. */
  const save = (): Promise<unknown> => (writes = writes.catch(() => {}).then(() => platform.store.set(key, JSON.stringify(held.map(recordOf)))))

  const hold = (c: OpenChange, over: Partial<Held>): Held => {
    let give!: (e: ChangeEnd) => void
    const end = new Promise<ChangeEnd>((r) => (give = r))
    const h: Held = { ...c, press: '', unknown: false, asks: 0, absent: 0, asking: false, stop: () => {}, end, give, ...over }
    held.push(h)
    return h
  }
  const settle = (h: Held, e: ChangeEnd): void => {
    if (!held.includes(h)) return
    h.stop()
    held = held.filter((x) => x !== h)
    void save().catch(() => {})
    h.give(e)
    if (h.unknown) o.onChange()
    for (const cb of [...listeners]) cb(recordOf(h), e)
  }

  /** What the computer answered the change with, now or then. */
  const answered = (h: Held, status: number, body: unknown): ChangeEnd => {
    if (status === 200) {
      // A question answered before is answered with the answer that holds, and with no word that it was not this one
      const first = h.cmd === 'questions-answer' && isRecord(body) ? body.resolution : undefined
      return typeof first === 'string' && h.answer !== undefined && first !== h.answer ? { at: 'answered-before', answer: first } : { at: 'done', body }
    }
    const record = isRecord(body) ? body : {}
    const s = said({ status, body: record })
    return s.say === 'answered-before' ? { at: 'answered-before' } : { at: 'refused', said: s, body: record }
  }

  const askLater = (h: Held, ms: number): void => {
    h.stop = platform.after(ms, () => void ask(h))
  }
  const askAgain = (h: Held): void => askLater(h, ASK_AGAIN_MS[Math.min(h.asks++, ASK_AGAIN_MS.length - 1)])

  const ask = async (h: Held): Promise<void> => {
    h.stop()
    h.asking = true
    const r = await o.calls.call('requests-show', { id: h.id })
    h.asking = false
    if (!held.includes(h)) return
    // The connection went again: the next one asks
    if (r.ok === null && r.why !== 'late') return
    const body = r.ok && isRecord(r.body) ? r.body : {}
    if (body.state === 'completed' && isRecord(body.response) && typeof body.response.status === 'number') return settle(h, answered(h, body.response.status, body.response.body))
    if (body.state === 'pending') return askAgain(h)
    const age = platform.now() - h.at
    // It will not say, and by now there would be nothing to say
    if (body.state !== 'absent') return age >= RECEIPT_MS ? settle(h, { at: 'lost' }) : askAgain(h)
    const at = o.standing()
    // The connection went right after it: the next one asks
    if (!at) return
    // A phone's clock that was set back says nothing of an hour
    if (at.boot !== h.boot) return settle(h, { at: 'lost', restarted: true })
    if (at.grant !== h.grant || age < 0 || age >= RECEIPT_MS) return settle(h, { at: 'lost' })
    if (++h.absent > 1) return settle(h, { at: 'not-landed' })
    askLater(h, SURE_MS)
  }

  const loseTrack = (h: Held): void => {
    if (!held.includes(h)) return
    h.unknown = true
    o.onChange()
    if (o.standing()) void ask(h)
  }

  const send = async (h: Held, args: Record<string, unknown>): Promise<void> => {
    const before = gone
    try {
      await written(platform, save())
    } catch {
      return settle(h, { at: 'not-sent' })
    }
    // Nothing waits to be sent on the next connection, however short the time between
    if (gone !== before) return settle(h, { at: 'not-sent' })
    const r: Reply = await o.calls.call(h.cmd, args, { request: h.id, ms: ANSWER_MS })
    if (r.ok) return settle(h, answered(h, 200, r.body))
    if (r.ok === null) return r.why === 'not-live' ? settle(h, { at: 'not-sent' }) : loseTrack(h)
    if (r.body.code === 'RUNTIME_OUTCOME_UNKNOWN') return loseTrack(h)
    settle(h, answered(h, r.status, r.body))
  }

  return {
    run: (cmd, args) => {
      const press = `${cmd} ${JSON.stringify(args)}`
      const same = held.find((h) => h.press === press)
      if (same) return { id: same.id, end: same.end }
      const id = platform.newId()
      const at = o.standing()
      if (!at) return { id, end: Promise.resolve({ at: 'not-sent' }) }
      const h = hold({ id, cmd, target: String(args.id ?? args.task ?? args.project ?? ''), at: platform.now(), ...at }, { press, answer: args.answer })
      void send(h, args)
      return { id, end: h.end }
    },
    unknown: () => held.filter((h) => h.unknown).map(recordOf),
    live: () => {
      for (const h of held) if (h.unknown && !h.asking) void ask(h)
    },
    ended: () => {
      gone++
      for (const h of held) {
        h.stop()
        h.asks = 0
        h.absent = 0
      }
    },
    load: async () => {
      // One that could not be read is not none: the next change would be written over it
      const text = await platform.store.get(key)
      let kept: unknown = null
      try {
        kept = JSON.parse(text ?? 'null')
      } catch {
        /* a record nobody can read is none */
      }
      for (const c of Array.isArray(kept) ? kept : []) if (isOpenChange(c)) hold(recordOf(c), { unknown: true })
    },
    clear: async () => {
      const all = held
      held = []
      for (const h of all) {
        h.stop()
        h.give({ at: 'lost' })
      }
      if (all.length > 0) o.onChange()
      for (const h of all) for (const cb of [...listeners]) cb(recordOf(h), { at: 'lost' })
      await (writes = writes.catch(() => {}).then(() => platform.store.drop(key)))
    },
    onSettled: (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    }
  }
}
