// The logs of this computer, its diagnostic file and the internet check, over a real profile (remote logs and diagnosis
// design §5.3, §5.5, §5.9). The Host answers `runtime-logs`, `runtime-log`, `runtime-diagnose` and `runtime-network` with
// it; the command line answers the same with it where there is no Host. What only one of them knows is handed in.
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { foldPathCase } from '../../core/files/paths'
import { buildDiagnostics } from '../../core/diagnostics/build'
import type { ReportFacts } from '../../core/diagnostics/report'
import type { ScrubNames } from '../../core/diagnostics/scrub'
import type { DiagnosticsAnswer, LogAsk, LogList, LogPage } from '../../core/diagnostics/types'
import { createHider } from '../../core/log/hider'
import { listLogs, logFileOf } from '../../core/log/logFiles'
import { readLogPage } from '../../core/log/logPages'
import { flushAll } from '../../core/log/logWriter'
import type { OverviewCheck } from '../../core/remote/overview'
import { internetChecks, projectOnGitHub, shareTry, tryAddress, type InternetCheck } from '../../core/runtime/internet'
import { elsewhere, type SignInAccount } from '../../core/runtime/signIns'
import { profileSecretValues } from './secretValues'

export interface DiagnosticsService {
  logs(): Promise<LogList>
  logBytes(): Promise<number>
  /** Null for a name that is no log's, and for a log that has no file. */
  log(ask: LogAsk & { name: string }): Promise<LogPage | null>
  diagnose(o: { allLogs: boolean }): Promise<DiagnosticsAnswer>
  network(): Promise<{ checks: OverviewCheck[] }>
}

const readText = (p: string): Promise<string | null> => fs.readFile(p, 'utf8').catch(() => null)
/** What the computers paired with this one are called here (host/controllers.ts `clients.json`): the log says who asked. */
async function pairedNames(profileDir: string): Promise<string[]> {
  try {
    const kept = JSON.parse((await readText(path.join(profileDir, 'remote', 'clients.json'))) ?? '') as { clients?: unknown } | null
    return (Array.isArray(kept?.clients) ? kept.clients : []).flatMap((c: { name?: unknown } | null) => (typeof c?.name === 'string' && c.name.trim() !== '' ? [c.name.trim()] : []))
  } catch {
    return []
  }
}

export function createDiagnosticsService(d: {
  profileDir: string
  now(): Date
  /** The environment the agents get: which addresses they use, and the proxy on the way. */
  env(): NodeJS.ProcessEnv
  accounts(): Promise<readonly SignInAccount[]>
  /** The folders of the registered projects. */
  roots(): Promise<readonly string[]>
  /** Who and where this is, for the file to leave out. The accounts are added here. */
  names(): Omit<ScrubNames, 'accounts'>
  /** The report's facts, the internet's tries handed in to stand among the checks. */
  facts(network: InternetCheck[]): Promise<ReportFacts>
  tryAddress?(host: string): Promise<boolean>
}): DiagnosticsService {
  const roots = (): Promise<readonly string[]> => d.roots().catch(() => [])
  const accounts = (): Promise<readonly SignInAccount[]> => d.accounts().catch(() => [])
  const labels = async (): Promise<Parameters<typeof listLogs>[1]> => {
    // A language server's log is named by a hash of the folder it runs in (host/lsp/session.ts lspLogFile)
    const projects = new Map((await roots()).map((r) => [createHash('sha256').update(foldPathCase(r, process.platform)).digest('hex').slice(0, 8), path.basename(r)]))
    return {
      // A plugin's folder is its id with the one slash it may have made a plus (core/plugins/manifest.ts pluginFolderName)
      pluginLabel: (folder) => folder.replace('+', '/'),
      lspLabel: (server, hash) => {
        const project = projects.get(hash)
        return project === undefined ? null : `${server} · ${project}`
      }
    }
  }
  const tries = shareTry(async (): Promise<InternetCheck[]> => {
    const [list, projects] = await Promise.all([accounts(), roots()])
    const near = await Promise.all(list.map(async (a) => ((await elsewhere(a, { env: d.env(), readText })).address ? null : a.provider)))
    return internetChecks({
      providers: { claude: near.includes('claude'), codex: near.includes('codex') },
      github: await projectOnGitHub(projects, readText),
      tryAddress: d.tryAddress ?? ((host) => tryAddress(host, { env: d.env() }))
    })
  })

  return {
    logs: async () => listLogs(d.profileDir, await labels()),
    logBytes: async () => (await listLogs(d.profileDir)).total,
    async log(ask) {
      const file = logFileOf(d.profileDir, ask.name)
      if (file === null) return null
      // The writers' last lines wait in memory for a moment: whoever looks sees them too
      const [secrets] = await Promise.all([profileSecretValues(d.profileDir), flushAll()])
      const page = await readLogPage(file, { before: ask.before, after: ask.after, max: ask.max }, createHider(secrets.values))
      return page && { name: ask.name, ...page, ...(secrets.unchecked.length > 0 ? { unchecked: secrets.unchecked } : {}) }
    },
    async diagnose({ allLogs }) {
      await flushAll()
      const [list, paired] = await Promise.all([accounts(), pairedNames(d.profileDir)])
      const here = d.names()
      return buildDiagnostics({
        profileDir: d.profileDir,
        at: d.now(),
        facts: async () => d.facts(await tries()),
        secrets: () => profileSecretValues(d.profileDir),
        scrub: { ...here, computers: [...here.computers, ...paired], accounts: list.map((a) => ({ dir: a.configDir, label: a.label ?? '' })) },
        labels: await labels(),
        allLogs
      })
    },
    network: async () => ({
      // Without its sentences: the window has words of its own for each case
      checks: (await tries()).map((c) => ({ id: c.id, status: c.status, ...(c.code !== undefined ? { code: c.code } : {}), ...(c.params ? { params: c.params } : {}) }))
    })
  }
}
