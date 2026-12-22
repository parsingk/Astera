// What the Git panel does with remotes (git panel design §8, §10): fetch, pull, push, deleting a branch or tag on a
// remote, and adding, renaming and removing a remote. git is never given a terminal to prompt on (design Constraints):
// every network call here runs with GIT_TERMINAL_PROMPT=0, and ssh in batch mode unless the person set an ssh command of
// their own. A fetch can be cancelled; pull and push are writes and run to the end. Remote names reach here checked
// against `git remote` (a new one, and ref names, against badRefName; a URL in ipc.ts). None throws.
import { git, GIT_WRITE_TIMEOUT_MS } from '../worktrees/git'
import { QUOTEPATH_OFF } from './changes'
import { pushFailure } from './writeReply'
import type { GitPullRequest, GitPushRequest, GitRemoteAdd, GitRemoteRef, GitWriteReply } from './panelTypes'
import { startStopping, thrown, write, type Run } from './writes'

const OK: GitWriteReply = { ok: true }
const NUL = String.fromCharCode(0)
const HEADS = 'refs/heads/'

/** ssh that fails at once with its message instead of asking for a host key or passphrase on a hidden console, where
 *  nobody can answer and the write would hold the queue for its whole deadline. */
const BATCH_SSH = 'ssh -o BatchMode=yes'

/** Whether an ssh command runs OpenSSH (its program is ssh or ssh.exe, quoted or not), which takes `-o`. */
function runsOpenSsh(command: string): boolean {
  const program = command.startsWith('"') ? command.slice(1, command.indexOf('"', 1)) : command.split(' ')[0]
  const base = program.split('/').pop()!.split(String.fromCharCode(92)).pop()!.toLowerCase()
  return base === 'ssh' || base === 'ssh.exe'
}

/** The environment a network call runs with: no terminal prompt, and batch-mode ssh. An ssh command the person set
 *  (GIT_SSH_COMMAND or core.sshCommand) that runs OpenSSH gets `-o BatchMode=yes` added unless it names BatchMode;
 *  another program (plink) and GIT_SSH (a program without arguments) are left as they are. */
export async function networkEnv(root: string, run: Run = git): Promise<Record<string, string>> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0' }
  if (process.env.GIT_SSH) return env
  let own = process.env.GIT_SSH_COMMAND?.trim() ?? ''
  if (own === '') {
    const r = await run(['config', '--get', 'core.sshCommand'], { cwd: root, timeoutMs: 10_000 })
    own = r.ok ? r.stdout.trim() : ''
  }
  if (own === '') env.GIT_SSH_COMMAND = BATCH_SSH
  else if (runsOpenSsh(own) && !/batchmode/i.test(own)) env.GIT_SSH_COMMAND = `${own} -o BatchMode=yes`
  return env
}

/** Every remote (`--all`), pruning remote-tracking branches gone from the remote when asked. The only call here that
 *  can be cancelled: it moves remote-tracking refs, never a working file. */
export async function fetch(root: string, o: { prune: boolean; remote?: string }, signal: AbortSignal, run: Run = git): Promise<GitWriteReply> {
  try {
    const which = o.remote === undefined ? ['--all'] : []
    const after = o.remote === undefined ? [] : ['--', o.remote]
    return await write(root, ['fetch', ...which, ...(o.prune ? ['--prune'] : []), ...after], run, { env: await networkEnv(root, run), signal })
  } catch (e) {
    return thrown(e)
  }
}

/** A remote, without fetching it (no `-f`): adding reaches no server. */
export async function addRemote(root: string, req: GitRemoteAdd, run: Run = git): Promise<GitWriteReply> {
  try {
    return await write(root, ['remote', 'add', '--', req.name, req.url], run)
  } catch (e) {
    return thrown(e)
  }
}

/** git moves the remote-tracking refs and every `branch.<b>.remote` that named it. */
export async function renameRemote(root: string, from: string, to: string, run: Run = git): Promise<GitWriteReply> {
  try {
    return await write(root, ['remote', 'rename', '--', from, to], run)
  } catch (e) {
    return thrown(e)
  }
}

/** git drops the remote-tracking refs and the upstream settings that named it; the server is not reached. */
export async function removeRemote(root: string, name: string, run: Run = git): Promise<GitWriteReply> {
  try {
    return await write(root, ['remote', 'remove', '--', name], run)
  } catch (e) {
    return thrown(e)
  }
}

/** A remote's branch into the current branch, merged or rebased. `--no-edit`: a merge commit takes git's message, as no
 *  editor can open here. The branch goes as its full ref: git would take a tag of the same name first. A pull that stops
 *  on conflicts answers `conflicts`; one git refuses because files were conflicted already stays `failed`. */
export async function pull(root: string, req: GitPullRequest, run: Run = git): Promise<GitWriteReply> {
  try {
    const mode = req.rebase ? '--rebase' : '--no-rebase'
    const env = await networkEnv(root, run)
    return await startStopping(root, run, () => write(root, ['pull', '--no-edit', mode, req.remote, HEADS + req.branch], run, { env }))
  } catch (e) {
    return thrown(e)
  }
}

/** Each local branch's upstream, as `for-each-ref` reads it: its remote's name and the branch there, empty when none.
 *  Exported for the server's Pull (R2b Part 2), which pulls what the current branch follows. */
export async function readUpstreams(root: string, run: Run = git): Promise<Map<string, { remote: string; ref: string }> | null> {
  const r = await run(['for-each-ref', '--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)', 'refs/heads'], { cwd: root, timeoutMs: GIT_WRITE_TIMEOUT_MS })
  if (!r.ok) return null
  const out = new Map<string, { remote: string; ref: string }>()
  for (const line of r.stdout.split('\n')) {
    const [ref, remote, remoteRef] = line.split(NUL)
    if (ref?.startsWith(HEADS)) out.set(ref.slice(HEADS.length), { remote: remote ?? '', ref: remoteRef ?? '' })
  }
  return out
}

/** Where a branch lands on `remote`: its upstream's branch when that upstream is on `remote`, else its own name. */
function destination(branch: string, up: { remote: string; ref: string } | undefined, remote: string): string {
  return up !== undefined && up.remote === remote && up.ref.startsWith(HEADS) ? up.ref : HEADS + branch
}

/** The picked branches and tags in one `git push --porcelain`, forced only with a lease and `--force-if-includes`: any
 *  fetch (the panel's, or Astera's own for a worktree) moves the lease to what the remote holds, so the lease alone would
 *  overwrite commits fetched but never taken in. A branch that had no upstream then tracks what it was pushed to; one
 *  already tracking another remote keeps its upstream. */
export async function push(root: string, req: GitPushRequest, run: Run = git): Promise<GitWriteReply> {
  try {
    const env = await networkEnv(root, run)
    const ups = await readUpstreams(root, run)
    if (ups === null) return { ok: false, reason: 'failed', output: '' }
    const dest = new Map(req.branches.map((b) => [b, destination(b, ups.get(b), req.remote)]))
    const specs = [...req.branches.map((b) => `${HEADS}${b}:${dest.get(b)}`), ...(req.tags === 'all' ? [] : req.tags.map((t) => `refs/tags/${t}:refs/tags/${t}`))]
    const args = ['push', '--porcelain', ...(req.force ? ['--force-with-lease', '--force-if-includes'] : []), ...(req.tags === 'all' ? ['--tags'] : []), req.remote, ...specs]
    const r = await run([...QUOTEPATH_OFF, ...args], { cwd: root, timeoutMs: GIT_WRITE_TIMEOUT_MS, env })
    if (!r.ok) return pushFailure(r)
    for (const b of req.branches) {
      if ((ups.get(b)?.remote ?? '') !== '') continue
      // Written as config, as `push -u` does: --set-upstream-to needs a remote-tracking ref (none in a single-branch
      // clone) and could resolve to a local branch named <remote>/<it>. The push went through; a branch left without an
      // upstream is no reason to say it failed
      await run(['config', `branch.${b}.remote`, req.remote], { cwd: root, timeoutMs: GIT_WRITE_TIMEOUT_MS })
      await run(['config', `branch.${b}.merge`, dest.get(b)!], { cwd: root, timeoutMs: GIT_WRITE_TIMEOUT_MS })
    }
    return OK
  } catch (e) {
    return thrown(e)
  }
}

/** A branch or tag deleted on a remote (an empty source in the refspec, as `push --delete` sends). */
export async function deleteRemoteRef(root: string, ref: GitRemoteRef, run: Run = git): Promise<GitWriteReply> {
  try {
    const target = `${ref.kind === 'branch' ? HEADS : 'refs/tags/'}${ref.name}`
    const r = await run([...QUOTEPATH_OFF, 'push', '--porcelain', ref.remote, `:${target}`], { cwd: root, timeoutMs: GIT_WRITE_TIMEOUT_MS, env: await networkEnv(root, run) })
    return r.ok ? OK : pushFailure(r)
  } catch (e) {
    return thrown(e)
  }
}
