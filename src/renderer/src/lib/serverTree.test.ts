// Remote workspace screens design §2.4: the explorer on a server project, listed folder by folder.
import { describe, expect, it } from 'vitest'
import { changeMarks, emptyServerTree, foldersToRefresh, rowsOf, toggled, withListing } from './serverTree'
import type { ServerAnswer, ServerEntry } from './serverSource'

const file = (name: string, over: Partial<ServerEntry> = {}): ServerEntry => ({ name, kind: 'file', mtime: 'm', ...over })
const dir = (name: string): ServerEntry => ({ name, kind: 'dir', mtime: 'm' })
const ok = (entries: ServerEntry[]): ServerAnswer<{ entries: ServerEntry[]; truncated: boolean }> => ({ ok: true, value: { entries, truncated: false } })
const offline = (): ServerAnswer<never> => ({ ok: false, failure: { status: 503, code: 'RUNTIME_OFFLINE', message: 'down', offline: true } })
const gone = (): ServerAnswer<never> => ({ ok: false, failure: { status: 404, code: 'FILE_NOT_FOUND', message: 'not there', offline: false } })

describe('serverTree', () => {
  it('a folder keeps what it last held when the Runtime cannot be reached', () => {
    const t1 = withListing(emptyServerTree(), '', ok([dir('src'), file('A.ts')]))
    const t2 = withListing(t1, '', offline())
    expect(rowsOf(t2).map((r) => r.name)).toEqual(['src', 'A.ts'])
  })
  it('a folder the server no longer has drops its rows and says why', () => {
    const t = withListing(withListing(emptyServerTree(), '', ok([file('a.ts')])), '', gone())
    expect(rowsOf(t)).toEqual([])
    expect(t.dirs[''].error).toMatchObject({ code: 'FILE_NOT_FOUND' })
  })
  it('rows put folders first and keep the server spelling of each name', () => {
    const t = withListing(emptyServerTree(), '', ok([file('b.ts'), dir('Src'), file('A\\x.ts')]))
    expect(rowsOf(t).map((r) => r.name)).toEqual(['Src', 'b.ts', 'A\\x.ts'])
  })
  it('an expanded folder lists its rows below it, one level deeper, with paths joined by /', () => {
    let t = withListing(emptyServerTree(), '', ok([dir('src'), file('z.ts')]))
    t = toggled(t, 'src')
    t = withListing(t, 'src', ok([file('a.ts')]))
    expect(rowsOf(t).map((r) => [r.rel, r.depth])).toEqual([['src', 0], ['src/a.ts', 1], ['z.ts', 0]])
    expect(rowsOf(toggled(t, 'src')).map((r) => r.rel)).toEqual(['src', 'z.ts'])
  })
  it('a link is listed as what it points to, and one outside the project as a file marked outside', () => {
    const t = withListing(emptyServerTree(), '', ok([file('l1', { kind: 'link', target: 'dir' }), file('l2', { kind: 'link', outside: true })]))
    expect(rowsOf(t).map((r) => [r.name, r.kind, r.outside])).toEqual([['l1', 'dir', false], ['l2', 'file', true]])
  })
  it('the folders refreshed are the top and every expanded one', () => {
    let t = withListing(emptyServerTree(), '', ok([dir('a'), dir('b')]))
    t = toggled(toggled(t, 'a'), 'b')
    t = toggled(t, 'b')
    expect(foldersToRefresh(t)).toEqual(['', 'a'])
  })
  it('change marks give each file its letter and each folder the count of changes below it', () => {
    const m = changeMarks([
      { id: 'f1', path: 'src/a.ts', status: 'modified' },
      { id: 'f2', path: 'src/deep/n.ts', status: 'added' },
      { id: 'f3', path: 'gone.ts', status: 'deleted' },
      { id: 'f4', path: 'src/new.ts', oldPath: 'old.ts', status: 'renamed' }
    ])
    expect(m.files).toEqual({ 'src/a.ts': 'M', 'src/deep/n.ts': 'A', 'gone.ts': 'D', 'src/new.ts': 'R' })
    expect(m.folders).toEqual({ src: 3, 'src/deep': 1 })
  })
})
