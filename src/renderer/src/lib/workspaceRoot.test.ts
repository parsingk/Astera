// Remote workspace screens design §2.2: which root the views show, local or a server project, and the server root held
// across tab changes and restarts.
import { beforeEach, describe, expect, it } from 'vitest'
import {
  heldRemoteAfter,
  parseRemoteRoot,
  readHeldRemote,
  sameRoot,
  serverProjectOfCwd,
  stillPaired,
  workspaceRootOf,
  writeHeldRemote,
  type RemoteRoot
} from './workspaceRoot'

let store: Record<string, string>
beforeEach(() => {
  store = {}
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string): string | null => (k in store ? store[k] : null),
    setItem: (k: string, v: string): void => void (store[k] = v),
    removeItem: (k: string): void => void delete store[k]
  }
})

const box: RemoteRoot = { kind: 'remote', runtimeId: 'rt_box', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/Repo' }

describe('serverProjectOfCwd', () => {
  const projects = [
    { id: 'p0', name: 'srv', path: '/srv' },
    { id: 'p1', name: 'repo', path: '/srv/Repo' },
    { id: 'p9', name: null, path: '/opt/x/' },
    { id: 'unregistered', name: null, path: null }
  ]
  it('a server session cwd belongs to the longest project path that holds it, case kept on Linux', () => {
    expect(serverProjectOfCwd('/srv/Repo/src', projects, 'linux')).toEqual({ id: 'p1', name: 'repo', path: '/srv/Repo' })
    expect(serverProjectOfCwd('/srv/Repo', projects, 'linux')).toMatchObject({ id: 'p1' })
    expect(serverProjectOfCwd('/srv/repo/src', projects, 'linux')).toMatchObject({ id: 'p0' })
    expect(serverProjectOfCwd('/srv/Repository', projects, 'linux')).toMatchObject({ id: 'p0' })
    expect(serverProjectOfCwd('/home/u', projects, 'linux')).toBeNull()
  })
  it('a project with no name is named by its id, and a trailing slash on its path does not matter', () => {
    expect(serverProjectOfCwd('/opt/x/y', projects, 'linux')).toEqual({ id: 'p9', name: 'p9', path: '/opt/x/' })
  })
  it('a backslash is part of a name on Linux, not a separator', () => {
    expect(serverProjectOfCwd('/srv\\Repo', projects, 'linux')).toBeNull()
  })
  it('a Windows Runtime compares its paths without case, either separator', () => {
    expect(serverProjectOfCwd('c:\\work\\repo\\src', [{ id: 'p1', name: 'repo', path: 'C:\\Work\\Repo' }], 'win32')).toMatchObject({ id: 'p1' })
    expect(serverProjectOfCwd('C:/Work/Repo', [{ id: 'p1', name: 'repo', path: 'C:\\Work\\Repo\\' }], 'win32')).toMatchObject({ id: 'p1' })
    expect(serverProjectOfCwd('C:\\Work\\Repository', [{ id: 'p1', name: 'repo', path: 'C:\\Work\\Repo' }], 'win32')).toBeNull()
  })
})

describe('the workspace root', () => {
  it('the held server root follows the active root, and the workspace root falls back to it, then to the local one', () => {
    expect(heldRemoteAfter(null, box)).toEqual(box)
    expect(heldRemoteAfter(box, { kind: 'local', path: 'D:\\w' })).toBeNull()
    expect(heldRemoteAfter(box, null)).toEqual(box)
    expect(workspaceRootOf(null, box, 'D:\\w')).toEqual(box)
    expect(workspaceRootOf(null, null, 'D:\\w')).toEqual({ kind: 'local', path: 'D:\\w' })
    expect(workspaceRootOf({ kind: 'local', path: 'E:\\x' }, box, 'D:\\w')).toEqual({ kind: 'local', path: 'E:\\x' })
    expect(workspaceRootOf(null, null, null)).toBeNull()
  })
  it('two server roots are the same by Runtime and project, two local ones by their path', () => {
    expect(sameRoot(box, { ...box, runtimeName: 'renamed', path: '/x' })).toBe(true)
    expect(sameRoot(box, { ...box, projectId: 'p2' })).toBe(false)
    expect(sameRoot({ kind: 'local', path: 'D:\\w' }, { kind: 'local', path: 'D:\\w' })).toBe(true)
    expect(sameRoot({ kind: 'local', path: '/srv/Repo' }, box)).toBe(false)
    expect(sameRoot(null, null)).toBe(false)
  })
  it('a held root whose Runtime is no longer paired is dropped', () => {
    expect(stillPaired(box, [{ runtimeId: 'rt_other' }])).toBeNull()
    expect(stillPaired(box, [{ runtimeId: 'rt_box' }])).toEqual(box)
    expect(stillPaired(null, [{ runtimeId: 'rt_box' }])).toBeNull()
  })
})

describe('the held server root in storage', () => {
  it('survives a restart under cm.workspaceRoot, is cleared by null, and junk there reads as none', () => {
    writeHeldRemote(box)
    expect(JSON.parse(store['cm.workspaceRoot'])).toEqual(box)
    expect(readHeldRemote()).toEqual(box)
    writeHeldRemote(null)
    expect(readHeldRemote()).toBeNull()
    for (const junk of ['{', '"x"', '{"kind":"local","path":"D:\\\\w"}', JSON.stringify({ ...box, runtimeId: '' }), JSON.stringify({ ...box, path: 3 })]) {
      store['cm.workspaceRoot'] = junk
      expect(readHeldRemote(), junk).toBeNull()
    }
  })
  it('parseRemoteRoot keeps only the six fields', () => {
    expect(parseRemoteRoot(JSON.stringify({ ...box, extra: 1 }))).toEqual(box)
  })
})
