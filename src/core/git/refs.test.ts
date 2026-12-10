import { describe, it, expect } from 'vitest'
import { parseRefs, parseStashList } from './refs'

const NUL = String.fromCharCode(0)
const US = String.fromCharCode(31)
const line = (...f: string[]): string => f.join(NUL)
/** Nothing merged, no remote configured: what G1's tests read. */
const NONE = { merged: new Set<string>(), remotes: [] }

describe('parseRefs', () => {
  it('sorts local, remote and tag refs', () => {
    const out = parseRefs([
      line('refs/heads/main', 'c1', '', 'origin/main', 'ahead 2, behind 1', '*'),
      line('refs/heads/feat/x', 'c2', '', '', '', ' '),
      line('refs/remotes/origin/main', 'c3', '', '', '', ' '),
      line('refs/remotes/origin/feat/y', 'c4', '', '', '', ' '),
      line('refs/remotes/origin/HEAD', 'c3', '', '', '', ' '),
      line('refs/remotes/upstream/main', 'c5', '', '', '', ' '),
      line('refs/tags/v1', 'c1', '', '', '', ' '),
    ].join('\n') + '\n', { merged: new Set<string>(), remotes: ['origin', 'upstream'] })
    expect(out).toEqual({
      branches: [
        { name: 'main', current: true, upstream: 'origin/main', ahead: 2, behind: 1, tip: 'c1', merged: false },
        { name: 'feat/x', current: false, upstream: null, ahead: null, behind: null, tip: 'c2', merged: false },
      ],
      remotes: [
        { name: 'origin', branches: [{ name: 'main', tip: 'c3' }, { name: 'feat/y', tip: 'c4' }] },
        { name: 'upstream', branches: [{ name: 'main', tip: 'c5' }] },
      ],
      tags: [{ name: 'v1', tip: 'c1' }],
    })
  })

  it('takes an annotated tag tip from the commit it points at', () => {
    const out = parseRefs(line('refs/tags/v2', 'tagobject', 'commit9', '', '', ' ') + '\n', NONE)
    expect(out.tags).toEqual([{ name: 'v2', tip: 'commit9' }])
  })

  it('reads ahead and behind as zero when in sync and null when the upstream is gone', () => {
    const out = parseRefs([
      line('refs/heads/a', 'c1', '', 'origin/a', '', ' '),
      line('refs/heads/b', 'c2', '', 'origin/b', 'gone', ' '),
      line('refs/heads/c', 'c3', '', 'origin/c', 'behind 4', ' '),
    ].join('\n'), NONE)
    expect(out.branches.map((b) => [b.name, b.ahead, b.behind])).toEqual([['a', 0, 0], ['b', null, null], ['c', 0, 4]])
  })

  it('reads nothing from empty output', () => {
    expect(parseRefs('', NONE)).toEqual({ branches: [], remotes: [], tags: [] })
  })

  it('lists a configured remote with no fetched branches', () => {
    const out = parseRefs(line('refs/remotes/origin/main', 'c3', '', '', '', ' ') + '\n', { merged: new Set(), remotes: ['origin', 'mirror'] })
    expect(out.remotes).toEqual([
      { name: 'origin', branches: [{ name: 'main', tip: 'c3' }] },
      { name: 'mirror', branches: [] },
    ])
  })

  it('leaves out refs of a remote that is not configured, and groups a remote named with a slash', () => {
    const out = parseRefs([
      line('refs/remotes/origin/main', 'c1', '', '', '', ' '),
      line('refs/remotes/gone/main', 'c2', '', '', '', ' '),
      line('refs/remotes/team/a/feat', 'c3', '', '', '', ' '),
    ].join('\n') + '\n', { merged: new Set(), remotes: ['origin', 'team/a', 'team'] })
    expect(out.remotes).toEqual([
      { name: 'origin', branches: [{ name: 'main', tip: 'c1' }] },
      { name: 'team/a', branches: [{ name: 'feat', tip: 'c3' }] },
      { name: 'team', branches: [] },
    ])
  })

  it('marks a branch merged when it is in the merged set', () => {
    const out = parseRefs([line('refs/heads/main', 'c1', '', '', '', '*'), line('refs/heads/old', 'c0', '', '', '', ' '), line('refs/heads/new', 'c2', '', '', '', ' ')].join('\n'), {
      merged: new Set(['main', 'old']),
      remotes: [],
    })
    expect(out.branches.map((b) => [b.name, b.merged])).toEqual([['main', true], ['old', true], ['new', false]])
  })
})

describe('parseStashList', () => {
  const H1 = 'a'.repeat(40)
  const H2 = 'b'.repeat(40)
  it('reads each stash ref, hash and message', () => {
    const out = parseStashList(['stash@{0}' + US + H1 + US + 'WIP on main: abc fix', 'stash@{1}' + US + H2 + US + 'On feat: a' + US + 'b'].join(NUL) + NUL)
    expect(out).toEqual([
      { ref: 'stash@{0}', hash: H1, message: 'WIP on main: abc fix' },
      { ref: 'stash@{1}', hash: H2, message: 'On feat: a' + US + 'b' },
    ])
  })
  it('skips a record without a hash', () => {
    expect(parseStashList('stash@{0}' + US + 'WIP on main' + NUL)).toEqual([])
  })
})
