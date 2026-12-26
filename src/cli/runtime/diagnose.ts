// `astera runtime diagnose` (remote logs and diagnosis design §5.8): this computer's diagnostic file. The Host makes it
// when it can, since it knows how long it runs and what for; with no Host, an older one, or one that hangs, this process
// makes it and the file says why. The app runs it over SSH with `--stdout` for a remote whose Astera is off.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { parseDiagnostics, type DiagnosticsAnswer } from '../../core/diagnostics/types'
import type { CliError } from '../../core/orchestration/cliOutput'
import type { HostCommandResult } from '../host'

/** What the Host gets: it reads every log and tries the internet, five seconds an address. */
export const DIAGNOSE_HOST_WAIT_MS = 40_000

export interface DiagnoseDeps {
  agentSession: boolean
  cwd: string
  hostCall(cmd: string, args: Record<string, unknown>, o: { timeoutMs: number }): Promise<{ status: number; body: unknown } | { down: true } | { error: CliError }>
  /** The file as this process makes it; `why` goes into its report. */
  local(why: string, o: { allLogs: boolean }): Promise<DiagnosticsAnswer>
}

const failure = (code: CliError['code'], message: string): HostCommandResult => ({ ok: false, error: { code, message } })
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The Host's file, or why it is not to be had from it. */
async function fromHost(d: DiagnoseDeps, allLogs: boolean): Promise<DiagnosticsAnswer | { why: string }> {
  const r = await d.hostCall('runtime-diagnose', { allLogs }, { timeoutMs: DIAGNOSE_HOST_WAIT_MS })
  if ('down' in r) return { why: 'no Host is running' }
  if ('error' in r) return { why: r.error.code === 'TIMEOUT' ? `the Host did not answer in ${DIAGNOSE_HOST_WAIT_MS / 1000} s` : `the Host could not be asked (${r.error.message})` }
  if (r.status !== 200) return { why: `the running Host does not make one (${r.status}: ${String((r.body as { error?: unknown } | null)?.error ?? 'no reason')})` }
  return parseDiagnostics(r.body) ?? { why: 'the Host answered what cannot be read' }
}

export async function runDiagnose(args: { out?: string; allLogs?: boolean; stdout?: boolean }, d: DiagnoseDeps): Promise<HostCommandResult> {
  if (d.agentSession) return failure('PERMISSION_DENIED', 'astera runtime diagnose is for a person at their own shell, not an agent session')
  if (args.out !== undefined && typeof args.out !== 'string') return failure('INVALID_ARGUMENTS', '--out needs a value')
  if (args.stdout === true && args.out !== undefined) return failure('INVALID_ARGUMENTS', '--stdout writes no file, so --out does not go with it')
  const allLogs = args.allLogs === true
  const host = await fromHost(d, allLogs)
  let answer: DiagnosticsAnswer
  try {
    answer = 'why' in host ? await d.local(host.why, { allLogs }) : host
  } catch (e) {
    return failure('FAILED', `the diagnostic file could not be made: ${messageOf(e)}`)
  }
  if (args.stdout === true) return { ok: true, body: { ...answer } }

  const asked = path.resolve(d.cwd, args.out ?? '.')
  const folder = await fs.stat(asked).then((s) => s.isDirectory(), () => false)
  const file = folder ? path.join(asked, answer.name) : asked
  try {
    await fs.writeFile(file, Buffer.from(answer.base64, 'base64'), { flag: 'wx', mode: 0o600 })
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EEXIST'
      ? failure('CONFLICT', `${file} is there already and is not replaced; give another name with --out`)
      : failure('FAILED', `the diagnostic file could not be written: ${messageOf(e)}`)
  }
  return { ok: true, body: { file, size: answer.size, leftOut: answer.leftOut, ...('why' in host ? { madeBy: 'command line', why: host.why } : { madeBy: 'host' }) } }
}
