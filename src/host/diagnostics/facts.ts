// What a diagnostic file's report says of this computer (remote logs and diagnosis design §5.5), gathered part by part:
// one that cannot be read says why and costs no other. The profile's own files are read here; what only a running Host or
// only the command line knows is handed in, so both make the same report.
import os from 'node:os'
import path from 'node:path'
import type { Part, ReportFacts } from '../../core/diagnostics/report'
import type { ScrubNames } from '../../core/diagnostics/scrub'
import { computersOpen, phonesOpen, readRemoteSettings } from '../../core/remote/settings'
import type { InternetCheck } from '../../core/runtime/internet'
import type { StatusCheck } from '../../core/runtime/statusChecks'
import { readSettingsSummary } from '../../core/settings/headlessSettings'
import { pluginsRoot, readRegistry } from '../plugins/registry'

type Given<K extends keyof ReportFacts> = () => Promise<Exclude<ReportFacts[K], { error: string }>>

/** An address only this computer reaches. */
const ownAddress = (listen: string): boolean => listen === 'localhost' || listen === '::1' || /^127\./.test(listen)

async function part<T>(read: () => Promise<T>): Promise<Part<T>> {
  try {
    return await read()
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

export async function gatherFacts(
  d: {
    profileDir: string
    madeBy: ReportFacts['madeBy']
    astera: Given<'astera'>
    /** When the Host started, or null when none says it. */
    startedAt: string | null
    memory(): Promise<{ total: number; available: number } | null>
    disk(): Promise<{ free: number; total: number } | null>
    checks(): Promise<StatusCheck[]>
    tools: Given<'tools'>
    /** How many computers are paired, null when it cannot be told. */
    paired(): Promise<number | null>
    limits: Given<'limits'>
    /** Null where nobody can say: no Host. */
    counts: Given<'counts'> | null
  },
  network: readonly InternetCheck[]
): Promise<ReportFacts> {
  const [astera, memory, disk, checks, tools, settings, remote, limits, counts, plugins] = await Promise.all([
    part(d.astera),
    d.memory().catch(() => null),
    d.disk().catch(() => null),
    part(async () => [...(await d.checks()), ...network]),
    part(d.tools),
    part(() => readSettingsSummary(path.join(d.profileDir, 'app-settings.json'))),
    part(async () => {
      const s = await readRemoteSettings(d.profileDir)
      return { enabled: computersOpen(s), ...(phonesOpen(s) ? { phones: true } : {}), port: s.port, beyond: phonesOpen(s) || !ownAddress(s.listen), paired: await d.paired().catch(() => null) }
    }),
    part(d.limits),
    d.counts === null ? null : part(d.counts),
    part(async () => (await readRegistry(pluginsRoot(d.profileDir))).map((p) => ({ id: p.id, version: p.version, state: p.enabled ? 'on' : 'off' })))
  ])
  const cpus = os.cpus()
  return {
    madeBy: d.madeBy,
    astera,
    machine: {
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
      node: process.versions.node,
      cpu: cpus[0]?.model.trim() || 'unknown processor',
      cores: cpus.length,
      memory,
      disk: disk && { free: disk.free, total: disk.total }
    },
    host: d.startedAt === null ? null : { startedAt: d.startedAt },
    checks,
    tools,
    settings,
    remote,
    limits,
    counts,
    plugins
  }
}

/** Who and where this is, for the file to leave out. `displayName`: what Remote calls this computer, which is its name
 *  unless a person chose another. */
/** The login name; a uid with no passwd entry (some containers) has none. */
export const loginName = (of: () => { username: string } = os.userInfo): string => {
  try {
    return of().username
  } catch {
    return ''
  }
}

export function scrubNamesHere(a: { home: string; user: string; hostname: string; displayName: string | null; platform: NodeJS.Platform }): Omit<ScrubNames, 'accounts'> {
  const names = [a.hostname, a.hostname.split('.')[0], a.displayName ?? '']
  return { home: a.home, user: a.user, computers: [...new Set(names.map((n) => n.trim()).filter((n) => n !== ''))], windows: a.platform === 'win32' }
}
