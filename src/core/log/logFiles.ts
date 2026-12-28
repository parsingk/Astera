// The logs of a profile that a person may read (remote logs and diagnosis design §5.1): what each is asked for by, where
// it is, and who wrote it. A request names a log from this list and never a path, so nothing else under the profile (the
// keys beside `host.log`, the review transcripts, the app's own logs) can be reached by it.
//
// The folders are named here rather than imported from the Host's modules, which core does not know; a test holds the two
// together.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { LogEntry, LogGroup, LogList } from '../diagnostics/types'

/** Astera's own, in the order a list shows them. A Map, so that no name reaches an object's own properties. */
const ASTERA: ReadonlyMap<string, readonly string[]> = new Map([
  ['host', ['host', 'host.log']],
  ['host-stderr', ['host', 'host-stderr.log']],
  ['gateway', ['host', 'gateway.log']],
  ['mcp-http', ['host', 'mcp-http.log']],
  ['rolling', ['rolling.log']],
  ['slack', ['slack.log']]
])
const PLUGIN_LOGS = ['plugins', 'logs'] as const
const LSP_LOGS = ['language-servers', 'logs'] as const
/** One folder's name, as a plugin's is (`@scope+name`), and a language server's log (host/lsp/session.ts). */
// eslint-disable-next-line no-control-regex
const FOLDER = /^(?!\.{1,2}$)[^\\/:\x00-\x1f]{1,214}$/
const LSP = /^([a-z][a-z0-9-]*)-([0-9a-f]{8})$/

/** The language servers' log folder. */
export const lspLogsDir = (profileDir: string): string => path.join(profileDir, ...LSP_LOGS)
/** A log's older part, which it is rotated to. */
export const olderPart = (file: string): string => `${file}.1`

/** The file of the log named `name`, or null for a name that is not a log's. Whether the file is there is not said. */
export function logFileOf(profileDir: string, name: string): string | null {
  const own = ASTERA.get(name)
  if (own) return path.join(profileDir, ...own)
  const [group, rest] = [name.slice(0, name.indexOf(':')), name.slice(name.indexOf(':') + 1)]
  if (group === 'plugin' && FOLDER.test(rest)) return path.join(profileDir, ...PLUGIN_LOGS, `${rest}.log`)
  if (group === 'lsp' && LSP.test(rest)) return path.join(profileDir, ...LSP_LOGS, `${rest}.log`)
  return null
}

const part = async (file: string): Promise<{ size: number; at: number } | null> => {
  try {
    const st = await fs.lstat(file)
    return st.isFile() ? { size: st.size, at: st.mtimeMs } : null
  } catch {
    return null
  }
}
/** The names in `dir` that end in `.log` or `.log.1`, without the ending, once each and sorted. */
const namesIn = async (dir: string): Promise<string[]> => {
  const all = await fs.readdir(dir).catch(() => [] as string[])
  return [...new Set(all.flatMap((n) => /^(.+)\.log(?:\.1)?$/.exec(n)?.[1] ?? []))].sort()
}

/** Every log that is there, Astera's own first, then the plugins', then the language servers'. */
export async function listLogs(
  profileDir: string,
  o: {
    /** The plugin's own name, when it is installed. */
    pluginLabel?(folder: string): string | null
    /** The server with its project, when a registered project is where it runs. */
    lspLabel?(server: string, hash: string): string | null
  } = {}
): Promise<LogList> {
  const logs: LogEntry[] = []
  const add = async (name: string, group: LogGroup, label: string | null): Promise<void> => {
    const file = logFileOf(profileDir, name)
    if (file === null) return
    const [now, old] = await Promise.all([part(file), part(olderPart(file))])
    if (!now && !old) return
    logs.push({ name, group, label, size: (now?.size ?? 0) + (old?.size ?? 0), at: new Date(now?.at ?? old?.at ?? 0).toISOString() })
  }
  for (const name of ASTERA.keys()) await add(name, 'astera', null)
  for (const folder of await namesIn(path.join(profileDir, ...PLUGIN_LOGS))) await add(`plugin:${folder}`, 'plugin', o.pluginLabel?.(folder) ?? folder)
  for (const log of await namesIn(path.join(profileDir, ...LSP_LOGS))) {
    const m = LSP.exec(log)
    if (m) await add(`lsp:${log}`, 'lsp', o.lspLabel?.(m[1], m[2]) ?? m[1])
  }
  return { logs, total: logs.reduce((n, l) => n + l.size, 0) }
}
