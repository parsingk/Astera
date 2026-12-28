// Settings › Remote's connect card as steps (remote workspace screens design §1.3): the form, a server key to choose,
// Remote to turn on, the result, or one card per failure. Pure: the card keeps a step and a request id, sends
// connectRequest's request, and hands the answer to nextStep.
import type { RemoteAddAnswer, RemoteAddRequest } from '../../../core/types'
import { destinationHost } from '../../../core/remote/sshDestination'

export interface ConnectForm {
  method: 'ssh' | 'pair'
  destination: string
  name: string
  fullControl: boolean
  remoteCommand: string
  pairing: string
}
export type HostKeyFingerprint = { type: string; fingerprint: string }
/** Each failure with a card of its own (artboard 4); the rest share the general card with the CLI's message. */
export type FailureKind =
  | 'ssh-dns'
  | 'ssh-network'
  | 'ssh-auth'
  | 'not-installed'
  | 'ssh-forwarding-refused'
  | 'cli-protocol'
  | 'ssh-missing'
  | 'remote-elsewhere'
  | 'general'
export type ConnectStep =
  | { kind: 'form' }
  | { kind: 'connecting'; id: number; startedAt: number; sent: { hostKey?: string; newHostKey?: boolean; start?: boolean } }
  /** `changed` without fingerprints: the key changed and the person has not asked to see the new ones yet. */
  | { kind: 'hostKey'; changed: boolean; fingerprints: HostKeyFingerprint[] | null; chosen: string | null }
  | { kind: 'remoteOff' }
  | { kind: 'done'; runtime: Record<string, unknown>; seconds: number }
  | { kind: 'failed'; failure: FailureKind; code: string; message: string; listen?: string }

/** The request for the form and the choices made since: a name left empty is the destination's host (§1.3). */
export function connectRequest(form: ConnectForm, extra: { hostKey?: string; newHostKey?: boolean; start?: boolean }): RemoteAddRequest {
  const name = form.name.trim()
  if (form.method === 'pair') return { pair: form.pairing.trim(), ...(name !== '' && { name }) }
  const destination = form.destination.trim()
  const remoteCommand = form.remoteCommand.trim()
  return {
    name: name !== '' ? name : destinationHost(destination),
    ssh: {
      destination,
      ...(form.fullControl && { fullControl: true }),
      ...(remoteCommand !== '' && { remoteCommand }),
      ...(extra.hostKey !== undefined && { hostKey: extra.hostKey }),
      ...(extra.newHostKey === true && { newHostKey: true }),
      ...(extra.start === true && { start: true })
    }
  }
}

const OWN_CARD: ReadonlySet<string> = new Set(['ssh-dns', 'ssh-network', 'ssh-auth', 'not-installed', 'ssh-forwarding-refused', 'cli-protocol', 'ssh-missing'])

/** Which card a refusal gets: a Remote off with another address saved there is remote-elsewhere. */
export function failureKind(answer: { reason?: string; listen?: string }): FailureKind {
  if (answer.reason === 'remote-off' && answer.listen !== undefined) return 'remote-elsewhere'
  return answer.reason !== undefined && OWN_CARD.has(answer.reason) ? (answer.reason as FailureKind) : 'general'
}

/** Where an answer leads. Only the answer to the request in flight counts: one that lands after the person went back,
 *  or to an earlier request, changes nothing. */
export function nextStep(current: ConnectStep, id: number, answer: RemoteAddAnswer, now: number): ConnectStep {
  if (current.kind !== 'connecting' || current.id !== id) return current
  if (answer.ok) return { kind: 'done', runtime: answer.runtime, seconds: Math.floor((now - current.startedAt) / 1000) }
  // ed25519 first, the rest as the server offers them (§1.3): the command to check on the server reads the ed25519 key
  const offered = answer.fingerprints ?? []
  const fingerprints = offered.length > 0 ? [...offered.filter((f) => f.type === 'ssh-ed25519'), ...offered.filter((f) => f.type !== 'ssh-ed25519')] : null
  if (answer.reason === 'ssh-host-key-unknown' && fingerprints) return { kind: 'hostKey', changed: false, fingerprints, chosen: null }
  if (answer.reason === 'ssh-host-key-changed') {
    if (fingerprints) return { kind: 'hostKey', changed: true, fingerprints, chosen: null }
    if (current.sent.newHostKey !== true) return { kind: 'hostKey', changed: true, fingerprints: null, chosen: null }
  }
  if (answer.reason === 'remote-off' && answer.listen === undefined) return { kind: 'remoteOff' }
  return {
    kind: 'failed',
    failure: failureKind(answer),
    code: answer.code,
    message: answer.message,
    ...(answer.listen !== undefined && { listen: answer.listen })
  }
}

export type CheckRow = { id: string; status: 'ok' | 'warn' | 'fail' | 'skipped'; fix?: string }
const STATUSES: ReadonlySet<string> = new Set(['ok', 'warn', 'fail', 'skipped'])
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The server's checks a start brought back, and the commands to run there next; what is not well formed is left out. */
export function checkRows(runtime: Record<string, unknown>): { checks: CheckRow[]; nextSteps: string[] } {
  const server = isObject(runtime.server) ? runtime.server : {}
  const raw = Array.isArray(server.checks) ? server.checks : []
  const checks: CheckRow[] = raw
    .filter((c): c is Record<string, unknown> => isObject(c) && typeof c.id === 'string' && typeof c.status === 'string' && STATUSES.has(c.status))
    .map((c) => ({ id: c.id as string, status: c.status as CheckRow['status'], ...(typeof c.fix === 'string' && c.fix !== '' && { fix: c.fix }) }))
  const nextSteps = Array.isArray(runtime.nextSteps) ? runtime.nextSteps.filter((s): s is string => typeof s === 'string' && s !== '') : []
  return { checks, nextSteps }
}
