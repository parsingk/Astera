// A paired remote's logs and its diagnostic file, as the app asks for them (remote logs and diagnosis design §5.6, §5.7):
// over the link while its Astera answers, and by its own command line over SSH while that is off, which is when they are
// needed most. Both give the same answers. Every answer is another computer's, so each is read through its parser.
import { createHash } from 'node:crypto'
import { parseDiagnostics, parseLogList, parseLogPage, type DiagnosticsAnswer, type DiagnosticsReply, type LogAsk, type LogList, type LogPage } from '../../core/diagnostics/types'

/** A log is one short read; the file reads every log and tries the internet, and waits for a Host that hangs. */
const LOG_MS = 30_000
const DIAGNOSE_MS = 90_000
/** How often a remote read over SSH is asked over the link whether it is on again. */
const KNOCK_MS = 15_000
/** How long a remote whose Host did not answer in time is asked over SSH at once. */
const HUNG_MS = 60_000

export function createRemoteDiagnostics(d: {
  command(runtimeId: string, cmd: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }>
  /** Whether the last this app heard is that nothing listens on the remote's Gateway: its Astera is off. */
  isOff(runtimeId: string): boolean
  /** Asks the remote over the link and lets the answer be: only that says that its Astera is on again (`isOff`). */
  knock(runtimeId: string): void
  /** The remote's own `astera <args>` over the pairing's SSH route; refused, running nothing, without one or without full
   *  control. */
  ssh(runtimeId: string, args: readonly string[], o: { timeoutMs: number }): Promise<{ ok: true; data: unknown } | { ok: false; code: string; message: string }>
  /** Test injection. */
  now?(): number
}) {
  const now = d.now ?? Date.now
  const knocked = new Map<string, number>()
  const hungUntil = new Map<string, number>()
  const ask = async <T>(
    runtimeId: string,
    link: { cmd: string; args: Record<string, unknown> },
    ssh: { args: readonly string[]; timeoutMs: number },
    parse: (v: unknown) => T | null
  ): Promise<DiagnosticsReply<T>> => {
    const read = (v: unknown, over: 'link' | 'ssh'): DiagnosticsReply<T> => {
      const value = parse(v)
      return value === null ? { ok: false, code: 'FAILED', message: 'the remote answered something this app cannot read' } : { ok: true, value, over }
    }
    /** What the link said of a Host that did not answer in time: it stands when there is no other way to it. */
    let late: DiagnosticsReply<T> | null = null
    if (d.isOff(runtimeId)) {
      if (now() - (knocked.get(runtimeId) ?? -Infinity) >= KNOCK_MS) {
        knocked.set(runtimeId, now())
        d.knock(runtimeId)
      }
    } else if (now() >= (hungUntil.get(runtimeId) ?? -Infinity)) {
      const r = await d.command(runtimeId, link.cmd, link.args)
      if (r.status === 200) return read(r.body, 'link')
      const b = (typeof r.body === 'object' && r.body !== null ? r.body : {}) as { code?: unknown; error?: unknown; reason?: unknown }
      const said = { ok: false as const, code: typeof b.code === 'string' ? b.code : 'FAILED', message: typeof b.error === 'string' ? b.error : `status ${r.status}` }
      // Its Host hangs: its files, and its command line, are there all the same
      if (b.code === 'REMOTE_TIMEOUT') {
        hungUntil.set(runtimeId, now() + HUNG_MS)
        late = said
      }
      // Off since it was last heard: its files are still there
      else if (b.reason !== 'gateway-closed') return said
    }
    const r = await d.ssh(runtimeId, ssh.args, { timeoutMs: ssh.timeoutMs })
    if (r.ok) return read(r.data, 'ssh')
    if (late !== null && r.code === 'RUNTIME_SSH_ONLY') return late
    // The words its command line has for "no such command" and "no such log"
    if (r.code === 'INVALID_ARGUMENTS') return { ok: false, code: 'RUNTIME_CAPABILITY_MISSING', message: r.message }
    return { ok: false, code: r.code === 'NOT_FOUND' ? 'LOG_NOT_FOUND' : r.code, message: r.message }
  }

  const diagnose = (runtimeId: string, o: { allLogs: boolean }): Promise<DiagnosticsReply<DiagnosticsAnswer>> =>
    ask(
      runtimeId,
      { cmd: 'runtime-diagnose', args: { allLogs: o.allLogs } },
      { args: ['runtime', 'diagnose', '--stdout', '--json', ...(o.allLogs ? ['--all-logs'] : [])], timeoutMs: DIAGNOSE_MS },
      parseDiagnostics
    )
  return {
    logs: (runtimeId: string): Promise<DiagnosticsReply<LogList>> =>
      ask(runtimeId, { cmd: 'runtime-logs', args: {} }, { args: ['runtime', 'logs', '--list', '--json'], timeoutMs: LOG_MS }, parseLogList),
    log: (runtimeId: string, a: LogAsk & { name: string }): Promise<DiagnosticsReply<LogPage>> => {
      const at = a.before !== undefined ? (['--before', a.before] as const) : a.after !== undefined ? (['--after', a.after] as const) : []
      return ask(
        runtimeId,
        { cmd: 'runtime-log', args: { name: a.name, ...(a.before !== undefined ? { before: a.before } : {}), ...(a.after !== undefined ? { after: a.after } : {}) } },
        { args: ['runtime', 'logs', '--name', a.name, '--page', ...at, '--json'], timeoutMs: LOG_MS },
        parseLogPage
      )
    },
    diagnose,
    /** The file's own bytes, once they are the ones the answer's size and sum name. */
    async bytes(runtimeId: string, o: { allLogs: boolean }): Promise<DiagnosticsReply<Buffer>> {
      const r = await diagnose(runtimeId, o)
      if (!r.ok) return r
      const bytes = Buffer.from(r.value.base64, 'base64')
      if (bytes.length !== r.value.size || createHash('sha256').update(bytes).digest('hex') !== r.value.sha256)
        return { ok: false, code: 'FAILED', message: 'the file did not match its checksum' }
      return { ok: true, value: bytes, over: r.over }
    }
  }
}
export type RemoteDiagnostics = ReturnType<typeof createRemoteDiagnostics>
