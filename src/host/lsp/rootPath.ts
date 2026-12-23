// A project's root and the files under it, joined and split the way the root is written (server language servers design
// §5.2): a server's root is POSIX and this PC's is Windows, and a test on either machine passes either kind. The answers
// a paired computer reads are relative, written with /.
import path from 'node:path'

const flavourOf = (root: string): typeof path.posix => (/^[A-Za-z]:[\\/]/.test(root) || root.includes('\\') ? path.win32 : path.posix)

/** The absolute path of `rel` (written with / or \) under `root`. */
export function underRoot(root: string, rel: string): string {
  return flavourOf(root).join(root, rel.split(/[\\/]/).join('/'))
}

/** `abs` relative to `root`, written with /; null when it is not inside it. */
export function relToRoot(root: string, abs: string): string | null {
  const p = flavourOf(root)
  const rel = p.relative(root, abs)
  if (rel === '' || rel.startsWith('..') || p.isAbsolute(rel)) return null
  return rel.split(p.sep).join('/')
}
