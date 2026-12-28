// Remote workspace screens design §2.4: the explorer on a server project, listed folder by folder.
import { describe, expect, it } from 'vitest'
import { changeMarks, emptyServerTree, foldersToRefresh, moveServerSelection, noteRel, rowsOf, toggled, watchedDirs, withListing } from './serverTree'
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

// Server file operations design: what the waiting watch is sent for the explorer
describe('watchedDirs', () => {
  it('watchedDirs lists the top and expanded folders with their stamps', () => {
    let t = withListing(emptyServerTree(), '', { ok: true, value: { entries: [{ name: 'src', kind: 'dir', mtime: 'm' }], truncated: false, stamp: 'top' } })
    t = toggled(t, 'src')
    t = withListing(t, 'src', { ok: true, value: { entries: [], truncated: false, stamp: 'src1' } })
    t = toggled(t, 'gone')
    t = withListing(t, 'gone', { ok: false, failure: { status: 404, code: 'FOLDER_NOT_FOUND', message: '', offline: false } })
    t = toggled(t, 'unread')
    expect(watchedDirs(t)).toEqual([
      { path: '', stamp: 'top' },
      { path: 'src', stamp: 'src1' },
      { path: 'gone', stamp: null },
      { path: 'unread', stamp: null }
    ])
    // A listing whose answer the link lost keeps the stamp it had
    t = withListing(t, 'src', { ok: false, failure: { status: 503, code: 'RUNTIME_OFFLINE', message: '', offline: true } })
    expect(watchedDirs(t)[1]).toEqual({ path: 'src', stamp: 'src1' })
  })
})

describe('serverTree keyboard and notes (review M10)', () => {
  // src (open) > a.ts, b.ts; docs (open, failed to list) > its note; README.md
  let t = withListing(emptyServerTree(), '', ok([dir('src'), dir('docs'), file('README.md')]))
  t = withListing(toggled(t, 'src'), 'src', ok([file('a.ts'), file('b.ts')]))
  t = withListing(toggled(t, 'docs'), 'docs', gone())
  const rows = rowsOf(t)
  const move = (sel: string | null, key: Parameters<typeof moveServerSelection>[2], expanded = t.expanded) => moveServerSelection(rows, sel, key, expanded, 2)

  it('a folder that failed to list or was cut shows one note row under it', () => {
    expect(rows.map((r) => [r.rel, r.kind, r.depth])).toEqual([
      ['src', 'dir', 0],
      ['src/a.ts', 'file', 1],
      ['src/b.ts', 'file', 1],
      ['docs', 'dir', 0],
      [noteRel('docs'), 'note', 1],
      ['README.md', 'file', 0]
    ])
    expect(rows[4]).toMatchObject({ note: 'failed' })
    const cut = withListing(emptyServerTree(), '', { ok: true, value: { entries: [file('a'), file('b')], truncated: true } })
    expect(rowsOf(cut).at(-1)).toMatchObject({ rel: noteRel(''), kind: 'note', depth: 0, note: 'cut', count: 2 })
    // an offline folder keeps its rows and adds no note: the banner says the link is down
    const off = withListing(toggled(t, 'src'), 'src', offline())
    expect(rowsOf(off).some((r) => r.kind === 'note' && r.rel === noteRel('src'))).toBe(false)
  })
  // Deferred minor, now fixed: a note's key was `<folder>/#note`, the same as a real file named `#note` in a cut listing
  it("a note's key never equals a listed path, a file named #note included", () => {
    const cut = withListing(emptyServerTree(), '', { ok: true, value: { entries: [file('#note'), file('b')], truncated: true } })
    const keys = rowsOf(cut).map((r) => r.rel)
    expect(new Set(keys).size).toBe(keys.length)
    expect(noteRel('docs')).toContain('\u0000')
  })
  it('arrows, Home, End and pages move the selection over file and folder rows, never onto a note', () => {
    expect(move('src/b.ts', 'down').selected).toBe('docs')
    expect(move('docs', 'down').selected).toBe('README.md')
    expect(move('README.md', 'up').selected).toBe('docs')
    expect(move('README.md', 'down').selected).toBe('README.md')
    expect(move('src/b.ts', 'home').selected).toBe('src')
    expect(move('src', 'end').selected).toBe('README.md')
    expect(move('src', 'pageDown').selected).toBe('src/b.ts')
    expect(move('README.md', 'pageUp').selected).toBe('src/b.ts')
  })
  it('Right opens a closed folder, Left closes an open one or goes to its parent', () => {
    expect(move('docs', 'right', new Set(['src']))).toEqual({ selected: 'docs', toggle: 'docs' })
    expect(move('src', 'right')).toEqual({ selected: 'src/a.ts' })
    expect(move('src', 'left')).toEqual({ selected: 'src', toggle: 'src' })
    expect(move('src/b.ts', 'left')).toEqual({ selected: 'src' })
    expect(move('README.md', 'left')).toEqual({ selected: 'README.md' })
    expect(move('src/a.ts', 'right')).toEqual({ selected: 'src/a.ts' })
  })
  it('Enter opens a file and toggles a folder', () => {
    expect(move('src/a.ts', 'enter')).toEqual({ selected: 'src/a.ts', open: 'src/a.ts' })
    expect(move('docs', 'enter')).toEqual({ selected: 'docs', toggle: 'docs' })
  })
  it('a selection whose row left the tree moves to nothing and the next key starts at the top', () => {
    expect(move('gone/x.ts', 'down')).toEqual({ selected: 'src' })
    expect(move(null, 'up')).toEqual({ selected: 'src' })
    expect(move(null, 'enter')).toEqual({ selected: 'src' })
  })
})
