/** A server project's paths (remote workspace screens design §2.2): relative to the project and joined with `/` only. A
 *  backslash is part of a name on a POSIX server, and case is the server's, so none of this computer's path rules
 *  (isSubPath, foldPathCase, rebasePath, a split on either separator) ever sees one. */
import type { RemoteRoot } from './workspaceRoot'

/** `name` inside the relative folder `dir` (`''` is the project's top). */
export const joinRel = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)

/** The last part of a relative path: after its last `/`, and nothing else. */
export const baseName = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1)

/** The folder a relative path is in (`''` for the project's top). */
export const parentRel = (rel: string): string => {
  const i = rel.lastIndexOf('/')
  return i < 0 ? '' : rel.slice(0, i)
}

/** The server's own path of a file, for "copy path" and for the eye only: the project's path, then `rel` with the
 *  Runtime's separator (`\` on a Windows Runtime). */
export function serverPathOf(root: RemoteRoot, rel: string, platform: string | undefined): string {
  const sep = platform === 'win32' ? '\\' : '/'
  const base = root.path.length > 1 && (root.path.endsWith('/') || root.path.endsWith('\\')) ? root.path.slice(0, -1) : root.path
  if (rel === '') return base
  return `${base}${base.endsWith(sep) ? '' : sep}${sep === '/' ? rel : rel.split('/').join(sep)}`
}

/** The project path of a server path a document's link or picture resolved to (server markdown preview), joined with `/`,
 *  or null when it is not inside the project (or is the project itself). A Windows Runtime's paths take either separator
 *  and are compared without case, as that server would; a POSIX server's are compared as written. A drive path with no
 *  platform known yet is read as Windows. */
export function relOfServerPath(root: RemoteRoot, absPath: string, platform: string | undefined): string | null {
  const win = platform === 'win32' || (platform === undefined && /^[A-Za-z]:[\\/]/.test(root.path))
  const norm = (p: string): string => (win ? p.replace(/\\/g, '/') : p)
  let base = norm(root.path)
  while (base.length > 1 && base.endsWith('/')) base = base.slice(0, -1)
  const abs = norm(absPath)
  const prefix = base.endsWith('/') ? base : `${base}/`
  const head = abs.slice(0, prefix.length)
  if (abs.length <= prefix.length || (win ? head.toLowerCase() !== prefix.toLowerCase() : head !== prefix)) return null
  const rel = abs.slice(prefix.length).replace(/\/+$/, '')
  return rel === '' || rel.split('/').some((part) => part === '..' || part === '.') ? null : rel
}
