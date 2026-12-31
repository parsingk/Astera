import { describe, it, expect } from 'vitest'
import { appTab, browserTab, recordTab, fileTab, parseTab, sessionTab, remoteSessionKey, parseRemoteSessionKey, isRemoteSessionKey, kubeTab, parseKubeTab, pluginTab, parsePluginTab, gitDiffTab, parseGitDiffTab, gitBlameTab, parseGitBlameTab, remoteFileTab, parseRemoteFileTab, remoteMediaTab, parseRemoteMediaTab, remoteDiffTab, parseRemoteDiffTab, remoteGitDiffKey, parseRemoteGitDiffKey, parseTaskMediaTab, taskMediaTab } from './tabId'
import type { GitDiffTarget } from '../git/panelTypes'

describe('tabId', () => {
  it('세션 탭 id를 만들고 되읽는다', () => {
    expect(sessionTab('sess-1')).toBe('session:sess-1')
    expect(parseTab('session:sess-1')).toEqual({ kind: 'session', id: 'sess-1' })
  })

  it('파일 탭 id는 기존 형식과 같다 — file: 다음에 경로 전체', () => {
    expect(fileTab('D:\\repo\\a.ts')).toBe('file:D:\\repo\\a.ts')
  })

  // Windows 경로에는 콜론이 있다. 첫 콜론으로만 쪼개지 않으면 드라이브 문자에서 잘린다.
  it('경로에 콜론이 있어도 첫 콜론으로만 쪼갠다', () => {
    expect(parseTab('file:D:\\repo\\a.ts')).toEqual({ kind: 'file', id: 'D:\\repo\\a.ts' })
  })

  it('기록 탭을 만들고 되읽는다', () => {
    expect(recordTab('auth')).toBe('record:auth')
    expect(parseTab('record:auth')).toEqual({ kind: 'record', id: 'auth' })
  })

  it('접두사가 없거나 알 수 없는 종류는 null', () => {
    expect(parseTab('sess-1')).toBeNull()
    expect(parseTab('run:1')).toBeNull()
    expect(parseTab('widget:x')).toBeNull()
  })

  it('종류만 있고 id가 빈 문자열이면 null', () => {
    expect(parseTab('session:')).toBeNull()
    expect(parseTab('record:')).toBeNull()
  })

  it('미리보기 탭을 만들고 되읽는다', () => {
    expect(browserTab('8d0f')).toBe('browser:8d0f')
    expect(parseTab('browser:8d0f')).toEqual({ kind: 'browser', id: '8d0f' })
  })

  it('미리보기 탭도 id 가 빈 문자열이면 null', () => {
    expect(parseTab('browser:')).toBeNull()
  })

  // 콜론으로 시작하는 문자열은 종류가 빈 문자열이므로 탭 id가 아니다
  it('콜론으로 시작하면 null', () => {
    expect(parseTab(':sess-1')).toBeNull()
  })

  it('an app mirror tab is one per session, by session id', () => {
    expect(appTab('s-1')).toBe('app:s-1')
    expect(parseTab('app:s-1')).toEqual({ kind: 'app', id: 's-1' })
    expect(parseTab('app:')).toBeNull()
  })

  // Remote Runtime Phase 9b (D1.4): a remote session's key is `<runtimeId>:<sessionId>`, so its tab is
  // `session:<runtimeId>:<sessionId>` and a local session's tab does not change.
  it('a remote session key makes the remote tab id and reads back; a local id is not one', () => {
    const key = remoteSessionKey('rt_1', 's1')
    expect(sessionTab(key)).toBe('session:rt_1:s1')
    expect(parseTab(sessionTab(key))).toEqual({ kind: 'session', id: 'rt_1:s1' })
    expect(parseRemoteSessionKey(key)).toEqual({ runtimeId: 'rt_1', sessionId: 's1' })
    expect(isRemoteSessionKey(key)).toBe(true)
    expect(parseRemoteSessionKey('5f0c2a1e-1111-4222-8333-944445555666')).toBeNull()
    expect(isRemoteSessionKey('term_1')).toBe(false)
    expect(parseRemoteSessionKey(':s1')).toBeNull()
    expect(parseRemoteSessionKey('rt_1:')).toBeNull()
  })

  // A cluster object's editor tab (kube cluster view spec 4.6): the id is the whole record, so every part is encoded and
  // an EKS context's colons and slash cannot split it.
  it('round-trips a kube tab id with odd characters', () => {
    const ref = { context: 'arn:aws:eks:ap-northeast-2:1:cluster/a b', namespace: 'api', resource: 'pods', kind: 'Pod', name: 'w-1' }
    const id = kubeTab(ref)
    expect(parseTab(id)?.kind).toBe('kube')
    expect(parseKubeTab(parseTab(id)!.id)).toEqual(ref)
  })

  it('keeps a cluster-scoped ref and refuses junk', () => {
    expect(parseKubeTab(parseTab(kubeTab({ context: 'c', namespace: null, resource: 'nodes', kind: 'Node', name: 'n1' }))!.id)?.namespace).toBeNull()
    expect(parseKubeTab('only/three/parts')).toBeNull()
    expect(parseKubeTab('c//pods/Pod/w/extra')).toBeNull()
    expect(parseKubeTab('c/api/pods/Pod/')).toBeNull() // no name
    expect(parseKubeTab('%E0%A4%A/api/pods/Pod/w')).toBeNull() // a broken escape
  })

  // A plugin's panel (Phase 2 step 3): one tab per panel, named by the plugin and the panel, neither of which holds a colon
  it('round-trips a plugin panel tab, a scoped plugin too', () => {
    expect(pluginTab('hello-panel', 'hello')).toBe('plugin:hello-panel:hello')
    expect(parseTab(pluginTab('@acme/tools', 'main'))).toEqual({ kind: 'plugin', id: '@acme/tools:main' })
    expect(parsePluginTab(parseTab(pluginTab('@acme/tools', 'main'))!.id)).toEqual({ pluginId: '@acme/tools', panelId: 'main' })
  })

  it('refuses a plugin tab id that does not name one plugin and one panel', () => {
    expect(parsePluginTab('hello-panel')).toBeNull()
    expect(parsePluginTab(':hello')).toBeNull()
    expect(parsePluginTab('hello-panel:')).toBeNull()
    expect(parsePluginTab('a:b:')).toBeNull()
    expect(parsePluginTab('a:b:c:d')).toBeNull()
    expect(parsePluginTab('a:b:%E0%A4%A')).toBeNull() // a broken escape
  })

  // A tab a panel opened for one thing (plugin results in tabs): its key sits after the panel, escaped, so it may hold a
  // colon or a slash
  it('round-trips a plugin panel tab opened under a key', () => {
    const id = pluginTab('db', 'explorer', 'table:p1/shop.orders 한')
    expect(id).toBe(`plugin:db:explorer:${encodeURIComponent('table:p1/shop.orders 한')}`)
    expect(parsePluginTab(parseTab(id)!.id)).toEqual({ pluginId: 'db', panelId: 'explorer', key: 'table:p1/shop.orders 한' })
  })
})

// Remote workspace screens design §2.5, §2.7: a server's file and a server change's diff, kept apart from local ids
describe('server file and diff tabs', () => {
  it('a server file tab keeps its path exact, colons and backslashes included', () => {
    const t = { runtimeId: 'rt_box', projectId: 'p1', path: 'src/Dir/a\\b:c.ts' }
    expect(remoteFileTab(t)).toBe('rfile:rt_box:p1:src/Dir/a\\b:c.ts')
    expect(parseTab(remoteFileTab(t))).toEqual({ kind: 'rfile', id: 'rt_box:p1:src/Dir/a\\b:c.ts' })
    expect(parseRemoteFileTab('rt_box:p1:src/Dir/a\\b:c.ts')).toEqual(t)
  })
  it('the same relative path on two Runtimes or projects is two tabs, and case is kept', () => {
    expect(remoteFileTab({ runtimeId: 'rt_a', projectId: 'p1', path: 'a.ts' })).not.toBe(remoteFileTab({ runtimeId: 'rt_b', projectId: 'p1', path: 'a.ts' }))
    expect(remoteFileTab({ runtimeId: 'rt_a', projectId: 'p1', path: 'a.ts' })).not.toBe(remoteFileTab({ runtimeId: 'rt_a', projectId: 'p2', path: 'a.ts' }))
    expect(remoteFileTab({ runtimeId: 'rt_a', projectId: 'p1', path: 'A.ts' })).not.toBe(remoteFileTab({ runtimeId: 'rt_a', projectId: 'p1', path: 'a.ts' }))
  })
  it('an rfile or rdiff id with an empty part is no tab', () => {
    for (const rest of ['', 'rt', 'rt:', 'rt:p1', 'rt:p1:', ':p1:a.ts', 'rt::a.ts']) {
      expect(parseRemoteFileTab(rest), rest).toBeNull()
      expect(parseRemoteDiffTab(rest), rest).toBeNull()
    }
  })
  it('a server diff tab names its Runtime, project and file id', () => {
    const t = { runtimeId: 'rt_box', projectId: 'p1', fileId: 'f:1' }
    expect(remoteDiffTab(t)).toBe('rdiff:rt_box:p1:f:1')
    expect(parseTab(remoteDiffTab(t))).toEqual({ kind: 'rdiff', id: 'rt_box:p1:f:1' })
    expect(parseRemoteDiffTab('rt_box:p1:f:1')).toEqual(t)
  })
})

describe('git diff tabs', () => {
  const BS = String.fromCharCode(92)
  const target: GitDiffTarget = { root: `D:${BS}r`, side: { commit: 'abc1234' }, path: 'a/한 b.ts', oldPath: 'a/c.ts' }

  it('a git diff tab round-trips a Windows root, a commit side and a rename', () => {
    const id = gitDiffTab(target)
    expect(id.startsWith('git:')).toBe(true)
    expect(parseTab(id)).toEqual({ kind: 'git', id: id.slice(4) })
    expect(parseGitDiffTab(id.slice(4))).toEqual(target)
  })

  it('round-trips the working and staged sides without a rename', () => {
    for (const side of ['working', 'staged'] as const) {
      const t: GitDiffTarget = { root: '/repo', side, path: 'x/y z.txt' }
      expect(parseGitDiffTab(gitDiffTab(t).slice(4))).toEqual(t)
    }
  })

  it('the same diff makes the same id and another side another id', () => {
    expect(gitDiffTab({ root: '/r', side: 'working', path: 'a' })).toBe(gitDiffTab({ root: '/r', side: 'working', path: 'a' }))
  })

  it('round trips a diff between two commits and refuses a half range', () => {
    const t = { root: 'C:/r', side: { commit: 'b'.repeat(40), base: 'a'.repeat(40) }, path: 'x.ts' }
    expect(parseGitDiffTab(gitDiffTab(t).slice(4))).toEqual(t)
    expect(gitDiffTab(t)).not.toBe(gitDiffTab({ ...t, side: { commit: 'b'.repeat(40) } }))
    expect(parseGitDiffTab(['C:/r', 'c:abcd..', 'x.ts', ''].map(encodeURIComponent).join('/'))).toBe(null)
    expect(parseGitDiffTab(['C:/r', 'c:..abcd', 'x.ts', ''].map(encodeURIComponent).join('/'))).toBe(null)
    expect(gitDiffTab({ root: '/r', side: 'working', path: 'a' })).not.toBe(gitDiffTab({ root: '/r', side: 'staged', path: 'a' }))
  })

  it('refuses what gitDiffTab did not make', () => {
    expect(parseGitDiffTab('x')).toBeNull()
    expect(parseGitDiffTab('%E0%A4%A/working/a/')).toBeNull()
    expect(parseGitDiffTab('%2Fr/other/a/')).toBeNull()
    expect(parseGitDiffTab('%2Fr/c%3Azz/a/')).toBeNull()
    expect(parseGitDiffTab('/working//')).toBeNull()
  })
})

describe('gitBlameTab', () => {
  const h = 'ab12'.repeat(10)
  it('round trips a work tree blame and a commit blame, a Windows root and a path with spaces and #', () => {
    for (const t of [
      { root: 'C:\\work\\repo', rev: 'working' as const, path: 'src/a b#1.ts' },
      { root: '/r', rev: h, path: 'x/y.ts' }
    ]) {
      const id = gitBlameTab(t)
      expect(id.startsWith('git:')).toBe(true)
      expect(parseGitBlameTab(id.slice(4))).toEqual(t)
    }
  })

  it('is not a diff tab, and a diff tab is not a blame tab', () => {
    const blame = gitBlameTab({ root: '/r', rev: 'working', path: 'a' }).slice(4)
    expect(parseGitDiffTab(blame)).toBeNull()
    expect(parseGitBlameTab(gitDiffTab({ root: '/r', side: 'working', path: 'a' }).slice(4))).toBeNull()
    expect(parseGitBlameTab(gitDiffTab({ root: '/r', side: { commit: h }, path: 'a' }).slice(4))).toBeNull()
  })

  it('refuses a revision that is not a hash, a fourth part, and an empty root or path', () => {
    expect(parseGitBlameTab('%2Fr/b%3AHEAD/a/')).toBeNull()
    expect(parseGitBlameTab('%2Fr/b%3Aworking/a/old')).toBeNull()
    expect(parseGitBlameTab('/b%3Aworking/a/')).toBeNull()
    expect(parseGitBlameTab('%2Fr/b%3Aworking//')).toBeNull()
    expect(parseGitBlameTab('%2Fr/b%3Aworking/a')).toBeNull()
  })
})

// Server Git writes (design Part 2): a server change's staged or unstaged diff rides in the diff tab's file id, a key a
// files-changes id (base64url, no colon) never is
describe('remoteGitDiffKey', () => {
  it('round-trips a side and a path with colons and Korean, and reads a files-changes id as none', () => {
    for (const side of ['staged', 'working'] as const)
      for (const path of ['src/a.js', 'a:b/c:d.txt', '한글 파일.txt']) expect(parseRemoteGitDiffKey(remoteGitDiffKey(side, path))).toEqual({ side, path })
    expect(remoteGitDiffKey('staged', 'src/a.js')).toBe('staged:src/a.js')
    expect(parseRemoteGitDiffKey('aGVsbG8td29ybGQx')).toBeNull()
    expect(parseRemoteGitDiffKey('head:src/a.js')).toBeNull()
    expect(parseRemoteGitDiffKey('staged:')).toBeNull()
    const tab = remoteDiffTab({ runtimeId: 'rt', projectId: 'p1', fileId: remoteGitDiffKey('working', 'a:b.txt') })
    expect(parseRemoteDiffTab(tab.slice('rdiff:'.length))?.fileId).toBe('working:a:b.txt')
  })

  // Remote render and outputs design §7.2: a remote video or image tab, whose id is its whole record
  it('a remote media tab id round-trips, colons and backslashes in the path included', () => {
    const t = { runtimeId: 'rt', projectId: 'p1', path: 'out/a:b\\c.mp4' }
    expect(remoteMediaTab(t)).toBe('rmedia:rt:p1:out/a:b\\c.mp4')
    expect(parseTab(remoteMediaTab(t))).toEqual({ kind: 'rmedia', id: 'rt:p1:out/a:b\\c.mp4' })
    expect(parseRemoteMediaTab('rt:p1:out/a:b\\c.mp4')).toEqual(t)
    expect(parseRemoteMediaTab('rt:p1:')).toBeNull()
    expect(parseRemoteMediaTab('rt')).toBeNull()
  })
})

describe('a Task’s file in a tab', () => {
  const t = { runtimeId: 'local', computer: 'rt-1', taskId: 'task_1', file: 'out/a:b/c d.mp4' }
  it('the tab id is the whole record', () => {
    expect(parseTab(taskMediaTab(t))).toEqual({ kind: 'tmedia', id: 'local:rt-1:task_1:out/a:b/c d.mp4' })
    expect(parseTaskMediaTab('local:rt-1:task_1:out/a:b/c d.mp4')).toEqual(t)
  })
  it('anything else names no file', () => {
    for (const rest of ['', 'local', 'local:rt-1:task_1', 'local:rt-1:task_1:', ':rt-1:task_1:a.mp4', 'local::task_1:a.mp4', 'local:rt-1::a.mp4']) expect(parseTaskMediaTab(rest), rest).toBeNull()
  })
})
