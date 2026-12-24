// The renderer's rules for a remote preview tab (remote preview design §7.3, §7.5, §7.6, §7.7).
import { describe, expect, it } from 'vitest'
import type { BrowserTab, RemoteTabPart } from '../components/WorkbenchTabs'
import type { PreviewForwardState } from '../../../core/types'
import {
  afterRefusedLoad,
  connectedRemoteTab,
  failureTitleKey,
  forwardIdsOf,
  gateNotice,
  heldRefreshed,
  isOwnOrigin,
  joinedRemoteTab,
  movedRemoteTab,
  newlyDropped,
  otherPortStep,
  ownStartOf,
  refusalNotice,
  refusedAs,
  refusedByMain,
  reloadsOnMove,
  remoteCtxOfRoot,
  remoteCtxOfTab,
  remoteChip,
  remoteChipTitle,
  remoteHrefOf,
  remoteViewOf,
  restoredBrowserTab,
  runsToPreview,
  sameRemoteTab,
  savedBrowserOf,
  standingRefusals,
  strayHome,
  strayOf
} from './remotePreview'

const part = (o: Partial<RemoteTabPart> = {}): RemoteTabPart => ({
  runtimeId: 'rt_1',
  runtimeName: 'build-box',
  root: { projectId: 'p1', projectName: 'shop', path: '/srv/shop' },
  target: 'localhost',
  port: 5173,
  forwardId: 'f1',
  local: 5173,
  ipv6: true,
  ...o
})
const tab = (o: Partial<BrowserTab> = {}): BrowserTab => ({ id: 'browser:1', url: 'http://localhost:5173/', title: '', projectRoot: '', remote: part(), ...o })

describe('sameRemoteTab (§7.5: the local rule, held to the remote)', () => {
  const asked = { runtimeId: 'rt_1', projectId: 'p1', localUrl: 'http://localhost:5173' }
  it('is a remote tab of the same Runtime and project on the same address, compared as addresses', () => {
    expect(sameRemoteTab(tab(), asked)).toBe(true)
    expect(sameRemoteTab(tab({ url: 'http://LOCALHOST:5173/' }), asked)).toBe(true)
    expect(sameRemoteTab(tab({ url: 'http://localhost:5173/admin' }), asked)).toBe(false)
  })
  it('is not another Runtime’s tab, nor another project’s', () => {
    expect(sameRemoteTab(tab({ remote: part({ runtimeId: 'rt_2' }) }), asked)).toBe(false)
    expect(sameRemoteTab(tab({ remote: part({ root: { projectId: 'p2', projectName: 'api', path: '/srv/api' } }) }), asked)).toBe(false)
    expect(sameRemoteTab(tab({ remote: part({ root: undefined }) }), asked)).toBe(false)
  })
  it('two without a project are the same, one with and one without are not', () => {
    expect(sameRemoteTab(tab({ remote: part({ root: undefined }) }), { ...asked, projectId: null })).toBe(true)
    expect(sameRemoteTab(tab(), { ...asked, projectId: null })).toBe(false)
  })
  it('is never a local tab or an agent’s, even on the character for character same address', () => {
    expect(sameRemoteTab(tab({ remote: undefined, projectRoot: 'C:/w/shop' }), asked)).toBe(false)
    expect(sameRemoteTab(tab({ agentSessionId: 's1' }), asked)).toBe(false)
  })
})

describe('isOwnOrigin', () => {
  it('is a loopback address on the tab’s own local port, whichever loopback name it uses', () => {
    const t = tab({ remote: part({ port: 5173, local: 5174 }) })
    expect(isOwnOrigin(t, 'http://localhost:5174/x')).toBe(true)
    expect(isOwnOrigin(t, 'http://127.0.0.1:5174/')).toBe(true)
    expect(isOwnOrigin(t, 'http://localhost:5173/')).toBe(false)
    expect(isOwnOrigin(t, 'https://example.com:5174/')).toBe(false)
    expect(isOwnOrigin(t, 'not a url')).toBe(false)
    // Final review 1: the forward listens on 127.0.0.1 and [::1] alone. Its number on another loopback address is
    // another program of this computer
    expect(isOwnOrigin(t, 'http://127.0.0.2:5174/')).toBe(false)
    expect(isOwnOrigin(t, 'http://0.0.0.0:5174/')).toBe(false)
    expect(isOwnOrigin(t, 'http://app.localhost:5174/')).toBe(true)
    expect(isOwnOrigin(t, 'http://[::1]:5174/')).toBe(true)
  })
  it('is nothing for a tab that has no forward yet, or is not remote', () => {
    expect(isOwnOrigin(tab({ remote: part({ local: null, forwardId: null }) }), 'http://localhost:5173/')).toBe(false)
    expect(isOwnOrigin(tab({ remote: undefined }), 'http://localhost:5173/')).toBe(false)
  })
  it('reads the scheme’s own port', () => {
    expect(isOwnOrigin(tab({ remote: part({ port: 80, local: 80 }) }), 'http://localhost/')).toBe(true)
  })
})

describe('remoteChip (§7.5)', () => {
  it('is the Runtime’s name, with the remote port when the local one differs', () => {
    expect(remoteChip(part())).toEqual({ label: 'build-box', moved: false })
    expect(remoteChip(part({ local: 5174 }))).toEqual({ label: 'build-box :5173', moved: true })
  })
  it('a tab held without a forward has not moved', () => {
    expect(remoteChip(part({ local: null, forwardId: null }))).toEqual({ label: 'build-box', moved: false })
  })
})

describe('the gate, said at once (§7.3)', () => {
  it('names what a paired Runtime is missing', () => {
    expect(gateNotice({ permission: 'full-control', ssh: { destination: 'build-box' } })).toBeNull()
    expect(gateNotice({ permission: 'read-only', ssh: { destination: 'build-box' } })).toBe('preview.remote.readOnly')
    expect(gateNotice({ permission: 'full-control' })).toBe('preview.remote.sshOnly')
    expect(gateNotice({ permission: 'full-control', ssh: null })).toBe('preview.remote.sshOnly')
    // As main says it: the route first
    expect(gateNotice({ permission: 'read-only' })).toBe('preview.remote.sshOnly')
  })
  // Review Focus 4: the list of Runtimes has not arrived yet
  it('says nothing about a Runtime it does not know: main is asked', () => {
    expect(gateNotice(undefined)).toBeNull()
  })
  it('words main’s refusal', () => {
    const u = 'http://localhost:5173/a'
    expect(refusalNotice('RUNTIME_READ_ONLY', u)).toEqual({ key: 'preview.remote.readOnly' })
    expect(refusalNotice('RUNTIME_SSH_ONLY', u)).toEqual({ key: 'preview.remote.sshOnly' })
    expect(refusalNotice('RUNTIME_NOT_FOUND', u)).toEqual({ key: 'preview.remote.gone' })
  })
  // Final review 10: neither is a Runtime that is no longer paired
  it('does not say the Runtime is gone for a call that failed, or for an address that cannot be opened', () => {
    expect(refusalNotice('FAILED', 'http://localhost:5173/a')).toEqual({ key: 'settings.remote.connect.fail.ssh-network.title' })
    expect(refusalNotice('STOPPED', 'http://localhost:5173/a')).toEqual({ key: 'settings.remote.connect.fail.ssh-network.title' })
    // The address is named without what it may carry of a sign-in
    expect(refusalNotice('BAD_TARGET', 'http://user:pw@localhost:3000/x')).toEqual({ key: 'preview.error.failed', params: { detail: 'localhost:3000' } })
    expect(refusalNotice('BAD_TARGET', 'http://localhost:0/')).toEqual({ key: 'preview.error.failed', params: { detail: 'localhost:0' } })
    expect(refusalNotice('BAD_TARGET', 'nonsense')).toEqual({ key: 'preview.error.failed', params: { detail: 'nonsense' } })
  })
})

describe('failureTitleKey (§7.6)', () => {
  it('is each reason’s existing title', () => {
    expect(failureTitleKey('read-only')).toBe('preview.remote.readOnly')
    expect(failureTitleKey('ssh-only')).toBe('preview.remote.sshOnly')
    expect(failureTitleKey('gone')).toBe('preview.remote.gone')
    expect(failureTitleKey('ssh-auth')).toBe('settings.remote.connect.fail.ssh-auth.title')
    expect(failureTitleKey('ssh-missing')).toBe('settings.remote.connect.fail.ssh-missing.title')
    expect(failureTitleKey('ssh-network')).toBe('settings.remote.connect.fail.ssh-network.title')
    expect(failureTitleKey('ssh-host-key-unknown')).toBe('settings.remote.connect.hostKey.unknownTitle')
    expect(failureTitleKey('ssh-host-key-changed')).toBe('settings.remote.connect.hostKey.changedTitle')
  })
})

describe('remoteViewOf (§7.6)', () => {
  const view = (state: PreviewForwardState | undefined, o: Partial<{ loadFailed: boolean; pageShown: boolean; pending: boolean; gaveUp: boolean }> = {}) =>
    remoteViewOf({ state, loadFailed: false, pageShown: false, pending: false, gaveUp: false, ...o })
  it('is connecting until the forward is up for the first time', () => {
    expect(view(undefined)).toEqual({ kind: 'connecting' })
    expect(view({ kind: 'connecting' })).toEqual({ kind: 'connecting' })
  })
  it('is nothing over a page that loaded', () => {
    expect(view({ kind: 'up', blocked: false }, { pageShown: true })).toBeNull()
    expect(view({ kind: 'up', blocked: false })).toBeNull()
  })
  it('waits for the port while the awaited run is alive, and says the port is empty otherwise', () => {
    expect(view({ kind: 'up', blocked: false }, { loadFailed: true, pending: true })).toEqual({ kind: 'waiting' })
    expect(view({ kind: 'up', blocked: false }, { loadFailed: true, pending: true, gaveUp: true })).toEqual({ kind: 'empty' })
    expect(view({ kind: 'up', blocked: false }, { loadFailed: true })).toEqual({ kind: 'empty' })
  })
  it('says blocked when the page could not load, whatever else it waits for', () => {
    expect(view({ kind: 'up', blocked: true }, { loadFailed: true })).toEqual({ kind: 'blocked' })
    expect(view({ kind: 'up', blocked: true }, { loadFailed: true, pending: true })).toEqual({ kind: 'blocked' })
  })
  // Final review 18: ssh says a refused channel without saying whose. One of the forwards the person's own config
  // has for the host may be the one the remote refuses, while this tab's page loads through its own
  it('is nothing over a page that loaded, though ssh said a channel was refused', () => {
    expect(view({ kind: 'up', blocked: true }, { pageShown: true })).toBeNull()
    expect(view({ kind: 'up', blocked: true })).toBeNull()
  })
  it('a drop is a band over a page that is showing, and the whole message when none is', () => {
    expect(view({ kind: 'dropped' }, { pageShown: true })).toEqual({ kind: 'dropped', overPage: true })
    expect(view({ kind: 'dropped' })).toEqual({ kind: 'dropped', overPage: false })
    expect(view({ kind: 'dropped' }, { loadFailed: true, pageShown: false })).toEqual({ kind: 'dropped', overPage: false })
  })
  it('a failure has its reason’s title, and Retry unless the Runtime itself may not be previewed', () => {
    expect(view({ kind: 'failed', reason: 'ssh-auth' })).toEqual({ kind: 'failed', titleKey: 'settings.remote.connect.fail.ssh-auth.title', retry: true })
    expect(view({ kind: 'failed', reason: 'ssh-network' }, { pageShown: true })).toMatchObject({ kind: 'failed', retry: true })
    for (const reason of ['read-only', 'ssh-only', 'gone'] as const) expect(view({ kind: 'failed', reason })).toMatchObject({ kind: 'failed', retry: false })
  })
})

describe('remoteHrefOf', () => {
  it('gives a remote address back, and null for anything else', () => {
    expect(remoteHrefOf('http://localhost:5173/a')).toBe('http://localhost:5173/a')
    expect(remoteHrefOf('http://0.0.0.0:8000')).toBe('http://0.0.0.0:8000')
    for (const h of ['https://example.com/', 'mailto:a@b', '#frag', './docs/readme.md', 'localhost:3000', '', null, undefined]) expect(remoteHrefOf(h), String(h)).toBeNull()
  })
  // Final review 3: left to the anchor, these went to the system browser, which opens this computer's port
  it('keeps every loopback address for the remote preview, also one it cannot open', () => {
    expect(remoteHrefOf('http://user:pw@localhost:3000/')).toBe('http://user:pw@localhost:3000/')
    expect(remoteHrefOf('http://localhost:0/')).toBe('http://localhost:0/')
  })
})

describe('runsToPreview (§7.7)', () => {
  const row = (o: Partial<{ runId: string; launchId: string; configId: string; status: string; byOther: boolean }> = {}) => ({
    runId: 'r1',
    launchId: 'l1',
    configId: 'web',
    status: 'running',
    byOther: false,
    ...o
  })
  const configs = [
    { id: 'web', type: 'npm', previewUrl: 'http://localhost:5173/' },
    { id: 'api', type: 'npm' },
    { id: 'site', type: 'npm', previewUrl: 'https://staging.example.com/' },
    { id: 'all', type: 'compound', previewUrl: 'http://localhost:9000/' }
  ]
  const ask = (rows: ReturnType<typeof row>[], o: { own?: string[]; offered?: string[] } = {}) =>
    runsToPreview({ rows, ownLaunches: new Set(o.own ?? ['l1']), configs, offered: new Set(o.offered ?? []) })
  it('opens the preview of a run this app started, once it runs', () => {
    expect(ask([row()])).toEqual([{ runId: 'r1', url: 'http://localhost:5173/' }])
  })
  it('never for a run someone else started, or one this app did not start', () => {
    expect(ask([row({ byOther: true })])).toEqual([])
    expect(ask([row({ launchId: 'l9' })])).toEqual([])
  })
  it('once per run', () => {
    expect(ask([row()], { offered: ['r1'] })).toEqual([])
  })
  it('not before it runs, nor after it ended', () => {
    expect(ask([row({ status: 'exited' })])).toEqual([])
    expect(ask([row({ status: 'stopping' })])).toEqual([])
  })
  it('nothing for a configuration with no preview URL, a compound one, or an address that is the same from every computer', () => {
    expect(ask([row({ configId: 'api' })])).toEqual([])
    expect(ask([row({ configId: 'all' })])).toEqual([])
    expect(ask([row({ configId: 'site' })])).toEqual([])
    expect(ask([row({ configId: 'gone' })])).toEqual([])
  })
})

describe('what layout memory keeps of a browser tab (§7.8)', () => {
  const kept = { runtimeId: 'rt_1', runtimeName: 'build-box', target: 'localhost', port: 5173 }
  const project = { projectId: 'p1', projectName: 'shop', path: '/srv/shop' }
  it('a local tab is kept as before, with no remote part', () => {
    const saved = savedBrowserOf({ id: 'browser:1', url: 'http://localhost:3000/', title: 'shop', projectRoot: 'C:/w/shop' })
    expect(saved).toEqual({ url: 'http://localhost:3000/', title: 'shop', projectRoot: 'C:/w/shop' })
    expect(saved).not.toHaveProperty('remote')
  })
  it('a remote tab is kept by its Runtime, target, port and project, never by its forward', () => {
    expect(savedBrowserOf(tab({ url: 'http://localhost:5173/admin', title: 'admin' }))).toEqual({
      url: 'http://localhost:5173/admin',
      title: 'admin',
      projectRoot: '',
      remote: { ...kept, ...project }
    })
    expect(savedBrowserOf(tab({ remote: part({ root: undefined }) })).remote).toEqual(kept)
  })
  it('its address is kept as the remote has it: the remote port, not the one this computer gave it', () => {
    const moved = tab({ url: 'http://localhost:5174/admin?x=1#top', remote: part({ local: 5174 }) })
    expect(savedBrowserOf(moved).url).toBe('http://localhost:5173/admin?x=1#top')
  })
  it('a page the tab left for is kept as it is', () => {
    expect(savedBrowserOf(tab({ url: 'https://login.example.com/cb?code=1' })).url).toBe('https://login.example.com/cb?code=1')
  })
  // The tab moved to another of the Runtime's ports: that port's forward is another tab's, and may not be there next time
  it('a place on another loopback port is kept as the tab’s own port instead', () => {
    expect(savedBrowserOf(tab({ url: 'http://localhost:8080/api/docs' })).url).toBe('http://localhost:5173/')
    expect(savedBrowserOf(tab({ url: 'http://localhost:8080/api/docs', remote: part({ local: 5174 }) })).url).toBe('http://localhost:5173/')
  })
  it('a held tab, which has no forward, is kept as it was read', () => {
    const held = tab({ url: 'http://localhost:5173/admin', remote: part({ forwardId: null, local: null, ipv6: false }) })
    expect(savedBrowserOf(held).url).toBe('http://localhost:5173/admin')
  })

  it('a restored local tab is the stored one', () => {
    const back = restoredBrowserTab('browser:1', { url: 'http://localhost:3000/', title: 'shop', projectRoot: 'C:/w/shop' })
    expect(back).toEqual({ id: 'browser:1', url: 'http://localhost:3000/', title: 'shop', projectRoot: 'C:/w/shop' })
  })
  it('a restored remote tab is held: it names its Runtime and port, and has no forward', () => {
    const back = restoredBrowserTab('browser:1', { url: 'http://localhost:5173/admin', title: 'admin', projectRoot: '', remote: { ...kept, ...project } })
    expect(back).toEqual({
      id: 'browser:1',
      url: 'http://localhost:5173/admin',
      title: 'admin',
      projectRoot: '',
      remote: { runtimeId: 'rt_1', runtimeName: 'build-box', root: project, target: 'localhost', port: 5173, forwardId: null, local: null, ipv6: false }
    })
    expect(restoredBrowserTab('browser:1', { url: 'http://localhost:5173/', title: '', projectRoot: '', remote: kept }).remote).not.toHaveProperty('root')
  })
  it('a restored remote tab never belongs to a folder of this computer', () => {
    expect(restoredBrowserTab('browser:1', { url: 'http://localhost:5173/', title: '', projectRoot: 'C:/w/shop', remote: kept }).projectRoot).toBe('')
  })
  // A record edited by hand, or written while the tab was on another port: never this computer's port under the chip
  it('a restored remote tab whose address is a loopback one on another port starts at its own port', () => {
    expect(restoredBrowserTab('browser:1', { url: 'http://localhost:22/', title: '', projectRoot: '', remote: kept }).url).toBe('http://localhost:5173/')
    expect(restoredBrowserTab('browser:1', { url: 'https://login.example.com/', title: '', projectRoot: '', remote: kept }).url).toBe('https://login.example.com/')
    expect(restoredBrowserTab('browser:1', { url: 'not a url', title: '', projectRoot: '', remote: kept }).url).toBe('http://localhost:5173/')
  })
  it('round-trips', () => {
    const t = tab({ url: 'http://localhost:5174/admin', title: 'admin', remote: part({ local: 5174 }) })
    const back = restoredBrowserTab(t.id, savedBrowserOf(t))
    expect(savedBrowserOf(back)).toEqual(savedBrowserOf(t))
  })
})

describe('a tab and its forward', () => {
  it('a tab that got its forward is on the address this computer shows it at', () => {
    const held = tab({ url: 'http://localhost:5173/admin?x=1', remote: part({ forwardId: null, local: null, ipv6: false }) })
    const got = connectedRemoteTab(held, { forwardId: 'f9', local: 5174, ipv6: true })
    expect(got.url).toBe('http://localhost:5174/admin?x=1')
    expect(got.remote).toMatchObject({ forwardId: 'f9', local: 5174, ipv6: true, port: 5173 })
    expect(got.partition).toBe('persist:preview-remote-rt_1')
  })
  it('a tab that was on a page elsewhere stays there', () => {
    const held = tab({ url: 'https://login.example.com/cb', remote: part({ forwardId: null, local: null }) })
    expect(connectedRemoteTab(held, { forwardId: 'f9', local: 5174, ipv6: false }).url).toBe('https://login.example.com/cb')
  })
  it('a tab that is not remote is left as it is', () => {
    const local = tab({ remote: undefined, projectRoot: 'C:/w' })
    expect(connectedRemoteTab(local, { forwardId: 'f9', local: 5174, ipv6: false })).toBe(local)
  })
  it('a forward that moved takes its tab’s own pages to the new port, and leaves a page elsewhere alone', () => {
    const t = tab({ url: 'http://localhost:5173/admin#top' })
    const moved = movedRemoteTab(t, 5180)
    expect(moved.url).toBe('http://localhost:5180/admin#top')
    expect(moved.remote?.local).toBe(5180)
    const away = movedRemoteTab(tab({ url: 'https://login.example.com/' }), 5180)
    expect(away.url).toBe('https://login.example.com/')
    expect(away.remote?.local).toBe(5180)
  })
  it('a forward on the port the tab already has changes nothing', () => {
    const t = tab()
    expect(movedRemoteTab(t, 5173)).toBe(t)
    const local = tab({ remote: undefined })
    expect(movedRemoteTab(local, 5180)).toBe(local)
  })
  it('main’s refusal is the failure the tab then shows', () => {
    expect(refusedAs('RUNTIME_READ_ONLY')).toBe('read-only')
    expect(refusedAs('RUNTIME_SSH_ONLY')).toBe('ssh-only')
    expect(refusedAs('RUNTIME_NOT_FOUND')).toBe('gone')
    expect(refusedAs('BAD_TARGET')).toBe('gone')
    // The call itself failed: worth another try
    expect(refusedAs('FAILED')).toBe('ssh-network')
  })
  it('the chip’s tooltip names the remote address, or says the port moved', () => {
    const t = (key: string, p?: Record<string, unknown>): string => `${key}${JSON.stringify(p)}`
    expect(remoteChipTitle(part(), t)).toBe('preview.remote.chip{"name":"build-box","address":"localhost:5173"}')
    expect(remoteChipTitle(part({ local: 5174 }), t)).toBe('preview.remote.moved{"port":5173,"local":5174}')
    expect(remoteChipTitle(part({ local: null, forwardId: null }), t)).toBe('preview.remote.chip{"name":"build-box","address":"localhost:5173"}')
  })
})

describe('newlyDropped: whose link to ask about', () => {
  const tabs = [tab({ id: 'browser:1', remote: part({ forwardId: 'f1' }) }), tab({ id: 'browser:2', remote: part({ forwardId: 'f2', runtimeId: 'rt_2' }) }), tab({ id: 'browser:3', remote: undefined })]
  it('names the Runtime of a forward that just dropped, once', () => {
    const first = newlyDropped(tabs, { f1: { state: { kind: 'dropped' } }, f2: { state: { kind: 'up', blocked: false } } }, new Set())
    expect(first.runtimes).toEqual(['rt_1'])
    expect([...first.dropped]).toEqual(['f1'])
    const again = newlyDropped(tabs, { f1: { state: { kind: 'dropped' } }, f2: { state: { kind: 'up', blocked: false } } }, first.dropped)
    expect(again.runtimes).toEqual([])
    expect([...again.dropped]).toEqual(['f1'])
  })
  it('asks again when it drops after having come back', () => {
    const up = newlyDropped(tabs, { f1: { state: { kind: 'up', blocked: false } } }, new Set(['f1']))
    expect([...up.dropped]).toEqual([])
    expect(newlyDropped(tabs, { f1: { state: { kind: 'dropped' } } }, up.dropped).runtimes).toEqual(['rt_1'])
  })
  it('one ask for a Runtime whose forwards dropped together, and none for a forward no tab uses', () => {
    const both = [tab({ id: 'browser:1', remote: part({ forwardId: 'f1' }) }), tab({ id: 'browser:2', remote: part({ forwardId: 'f2', port: 8080, local: 8080 }) })]
    const now = newlyDropped(both, { f1: { state: { kind: 'dropped' } }, f2: { state: { kind: 'dropped' } }, f9: { state: { kind: 'dropped' } } }, new Set())
    expect(now.runtimes).toEqual(['rt_1'])
    expect([...now.dropped].sort()).toEqual(['f1', 'f2'])
  })
})

describe('remoteCtxOfRoot / remoteCtxOfTab (§7.2: the Runtime is the surface’s own, and the project the click came from)', () => {
  const root = { kind: 'remote' as const, runtimeId: 'rt_1', runtimeName: 'build-box', projectId: 'p1', projectName: 'shop', path: '/srv/shop' }
  it('a project’s root names its Runtime and itself', () => {
    expect(remoteCtxOfRoot(root)).toEqual({ runtimeId: 'rt_1', runtimeName: 'build-box', root })
  })
  it('a tab hands on the project it was opened from, as a root', () => {
    expect(remoteCtxOfTab(part())).toEqual({ runtimeId: 'rt_1', runtimeName: 'build-box', root })
  })
  it('a tab opened from no project hands on none', () => {
    expect(remoteCtxOfTab(part({ root: undefined }))).toEqual({ runtimeId: 'rt_1', runtimeName: 'build-box', root: null })
  })
})

describe('a tab whose page is on another forward (§7.5: a move stays in the tab)', () => {
  const own = tab({ id: 'browser:1', url: 'http://localhost:40001/', remote: part({ port: 5173, local: 40001 }) })
  const joined = { forwardId: 'f2', target: 'localhost', port: 8080, local: 8080, ipv6: false }

  it('strayOf: the loopback port its page is on when that is not its forward’s, else null', () => {
    expect(strayOf(own)).toBeNull()
    expect(strayOf({ ...own, url: 'http://127.0.0.1:40001/a' })).toBeNull()
    expect(strayOf({ ...own, url: 'http://localhost:8080/docs' })).toBe(8080)
    expect(strayOf({ ...own, url: 'http://[::1]:8080/' })).toBe(8080)
    expect(strayOf({ ...own, url: 'http://localhost/' })).toBe(80)
    // A page elsewhere is where the tab went, a held tab has no forward to be off, and a local tab is no remote tab
    expect(strayOf({ ...own, url: 'https://example.com/' })).toBeNull()
    expect(strayOf(tab({ url: 'http://localhost:8080/', remote: part({ forwardId: null, local: null }) }))).toBeNull()
    expect(strayOf(tab({ url: 'http://localhost:8080/', remote: undefined }))).toBeNull()
  })
  it('joinedRemoteTab: the tab is on that forward now, and keeps the one it came from', () => {
    const at = { ...own, url: 'http://localhost:8080/docs' }
    const t = joinedRemoteTab(at, joined)
    expect(t.url).toBe('http://localhost:8080/docs')
    expect(t.remote).toEqual({ ...part({ port: 8080, local: 8080, forwardId: 'f2', ipv6: false }), held: [{ forwardId: 'f1', target: 'localhost', port: 5173, local: 40001, ipv6: true }] })
    // The chip and the saved form follow the page
    expect(remoteChip(t.remote!).label).toBe('build-box')
    expect(savedBrowserOf(t)).toEqual({ url: 'http://localhost:8080/docs', title: '', projectRoot: '', remote: { runtimeId: 'rt_1', runtimeName: 'build-box', target: 'localhost', port: 8080, projectId: 'p1', projectName: 'shop', path: '/srv/shop' } })
  })
  it('joinedRemoteTab: back on the forward it came from, the two change places and none is kept twice', () => {
    const there = joinedRemoteTab({ ...own, url: 'http://localhost:8080/' }, joined)
    const back = joinedRemoteTab({ ...there, url: 'http://localhost:40001/' }, { forwardId: 'f1', target: 'localhost', port: 5173, local: 40001, ipv6: true })
    expect(back.remote).toEqual({ ...part({ port: 5173, local: 40001 }), held: [{ forwardId: 'f2', target: 'localhost', port: 8080, local: 8080, ipv6: false }] })
    // The forward it is on already: the same tab
    expect(joinedRemoteTab(back, { forwardId: 'f1', target: 'localhost', port: 5173, local: 40001, ipv6: true })).toBe(back)
    expect(joinedRemoteTab(tab({ remote: undefined }), joined).remote).toBeUndefined()
    const held = tab({ remote: part({ forwardId: null, local: null }) })
    expect(joinedRemoteTab(held, joined)).toBe(held)
  })
  it('forwardIdsOf: every forward the tab uses, which it gives back when it closes', () => {
    expect(forwardIdsOf(own)).toEqual(['f1'])
    expect(forwardIdsOf(joinedRemoteTab({ ...own, url: 'http://localhost:8080/' }, joined))).toEqual(['f2', 'f1'])
    expect(forwardIdsOf(tab({ remote: part({ forwardId: null, local: null }) }))).toEqual([])
    expect(forwardIdsOf(tab({ remote: undefined }))).toEqual([])
  })
  it('heldRefreshed: a forward it came from that listens on another port now is known by the new one', () => {
    const t = joinedRemoteTab({ ...own, url: 'http://localhost:8080/' }, joined)
    expect(heldRefreshed(t, { f1: { local: 40001 }, f2: { local: 8080 } })).toBe(t)
    expect(heldRefreshed(t, {})).toBe(t)
    const moved = heldRefreshed(t, { f1: { local: 40009 } })
    expect(moved.remote?.held).toEqual([{ forwardId: 'f1', target: 'localhost', port: 5173, local: 40009, ipv6: true }])
    expect(moved.url).toBe(t.url)
    expect(moved.remote?.local).toBe(8080)
    expect(heldRefreshed(own, { f1: { local: 40009 } })).toBe(own)
  })
  it('ownStartOf: the start of the tab’s own forward as this computer shows it, where a tab found on a port that is not the Runtime’s goes back', () => {
    expect(ownStartOf(own.remote!)).toBe('http://localhost:40001/')
    expect(ownStartOf(part({ local: null, forwardId: null }))).toBe('http://localhost:5173/')
  })
  it('a restored tab keeps no forward it came from', () => {
    const t = joinedRemoteTab({ ...own, url: 'http://localhost:8080/' }, joined)
    expect(restoredBrowserTab('browser:9', savedBrowserOf(t)).remote).toEqual({ ...part({ port: 8080, local: null, forwardId: null, ipv6: false }) })
  })
})

describe('otherPortStep (§7.5: another loopback port, asked for by the page)', () => {
  const moved = tab({ id: 'browser:1', url: 'http://localhost:5174/', remote: part({ port: 5173, local: 5174 }) })
  const same = tab({ id: 'browser:2', url: 'http://localhost:8080/', remote: part({ port: 8080, local: 8080, forwardId: 'f2' }) })
  const other = tab({ id: 'browser:3', url: 'http://localhost:9000/', remote: part({ runtimeId: 'rt_2', port: 9000, local: 9000, forwardId: 'f3' }) })
  const tabs = [moved, same, other]

  it('is nothing for an address that is not a remote one, or a tab that is not remote', () => {
    expect(otherPortStep(tabs, moved, 'https://example.com/', 'window')).toBeNull()
    expect(otherPortStep(tabs, tab({ remote: undefined }), 'http://localhost:8080/', 'window')).toBeNull()
  })
  it('the page’s own remote port, here on another number, is the page itself: the local form of the address', () => {
    expect(otherPortStep(tabs, moved, 'http://localhost:5173/admin?x=1', 'move')).toEqual({ kind: 'own', url: 'http://localhost:5174/admin?x=1' })
    expect(otherPortStep(tabs, moved, 'http://127.0.0.1:5173/admin', 'window')).toEqual({ kind: 'own', url: 'http://127.0.0.1:5174/admin' })
  })
  it('another loopback address of the remote on that number is not the page itself', () => {
    expect(otherPortStep(tabs, moved, 'http://127.0.0.2:5173/', 'move')).toEqual({ kind: 'offer', port: 5173 })
  })
  it('a new window goes to a port this Runtime has open, on the same number or another', () => {
    // Named by the number it has here: main is asked whether that forward stands, and opens none (final review 2)
    expect(otherPortStep(tabs, moved, 'http://localhost:8080/docs', 'window')).toEqual({ kind: 'open', local: 8080, ipv6: true, port: 8080 })
    // The remote's 5173 is here on 5174: the page named the remote's number, and the port is open (real check, scene 13)
    expect(otherPortStep(tabs, same, 'http://localhost:5173/docs', 'window')).toEqual({ kind: 'open', local: 5174, ipv6: true, port: 5173 })
  })
  it('a move main refused goes on in the tab when the port is open here on another number: the address in its local form', () => {
    expect(otherPortStep(tabs, same, 'http://localhost:5173/docs?x=1', 'move')).toEqual({ kind: 'there', url: 'http://localhost:5174/docs?x=1', local: 5174, port: 5173 })
    expect(otherPortStep(tabs, same, 'http://[::1]:5173/', 'move')).toEqual({ kind: 'there', url: 'http://[::1]:5174/', local: 5174, port: 5173 })
  })
  it('a move main refused to a port open on its own number is offered: main lets a forward that is up through itself', () => {
    expect(otherPortStep(tabs, moved, 'http://localhost:8080/docs', 'move')).toEqual({ kind: 'offer', port: 8080 })
  })
  it('a port a tab still uses from an earlier page counts as open', () => {
    // browser:5 is on 8080 now and came from the remote's 3000, here on 40001
    const came = tab({ id: 'browser:5', url: 'http://localhost:8080/', remote: part({ port: 8080, local: 8080, forwardId: 'f2', held: [{ forwardId: 'f5', target: 'localhost', port: 3000, local: 40001, ipv6: true }] }) })
    expect(otherPortStep([came], came, 'http://localhost:3000/a', 'window')).toEqual({ kind: 'open', local: 40001, ipv6: true, port: 3000 })
    expect(otherPortStep([came], came, 'http://localhost:3000/a', 'move')).toEqual({ kind: 'there', url: 'http://localhost:40001/a', local: 40001, port: 3000 })
  })
  it('a number that is only this computer’s, another Runtime’s port, another target, or a tab with no forward is offered', () => {
    // The moved tab's local number means the remote's 5174 to a page, which nobody opened
    expect(otherPortStep(tabs, same, 'http://localhost:5174/', 'window')).toEqual({ kind: 'offer', port: 5174 })
    expect(otherPortStep(tabs, same, 'http://localhost:5174/', 'move')).toEqual({ kind: 'offer', port: 5174 })
    expect(otherPortStep(tabs, moved, 'http://localhost:9000/', 'window')).toEqual({ kind: 'offer', port: 9000 })
    expect(otherPortStep(tabs, same, 'http://127.0.0.2:5173/', 'window')).toEqual({ kind: 'offer', port: 5173 })
    const held = tab({ id: 'browser:4', remote: part({ port: 7000, local: null, forwardId: null }) })
    expect(otherPortStep([...tabs, held], moved, 'http://localhost:7000/', 'window')).toEqual({ kind: 'offer', port: 7000 })
  })
  it('a tab with no forward has no own port to mean', () => {
    const held = tab({ id: 'browser:4', remote: part({ port: 7000, local: null, forwardId: null }) })
    expect(otherPortStep(tabs, held, 'http://localhost:7000/', 'move')).toEqual({ kind: 'offer', port: 7000 })
  })
})


describe('a load main cancelled (A4, final review 1 and 11)', () => {
  const moved = tab({ url: 'http://localhost:40001/app', remote: part({ port: 5173, local: 40001 }) })
  it('is known by its code, on a remote tab, for a loopback address', () => {
    expect(refusedByMain(moved, -20, 'http://localhost:5173/app')).toBe(true)
    expect(refusedByMain(moved, -102, 'http://localhost:5173/app')).toBe(false)
    expect(refusedByMain(moved, -20, 'https://example.com/')).toBe(false)
    expect(refusedByMain(tab({ remote: undefined }), -20, 'http://localhost:5173/app')).toBe(false)
  })
  it('goes to the same page on the forward the tab is on: Back to the number the forward had before it moved', () => {
    expect(afterRefusedLoad(moved, 'http://localhost:5173/list?page=2#top')).toBe('http://localhost:40001/list?page=2#top')
    // The forward's number on an address ssh does not listen on
    expect(afterRefusedLoad(moved, 'http://127.0.0.2:40001/list')).toBe('http://127.0.0.1:40001/list')
    // Also the page the tab was on: a cancelled load leaves Chromium's own empty error document in its place
    expect(afterRefusedLoad(moved, 'http://localhost:5173/app')).toBe('http://localhost:40001/app')
  })
  it('loads nothing when it is the forward’s own address that was refused: the forward is not running, and loading it again would be refused again', () => {
    expect(afterRefusedLoad(moved, 'http://localhost:40001/app')).toBeNull()
    expect(afterRefusedLoad(moved, 'http://localhost:40001/other')).toBeNull()
  })
  it('loads nothing for the number of a forward the tab came from, which is not running either', () => {
    const came = tab({ url: 'http://localhost:8080/', remote: part({ port: 8080, local: 8080, forwardId: 'f2', held: [{ forwardId: 'f5', target: 'localhost', port: 3000, local: 40001, ipv6: true }] }) })
    expect(afterRefusedLoad(came, 'http://localhost:40001/a')).toBeNull()
  })
  it('loads nothing for a tab without a forward, or an address elsewhere', () => {
    expect(afterRefusedLoad(tab({ remote: part({ local: null, forwardId: null }) }), 'http://localhost:5173/')).toBeNull()
    expect(afterRefusedLoad(moved, 'https://example.com/')).toBeNull()
  })
  it('a tab whose page is on a loopback port main does not know as a forward keeps its place: the same page on its own forward', () => {
    expect(strayHome(tab({ url: 'http://localhost:9000/a/b?x=1#h', remote: part({ port: 5173, local: 40001 }) }))).toBe('http://localhost:40001/a/b?x=1#h')
    expect(strayHome(tab({ remote: part({ local: null, forwardId: null }) }))).toBeNull()
  })
})

describe('a forward that moved (final review 9)', () => {
  it('loads again only the tab whose page is on it: a page elsewhere is left as it is', () => {
    expect(reloadsOnMove(tab({ url: 'http://localhost:5173/a', remote: part({ local: 5173 }) }), 40001)).toBe(true)
    expect(reloadsOnMove(tab({ url: 'https://accounts.example.com/login', remote: part({ local: 5173 }) }), 40001)).toBe(false)
    // Not a move at all
    expect(reloadsOnMove(tab({ url: 'http://localhost:5173/a', remote: part({ local: 5173 }) }), 5173)).toBe(false)
    expect(reloadsOnMove(tab({ remote: part({ local: null, forwardId: null }) }), 40001)).toBe(false)
  })
})

describe('refusals once the paired list was read again (final review 17)', () => {
  const tabs = [tab({ id: 'b1' }), tab({ id: 'b2', remote: part({ runtimeId: 'rt_2' }) }), tab({ id: 'b3' })]
  const full = { runtimeId: 'rt_1', permission: 'full-control', ssh: { destination: 'box' } }
  it('drops what the gate refused when the Runtime now has what a preview needs, so the tab asks again', () => {
    const was = { b1: 'read-only', b2: 'ssh-only', b3: 'gone' } as const
    expect(standingRefusals(was, tabs, [full])).toEqual({ b2: 'ssh-only' })
  })
  it('keeps the same object when nothing changed: a Runtime still read-only, one the list does not have, a failure of ssh', () => {
    const was = { b1: 'read-only', b2: 'gone', b3: 'ssh-auth' } as const
    expect(standingRefusals(was, tabs, [{ ...full, permission: 'read-only' }])).toBe(was)
    const ssh = { b1: 'ssh-network' } as const
    expect(standingRefusals(ssh, tabs, [full])).toBe(ssh)
  })
})
