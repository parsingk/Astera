// The logs and the diagnostic file of this computer without a Host (remote logs and diagnosis design §5.8): the same
// service the Host has, given what this process can read and what `runtime status` says.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readAccountEntries } from '../../core/accounts/accountsFile'
import { providerOf } from '../../core/providers/meta'
import { limitsOf } from '../../core/remote/limits'
import { readRemoteSettings } from '../../core/remote/settings'
import type { SignInAccount } from '../../core/runtime/signIns'
import type { StatusCheck } from '../../core/runtime/statusChecks'
import { toolVersionsHere } from '../../core/runtime/toolVersions'
import { cliVersionProbe } from '../../core/sessions/cliVersion'
import { gatherFacts, scrubNamesHere } from '../../host/diagnostics/facts'
import { createDiagnosticsService, type DiagnosticsService } from '../../host/diagnostics/service'

/** The folders of the registered projects, from the state file alone: with no Host nobody else says them. */
export async function projectRootsOf(profileDir: string): Promise<string[]> {
  try {
    const state = JSON.parse(await fs.readFile(path.join(profileDir, 'orchestration.json'), 'utf8')) as { projects?: unknown }
    return (Array.isArray(state.projects) ? state.projects : []).flatMap((p: { path?: unknown } | null) => (typeof p?.path === 'string' ? [p.path] : []))
  } catch {
    return []
  }
}

/** The login name; a uid with no passwd entry (some containers) has none. */
const loginName = (): string => {
  try {
    return os.userInfo().username
  } catch {
    return ''
  }
}

export function localDiagnostics(d: {
  profileDir: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  /** Why the Host does not make the file. */
  why: string
  /** What `astera runtime status` answers, its checks with their sentences. */
  status(): Promise<Record<string, unknown>>
  /** What Remote calls this computer. */
  displayName?(): Promise<string | null>
  tryAddress?(host: string): Promise<boolean>
}): DiagnosticsService {
  const accounts = async (): Promise<SignInAccount[]> =>
    (await readAccountEntries(path.join(d.profileDir, 'accounts.json'))).map((a) => ({ id: a.id, label: a.label, provider: providerOf(a), configDir: a.configDir }))
  let displayName: string | null = null
  const service = createDiagnosticsService({
    profileDir: d.profileDir,
    now: () => new Date(),
    env: () => d.env,
    accounts,
    roots: () => projectRootsOf(d.profileDir),
    names: () => scrubNamesHere({ home: os.homedir(), user: loginName(), hostname: os.hostname(), displayName, platform: d.platform }),
    ...(d.tryAddress ? { tryAddress: d.tryAddress } : {}),
    facts: async (network) => {
      // Asked once for the three parts that need it; each says by itself that it failed
      const status = d.status()
      status.catch(() => {})
      const text = (v: unknown): string | null => (typeof v === 'string' ? v : null)
      return gatherFacts(
        {
          profileDir: d.profileDir,
          madeBy: { by: 'cli', why: d.why },
          astera: async () => {
            const s = await status
            const install = (s.install ?? {}) as { kind?: unknown; version?: unknown }
            return { running: text(s.hostVersion), installed: text(install.version) ?? 'unknown', kind: text(install.kind) ?? 'unknown' }
          },
          startedAt: null,
          memory: async () => ({ total: os.totalmem(), available: os.freemem() }),
          disk: () => fs.statfs(d.profileDir).then((s) => ({ free: s.bavail * s.bsize, total: s.blocks * s.bsize })),
          checks: async () => ((await status).checks as StatusCheck[] | undefined) ?? [],
          tools: toolVersionsHere({ platform: d.platform, env: () => d.env, accounts, cli: cliVersionProbe(d.platform) }),
          paired: async () => {
            const clients = (await status).clients
            return Array.isArray(clients) ? clients.length : null
          },
          limits: async () => limitsOf((await readRemoteSettings(d.profileDir)).limits),
          counts: null
        },
        network
      )
    }
  })
  return {
    ...service,
    diagnose: async (o) => {
      displayName = (await d.displayName?.().catch(() => null)) ?? null
      return service.diagnose(o)
    }
  }
}
