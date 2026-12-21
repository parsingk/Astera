// What Settings › Remote's connect card asks of `runtimes add`, and what it hears back (remote workspace screens design
// §1.1). The request comes from the renderer, so its shape is checked here, and only the arguments the card has a
// control for reach the CLI: never `replace`, which would let another Runtime key take a paired Runtime's place (§1.2).
import type { RemoteAddAnswer } from '../../core/types'
import type { Result } from '../../cli/runtimes'

type Invalid = { code: 'INVALID_ARGUMENTS'; message: string }
const invalid = (message: string): Invalid => ({ code: 'INVALID_ARGUMENTS', message })
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const BAD = Symbol('bad')
/** A string that says something once trimmed, undefined when absent or blank, BAD when it is not a string. */
const text = (v: unknown): string | undefined | typeof BAD => (v === undefined ? undefined : typeof v === 'string' ? (v.trim() === '' ? undefined : v.trim()) : BAD)
/** True only when set, BAD when it is not a boolean. */
const flag = (v: unknown): boolean | typeof BAD => (v === undefined ? false : typeof v === 'boolean' ? v : BAD)

/** Whether addArgs refused: its arguments never carry a `code`. */
export const refusedAdd = (a: Record<string, unknown> | Invalid): a is Invalid => 'code' in a

/** The CLI arguments of `runtimes add` for the card's request, or why it is refused. */
export function addArgs(req: unknown): Record<string, unknown> | Invalid {
  if (!isObject(req)) return invalid('adding a Runtime needs a pairing string or an SSH destination')
  const known = new Set(['pair', 'name', 'ssh'])
  const extra = Object.keys(req).find((k) => !known.has(k))
  if (extra !== undefined) return invalid(`adding a Runtime does not take ${extra}`)
  const name = text(req.name)
  if (name === BAD) return invalid('a name is text')
  const named = name !== undefined ? { name } : {}
  if ((req.pair === undefined) === (req.ssh === undefined)) return invalid('adding a Runtime needs a pairing string or an SSH destination, not both')
  if (req.pair !== undefined) {
    const pair = text(req.pair)
    if (pair === BAD || pair === undefined) return invalid('a pairing string is needed')
    return { pair, ...named }
  }
  const ssh = req.ssh
  if (!isObject(ssh)) return invalid('an SSH destination is needed')
  const destination = text(ssh.destination)
  if (destination === BAD || destination === undefined) return invalid('an SSH destination is needed')
  const hostKey = text(ssh.hostKey)
  const remoteCommand = text(ssh.remoteCommand)
  const newHostKey = flag(ssh.newHostKey)
  const start = flag(ssh.start)
  const fullControl = flag(ssh.fullControl)
  if ([hostKey, remoteCommand, newHostKey, start, fullControl].includes(BAD)) return invalid('an SSH request has a value of the wrong kind')
  return {
    ssh: destination,
    ...named,
    ...(hostKey !== undefined && { hostKey }),
    ...(newHostKey === true && { replaceHostKey: true }),
    ...(start === true && { start: true }),
    ...(remoteCommand !== undefined && { remoteCommand }),
    ...(fullControl === true && { fullControl: true })
  }
}

/** The card's answer: the body on success; on a refusal its code and message, and of its details only the reason, the
 *  fingerprints the server offers and the address saved there, each only when it has the shape the card reads. */
export function addAnswer(r: Result): RemoteAddAnswer {
  if (r.ok) return { ok: true, runtime: isObject(r.body) ? r.body : {} }
  const d = isObject(r.error.details) ? r.error.details : {}
  const fps = d.fingerprints
  const fingerprints =
    Array.isArray(fps) && fps.length > 0 && fps.every((f) => isObject(f) && typeof f.type === 'string' && typeof f.fingerprint === 'string')
      ? fps.map((f) => ({ type: String(f.type), fingerprint: String(f.fingerprint) }))
      : undefined
  return {
    ok: false,
    code: r.error.code,
    message: r.error.message,
    ...(typeof d.reason === 'string' && { reason: d.reason }),
    ...(fingerprints && { fingerprints }),
    ...(typeof d.listen === 'string' && { listen: d.listen })
  }
}
