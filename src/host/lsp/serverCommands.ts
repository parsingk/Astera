// The `lsp-*` commands a paired computer sends (server language servers design §5.2): the server files it has open, by
// project and relative path; one waiting request for their projects' problems; this server's language-server states,
// log and settings; and, with full control, an install, a removal, a restart and a settings change. Only a person
// controller gets any of them (an agent or an unsaid client is refused, reads too): what a server finds in a project is
// the person's to see in their editor. The gate (controllerGate.ts) has already kept a read-only pairing to the reads;
// this checks again, so the rule holds wherever the function is called from.
import type { ControllerPrincipal } from '../../core/host/orchProtocol'
import type { OrchState } from '../../core/orchestration/state'
import { findProjectByKey } from '../../core/orchestration/projects'
import { relPathRefusal } from '../../core/files/relPath'
import { isCredentialFile } from '../../core/files/textMatch'
import { readablePath } from '../../core/files/remoteFiles'
import { isSamePath } from '../../core/files/tree'
import { interpreterPathProblem, languageServerPathProblem, languageServersOf } from '../../core/settings/languageServers'
import { readAppSettingsObject } from '../../core/settings/settingsObject'
import { updateAppSettings } from '../../core/settings/headlessSettings'
import type { LspOpenFile, LspServerStatus } from '../../core/lsp/model'
import { lspCommand } from './commands'
import type { LspOpenSets } from './openSets'
import type { LspProblemStore } from './problemStore'
import { relToRoot, underRoot } from './rootPath'
import { SERVER_LSP_CONTROLS, SERVER_LSP_READS } from '../../core/remote/serverLsp'

/** The names this file answers, for a controller. */
export const SERVER_LSP_COMMANDS: ReadonlySet<string> = new Set([...SERVER_LSP_READS, ...SERVER_LSP_CONTROLS])
const CONTROL: ReadonlySet<string> = new Set(SERVER_LSP_CONTROLS)

/** How many files one `lsp-open` may name: an editor's open tabs, with room. */
export const LSP_OPEN_MAX = 500
/** The longest an `lsp-problems` waits for a change (design §5.2). */
export const LSP_PROBLEMS_WAIT_MAX = 25_000

type Answer = { status: number; body: unknown }
const coded = (status: number, code: string, error: string): Answer => ({ status, body: { code, error } })
const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

export async function serverLspCommand(a: {
  cmd: string
  args: Record<string, unknown>
  caller: { principal: ControllerPrincipal; agent: boolean }
  state: OrchState
  openSets: Pick<LspOpenSets, 'controller' | 'touch' | 'rootsOf' | 'reinterpret'>
  store: Pick<LspProblemStore, 'wait'>
  installer: Parameters<typeof lspCommand>[0]['installer']
  manager: Parameters<typeof lspCommand>[0]['manager']
  settingsFile: string
  appAttached(): boolean
  interpreterFor(root: string): Promise<string | null>
  venvFound(root: string): Promise<string | null>
  /** Ends a waiting `lsp-problems` early (the controller's link closed). */
  signal?: AbortSignal
}): Promise<Answer> {
  const { cmd, args, caller } = a
  if (caller.agent || caller.principal.kind !== 'person')
    return coded(403, 'RUNTIME_PERMISSION_DENIED', `${cmd} is for a person at a paired computer; ${caller.principal.name} is not one`)
  if (CONTROL.has(cmd) && caller.principal.permission !== 'full-control')
    return coded(403, 'RUNTIME_PERMISSION_DENIED', `${cmd} needs full control; ${caller.principal.name} is paired read-only`)
  const id = caller.principal.clientId
  const projectOf = (key: unknown): { path: string; id: string } | Answer => {
    if (typeof key !== 'string' || key === '') return coded(400, 'ROOT_NOT_FOUND', `${cmd} needs a project: its id or name`)
    const found = findProjectByKey(a.state, key)
    if ('error' in found) return coded(404, found.error, `no single project ${JSON.stringify(key)} on this server`)
    return found.project
  }
  /** files-read's rules on the real path (final review M6): a link that leads out of the project, into .git or to a
   *  credential file is refused. A file not there yet, or a folder that cannot be listed, is kept: it opens when it comes
   *  (a branch switched, a file renamed back), and the manager reads it within its bounds. */
  const realRefusal = async (root: string, rel: string): Promise<string | null> => {
    try {
      const r = await readablePath(root, rel, { credentials: false })
      if (typeof r === 'string') return null
      return r.refused.code === 'OUTSIDE_ROOT' || r.refused.code === 'PATH_REFUSED' || r.refused.code === 'CREDENTIAL_FILE' ? r.refused.code : null
    } catch {
      return null
    }
  }
  /** The registered project a root is, by its path as registered (a symlinked project stays its link). */
  const projectAt = (root: string): string | undefined => a.state.projects.find((p) => isSamePath(p.path, root))?.id

  switch (cmd) {
    case 'lsp-open': {
      if (!Array.isArray(args.files)) return coded(400, 'PATH_REFUSED', 'lsp-open needs files: {project, path}[]')
      if (args.files.length > LSP_OPEN_MAX) return coded(400, 'TOO_MANY_FILES', `lsp-open takes at most ${LSP_OPEN_MAX} files`)
      const open: LspOpenFile[] = []
      const refused: { project: string; path: string; code: string }[] = []
      for (const raw of args.files) {
        const f = obj(raw)
        const project = typeof f?.project === 'string' ? f.project : ''
        const rel = typeof f?.path === 'string' ? f.path : ''
        const found = projectOf(project)
        if ('status' in found) {
          refused.push({ project, path: rel, code: (found.body as { code: string }).code })
          continue
        }
        if (relPathRefusal(rel, { allowEmpty: false }) !== null) {
          refused.push({ project, path: rel, code: 'PATH_REFUSED' })
          continue
        }
        if (isCredentialFile(rel)) {
          refused.push({ project, path: rel, code: 'CREDENTIAL_FILE' })
          continue
        }
        const real = await realRefusal(found.path, rel)
        if (real !== null) {
          refused.push({ project, path: rel, code: real })
          continue
        }
        open.push({ path: underRoot(found.path, rel), root: found.path })
      }
      await a.openSets.controller(id, open)
      return { status: 200, body: { accepted: open.length, refused } }
    }
    case 'lsp-problems': {
      const cursor = typeof args.cursor === 'number' && Number.isFinite(args.cursor) ? args.cursor : undefined
      const wait = typeof args.wait === 'number' && Number.isFinite(args.wait) ? Math.min(Math.max(0, args.wait), LSP_PROBLEMS_WAIT_MAX) : 0
      a.openSets.touch(id)
      const r = await a.store.wait({ ...(cursor !== undefined ? { cursor } : {}), roots: a.openSets.rootsOf(id), wait, ...(a.signal ? { signal: a.signal } : {}) })
      const files = r.files.flatMap((f) => {
        const project = projectAt(f.root)
        const rel = project === undefined ? null : relToRoot(f.root, f.path)
        if (project === undefined || rel === null) return []
        return [
          {
            project,
            path: rel,
            server: f.server,
            producedAt: f.producedAt,
            problems: f.problems,
            ...(f.skipped ? { skipped: f.skipped } : {}),
            ...(f.stale ? { stale: f.stale } : {})
          }
        ]
      })
      const servers = r.servers.flatMap((s) => {
        const project = projectAt(s.root)
        return project === undefined ? [] : [{ ...s, project }]
      })
      return { status: 200, body: { cursor: r.cursor, files, servers } }
    }
    case 'lsp-status': {
      const servers = a.manager.status().map((s: LspServerStatus) => {
        const project = projectAt(s.root)
        return project === undefined ? s : { ...s, project }
      })
      return { status: 200, body: { installed: await a.installer.list(), servers } }
    }
    case 'lsp-install':
    case 'lsp-remove':
      return lspCommand({ cmd, args: { server: args.server }, installer: a.installer, manager: a.manager })
    case 'lsp-restart':
    case 'lsp-log': {
      const found = projectOf(args.project)
      if ('status' in found) return found
      return lspCommand({ cmd, args: { server: args.server, root: found.path }, installer: a.installer, manager: a.manager })
    }
    case 'lsp-settings': {
      const raw = await readSettings(a.settingsFile)
      if ('status' in raw) return raw
      const s = languageServersOf(raw.value)
      const answer: Record<string, unknown> = {
        settings: {
          typescript: { enabled: s.typescript.enabled, ...(s.typescript.path !== undefined ? { path: s.typescript.path } : {}) },
          python: {
            enabled: s.python.enabled,
            ...(s.python.path !== undefined ? { path: s.python.path } : {}),
            ...(s.python.interpreter !== undefined ? { interpreter: s.python.interpreter } : {})
          }
        },
        appAttached: a.appAttached()
      }
      if (args.project !== undefined) {
        const found = projectOf(args.project)
        if ('status' in found) return found
        answer.project = {
          id: found.id,
          interpreter: await a.interpreterFor(found.path),
          venv: await a.venvFound(found.path),
          venvAllowed: s.python.venvProjects.some((p) => isSamePath(p, found.path))
        }
      }
      return { status: 200, body: answer }
    }
    case 'lsp-settings-set': {
      // The app owns its settings file while it is attached (the rule `astera settings set` follows)
      if (a.appAttached()) return coded(409, 'APP_ATTACHED', 'an Astera app is attached to this server and keeps its settings: change them there')
      const raw = await readSettings(a.settingsFile)
      if ('status' in raw) return raw
      const current = languageServersOf(raw.value)
      const ts = obj(args.typescript)
      const py = obj(args.python)
      const venv = obj(args.venv)
      const next = {
        typescript: { ...current.typescript },
        python: { ...current.python, venvProjects: [...current.python.venvProjects] }
      }
      if (ts !== null) {
        const path = typeof ts.path === 'string' && ts.path !== '' ? ts.path : undefined
        if (path !== undefined) {
          const problem = languageServerPathProblem('typescript', path)
          if (problem !== null) return coded(400, 'PATH_INVALID', problem)
        }
        next.typescript = { enabled: ts.enabled !== false, ...(path !== undefined ? { path } : {}) }
      }
      if (py !== null) {
        const path = typeof py.path === 'string' && py.path !== '' ? py.path : undefined
        const interpreter = typeof py.interpreter === 'string' && py.interpreter !== '' ? py.interpreter : undefined
        const problem = (path !== undefined ? languageServerPathProblem('python', path) : null) ?? (interpreter !== undefined ? interpreterPathProblem(interpreter) : null)
        if (problem !== null) return coded(400, 'PATH_INVALID', problem)
        next.python = {
          enabled: py.enabled !== false,
          ...(path !== undefined ? { path } : {}),
          ...(interpreter !== undefined ? { interpreter } : {}),
          venvProjects: next.python.venvProjects
        }
      }
      if (venv !== null) {
        const found = projectOf(venv.project)
        if ('status' in found) return found
        const kept = next.python.venvProjects.filter((p) => !isSamePath(p, found.path))
        next.python.venvProjects = venv.allow === true ? [...kept, found.path] : kept
      }
      await updateAppSettings(a.settingsFile, { languageServers: next })
      // The computers' interpreters were asked when their files opened: asked again first, or pyright keeps the old one
      await a.openSets.reinterpret()
      a.manager.refresh()
      return { status: 200, body: { saved: true } }
    }
    default:
      return coded(400, 'NOT_LSP', `not an lsp command: ${cmd}`)
  }
}

/** The file's `languageServers`, or an answer saying the file needs the app to repair it. */
async function readSettings(file: string): Promise<{ value: unknown } | Answer> {
  try {
    return { value: (await readAppSettingsObject(file))?.languageServers }
  } catch (e) {
    return coded(500, 'SETTINGS_UNREADABLE', e instanceof Error ? e.message : String(e))
  }
}
