// The SSH destination rules the CLI and the app's connect card share (managed SSH design §1, remote workspace screens
// design §1.3). No imports, so the renderer reads them too (tsconfig.web.json).

/** Why a destination is refused before anything runs, or null (design §1): a leading `-` would be read as an option
 *  (`-oProxyCommand=…`), and whitespace or a control character is no destination ssh takes. */
export function destinationError(d: string): string | null {
  if (d === '') return 'the SSH destination is empty'
  if (d.startsWith('-')) return `the SSH destination ${JSON.stringify(d)} starts with "-", which ssh would read as an option`
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(d)) return `the SSH destination ${JSON.stringify(d)} has a space or a control character in it`
  return null
}

/** The host a destination names, as a default name for it: an ssh config alias as it is, `user@host` and
 *  `ssh://user@host:port` without the user and the port (an IPv6 address without its brackets). */
export function destinationHost(d: string): string {
  let rest = d.trim()
  const url = rest.startsWith('ssh://')
  if (url) rest = rest.slice('ssh://'.length)
  rest = rest.slice(rest.lastIndexOf('@') + 1)
  if (rest.startsWith('[')) {
    const end = rest.indexOf(']')
    return end > 0 ? rest.slice(1, end) : rest.slice(1)
  }
  // Only the URL form carries a port; an alias or user@host with a colon is passed to ssh as it is
  if (url) {
    const colon = rest.indexOf(':')
    if (colon >= 0) rest = rest.slice(0, colon)
  }
  return rest
}
