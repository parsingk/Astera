// Remote workspace screens design §2.5: a server file's tab, its buffer, and why it is read-only when it is.
import { describe, expect, it } from 'vitest'
import { bufferAfterRead, bufferOfRead, isServerDirty, restoredServerTab, rootOfServerTab, serverFileTabOf, waitingBuffer, type ServerBuffer } from './serverFile'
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
    expect(isServerDirty({ ...b, lock: 'pairing' })).toBe(false)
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
})
