// Server terminals (server terminal and Git writes design, Part 1): a shell a paired computer opens on the server, in a
// registered project, that its Host holds in a pty of kind `shell` and only that pairing reads, types into and ends. Shared
// by the Host (host/serverShells.ts, the `terminals-*` commands, the link's subscribe gate) and the app.

/** What a Host that serves the `terminals-*` commands names in its hello. */
export const SERVER_SHELL_CAPABILITY = 'remote.terminal'

/** At most this many live shells per pairing; `terminals-open` answers 429 RUNTIME_BUSY past it. */
export const SERVER_SHELLS_PER_PAIRING = 8

export const SERVER_SHELL_COMMANDS = ['terminals-open', 'terminals-list', 'terminals-input', 'terminals-resize', 'terminals-close'] as const
export type ServerShellCommand = (typeof SERVER_SHELL_COMMANDS)[number]

/** One shell as `terminals-list` gives it. `exitCode` is null while it runs, and for one that ended without a code. */
export interface ServerShellRow {
  id: string
  ptyId: string
  projectId: string
  title: string
  alive: boolean
  exitCode: number | null
}

/** The pairing that opened a shell: the `restore.owner` of a `shell` pty's note, else null (not a shell, or no owner). */
export const shellOwnerOf = (meta: { kind: string; restore: Record<string, unknown> } | null | undefined): string | null => {
  if (!meta || meta.kind !== 'shell') return null
  const owner = meta.restore.owner
  return typeof owner === 'string' && owner !== '' ? owner : null
}
