// @ts-check
// Which GitLab project a Task's folder is (batch C design §6): its `origin` remote read in every common form (https with
// or without a port and a path GitLab is served under, scp-like `git@host:path`, `ssh://user@host:port/path`), matched to a
// connection by host. Over https the remote path carries the connection's base path, which is taken off; over ssh it does
// not. A project mapping the person set in the panel wins while its connection exists. Pure: the folder is read elsewhere.

/** @typedef {{ host: string, port?: number, path: string }} Remote */
/** @typedef {{ id: string, origin: string, basePath: string }} Conn */

/** @param {string} p */
const cleanPath = (p) => p.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/, '')

/** A remote URL as host, port and project path, or null when it is not one a GitLab serves. @param {string} url @returns {Remote | null} */
export function parseRemote(url) {
  const s = String(url ?? '').trim()
  if (s === '') return null
  // A Windows path (C:\repos or C:/repos) is a folder, not a remote
  if (/^[A-Za-z]:[\\/]/.test(s)) return null
  // scp-like: [user@]host:path
  const scp = /^(?:[^@/\s]+@)?([A-Za-z0-9.-]+):(?!\/\/)([^\s]+)$/.exec(s)
  if (scp) {
    const path = cleanPath(scp[2])
    return path.includes('/') ? { host: scp[1].toLowerCase(), path } : null
  }
  let u
  try {
    u = new URL(s)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:' && u.protocol !== 'ssh:') return null
  const path = cleanPath(decodeURIComponent(u.pathname))
  if (!path.includes('/')) return null
  return { host: u.hostname.toLowerCase(), ...(u.port !== '' ? { port: Number(u.port) } : {}), path }
}

/** A remote as a person may read it: an address's user and password (a token, often) taken out. @param {string} url */
export function displayRemote(url) {
  const s = String(url ?? '').trim()
  try {
    const u = new URL(s)
    if (u.username === '' && u.password === '') return s
    u.username = ''
    u.password = ''
    return u.toString()
  } catch {
    return s
  }
}

/**
 * The connection and project path of a remote, or null. A mapping `{ connectionId, projectPath }` the person set wins
 * while its connection exists.
 * @template {Conn} C
 * @param {Remote | null} remote @param {C[]} connections @param {{ connectionId: string, projectPath: string } | null} mapping
 * @returns {{ connection: C, projectPath: string } | null}
 */
export function matchConnection(remote, connections, mapping) {
  if (mapping) {
    const c = connections.find((x) => x.id === mapping.connectionId)
    if (c) return { connection: c, projectPath: mapping.projectPath }
  }
  if (!remote) return null
  const onHost = connections.filter((c) => new URL(c.origin).hostname.toLowerCase() === remote.host)
  if (onHost.length === 0) return null
  // The longest base path the remote's path is under wins; over ssh no base path is in the path
  const under = onHost
    .map((c) => ({ c, base: cleanPath(c.basePath) }))
    .filter((x) => x.base !== '' && (remote.path === x.base || remote.path.startsWith(`${x.base}/`)))
    .sort((a, b) => b.base.length - a.base.length)
  if (under.length > 0) return { connection: under[0].c, projectPath: remote.path.slice(under[0].base.length + 1) }
  return { connection: onHost[0], projectPath: remote.path }
}
