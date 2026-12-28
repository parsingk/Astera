// Server terminals (server terminal and Git writes design, Part 1): a shell a paired computer opens on the server, in a
// registered project, that its Host holds in a pty of kind `shell` and only that pairing reads, types into and ends. Shared
// by the Host (host/serverShells.ts, the `terminals-*` commands, the link's subscribe gate) and the app.
import { resolveShellAsync, type ShellSpawn } from '../terminal/shell'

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

/** What `open` answers: the new shell, or why there is none (429 and 500 on the wire). */
export type ServerShellOpen = { ok: true; row: ServerShellRow } | { ok: false; code: 'RUNTIME_BUSY' | 'SPAWN_FAILED'; message: string }

/** The Host's server shells, by the pairing (`owner`, its clientId) that asks. A shell of another pairing is answered as
 *  one that is not there. */
export interface ServerShellsPort {
  open(o: { owner: string; projectId: string; root: string; title: string; cols: number; rows: number }): Promise<ServerShellOpen>
  /** This pairing's shells in the order they were opened, those that ended too while the registry keeps them. */
  list(owner: string): ServerShellRow[]
  input(owner: string, id: string, data: string): 'ok' | 'not-found' | 'ended'
  resize(owner: string, id: string, cols: number, rows: number): 'ok' | 'not-found' | 'ended'
  /** Ends the shell if it runs, and forgets it; false for one this pairing does not have. */
  close(owner: string, id: string): boolean
  /** A revoked pairing: every shell it has is ended and forgotten. How many were. */
  endAllOf(owner: string): number
}

/** The Host's server shells across pairings, for a Runtime's overview and stop-all (remote status design §7.3, §7.9).
 *  Kept apart from the port above, which answers one pairing about its own shells and nothing else. */
export interface ServerShellsEvery {
  /** Every pairing's live shells in the order they were opened, with who opened each: the overview shows a
   *  full-control pairing that a shell runs without letting it read or type into another's. */
  all(): ServerShellHeld[]
  /** Stop-all: every shell is ended and forgotten, whoever owns it. How many were alive. */
  endEvery(): number
}

export interface ServerShellHeld {
  id: string
  owner: string
  ptyId: string
  title: string
}

/** The shell a server terminal starts: on Linux and macOS the server user's login shell (its passwd entry, then $SHELL,
 *  then /bin/sh) as a login shell, so it reads the profile an SSH login would; on Windows what a local terminal starts
 *  there (core/terminal/shell.ts). */
export async function loginShellSpawn(
  platform: NodeJS.Platform,
  o: { userShell?: string | null; envShell?: string; locate: (file: string) => Promise<string | null> }
): Promise<ShellSpawn> {
  if (platform === 'win32') return resolveShellAsync('win32', o.locate)
  return { file: o.userShell || o.envShell || '/bin/sh', args: ['-l'] }
}
