// `astera phones on | off | status | pair | approve | set | revoke` (Mobile M1 design §11): what Settings › Phones does, from a
// shell, and the only way on a computer with no screen. Turning them on writes remote-runtime.json as `astera runtime start`
// does; the rest is the Host's (host/phoneAdmin.ts). Every part is a person's: the Host refuses an agent too.
import { encode } from 'uqr'
import { isLocalListen, listenForPhones } from '../core/remote/addresses'
import { PHONE_ACTIONS } from '../core/remote/phoneGrant'
import { phonesOpen, type RemoteSettings } from '../core/remote/settings'
import type { HostCommandResult } from './host'
import { agentRefusal, answered, bringUp, failure, type RuntimeCommandDeps } from './runtime/commands'

export interface PhonesDeps extends RuntimeCommandDeps {
  /** This computer's private addresses, in the order the system lists them. */
  privateAddresses(): string[]
  /** To the person's terminal (stderr): the code, which must not be in the answer a script or a log keeps. */
  say(text: string): void
}

const POLL_MS = 250
const READY_WAIT_MS = 10_000
/** Longer than the Host holds one `phones-offer-wait` (25 s). */
const WAIT_TIMEOUT_MS = 40_000

const OLDER = 'the Host that runs is from an Astera before phones; run `astera host stop`, then this command again'
const NOT_ASKING = 'no phone is asking to pair now; run `astera phones pair` and read the code it shows with the phone'

/** A QR code for a terminal: half blocks, two rows to a line. Black and white are named (256 colours), so a dark theme does
 *  not turn it inside out, which some phones cannot read; and the white edge the code needs is part of it. */
export function terminalQr(text: string): string {
  const { data } = encode(text, { ecc: 'M', border: 4 })
  const lines: string[] = []
  for (let y = 0; y < data.length; y += 2) {
    const cells = data[y].map((top, x) => (top ? (data[y + 1]?.[x] ? '█' : '▀') : data[y + 1]?.[x] ? '▄' : ' '))
    lines.push(`\u001b[38;5;16;48;5;231m${cells.join('')}\u001b[0m`)
  }
  return lines.join('\n')
}

type Project = { id: string; name: string }
type Status = { offer?: ({ id: string; state: string } & Record<string, unknown>) | null; projects?: Project[]; gateway?: { state?: string } }

const wordsOf = (v: string): string[] => v.split(',').map((w) => w.trim()).filter((w) => w !== '')

/** The grant's parts the flags name, or why one is none. */
function grantArgs(args: Record<string, unknown>, projects: Project[]): { grant: Record<string, unknown> } | { problem: string } {
  const grant: Record<string, unknown> = {}
  if (args.project !== undefined) {
    if (typeof args.project !== 'string' || wordsOf(args.project).length === 0) return { problem: '--project needs the id or the name of a project, or several with commas between' }
    const ids: string[] = []
    for (const word of wordsOf(args.project)) {
      const named = projects.filter((p) => p.name === word)
      const id = projects.find((p) => p.id === word)?.id ?? (named.length === 1 ? named[0].id : undefined)
      if (id === undefined) return { problem: named.length > 1 ? `several projects are named ${word}; give the id` : `no project is ${word} (astera projects list)` }
      ids.push(id)
    }
    grant.projects = ids
  }
  if (args.allow !== undefined) {
    const words = typeof args.allow === 'string' ? wordsOf(args.allow) : []
    const none = words.length === 1 && words[0] === 'none'
    if (words.length === 0 || (!none && words.some((w) => !(PHONE_ACTIONS as readonly string[]).includes(w)))) return { problem: `--allow is any of ${PHONE_ACTIONS.join(', ')} with commas between, or none` }
    grant.actions = none ? [] : words
  }
  return { grant }
}

export async function runPhonesCommand(cmd: string, args: Record<string, unknown>, d: PhonesDeps): Promise<HostCommandResult> {
  if (d.agentSession) return agentRefusal(cmd)
  /** One command of the Host's, as this command's result. A Host that is not there is said by `down`. */
  const ask = async (name: string, more: Record<string, unknown> = {}, o: { start?: boolean; timeoutMs?: number } = {}): Promise<HostCommandResult | 'down'> => {
    const r = await d.hostCall(name, more, { start: o.start === true, ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) })
    if ('down' in r) return 'down'
    if ('error' in r) return { ok: false, error: r.error }
    return r.status === 501 ? failure('VERSION_MISMATCH', OLDER) : answered(r)
  }
  const orDown = (r: HostCommandResult | 'down'): HostCommandResult => (r === 'down' ? failure('HOST_NOT_RUNNING', 'no Host is running for this profile; run `astera phones on` first') : r)

  switch (cmd) {
    case 'phones-on':
      return await turnOn(args, d, ask)
    case 'phones-off': {
      const s = await d.writeSettings({ phones: false })
      const r = await ask('runtime-reload')
      if (r !== 'down' && !r.ok) return r
      return { ok: true, body: { phones: false, enabled: s.enabled, listen: s.listen, port: s.port, host: r === 'down' ? 'not running' : 'running' } }
    }
    case 'phones-status': {
      const s = await d.readSettings()
      const at = { ...(s.phonesListen !== undefined ? { listen: s.phonesListen } : {}), port: s.port }
      const r = await ask(cmd)
      if (r === 'down') return { ok: true, body: { on: phonesOpen(s), ...at, host: 'not running' } }
      return r.ok ? { ok: true, body: { ...r.body, ...at, host: 'running' } } : r
    }
    case 'phones-pair':
      return await pair(d, ask)
    case 'phones-approve': {
      const digits = String(args.digits ?? '').replace(/[\s-]/g, '')
      if (!/^\d{6}$/.test(digits)) return failure('INVALID_ARGUMENTS', 'phones approve needs the six digits the phone shows')
      const now = orDown(await ask('phones-status'))
      if (!now.ok) return now
      const { offer, projects = [] } = now.body as Status
      if (offer?.state !== 'asked') return failure('CONFLICT', NOT_ASKING)
      if (args.project === undefined)
        return failure('INVALID_ARGUMENTS', `--project says which projects the phone may see: ${projects.map((p) => `${p.id} (${p.name})`).join(', ') || 'this Astera has none yet (astera projects add)'}`)
      const g = grantArgs(args, projects)
      if ('problem' in g) return failure('INVALID_ARGUMENTS', g.problem)
      if (args.namesOnly !== undefined && args.namesOnly !== true) return failure('INVALID_ARGUMENTS', '--names-only takes no value here')
      return orDown(
        await ask('phones-answer', {
          id: offer.id,
          digits,
          accept: true,
          grant: { ...g.grant, namesOnly: args.namesOnly === true },
          ...(typeof args.name === 'string' ? { name: args.name } : {})
        })
      )
    }
    case 'phones-set': {
      if (typeof args.id !== 'string' || args.id === '') return failure('INVALID_ARGUMENTS', 'phones set needs --id <phone> (from `astera phones status`)')
      if (args.namesOnly !== undefined && args.namesOnly !== 'on' && args.namesOnly !== 'off') return failure('INVALID_ARGUMENTS', '--names-only is on or off')
      const now = orDown(await ask('phones-status'))
      if (!now.ok) return now
      const g = grantArgs(args, (now.body as Status).projects ?? [])
      if ('problem' in g) return failure('INVALID_ARGUMENTS', g.problem)
      const grant = { ...g.grant, ...(args.namesOnly !== undefined ? { namesOnly: args.namesOnly === 'on' } : {}) }
      if (args.name === undefined && Object.keys(grant).length === 0) return failure('INVALID_ARGUMENTS', 'phones set needs what to change: --name, --project, --allow or --names-only')
      return orDown(await ask(cmd, { id: args.id, ...(args.name !== undefined ? { name: args.name } : {}), ...(Object.keys(grant).length > 0 ? { grant } : {}) }))
    }
    case 'phones-revoke':
      if (typeof args.id !== 'string' || args.id === '') return failure('INVALID_ARGUMENTS', 'phones revoke needs --id <phone> (from `astera phones status`)')
      return orDown(await ask(cmd, { id: args.id }))
    default:
      return failure('INVALID_ARGUMENTS', `unknown phones command: ${cmd}`)
  }
}

type Ask = (name: string, more?: Record<string, unknown>, o?: { start?: boolean; timeoutMs?: number }) => Promise<HostCommandResult | 'down'>

async function turnOn(args: Record<string, unknown>, d: PhonesDeps, ask: Ask): Promise<HostCommandResult> {
  const patch: Partial<RemoteSettings> = { phones: true }
  if (args.port !== undefined) {
    const port = Number(args.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return failure('INVALID_ARGUMENTS', '--port needs a whole number from 1 to 65535')
    patch.port = port
  }
  const here = d.privateAddresses()
  const s = await d.readSettings()
  if (s.shutDown === true) return failure('CONFLICT', 'this Runtime was shut down; `astera runtime start` turns it on again')
  if (args.listen !== undefined) {
    const listen = typeof args.listen === 'string' ? [...new Set(wordsOf(args.listen))] : []
    if (listen.length === 0 || listen.some((a) => isLocalListen(a) || a === '0.0.0.0' || a === '::'))
      return failure('INVALID_ARGUMENTS', `--listen needs an address of this computer that a phone can reach, or several with commas between${here.length > 0 ? `: ${here.join(',')}` : ''}`)
    patch.phonesListen = listen
  } else {
    const listen = listenForPhones(s, here)
    if (listen.length === 0) return failure('CONFLICT', 'this computer has no address a phone can reach; connect it to the phone’s Wi-Fi, or to Tailscale on both, and run this again')
    patch.phonesListen = listen
  }
  // A Host from before phones would open nothing for them and never say so
  const older = await ask('phones-status')
  if (older !== 'down' && !older.ok) return older
  const r = await bringUp(d, patch, 'phones')
  if (!r.ok) return r
  return { ok: true, body: { phones: true, enabled: s.enabled, ...r.body } }
}

async function pair(d: PhonesDeps, ask: Ask): Promise<HostCommandResult> {
  if (!phonesOpen(await d.readSettings())) return failure('CONFLICT', 'phones are not let in on this computer; run `astera phones on` first')
  // The Host may be starting for this very command: its Gateway listens a moment later
  for (let waited = 0; ; waited += POLL_MS) {
    const now = await ask('phones-status', {}, { start: true })
    if (now === 'down') return failure('HOST_NOT_RUNNING', 'a Host could not be started for this profile')
    if (!now.ok) return now
    const state = (now.body as Status).gateway?.state
    if (state === 'ready' || state === 'failed' || waited >= READY_WAIT_MS) break
    await d.sleep(POLL_MS)
  }
  const made = await ask('phones-offer')
  if (made === 'down') return failure('HOST_NOT_RUNNING', 'the Host went away')
  if (!made.ok) return made
  const { id, text, expiresAt } = made.body as { id: string; text: string; expiresAt: string }
  d.say(
    [
      'Open Astera on the phone, choose to add a computer, and read this code:',
      '',
      terminalQr(text),
      '',
      `Or paste this there: ${text}`,
      `It works once, until ${new Date(expiresAt).toLocaleTimeString('en-GB')}. Waiting for the phone...`
    ].join('\n')
  )
  for (;;) {
    const r = await ask('phones-offer-wait', { id, seen: 'waiting' }, { timeoutMs: WAIT_TIMEOUT_MS })
    if (r === 'down') return failure('HOST_NOT_RUNNING', 'the Host went away while the phone was waited for')
    if (!r.ok) return r
    const { state, name, platform, digits, until } = r.body as Record<string, unknown>
    if (state === 'waiting') continue
    if (state === 'asked') {
      const now = await ask('phones-status')
      const projects = now !== 'down' && now.ok ? ((now.body as Status).projects ?? []) : []
      return { ok: true, body: { name, ...(platform ? { platform } : {}), digits, until, projects } }
    }
    if (state === 'expired') return failure('TIMEOUT', 'no phone read the code in time; run `astera phones pair` for a new one')
    return failure('CONFLICT', 'the code was taken back, or a newer one took its place')
  }
}
