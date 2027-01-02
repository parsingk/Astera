// The paired computers as a Job may use them (several-remotes design §9, §16): which of them holds the same repository, with
// which accounts and run configurations, and the rules by which one is named and a Task placed on it. What a computer says of
// itself is read by the Host over its own links (host/remoteComputers.ts); everything else here is pure.
import type { RemoteWork, TaskPlacement } from './types'

type Reply = { status: number; body: unknown }

/** Why a computer can be given no Task, or `ready`. `offline`: it did not answer, or the person disconnected it.
 *  `read-only`: the pairing may change nothing there. `old`: its Astera is from before this. `no-repo`: no project of it
 *  shares a commit with this repository. */
export type ComputerState = 'ready' | 'offline' | 'read-only' | 'old' | 'no-repo'

export interface Computer {
  runtimeId: string
  name: string
  /** `process.platform` there, once it has said hello. */
  os?: string
  state: ComputerState
  /** Of `offline`: the link's error, for one that waiting will not mend (a pairing taken back there, or disconnected here). */
  code?: string
  version?: string
  /** `path`: its folder there, `~` for the home folder. */
  project?: { id: string; name: string; path: string }
  /** Its Claude and Codex accounts, and its project's run configurations. Empty unless `ready`. */
  accounts: { id: string; label: string; provider: 'claude' | 'codex'; signedIn: boolean }[]
  checks: { id: string; name: string; type: string }[]
}

export interface ComputersPort {
  /** Every paired computer by name, with none of them asked. */
  paired(): Promise<{ runtimeId: string; name: string }[]>
  /** What one offers a Job in the project folder `root`; of the project `projectId` there when the Job has chosen one. Null for
   *  a pairing that is gone. Throws when `root` has no commit to compare. */
  read(root: string, runtimeId: string, projectId?: string): Promise<Computer | null>
  /** The videos and images a Task made on another computer, or a piece of one, as that computer answers. One that could not be
   *  asked (`RUNTIME_OFFLINE`), or whose Astera is from before this (`NOT_OFFERED`), is named in `on`. */
  media(work: Pick<RemoteWork, 'key' | 'runtimeId' | 'computer'>, cmd: 'placements-media' | 'placements-media-chunk', args: Record<string, unknown>): Promise<Reply>
  /** Whether an app from before several remotes keeps the placing of Tasks to itself now. */
  keptByApp(): boolean
}

const refuse = (status: 400 | 404 | 409, error: string, more: Record<string, unknown> = {}): { ok: false; reply: Reply } => ({ ok: false, reply: { status, body: { error, ...more } } })
type Refused = ReturnType<typeof refuse>

/** This computer, where one is named. */
export const HERE = 'here'

/** The computer `said` names: `here` (null), a Runtime id, or a paired computer's name. */
export function computerNamed(paired: readonly { runtimeId: string; name: string }[], said: string, flag: string): { ok: true; runtimeId: string | null } | Refused {
  if (said === HERE) return { ok: true, runtimeId: null }
  const byId = paired.find((p) => p.runtimeId === said)
  if (byId) return { ok: true, runtimeId: byId.runtimeId }
  const named = paired.filter((p) => p.name === said)
  if (named.length === 1) return { ok: true, runtimeId: named[0].runtimeId }
  if (named.length > 1) return refuse(409, `${named.length} paired computers are called ${said}: name one by its id with ${flag} (${named.map((p) => p.runtimeId).join(', ')})`)
  return refuse(404, `no paired computer is called ${said}; ${flag} takes ${[HERE, ...paired.map((p) => p.name)].join(', ')}`)
}

/** Why `c` cannot be given a Task, in words for a command's answer; null when it can. */
export function notReady(c: Computer): string | null {
  switch (c.state) {
    case 'ready':
      return null
    case 'offline':
      return `${c.name} does not answer now`
    case 'read-only':
      return `this computer is paired with ${c.name} read-only, which can run no task there`
    case 'old':
      return `${c.name} needs a newer Astera${c.version !== undefined ? ` (it has ${c.version})` : ''}`
    case 'no-repo':
      return `${c.name} has no project of the same repository: clone it there and add it as a project`
  }
}

/** The ids of `ids`, each an id or a name in `from`; or the ones that are neither. */
export function checksNamed(from: readonly { id: string; name: string }[], ids: readonly string[]): { ok: true; checks: { id: string; name: string }[] } | { ok: false; missing: string[] } {
  const found = ids.map((x) => from.find((c) => c.id === x) ?? from.find((c) => c.name === x))
  const missing = ids.filter((_, i) => found[i] === undefined)
  return missing.length > 0 ? { ok: false, missing } : { ok: true, checks: found.map((c) => ({ id: c!.id, name: c!.name })) }
}

/** `accounts` of computer `c`, in order, as a placement holds them: known there, signed in, and of one provider. */
function accountsOn(c: Computer, accounts: readonly string[]): { ok: true; provider: 'claude' | 'codex' } | Refused {
  const has = c.accounts.map((a) => `${a.id} (${a.label})`).join(', ')
  for (const id of accounts) {
    const a = c.accounts.find((x) => x.id === id)
    if (!a) return refuse(404, `${c.name} has no account ${id}; it has ${has || 'no Claude or Codex account'}`)
    if (!a.signedIn) return refuse(409, `account ${id} is not signed in on ${c.name}`)
  }
  const [head, ...rest] = accounts.map((id) => c.accounts.find((x) => x.id === id)!)
  const odd = rest.find((a) => a.provider !== head.provider)
  return odd ? refuse(400, `--account must not mix providers: ${head.id} is ${head.provider}, ${odd.id} is ${odd.provider}`) : { ok: true, provider: head.provider }
}

/** A Task's place on computer `c`, or why it cannot have that. `checks` are ids or names of `c`'s run configurations. The
 *  names go with it: they are shown while `c` does not answer. */
export function placeOn(
  c: Computer,
  a: { accounts: readonly string[]; checks?: readonly string[]; review?: boolean; by: TaskPlacement['by'] }
): { ok: true; placement: TaskPlacement } | Refused {
  const why = notReady(c)
  if (why !== null) return refuse(409, why, { state: c.state })
  if (a.accounts.length === 0) return refuse(400, `--account is required: an account of ${c.name}, from \`astera computers list\``)
  const accounts = accountsOn(c, a.accounts)
  if (!accounts.ok) return accounts
  const checks = checksNamed(c.checks, a.checks ?? [])
  if (!checks.ok)
    return refuse(409, `${c.name} has no run configuration ${checks.missing.join(', ')}; it has ${c.checks.map((x) => `${x.id} (${x.name})`).join(', ') || 'none'}`, { missing: checks.missing })
  const names = Object.fromEntries([[c.runtimeId, c.name], ...a.accounts.map((id) => [id, c.accounts.find((x) => x.id === id)!.label]), ...checks.checks.map((x) => [x.id, x.name])])
  return {
    ok: true,
    placement: {
      runtimeId: c.runtimeId,
      provider: accounts.provider,
      accountIds: [...a.accounts],
      ...(checks.checks.length > 0 ? { checkIds: checks.checks.map((x) => x.id) } : {}),
      ...(a.review ? { review: true as const } : {}),
      names,
      by: a.by
    }
  }
}
