// Which machine Settings › 언어 서버 manages (server language servers design §5.5): this PC through main, as before, or a
// paired server through its lsp-* commands. One shape for both, so the tab draws the same rows for either.
import type { LanguageServerSettings, LspInstalled, LspServerId, LspServerStatus } from '../../../core/lsp/model'

export type LspTargetRow = LspServerStatus & { project?: string }

export interface LspTarget {
  status(): Promise<{ installed: LspInstalled[]; servers: LspTargetRow[] }>
  install(id: LspServerId): Promise<void>
  remove(id: LspServerId): Promise<void>
  restart(server: LspServerId, row: LspTargetRow): Promise<void>
  log(server: LspServerId, row: LspTargetRow): Promise<string[]>
  /** The settings, and for a project (this PC: its folder; a server: its id) the virtual environment found in it and
   *  whether pyright may use it. `appAttached`: the server's own app keeps its settings, so they are not changed here. */
  settings(project: string | null): Promise<{ settings: LanguageServerSettings; venv: string | null; venvAllowed: boolean; appAttached: boolean }>
  /** Answers the settings it wrote, the venv list as changed: the next save starts from them (final review I1). */
  save(next: LanguageServerSettings, venv?: { project: string; allow: boolean }): Promise<LanguageServerSettings>
}

type Api = {
  lsp: {
    status(): Promise<{ installed: LspInstalled[]; servers: LspServerStatus[] }>
    install(id: LspServerId): Promise<unknown>
    remove(id: LspServerId): Promise<unknown>
    restart(server: LspServerId, root: string): Promise<unknown>
    log(server: LspServerId, root: string): Promise<{ lines: string[] }>
    venvFor(project: string): Promise<string | null>
  }
  settings: {
    getLanguageServers(): Promise<LanguageServerSettings>
    setLanguageServers(s: LanguageServerSettings): Promise<unknown>
  }
}

/** This PC, through main. `api` is read when a call is made (the preload's `window.api`), not when the target is made. */
export function localLspTarget(apiOf: () => Api): LspTarget {
  return {
    status: () => apiOf().lsp.status(),
    install: async (id) => void (await apiOf().lsp.install(id)),
    remove: async (id) => void (await apiOf().lsp.remove(id)),
    restart: async (server, row) => void (await apiOf().lsp.restart(server, row.root)),
    log: async (server, row) => (await apiOf().lsp.log(server, row.root)).lines,
    async settings(project) {
      const settings = await apiOf().settings.getLanguageServers()
      const venv = project === null ? null : await apiOf().lsp.venvFor(project).catch(() => null)
      return { settings, venv, venvAllowed: project !== null && settings.python.venvProjects.includes(project), appAttached: false }
    },
    async save(next, venv) {
      const kept = venv === undefined ? next.python.venvProjects : next.python.venvProjects.filter((p) => p !== venv.project)
      const venvProjects = venv?.allow === true ? [...kept, venv.project] : kept
      const written = { ...next, python: { ...next.python, venvProjects } }
      await apiOf().settings.setLanguageServers(written)
      return written
    }
  }
}

type Call = (runtimeId: string, cmd: string, args: Record<string, unknown>) => Promise<{ status: number; body: unknown }>

/** A refusal from the server, with its code (PLUGIN_NPM_FETCH_FAILED, APP_ATTACHED, PATH_INVALID…) and its words. */
class ServerRefusal extends Error {
  constructor(
    message: string,
    readonly code: string | undefined
  ) {
    super(message)
  }
}

export function serverLspTarget(runtimeId: string, call: Call): LspTarget {
  const ask = async (cmd: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const r = await call(runtimeId, cmd, args)
    const body = (r.body !== null && typeof r.body === 'object' ? r.body : {}) as Record<string, unknown>
    if (r.status !== 200) throw new ServerRefusal(typeof body.error === 'string' ? body.error : `${cmd} answered ${r.status}`, typeof body.code === 'string' ? body.code : undefined)
    return body
  }
  /** The project a row's server runs for; a root no registered project is cannot be addressed from here. */
  const projectOf = (row: LspTargetRow): string => {
    if (row.project === undefined) throw new ServerRefusal(`${row.root} is no project on this server`, 'ROOT_NOT_FOUND')
    return row.project
  }
  return {
    status: async () => (await ask('lsp-status')) as unknown as Awaited<ReturnType<LspTarget['status']>>,
    install: async (id) => void (await ask('lsp-install', { server: id })),
    remove: async (id) => void (await ask('lsp-remove', { server: id })),
    restart: async (server, row) => void (await ask('lsp-restart', { server, project: projectOf(row) })),
    log: async (server, row) => ((await ask('lsp-log', { server, project: projectOf(row) })).lines as string[] | undefined) ?? [],
    async settings(project) {
      const body = await ask('lsp-settings', project === null ? {} : { project })
      const s = body.settings as { typescript: LanguageServerSettings['typescript']; python: Omit<LanguageServerSettings['python'], 'venvProjects'> }
      const p = body.project as { venv: string | null; venvAllowed: boolean } | undefined
      return {
        settings: { typescript: s.typescript, python: { ...s.python, venvProjects: [] } },
        venv: p?.venv ?? null,
        venvAllowed: p?.venvAllowed === true,
        appAttached: body.appAttached === true
      }
    },
    async save(next, venv) {
      const { venvProjects: _kept, ...python } = next.python
      await ask('lsp-settings-set', { typescript: next.typescript, python, ...(venv !== undefined ? { venv } : {}) })
      // The server keeps its own venv list (lsp-settings-set's venv): the one here is not sent, so it stays as given
      return next
    }
  }
}

/** npm's codes for a registry it could not reach: what `npmOutputTail` keeps first (`npm error code …`). */
const NETWORK = /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ESOCKETTIMEDOUT|ENETUNREACH|EHOSTUNREACH)\b/

/** The person's sentence for a server install that could not reach the internet: Astera's own npm could not reach the
 *  registry (PLUGIN_NPM_BLOCKED), or npm said a network code. It points to the path setting where the server has one
 *  (TypeScript 7, pyright); TypeScript 5 has none (real check). Any other failure (a full disk, a refused folder, an npm
 *  of Astera's that could not be set up) is null: it is said with its reason (final review M3). */
export function installFailureKey(code: string | undefined, message: string, server: LspServerId): 'lsp.server.offline' | 'lsp.server.offline.noPath' | null {
  const offline = code === 'PLUGIN_NPM_BLOCKED' || (code === 'PLUGIN_NPM_FAILED' && NETWORK.test(message))
  if (!offline) return null
  return server === 'typescript5' ? 'lsp.server.offline.noPath' : 'lsp.server.offline'
}
