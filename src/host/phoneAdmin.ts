// The commands a person manages their phones with (Mobile M1 design §11): Settings and `astera phones` send the same ones. Who
// may send them is the orch's to say (this computer's app, and a person's own shell); what they do is here. The text of a QR
// code and the digits go to the caller and nowhere else: never into a log line.
import type { Project } from '../core/orchestration/types'
import type { Probe } from '../core/sessions/pathProbe'
import type { GatewayState } from '../core/remote/gatewayState'
import { grantOf, type PhoneGrant } from '../core/remote/phoneGrant'
import type { PhoneOfferState, PhonesStatus, PhoneProject } from '../core/remote/phoneStatus'
import { formatPhoneOffer, PHONE_PROTOCOL } from '../core/remote/phoneText'
import type { PhoneRegistry } from './phones'

export const PHONE_ADMIN_COMMANDS = ['phones-status', 'phones-offer', 'phones-offer-wait', 'phones-offer-cancel', 'phones-answer', 'phones-set', 'phones-revoke'] as const
export type PhoneAdminCommand = (typeof PHONE_ADMIN_COMMANDS)[number]
export const isPhoneAdminCommand = (cmd: string): cmd is PhoneAdminCommand => (PHONE_ADMIN_COMMANDS as readonly string[]).includes(cmd)

/** The longest one wait lasts; whoever still waits asks again. */
const WAIT_MS = 25_000

type Answer = { status: number; body: unknown }
const ok = (body: unknown): Answer => ({ status: 200, body })
const no = (status: number, error: string, code?: string): Answer => ({ status, body: { error, ...(code ? { code } : {}) } })

/** The registered projects as a person chooses among them. One on a drive that does not answer is not said to be gone. */
export const projectRows = (projects: readonly Project[], probe: Probe): Promise<PhoneProject[]> =>
  Promise.all(projects.map(async ({ id, name, path }) => ({ id, name, ...((await probe(path)) === 'absent' ? { gone: true as const } : {}) })))

export type PhoneAdmin = (cmd: PhoneAdminCommand, args: Record<string, unknown>) => Promise<Answer>

export function createPhoneAdmin(d: {
  phones: PhoneRegistry
  /** Whether phones are let in, as the settings were last read. */
  on(): boolean
  /** How the Gateway stands at the phones' addresses, and at which of them it listens. */
  gateway(): GatewayState
  at(): string[]
  /** This computer as a phone knows it; null before it has a key. */
  self(): { runtimeId: string; displayName: string; spkiSha256: string } | null
  /** The projects Astera has. A Host reads them when they are first needed, so this may be that moment. */
  projects(): Promise<PhoneProject[]>
  close(conns: Array<{ linkGen: number; conn: string }>, code: string): void
  log(message: string): void
}): PhoneAdmin {
  const row = (id: string) => d.phones.list().find((p) => p.id === id)
  /** The grant sent, or why it is none. A project Astera no longer has is refused, unless the phone already had it: whoever
   *  turns one switch sends the rest as it was. */
  const granted = async (v: unknown, had: string[] = []): Promise<PhoneGrant | Answer> => {
    const g = grantOf(v)
    if ('error' in g) return no(400, g.error)
    const known = new Set([...(await d.projects()).map((p) => p.id), ...had])
    const strange = g.projects.filter((p) => !known.has(p))
    return strange.length > 0 ? no(400, `no such project: ${strange.join(', ')}`, 'PHONE_PROJECT') : g
  }
  const unsaved = (what: string, error: string): Answer => no(500, `${what} until this Host stops, but phones.json could not be written: ${error}`)

  const offer = (): Answer => {
    if (!d.on()) return no(409, 'phones are not let in on this computer', 'PHONE_OFF')
    const gw = d.gateway()
    if (gw.state !== 'ready') return no(409, gw.state === 'failed' ? `connections from phones cannot be received: ${gw.message}` : 'connections from phones are not received yet; try again in a moment', 'PHONE_GATEWAY')
    const self = d.self()
    const made = d.phones.offer()
    if (!self || 'error' in made) return no(409, 'error' in made ? made.error : 'this computer has no key of its own yet', 'PHONE_GATEWAY')
    const addresses = d.at()
    const text = formatPhoneOffer({ addresses, port: gw.port, offer: made.offer, fingerprint: self.spkiSha256, runtimeId: self.runtimeId, protocol: PHONE_PROTOCOL })
    return ok({ id: made.id, text, addresses, port: gw.port, expiresAt: made.expiresAt })
  }

  const answer = async (args: Record<string, unknown>): Promise<Answer> => {
    const { id, digits, accept, name } = args
    if (typeof id !== 'string' || typeof digits !== 'string' || typeof accept !== 'boolean') return no(400, 'phones-answer needs an id, the digits, and accept true or false')
    if (name !== undefined && typeof name !== 'string') return no(400, 'name is text')
    let grant: PhoneGrant | null = null
    if (accept) {
      const g = await granted(args.grant)
      if ('status' in g) return g
      grant = g
    }
    const r = await d.phones.answer(grant ? { id, digits, accept: true, grant, ...(name ? { name } : {}) } : { id, digits, accept: false })
    if (r.ok) {
      d.close(r.conns, 'PHONE_GRANT_CHANGED')
      return ok(r.phone === null ? { refused: true } : { phone: row(r.phone) })
    }
    if (r.reason === 'digits') return no(409, 'those are not the digits on the phone; compare them again, and refuse the phone if they differ', 'PHONE_DIGITS')
    if (r.reason === 'not-asked') return no(409, 'no phone is asking to pair now', 'PHONE_NOT_ASKED')
    if (r.reason === 'left') return no(409, 'the phone went away before it was paired', 'PHONE_LEFT')
    return no(500, `the phone was not paired: phones.json could not be written: ${r.message ?? ''}`)
  }

  const change = async (id: string, args: Record<string, unknown>): Promise<Answer> => {
    const { name, grant } = args
    if (name === undefined && grant === undefined) return no(400, 'phones-set needs a name or a grant')
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) return no(400, 'name is text')
    if (grant !== undefined && (typeof grant !== 'object' || grant === null)) return no(400, 'grant is an object')
    const was = row(id)
    if (!was) return no(404, `unknown phone: ${id}`)
    const g = grant === undefined ? undefined : await granted({ ...was.grant, ...grant }, was.grant.projects)
    if (g && 'status' in g) return g
    const r = await d.phones.set(id, { ...(name !== undefined ? { name } : {}), ...(g ? { grant: g } : {}) })
    if (!r.found) return no(404, `unknown phone: ${id}`)
    d.close(r.conns, 'PHONE_GRANT_CHANGED')
    if (g) d.log(`remote: what phone ${id} may do was changed`)
    const { saveError } = await r.saved
    return saveError === undefined ? ok({ phone: row(id) }) : unsaved('changed', saveError)
  }

  const revoke = async (id: string): Promise<Answer> => {
    const name = row(id)?.name
    const r = await d.phones.revoke(id)
    d.close(r.conns, 'PHONE_NOT_PAIRED')
    if (!r.found) return no(404, `unknown phone: ${id}`)
    d.log(`remote: phone ${id} was removed`)
    const { saveError } = await r.saved
    return saveError === undefined ? ok({ removed: true, id, name }) : unsaved('removed', saveError)
  }

  return async (cmd, args) => {
    // A Host that just started reads the file still: it would answer that no phone is paired
    await d.phones.loading()
    const unread = d.phones.unread()
    if (unread !== null) return no(500, `the paired phones cannot be read; it is tried again: phones.json: ${unread}`, 'PHONE_FAILED')
    if (cmd === 'phones-status')
      return ok({
        on: d.on(),
        gateway: d.gateway(),
        at: d.at(),
        name: d.self()?.displayName ?? null,
        offer: d.phones.current(),
        phones: d.phones.list(),
        projects: await d.projects(),
        unsaved: d.phones.health().unsaved
      } satisfies PhonesStatus)
    if (cmd === 'phones-offer') return offer()
    if (cmd === 'phones-answer') return await answer(args)
    const { id, seen, waitMs } = args
    if (typeof id !== 'string' || id === '') return no(400, `${cmd} needs an id`)
    if (cmd === 'phones-offer-wait') {
      const ms = typeof waitMs === 'number' && waitMs >= 0 ? Math.min(waitMs, WAIT_MS) : WAIT_MS
      return ok(await d.phones.waitOffer(id, (typeof seen === 'string' ? seen : 'waiting') as PhoneOfferState['state'], ms))
    }
    if (cmd === 'phones-offer-cancel') {
      d.phones.cancelOffer(id)
      return ok({ cancelled: true })
    }
    return cmd === 'phones-set' ? await change(id, args) : await revoke(id)
  }
}
