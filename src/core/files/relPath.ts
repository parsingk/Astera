// The path a remote file command names (remote files design, Paths): relative to a project's root and written with
// `/`, so the same command means the same file on a Windows controller and a Linux Runtime. Everything here is lexical
// and runs before the disk is touched; the real path is checked again on every call by the file service
// (remoteFiles.ts), which this cannot replace: a link inside the root passes here and is caught there.
/** The path's segments; none for the root itself (the empty path). */
export function relSegments(rel: string): string[] {
  return rel === '' ? [] : rel.split('/')
}

/** Whether a path segment is `.git`, in any case: a case-insensitive disk is mounted on every platform (a Windows drive in
 *  WSL, a CIFS share, a casefold folder on Linux), and nobody keeps a real folder called `.GIT`. */
export const isGitSegment = (s: string): boolean => s.toLowerCase() === '.git'

/** Why `rel` is not a path these commands take, or null. 400 for a path that is not relative and plain; 403 for one
 *  inside the root's `.git`, which is closed to everyone (its config can hold tokens; git is read through the git
 *  commands), in any case. The message names the path as it was sent. */
export function relPathRefusal(rel: string, o: { allowEmpty: boolean }): { status: 400 | 403; message: string } | null {
  const shown = JSON.stringify(rel)
  const bad = (why: string): { status: 400; message: string } => ({ status: 400, message: `${shown} ${why}` })
  if (rel === '')
    return o.allowEmpty ? null : { status: 400, message: 'a path is required: a file inside the project, relative, written with /' }
  if (/[\u0000-\u001f\u007f]/.test(rel)) return bad('holds a control character')
  if (rel.includes('\\')) return bad('holds a backslash: write the path with /')
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return bad('is absolute: give it relative to the project, written with /')
  const segments = relSegments(rel)
  if (segments.some((s) => s === '')) return bad('has an empty segment')
  if (segments.some((s) => s === '.' || s === '..')) return bad('steps through . or ..')
  if (segments.some(isGitSegment))
    return { status: 403, message: `${shown} is inside .git, which no file command reads or writes: use files changes and files diff` }
  return null
}
