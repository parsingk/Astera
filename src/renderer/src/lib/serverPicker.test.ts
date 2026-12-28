// Remote workspace screens design §2.1, §2.3: the folder picker's server sections, one per paired Runtime.
import { describe, expect, it } from 'vitest'
import { serverCaps, serverSections, servesFiles } from './serverPicker'
import type { RemoteRuntimeInfo } from '../../../core/types'

const rt = (runtimeId: string, over: Partial<RemoteRuntimeInfo> = {}): RemoteRuntimeInfo => ({
  runtimeId,
  name: runtimeId.replace('rt_', ''),
  address: '127.0.0.1',
  port: 1,
  permission: 'read-only',
  lastSeenAt: null,
  offline: null,
  ...over
})

// Server file operations design: the explorer offers make, rename, delete, the watch and downloads by what the Runtime's
// last hello said it serves
describe('serverCaps', () => {
  it('serverCaps reads the three capabilities and says no for an offline Runtime never heard', () => {
    expect(serverCaps(rt('rt_new', { capabilities: ['remote.files', 'remote.files-ops', 'remote.files-watch', 'remote.files-chunk'] }))).toEqual({ ops: true, watch: true, chunk: true, gitWrite: false, lsp: false, run: false, tests: false })
    expect(serverCaps(rt('rt_mid', { capabilities: ['remote.files', 'remote.files-watch'] }))).toEqual({ ops: false, watch: true, chunk: false, gitWrite: false, lsp: false, run: false, tests: false })
    expect(serverCaps(rt('rt_never', { offline: true }))).toEqual({ ops: false, watch: false, chunk: false, gitWrite: false, lsp: false, run: false, tests: false })
    expect(serverCaps(undefined)).toEqual({ ops: false, watch: false, chunk: false, gitWrite: false, lsp: false, run: false, tests: false })
    // Server Git writes (design Part 2): the Git view writes only to a Runtime that serves the git commands
    expect(serverCaps(rt('rt_git', { capabilities: ['remote.files', 'remote.git-write'] })).gitWrite).toBe(true)
  })
  // Server language servers (design §5.2): problems are asked only of a Runtime that runs language servers for a
  // paired computer
  // Server runs (design §5.3): the Run tab asks a Runtime for runs only when its hello names remote.run
  it('serverCaps reads remote.run', () => {
    expect(serverCaps(rt('rt_run', { capabilities: ['remote.files', 'remote.run'] })).run).toBe(true)
    expect(serverCaps(rt('rt_old', { capabilities: ['remote.files', 'remote.lsp'] })).run).toBe(false)
  })
  // Server tests (design §5.3): the Tests tab asks a Runtime for results only when its hello names remote.tests
  it('serverCaps reads remote.tests', () => {
    expect(serverCaps(rt('rt_t', { capabilities: ['remote.run', 'remote.tests'] })).tests).toBe(true)
    expect(serverCaps(rt('rt_run', { capabilities: ['remote.files', 'remote.run'] })).tests).toBe(false)
  })
  it('serverCaps reads remote.lsp', () => {
    expect(serverCaps(rt('rt_lsp', { capabilities: ['remote.files', 'remote.lsp'] })).lsp).toBe(true)
    expect(serverCaps(rt('rt_old', { capabilities: ['remote.files', 'remote.git-write'] })).lsp).toBe(false)
  })
})

describe('serverSections', () => {
  it('a Runtime without remote.files says to update it, an offline one that it cannot be reached, and neither lists projects', () => {
    const s = serverSections(
      [rt('rt_old', { capabilities: ['remote.jobs'], offline: false }), rt('rt_off', { offline: true, capabilities: ['remote.files'] }), rt('rt_ok', { ssh: { destination: 'dev@box' }, capabilities: ['remote.files'], offline: false })],
      {
        rt_old: [{ id: 'p0', name: 'x', path: '/x' }],
        rt_off: [{ id: 'p0', name: 'x', path: '/x' }],
        rt_ok: [{ id: 'p1', name: 'repo', path: '/srv/repo' }, { id: 'unregistered', name: null, path: null }]
      }
    )
    expect(s.map((x) => [x.runtimeId, x.note, x.method, x.state, x.projects.length])).toEqual([
      ['rt_old', 'update', 'direct', 'up', 0],
      ['rt_off', 'offline', 'direct', 'down', 0],
      ['rt_ok', null, 'ssh', 'up', 1]
    ])
    expect(s[2].projects).toEqual([{ id: 'p1', name: 'repo', path: '/srv/repo' }])
  })
  it('a Runtime whose capabilities were never heard is asked for its projects, and a project with no name is named by its id', () => {
    const [s] = serverSections([rt('rt_new')], { rt_new: [{ id: 'p7', name: null, path: '/srv/p7' }, { id: 'p8', name: 'nopath', path: null }] })
    expect(s).toMatchObject({ note: null, state: 'up', projects: [{ id: 'p7', name: 'p7', path: '/srv/p7' }] })
  })
  it('a Runtime not heard from by the list yet is up once its projects answered, and still down when the list says so', () => {
    expect(serverSections([rt('rt_a')], {})[0].state).toBe('unknown')
    expect(serverSections([rt('rt_a')], { rt_a: [] })[0].state).toBe('up')
    expect(serverSections([rt('rt_a', { offline: true })], { rt_a: [{ id: 'p1', name: 'p', path: '/p' }] })[0].state).toBe('down')
  })
  it('a Runtime whose projects were not read yet lists none, without a note', () => {
    expect(serverSections([rt('rt_a')], {})[0]).toMatchObject({ note: null, projects: [] })
  })
  it('a Runtime serves files unless its last hello was heard without remote.files', () => {
    expect(servesFiles(rt('rt_a'))).toBe(true)
    expect(servesFiles(rt('rt_a', { capabilities: ['remote.files'] }))).toBe(true)
    expect(servesFiles(rt('rt_a', { capabilities: [] }))).toBe(false)
    expect(servesFiles(undefined)).toBe(false)
  })
})

// Remote status design §7.8: a disconnected Runtime lists no project, says so, and is asked for none
describe('serverSections and a disconnected Runtime', () => {
  it('lists none of its projects under its own note', () => {
    const s = serverSections([rt('rt_cut', { disconnected: true, capabilities: ['remote.files'] })], { rt_cut: [{ id: 'p0', name: 'x', path: '/x' }] })
    expect(s.map((x) => [x.runtimeId, x.note, x.state, x.projects.length])).toEqual([['rt_cut', 'disconnected', 'down', 0]])
  })
})
