// Remote workspace screens design §2.2: a server project's paths are joined with / only, never by this computer's rules.
import { describe, expect, it } from 'vitest'
import { decodeUriPath, resolveRelative } from '../../../core/files/paths'
import { baseName, joinRel, parentRel, relOfServerPath, serverPathOf } from './serverPath'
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

describe('a server path back to the project (server markdown preview)', () => {
  const repo: RemoteRoot = { ...box, path: '/srv/repo' }
  const win: RemoteRoot = { ...box, path: 'c:\\repo' }
  it('a server path inside the project gives its relative path, one outside gives null', () => {
    expect(relOfServerPath(repo, '/srv/repo/docs/a.md', 'linux')).toBe('docs/a.md')
    expect(relOfServerPath({ ...repo, path: '/srv/repo/' }, '/srv/repo/a.md', 'linux')).toBe('a.md')
    expect(relOfServerPath(repo, '/srv/other/x.png', 'linux')).toBeNull()
    expect(relOfServerPath(repo, '/srv/repo2/x', 'linux')).toBeNull()
    expect(relOfServerPath(repo, '/srv/repo', 'linux')).toBeNull()
    // a POSIX server keeps case: another folder by its letters
    expect(relOfServerPath(repo, '/srv/Repo/a.md', 'linux')).toBeNull()
    // a Windows Runtime (Review Focus 2): drive and \, compared without case, either separator
    expect(relOfServerPath(win, 'C:\\Repo\\docs\\A.md', 'win32')).toBe('docs/A.md')
    expect(relOfServerPath(win, 'C:/Repo/docs/A.md', 'win32')).toBe('docs/A.md')
    expect(relOfServerPath(win, 'C:\\Repo2\\x', 'win32')).toBeNull()
    expect(relOfServerPath({ ...win, path: 'C:\\' }, 'C:\\a\\b.md', 'win32')).toBe('a/b.md')
    // a drive path with no platform known yet is still read as Windows
    expect(relOfServerPath(win, 'C:\\Repo\\a.md', undefined)).toBe('a.md')
  })
  it('a picture path written with ./, %20, ?raw=1 or #part maps to the project path the local preview would read', () => {
    // the preview's own rule (MarkdownPreview resolveImageSrc): cut ?/# on the encoded text, decode, resolve
    const target = (docPath: string, src: string): string => resolveRelative(docPath, decodeUriPath(src.split(/[?#]/)[0]))
    const posix = (src: string): string | null => relOfServerPath(repo, target('/srv/repo/docs/README.md', src), 'linux')
    expect(posix('./img/a%20b.png?raw=1#part')).toBe('docs/img/a b.png')
    expect(posix('img/a.png#x')).toBe('docs/img/a.png')
    expect(posix('../logo.png')).toBe('logo.png')
    expect(posix('../../other/logo.png')).toBeNull()
    expect(relOfServerPath(win, target('C:\\Repo\\docs\\README.md', './img/a%20b.png?raw=1'), 'win32')).toBe('docs/img/a b.png')
  })
})
