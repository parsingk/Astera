// The Git panel's history: the `git log` command for one page and its output parsed. Node-free.
import { GIT_LOG_MAX_COUNT, GIT_LOG_PAGE, type GitCommitDetail, type GitLogPage, type GitRefChip, type GitCommitRow } from './panelTypes'

const NUL = String.fromCharCode(0)
const US = String.fromCharCode(31)

/** hash, parents, author name, email, author time, subject, decorations: fields split by US, commits by NUL (-z). */
export const LOG_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%D'

/** The same for one commit's detail, the whole message last. */
export const DETAIL_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%B'

/** git's empty tree, the base a root commit is compared against. */
export const EMPTY_TREE: Record<'sha1' | 'sha256', string> = {
  sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
}

/** One page of history, in topological order. One row past the page is read, so `more` is known without another
 *  call. A person's `log.showSignature` or `color.ui` cannot change the output. */
/** Messages in UTF-8 whatever the person set for their terminal (a Korean Windows set to cp949): the panel decodes
 *  UTF-8. */
export const UTF8_LOG = ['-c', 'i18n.logOutputEncoding=UTF-8']

/** The rows one read returns for `count` asked: a page at least, GIT_LOG_MAX_COUNT at most. */
export const logPageSize = (count?: number): number => Math.min(GIT_LOG_MAX_COUNT, Math.max(GIT_LOG_PAGE, count ?? GIT_LOG_PAGE))

export function logArgs(o: { skip: number; scope: 'all' | 'current'; head?: boolean; count?: number }): string[] {
  const head = o.head === false ? [] : ['HEAD']
  return [
    ...UTF8_LOG, '-c', 'log.showSignature=false', 'log', '--no-color', '--topo-order', '--decorate=full', '-z',
    `--format=${LOG_FORMAT}`, `--skip=${o.skip}`, '-n', String(logPageSize(o.count) + 1),
    ...(o.scope === 'all' ? ['--branches', '--remotes', '--tags', ...head] : ['HEAD']),
    '--',
  ]
}

const parentsOf = (p: string): string[] => (p === '' ? [] : p.split(' '))

export function parseLog(stdout: string, pageSize: number = GIT_LOG_PAGE): GitLogPage {
  const rows: GitCommitRow[] = []
  for (const record of stdout.split(NUL)) {
    const f = record.split(US)
    if (f.length < 7) continue
    rows.push({
      hash: f[0],
      parents: parentsOf(f[1]),
      author: f[2],
      email: f[3],
      time: Number(f[4]),
      subject: f[5],
      refs: parseDecorations(f.slice(6).join(US)),
    })
  }
  const more = rows.length > pageSize
  return { rows: more ? rows.slice(0, pageSize) : rows, more }
}

/** `%D` with `--decorate=full`: "HEAD -> refs/heads/main, tag: refs/tags/v1, refs/remotes/origin/main". A remote's
 *  HEAD symref and refs the graph does not draw (stash, notes) are left out. */
export function parseDecorations(d: string): GitRefChip[] {
  const out: GitRefChip[] = []
  for (const raw of d.split(', ')) {
    let part = raw.trim()
    if (part === '') continue
    if (part.startsWith('HEAD -> ')) {
      out.push({ kind: 'head', name: 'HEAD' })
      part = part.slice('HEAD -> '.length)
      if (part.startsWith('refs/heads/')) out.push({ kind: 'branch', name: part.slice('refs/heads/'.length), current: true })
      continue
    }
    if (part === 'HEAD') out.push({ kind: 'head', name: 'HEAD' })
    else if (part.startsWith('tag: refs/tags/')) out.push({ kind: 'tag', name: part.slice('tag: refs/tags/'.length) })
    else if (part.startsWith('refs/heads/')) out.push({ kind: 'branch', name: part.slice('refs/heads/'.length) })
    else if (part.startsWith('refs/remotes/') && !part.endsWith('/HEAD')) out.push({ kind: 'remote', name: part.slice('refs/remotes/'.length) })
  }
  return out
}

/** `git show -s -z --format=DETAIL_FORMAT`; null when the output is not one record. */
export function parseCommitDetail(stdout: string): Omit<GitCommitDetail, 'files' | 'total'> | null {
  const record = stdout.split(NUL)[0]
  const f = record.split(US)
  if (f.length < 6 || f[0] === '') return null
  return {
    hash: f[0],
    parents: parentsOf(f[1]),
    author: f[2],
    email: f[3],
    time: Number(f[4]),
    message: f.slice(5).join(US).replace(/\n+$/, ''),
  }
}
