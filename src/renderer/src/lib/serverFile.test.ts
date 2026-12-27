// Remote workspace screens design §2.5: a server file's tab, its buffer, and why it is read-only when it is.
import { describe, expect, it } from 'vitest'
import { afterWrite, bufferAfterRead, bufferOfRead, canSaveServer, goneFor, isServerDirty, lockedForLink, onServerRevision, overwriteArgs, restoredServerTab, rootOfServerTab, serverFileTabOf, waitingBuffer, withPairing, type ServerBuffer } from './serverFile'
import type { RemoteRoot } from './workspaceRoot'
import type { ServerAnswer, ServerRead } from './serverSource'

const read = (o: Partial<ServerRead> = {}): ServerRead => ({ revision: 'r1', size: 1, mtime: 'm', binary: false, utf8: true, truncated: false, content: '', ...o })
const okRead: ServerAnswer<ServerRead> = { ok: true, value: read({ content: 'hi' }) }
const offline: ServerAnswer<ServerRead> = { ok: false, failure: { status: 503, code: 'RUNTIME_OFFLINE', message: 'down', offline: true } }
const refused: ServerAnswer<ServerRead> = { ok: false, failure: { status: 403, code: 'OUTSIDE_ROOT', message: 'outside the project', offline: false } }
const ID = 'rfile:rt:p1:a.ts'

describe('serverFile', () => {
  it('a read-only pairing, a binary file and a cut file are each locked with their own reason', () => {
    expect(bufferOfRead(read({ content: 'x' }), 'read-only').lock).toBe('pairing')
    expect(bufferOfRead(read({ binary: true, content: undefined }), 'full-control').lock).toBe('binary')
    expect(bufferOfRead(read({ utf8: false }), 'full-control').lock).toBe('binary')
    expect(bufferOfRead(read({ content: 'x', truncated: true }), 'full-control').lock).toBe('large')
    expect(bufferOfRead(read({ content: 'x' }), 'full-control', { outside: true }).lock).toBe('outside')
    expect(bufferOfRead(read({ content: 'a\r\nb' }), 'full-control')).toMatchObject({ lock: null, content: 'a\nb', savedContent: 'a\nb', eol: '\r\n', revision: 'r1', loading: false })
  })
  it('an answer for a tab closed meanwhile changes nothing', () => {
    expect(bufferAfterRead({}, ID, okRead, 'full-control')).toEqual({})
  })
  it('a restored tab waits while its Runtime is down and opens on the first answer', () => {
    const waiting = { [ID]: waitingBuffer() }
    expect(bufferAfterRead(waiting, ID, offline, 'full-control')[ID].lock).toBe('waiting')
    expect(bufferAfterRead(waiting, ID, okRead, 'full-control')[ID]).toMatchObject({ lock: null, content: 'hi' })
  })
  it('a refused read shows the Host message and keeps nothing to save', () => {
    const b = bufferAfterRead({ [ID]: { ...waitingBuffer(), lock: null, loading: true } }, ID, refused, 'full-control')[ID]
    expect(b).toMatchObject({ loading: false, error: 'outside the project' })
    expect(isServerDirty(b)).toBe(false)
  })
  it('a buffer is dirty only when it can be saved and its text moved', () => {
    const b: ServerBuffer = { ...bufferOfRead(read({ content: 'a' }), 'full-control'), content: 'b' }
    expect(isServerDirty(b)).toBe(true)
    // a read-only pairing is never typed in, so text that moved there was typed before: it can still be lost
    expect(isServerDirty({ ...b, lock: 'pairing' })).toBe(true)
    expect(isServerDirty({ ...b, lock: 'large' })).toBe(false)
    expect(isServerDirty({ ...b, lock: 'offline' })).toBe(true)
  })

  it("a tab names its Runtime, project and server path, and gives its project's root back", () => {
    const root: RemoteRoot = { kind: 'remote', runtimeId: 'rt', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: 'D:\\work\\repo' }
    const tab = serverFileTabOf(root, 'src/a.ts', 'win32', false)
    expect(tab).toMatchObject({ id: 'rfile:rt:p1:src/a.ts', title: 'a.ts', serverPath: 'D:\\work\\repo\\src\\a.ts', rel: 'src/a.ts', outside: false })
    expect(rootOfServerTab(tab)).toEqual(root)
  })
  it('a saved tab comes back with its project path taken from its server path', () => {
    const tab = restoredServerTab('rfile:rt:p1:src/a.ts', { runtimeName: 'build-box', projectName: 'repo', serverPath: '/srv/repo/src/a.ts' })
    expect(tab).toMatchObject({ runtimeId: 'rt', projectId: 'p1', rel: 'src/a.ts', projectPath: '/srv/repo', title: 'a.ts', runtimeName: 'build-box' })
    expect(restoredServerTab('rfile:broken', { runtimeName: 'x', projectName: 'y', serverPath: '/a' })).toBeNull()
  })

  const buffer = (o: Partial<ServerBuffer> = {}): ServerBuffer => ({ ...bufferOfRead(read({ content: 'old' }), 'full-control'), ...o })
  const conflict = (current?: string): ServerAnswer<{ revision: string }> => ({
    ok: false,
    failure: { status: 409, code: 'REVISION_CONFLICT', message: 'changed', ...(current ? { current } : {}), offline: false }
  })
  const failure = (status: number, code: string): ServerAnswer<{ revision: string }> => ({ ok: false, failure: { status, code, message: code, offline: false } })
  const offlineFailure = (): ServerAnswer<{ revision: string }> => ({ ok: false, failure: { status: 503, code: 'RUNTIME_OFFLINE', message: 'down', offline: true } })
  const readOk = (o: Partial<ServerRead>): ServerAnswer<ServerRead> => ({ ok: true, value: read(o) })

  it('only a write the server answered marks the buffer saved', () => {
    const b = buffer({ content: 'new', savedContent: 'old', revision: 'r1', changedOnServer: true })
    expect(afterWrite(b, 'new', { ok: true, value: { revision: 'r2' } })).toMatchObject({ outcome: 'saved', buffer: { savedContent: 'new', revision: 'r2', changedOnServer: false } })
    for (const f of [conflict('r9'), failure(409, 'RUNTIME_OUTCOME_UNKNOWN'), offlineFailure()])
      expect(afterWrite(b, 'new', f)).toMatchObject({ buffer: { savedContent: 'old', revision: 'r1' } })
    expect(afterWrite(b, 'new', conflict('r9')).outcome).toBe('conflict')
    expect(afterWrite(b, 'new', failure(409, 'RUNTIME_OUTCOME_UNKNOWN')).outcome).toBe('failed')
  })
  it('a save keeps what was typed while it was on its way', () => {
    const b = buffer({ content: 'newer', savedContent: 'old', revision: 'r1' })
    expect(afterWrite(b, 'new', { ok: true, value: { revision: 'r2' } }).buffer).toMatchObject({ content: 'newer', savedContent: 'new' })
  })
  it('overwrite writes over the revision the conflict named, or creates the file when it named none', () => {
    expect(overwriteArgs({ status: 409, code: 'REVISION_CONFLICT', message: '', current: 'r9', offline: false })).toEqual({ expect: 'r9' })
    expect(overwriteArgs({ status: 409, code: 'REVISION_CONFLICT', message: '', offline: false })).toEqual({ create: true })
  })
  it('a save is sent only for an unlocked dirty buffer while its link is up', () => {
    const dirty = buffer({ content: 'new', savedContent: 'old' })
    expect(canSaveServer(dirty, { down: false, lastReadAt: 1, hostOff: false, disconnected: false })).toBe(true)
    expect(canSaveServer(dirty, { down: true, lastReadAt: 1, hostOff: false, disconnected: false })).toBe(false)
    expect(canSaveServer({ ...dirty, lock: 'pairing' }, { down: false, lastReadAt: 1, hostOff: false, disconnected: false })).toBe(false)
    expect(canSaveServer({ ...dirty, revision: null }, { down: false, lastReadAt: 1, hostOff: false, disconnected: false })).toBe(false)
    expect(canSaveServer(buffer({ content: 'same', savedContent: 'same' }), { down: false, lastReadAt: 1, hostOff: false, disconnected: false })).toBe(false)
  })
  it('a server change reloads a clean tab and only marks a dirty one', () => {
    expect(onServerRevision(buffer({ revision: 'r1' }), readOk({ revision: 'r2', content: 'srv' }))).toMatchObject({ action: 'reload', buffer: { content: 'srv', revision: 'r2' } })
    expect(onServerRevision(buffer({ revision: 'r1', content: 'mine', savedContent: 'old' }), readOk({ revision: 'r2' }))).toMatchObject({ action: 'mark', buffer: { content: 'mine', changedOnServer: true } })
    expect(onServerRevision(buffer({ revision: 'r1' }), readOk({ revision: 'r1' })).action).toBe('ignore')
    // The server's text taken over a lost save: that save is over, and the same text coming back later is somebody's
    expect(onServerRevision(buffer({ revision: 'r1', lostSave: 'mine' }), readOk({ revision: 'r2', content: 'srv' })).buffer.lostSave).toBeUndefined()
    expect(onServerRevision(buffer({ revision: 'r1' }), { ok: false, failure: { status: 503, code: 'RUNTIME_OFFLINE', message: '', offline: true } }).action).toBe('ignore')
  })
  it('a dropped link locks a buffer as offline with its text kept, and only offline is lifted when it is back', () => {
    const dirty = buffer({ content: 'mine', savedContent: 'old' })
    expect(lockedForLink(dirty, true)).toMatchObject({ lock: 'offline', content: 'mine' })
    expect(lockedForLink(lockedForLink(dirty, true), false).lock).toBeNull()
    expect(lockedForLink({ ...dirty, lock: 'pairing' }, true).lock).toBe('pairing')
    expect(lockedForLink({ ...dirty, lock: 'pairing' }, false).lock).toBe('pairing')
    expect(lockedForLink({ ...dirty, lock: 'waiting' }, true).lock).toBe('waiting')
    expect(lockedForLink(dirty, false)).toBe(dirty)
  })
  it("a reload takes the new read's lock: a file now binary or past 1 MiB is read-only, a read-only pairing stays so", () => {
    const clean = buffer({ revision: 'r1', content: 'a', savedContent: 'a' })
    expect(onServerRevision(clean, readOk({ revision: 'r2', binary: true, content: undefined }), 'full-control').buffer.lock).toBe('binary')
    expect(onServerRevision(clean, readOk({ revision: 'r2', utf8: false }), 'full-control').buffer.lock).toBe('binary')
    expect(onServerRevision(clean, readOk({ revision: 'r2', truncated: true, content: 'x' }), 'full-control').buffer.lock).toBe('large')
    expect(onServerRevision(clean, readOk({ revision: 'r2', content: 'x' }), 'read-only').buffer.lock).toBe('pairing')
    expect(onServerRevision(clean, readOk({ revision: 'r2', content: 'x' }), 'full-control', { outside: true }).buffer.lock).toBe('outside')
    const reloaded = onServerRevision(clean, readOk({ revision: 'r2', binary: true, content: undefined }), 'full-control').buffer
    expect(canSaveServer({ ...reloaded, content: 'typed' }, { down: false, lastReadAt: 1, hostOff: false, disconnected: false })).toBe(false)
  })
  it('a file deleted on the server marks the tab, clean or not, and its save is a conflict that offers to create it', () => {
    const gone = { ok: false as const, failure: { status: 404, code: 'FILE_NOT_FOUND', message: 'no such file', offline: false } }
    expect(onServerRevision(buffer({ revision: 'r1' }), gone, 'full-control')).toMatchObject({ action: 'mark', buffer: { changedOnServer: true } })
    expect(onServerRevision(buffer({ revision: 'r1', content: 'mine', savedContent: 'old' }), gone, 'full-control')).toMatchObject({ action: 'mark', buffer: { content: 'mine', changedOnServer: true } })
    const b = buffer({ content: 'new', savedContent: 'old', revision: 'r1' })
    expect(afterWrite(b, 'new', failure(404, 'FILE_NOT_FOUND'))).toMatchObject({ outcome: 'conflict', buffer: { savedContent: 'old', revision: 'r1' } })
    expect(overwriteArgs({ status: 404, code: 'FILE_NOT_FOUND', message: '', offline: false })).toEqual({ create: true })
  })
  it('a waiting tab whose read is refused stops waiting: it shows why and is not read again', () => {
    const b = bufferAfterRead({ [ID]: waitingBuffer() }, ID, refused, 'full-control')[ID]
    expect(b).toMatchObject({ lock: null, loading: false, error: 'outside the project' })
    expect(isServerDirty(b)).toBe(false)
    expect(canSaveServer({ ...b, content: 'x' }, { down: false, lastReadAt: 1, hostOff: false, disconnected: false })).toBe(false)
  })

  it('an answer for a closed tab or an offline answer while waiting returns the same buffers', () => {
    const none = {}
    expect(bufferAfterRead(none, ID, okRead, 'full-control')).toBe(none)
    const waiting = { [ID]: waitingBuffer() }
    expect(bufferAfterRead(waiting, ID, offline, 'full-control')).toBe(waiting)
  })
  it('a tab opened offline waits for its link instead of showing the failure', () => {
    const b = bufferAfterRead({ [ID]: { ...waitingBuffer(), lock: null } }, ID, offline, 'full-control')[ID]
    expect(b).toMatchObject({ lock: 'waiting', error: null, loading: true })
  })
  it('an unknown permission opens read-only until the paired list says otherwise', () => {
    const b = bufferAfterRead({ [ID]: waitingBuffer() }, ID, okRead, undefined)[ID]
    expect(b.lock).toBe('pairing')
    expect(withPairing(b, 'full-control').lock).toBeNull()
    const open = bufferOfRead(read({ content: 'x' }), 'full-control')
    expect(withPairing(open, 'full-control')).toBe(open)
    expect(withPairing(open, 'read-only').lock).toBe('pairing')
    expect(withPairing(open, undefined).lock).toBe('pairing')
    const binary = bufferOfRead(read({ binary: true, content: undefined }), undefined)
    expect(withPairing(binary, 'full-control')).toBe(binary)
    const off = { ...open, lock: 'offline' as const }
    expect(withPairing(off, 'read-only')).toBe(off)
  })
  it("a removed Runtime's tab is gone with its text kept, and pairing it again lifts only that", () => {
    const dirty = { ...bufferOfRead(read({ content: 'a' }), 'full-control'), content: 'typed' }
    const gone = goneFor(dirty, false)
    expect(gone).toMatchObject({ lock: 'gone', content: 'typed' })
    expect(isServerDirty(gone)).toBe(true)
    expect(canSaveServer(gone, { down: false, lastReadAt: 1, hostOff: false, disconnected: false })).toBe(false)
    expect(goneFor(gone, false)).toBe(gone)
    expect(goneFor(gone, true).lock).toBeNull()
    const off = { ...dirty, lock: 'offline' as const }
    expect(goneFor(off, true)).toBe(off)
    const waiting = waitingBuffer()
    expect(goneFor(waiting, false)).toBe(waiting)
  })
  it("describe gives a failure's words", () => {
    const b = bufferAfterRead({ [ID]: waitingBuffer() }, ID, refused, 'full-control', { describe: () => 'X' })[ID]
    expect(b.error).toBe('X')
  })
})
