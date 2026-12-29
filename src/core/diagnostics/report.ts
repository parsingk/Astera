// `report.txt` in a diagnostic file (remote logs and diagnosis design §5.5): what somebody helping would ask first, in
// English, since it is read by whoever helps. Each part is read by itself, so one that failed says why and the rest stands.
import { LIMIT_KEYS, type RuntimeLimits } from '../remote/limits'
import { gbFigure } from '../remote/overview'
import type { StatusCheck } from '../runtime/statusChecks'

export type Part<T> = T | { error: string }

export interface ReportFacts {
  /** `why`: why the command line made it when it was not the Host. */
  madeBy: { by: 'host' | 'cli'; why?: string }
  /** `running` null: no Host said its version. */
  astera: Part<{ running: string | null; installed: string; kind: string }>
  machine: Part<{
    platform: string
    release: string
    arch: string
    node: string
    cpu: string
    cores: number
    memory: { total: number; available: number } | null
    disk: { free: number; total: number } | null
  }>
  host: Part<{ startedAt: string }> | null
  /** With their sentences, the internet's too. */
  checks: Part<Array<Omit<StatusCheck, 'id'> & { id: string }>>
  tools: Part<Array<{ name: string; version: string | null }>>
  settings: Part<{ permissionMode: string; jobContinuity: boolean }>
  /** `enabled`: for computers; `phones`: for phones. `beyond`: it listens on more than this computer's own address. */
  remote: Part<{ enabled: boolean; phones?: boolean; port: number; beyond: boolean; paired: number | null }>
  limits: Part<RuntimeLimits> | null
  counts: Part<{ jobs: number; sessions: number; runs: number; terminals: number | null }> | null
  plugins: Part<Array<{ id: string; version: string; state: string }>>
}

const failed = <T>(p: Part<T>): p is { error: string } => typeof p === 'object' && p !== null && !Array.isArray(p) && typeof (p as { error?: unknown }).error === 'string'
const gb = (bytes: number): string => `${gbFigure(bytes)} GB`
const span = (ms: number): string => {
  const min = Math.max(0, Math.floor(ms / 60_000))
  const [d, h, m] = [Math.floor(min / 1440), Math.floor((min % 1440) / 60), min % 60]
  return d > 0 ? `${d} d ${h} h` : h > 0 ? `${h} h ${m} min` : `${m} min`
}

export function reportText(f: ReportFacts, at: Date): string {
  const out: string[] = ['Astera diagnostic report', '']
  const say = (name: string, value: string): void => void out.push(`${`${name}:`.padEnd(12)} ${value}`)
  /** One part under its name: its lines, or why there are none. */
  const part = <T>(name: string, p: Part<T> | null, none: string, lines: (v: T) => string): void =>
    say(name, p === null ? none : failed(p) ? `could not be read (${p.error})` : lines(p))
  const list = <T>(name: string, p: Part<T[]>, line: (v: T) => string): void => {
    out.push('', `${name}${failed(p) ? `: could not be read (${p.error})` : p.length === 0 ? ': none' : ''}`)
    if (!failed(p)) for (const x of p) out.push(line(x))
  }

  say('Made', `${at.toISOString()} by ${f.madeBy.by === 'host' ? 'the running Host' : `the command line${f.madeBy.why ? `: ${f.madeBy.why}` : ''}`}`)
  part('Astera', f.astera, '', (a) => `${a.running === null ? 'no Host answered' : `${a.running} running`}, ${a.installed} installed (${a.kind})`)
  part('Host', f.host, 'none answered', (h) => `running for ${span(at.getTime() - Date.parse(h.startedAt))}, since ${h.startedAt}`)
  part('System', f.machine, '', (m) => `${m.platform} ${m.release} ${m.arch}, Node ${m.node}`)
  part('Hardware', f.machine, '', (m) =>
    [
      `${m.cpu}, ${m.cores} cores`,
      m.memory ? `memory ${gb(m.memory.available)} free of ${gb(m.memory.total)}` : 'memory not read',
      m.disk ? `disk ${gb(m.disk.free)} free of ${gb(m.disk.total)}` : 'disk not read'
    ].join('; ')
  )
  part('Settings', f.settings, '', (s) => `permission mode ${s.permissionMode}, Job Continuity ${s.jobContinuity ? 'on' : 'off'}`)
  part('Remote', f.remote, '', (r) => {
    const where = `port ${r.port}, ${r.beyond ? 'listens beyond this computer' : 'listens on this computer only'}`
    if (r.enabled) return `on, ${where}, ${r.paired === null ? 'pairings not read' : `${r.paired} paired`}${r.phones ? '; phones too' : ''}`
    return r.phones ? `off for computers, on for phones: ${where}` : 'off'
  })
  part('Limits', f.limits, 'not known', (l) => LIMIT_KEYS.map((k) => `${k} ${l[k]}`).join(', '))
  part('Running', f.counts, 'not known', (c) => `${c.jobs} Jobs, ${c.sessions} sessions, ${c.runs} runs${c.terminals === null ? '' : `, ${c.terminals} terminals`}`)
  list('Checks', f.checks, (c) => `  [${c.status}] ${c.id}: ${c.message}${c.fix ? `\n         fix: ${c.fix}` : ''}`)
  list('Tools', f.tools, (t) => `  ${t.name}${t.version === null ? ': not found' : ` ${t.version}`}`)
  list('Plugins', f.plugins, (p) => `  ${p.id} ${p.version} ${p.state}`)
  return `${out.join('\n')}\n`
}
