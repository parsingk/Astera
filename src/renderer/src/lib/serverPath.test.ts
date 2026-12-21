// Remote workspace screens design §2.2: a server project's paths are joined with / only, never by this computer's rules.
import { describe, expect, it } from 'vitest'
import { baseName, joinRel, parentRel, serverPathOf } from './serverPath'
import type { RemoteRoot } from './workspaceRoot'

const box: RemoteRoot = { kind: 'remote', runtimeId: 'rt_box', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/Repo' }

describe('server paths', () => {
  it('names keep their case and backslashes: only / separates a server path', () => {
    expect(baseName('src/Dir/a\\b.ts')).toBe('a\\b.ts')
    expect(baseName('A.ts')).toBe('A.ts')
    expect(joinRel('', 'A.ts')).toBe('A.ts')
    expect(joinRel('src/Dir', 'a.ts')).toBe('src/Dir/a.ts')
    expect(parentRel('src/Dir/a.ts')).toBe('src/Dir')
    expect(parentRel('a.ts')).toBe('')
  })
  it('the server path joins the project path with the Runtime own separator', () => {
    expect(serverPathOf(box, 'src/a.ts', 'linux')).toBe('/srv/Repo/src/a.ts')
    expect(serverPathOf({ ...box, path: '/srv/Repo/' }, 'a.ts', 'linux')).toBe('/srv/Repo/a.ts')
    expect(serverPathOf({ ...box, path: 'C:\\Work\\Repo' }, 'src/a.ts', 'win32')).toBe('C:\\Work\\Repo\\src\\a.ts')
    expect(serverPathOf(box, '', 'linux')).toBe('/srv/Repo')
  })
})
