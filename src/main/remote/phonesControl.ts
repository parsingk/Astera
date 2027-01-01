// Settings › Phones: letting phones connect to this computer, pairing one and saying what each may do, from the app. Turning
// them on and off is the CLI's own command (cli/phones.ts) with deps built from the app, as thisMachineControl.ts does for
// computers; the rest are the Host's phones-* commands (host/phoneAdmin.ts), sent as they are. The renderer is a person's
// clicks, never an agent session, and what it sends is checked here and in the Host all the same.
import { runPhonesCommand } from '../../cli/phones'
import { listenForPhones, privateIPv4s } from '../../core/remote/addresses'
import type { PhonesAnswer } from '../../core/types'
import { appRuntimeDeps, type ThisMachineDeps } from './thisMachineControl'

/** Longer than the Host holds one `phones-offer-wait` (25 s). */
const WAIT_TIMEOUT_MS = 40_000

const refused = (code: string, message: string, gateway?: string): PhonesAnswer => ({ ok: false, code, message, ...(gateway ? { gateway } : {}) })
const isId = (v: unknown): v is string => typeof v === 'string' && v !== ''
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

export function createPhonesControl(d: ThisMachineDeps) {
  const here = (): string[] => privateIPv4s(d.interfaces()).map((a) => a.address)
  // The QR code is drawn by the screen, so the command has nothing to say to a terminal
  const deps = { ...appRuntimeDeps(d), privateAddresses: here, say: () => {} }

  const ask = async (cmd: string, args: Record<string, unknown> = {}, o?: { timeoutMs?: number }): Promise<PhonesAnswer> => {
    let r: { status: number; body: unknown }
    try {
      r = await d.call(cmd, args, o)
    } catch (err) {
      return refused('HOST_NOT_RUNNING', err instanceof Error ? err.message : String(err))
    }
    const body = isObject(r.body) ? r.body : {}
    if (r.status === 200) return { ok: true, body }
    return refused(r.status === 501 ? 'VERSION_MISMATCH' : isId(body.code) ? body.code : 'FAILED', isId(body.error) ? body.error : `the Host answered ${r.status}`)
  }

  /** Whether phones can be let in at these: one this computer has, and beside it those they had, which it may have again. */
  const canListen = (listen: unknown, had: string[] = []): boolean => {
    const now = here()
    return Array.isArray(listen) && listen.some((a) => now.includes(a as string)) && listen.every((a) => now.includes(a as string) || had.includes(a as string))
  }

  /** One change of the switch or the address at a time: a second click waits for the first rather than racing it. */
  let queue: Promise<unknown> = Promise.resolve()
  const inTurn = (work: () => Promise<PhonesAnswer>): Promise<PhonesAnswer> => {
    const next = queue.then(work).catch((err: unknown) => refused('FAILED', err instanceof Error ? err.message : String(err)))
    queue = next
    return next
  }
  const run = async (cmd: string, args: Record<string, unknown>): Promise<PhonesAnswer> => {
    const r = await runPhonesCommand(cmd, args, deps)
    if (r.ok) return r
    const gateway = r.error.details?.gateway
    return isId(gateway) ? refused('GATEWAY_FAILED', r.error.message, gateway) : refused(r.error.code, r.error.message)
  }

  return {
    status: async (): Promise<PhonesAnswer> => {
      const [r, s] = await Promise.all([ask('phones-status'), d.readSettings()])
      const listen = s.phonesListen ?? []
      // `at` is the Host's to say; one that runs since before there could be several does not
      return r.ok ? { ok: true, body: { at: listen, ...r.body, listen, addresses: privateIPv4s(d.interfaces()) } } : r
    },
    on: (listen?: unknown): Promise<PhonesAnswer> =>
      inTurn(async () => {
        const before = await d.readSettings()
        if (before.shutDown === true) return refused('PHONE_SHUT_DOWN', 'this Runtime was shut down; turn Remote on first')
        if (listen !== undefined && !canListen(listen, before.phonesListen)) return refused('PHONE_ADDRESS', 'listen on the addresses this computer has')
        if (listen === undefined && listenForPhones(before, here()).length === 0) return refused('PHONE_NO_ADDRESS', 'this computer has no address a phone can reach')
        const r = await run('phones-on', listen === undefined ? {} : { listen: (listen as string[]).join(',') })
        // A switch no Host took is put back, as thisMachineControl.ts does: the next Host would open what the screen said
        // had failed
        if (!r.ok && r.code === 'HOST_NOT_RUNNING') await d.writeSettings({ phones: before.phones === true, phonesListen: before.phonesListen }).catch(() => undefined)
        return r
      }),
    off: (): Promise<PhonesAnswer> => inTurn(() => run('phones-off', {})),
    offer: (): Promise<PhonesAnswer> => ask('phones-offer'),
    offerWait: async (id: unknown, seen: unknown): Promise<PhonesAnswer> =>
      isId(id) && isId(seen) ? ask('phones-offer-wait', { id, seen }, { timeoutMs: WAIT_TIMEOUT_MS }) : refused('INVALID_ARGUMENTS', 'a wait needs an id and what was seen'),
    cancel: async (id: unknown): Promise<PhonesAnswer> => (isId(id) ? ask('phones-offer-cancel', { id }) : refused('INVALID_ARGUMENTS', 'an id is needed')),
    answer: async (a: unknown): Promise<PhonesAnswer> => {
      if (!isObject(a)) return refused('INVALID_ARGUMENTS', 'an answer is { id, digits, accept, grant? }')
      const { id, digits, accept, grant } = a
      return ask('phones-answer', { id, digits, accept, ...(grant !== undefined ? { grant } : {}) })
    },
    set: async (id: unknown, to: unknown): Promise<PhonesAnswer> => {
      if (!isId(id) || !isObject(to)) return refused('INVALID_ARGUMENTS', 'a change needs an id and { name?, grant? }')
      const { name, grant } = to
      return ask('phones-set', { id, ...(name !== undefined ? { name } : {}), ...(grant !== undefined ? { grant } : {}) })
    },
    revoke: async (id: unknown): Promise<PhonesAnswer> => (isId(id) ? ask('phones-revoke', { id }) : refused('INVALID_ARGUMENTS', 'an id is needed'))
  }
}
