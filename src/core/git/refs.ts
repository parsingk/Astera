// The Git panel sidebar's branches, remotes, tags and stashes, parsed from `for-each-ref` and `stash list`. Node-free.
import type { GitBranchRow, GitSidebarRefs, GitStash, GitRemoteGroup } from './panelTypes'

const NUL = String.fromCharCode(0)
const US = String.fromCharCode(31)

/** One ref per line, fields split by NUL. `%(*objectname)` is an annotated tag's commit (empty for anything else),
 *  so a tag's tip is the commit the graph draws, not the tag object. */
export const REFS_FORMAT = '%(refname)%00%(objectname)%00%(*objectname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(HEAD)'

/** `upstream:track,nobracket`: "ahead 2, behind 1", "behind 4", "gone", or empty when in sync. */
function track(upstream: string, t: string): { ahead: number | null; behind: number | null } {
  if (upstream === '' || t === 'gone') return { ahead: null, behind: null }
  const ahead = /ahead (\d+)/.exec(t)
  const behind = /behind (\d+)/.exec(t)
  return { ahead: ahead ? Number(ahead[1]) : 0, behind: behind ? Number(behind[1]) : 0 }
}

/** `o.merged`: the branches in HEAD's history. `o.remotes`: the configured remotes (`git remote`), each listed even with no
 *  fetched branch, in that order; a refs/remotes prefix that is not configured follows, as git keeps its refs. */
export function parseRefs(stdout: string, o: { merged: ReadonlySet<string>; remotes: readonly string[] }): { branches: GitBranchRow[]; remotes: GitRemoteGroup[]; tags: GitSidebarRefs['tags'] } {
  const branches: GitBranchRow[] = []
  const remotes: GitRemoteGroup[] = o.remotes.map((name) => ({ name, branches: [] }))
  const tags: GitSidebarRefs['tags'] = []
  for (const line of stdout.split('\n')) {
    const f = line.split(NUL)
    if (f.length < 6) continue
    const [ref, object, peeled, upstream, t, head] = f
    const tip = peeled || object
    if (ref.startsWith('refs/heads/')) {
      const name = ref.slice('refs/heads/'.length)
      branches.push({ name, current: head === '*', upstream: upstream || null, ...track(upstream, t), tip, merged: o.merged.has(name) })
    } else if (ref.startsWith('refs/remotes/')) {
      // Only a configured remote's refs, under the longest configured name they start with (a remote may be team/a);
      // refs left from a remote no longer configured are not offered, as no write may run against it
      const rest = ref.slice('refs/remotes/'.length)
      let group: GitRemoteGroup | undefined
      for (const r of remotes) if (rest.startsWith(r.name + '/') && r.name.length > (group?.name.length ?? -1)) group = r
      if (!group) continue
      const name = rest.slice(group.name.length + 1)
      if (name === 'HEAD') continue
      group.branches.push({ name, tip })
    } else if (ref.startsWith('refs/tags/')) {
      tags.push({ name: ref.slice('refs/tags/'.length), tip })
    }
  }
  return { branches, remotes, tags }
}

/** `git stash list -z`'s format: the reflog name, the stash commit, the subject. */
export const STASH_FORMAT = '%gd%x1f%H%x1f%s'

/** `git stash list -z --format=STASH_FORMAT`. */
export function parseStashList(stdout: string): GitStash[] {
  const out: GitStash[] = []
  for (const record of stdout.split(NUL)) {
    const a = record.indexOf(US)
    const b = a < 0 ? -1 : record.indexOf(US, a + 1)
    if (b < 0) continue
    out.push({ ref: record.slice(0, a), hash: record.slice(a + 1, b), message: record.slice(b + 1) })
  }
  return out
}
