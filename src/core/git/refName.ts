// Which branch and tag names the Git panel sends to git (git panel design §8). Node-free: the dialogs check a typed name
// with it, and main checks every name the renderer sends, so a name is never read as an option or a refspec.

/** Characters git refuses in a ref name: control characters (0 to 32, 127) and ~ ^ : ? * [ and backslash. */
function badChar(c: number): boolean {
  return c <= 32 || c === 127 || c === 126 || c === 94 || c === 58 || c === 63 || c === 42 || c === 91 || c === 92
}

/** True when git would refuse `name` as a branch or tag name (`git check-ref-format --branch` rules), or when it would
 *  be read as an option or a refspec: empty, longer than 255, HEAD or '@', starting with '-' or '/', ending with '/',
 *  '.' or '.lock', a part between slashes starting with '.' or ending with '.lock', holding '..', '@{', '//', a control
 *  character (0 to 32, 127), or any of ~ ^ : ? * [ and backslash. */
export function badRefName(name: string): boolean {
  if (name === '' || name.length > 255 || name === 'HEAD' || name === '@') return true
  if (name.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'))) return true
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) return true
  if (name.includes('..') || name.includes('@{') || name.includes('//')) return true
  for (let i = 0; i < name.length; i++) if (badChar(name.charCodeAt(i))) return true
  return false
}

/** The longest remote URL the panel sends to git. */
export const GIT_REMOTE_URL_MAX = 2048

/** True when the panel does not send `url` to git as a remote's URL: empty, longer than GIT_REMOTE_URL_MAX, starting
 *  with '-' (read as an option), or holding a control character (0 to 31, 127; a newline would end the config line). */
export function badRemoteUrl(url: string): boolean {
  if (url === '' || url.length > GIT_REMOTE_URL_MAX || url.startsWith('-')) return true
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i)
    if (c < 32 || c === 127) return true
  }
  return false
}
