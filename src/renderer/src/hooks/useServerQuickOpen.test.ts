// Remote workspace screens design §2.6: quick open and text search on a server project ask its Runtime.
import { describe, expect, it, vi } from 'vitest'
import { findAsk } from './useServerQuickOpen'
import { searchAsk } from './useServerTextSearch'
import type { ServerSource } from '../lib/serverSource'

const never = <T,>(): Promise<T> => new Promise<T>(() => {})
const src: ServerSource = {
  root: { kind: 'remote', runtimeId: 'rt', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' },
  list: never,
  read: never,
  write: never,
  find: never,
  search: never,
  changes: never,
  diff: never,
  image: never,
  mkdir: never,
  rename: never,
  rm: never,
  history: never,
  restore: never,
  watch: never,
  gitStatus: never,
  gitDiff: never,
  gitAmendInfo: never,
  gitStage: never,
  gitUnstage: never,
  gitDiscard: never,
  gitCommit: never,
  gitFetch: never,
  gitPull: never,
  gitPush: never
}

describe('findAsk', () => {
  it('the first ask for a root re-walks it, later ones do not', async () => {
    const find = vi.fn(async () => ({ ok: true as const, value: { paths: ['a.ts'], indexing: false } }))
    await findAsk({ ...src, find }, 'a', true)()
    await findAsk({ ...src, find }, 'ab', false)()
    expect(find.mock.calls).toEqual([['a', true], ['ab', false]])
  })
  it('answers the paths relative, as the server gave them', async () => {
    const find = async () => ({ ok: true as const, value: { paths: ['src/a.ts'], indexing: true, truncated: true as const } })
    expect(await findAsk({ ...src, find }, 'a', true)()).toEqual({ paths: ['src/a.ts'], indexing: true, truncated: true })
  })
  it('a Runtime without files-find rejects with its code, so the box can say to update it', async () => {
    const find = async () => ({ ok: false as const, failure: { status: 501, code: 'RUNTIME_CAPABILITY_MISSING', message: '', offline: false } })
    await expect(findAsk({ ...src, find }, 'a', true)()).rejects.toMatchObject({ code: 'RUNTIME_CAPABILITY_MISSING' })
  })
})

describe('searchAsk', () => {
  it('one answer per query, done at once, with its cuts as the local search gives them', async () => {
    const search = vi.fn(async () => ({ ok: true as const, value: { matches: [{ path: 'a.ts', line: 1, col: 2, preview: 'x', ranges: [] }], truncated: true, partial: false } }))
    expect(await searchAsk({ ...src, search: search as unknown as ServerSource['search'] }, 'x')()).toEqual({
      matches: [{ path: 'a.ts', line: 1, col: 2, preview: 'x', ranges: [] }],
      searching: false,
      truncated: true
    })
    expect(search.mock.calls).toEqual([['x']])
  })
  it('a refused search rejects, so the box says it cannot search', async () => {
    const search = async () => ({ ok: false as const, failure: { status: 503, code: 'RUNTIME_OFFLINE', message: 'down', offline: true } })
    await expect(searchAsk({ ...src, search }, 'x')()).rejects.toMatchObject({ code: 'RUNTIME_OFFLINE' })
  })
})
