import { describe, it, expect, afterEach, vi } from 'vitest'
import type { SavedLayout } from '../../../core/panes/savedLayout'
import { gitDiffTab, kubeTab } from '../../../core/panes/tabId'
import { CHECK_WAIT_MS, checkSavedTabs, keepSavedTab, restoredAcpTabs, restoredAgentTerminalTabs, savedAcpTabs, savedAgentTerminalTabs } from './restoreLayout'

const kube = kubeTab({ context: 'c', namespace: 'ns', resource: 'pods', kind: 'Pod', name: 'web' })

function layout(tabs: string[]): SavedLayout {
  return {
    v: 1,
    tree: { kind: 'leaf', tabs, active: tabs[0] },
    active: 0,
    panels: { sidebar: { open: true, view: 'sessions' }, bottom: { open: false, tab: 'run' } },
    tabs: {
      files: {
        'file:/p/a.ts': { path: '/p/a.ts', projectRoot: '/p' },
        'file:/p/gone.ts': { path: '/p/gone.ts', projectRoot: '/p' },
        // A record whose info names another file than its id (tampering, or a bug): never asked about, never kept
        'file:/p/b.ts': { path: '/p/secret.ts', projectRoot: '/p' }
      },
      records: { 'record:r1': { recordId: 'r1', title: 'R', projectRoot: '/p' }, 'record:r2': { recordId: 'r2', title: 'R2', projectRoot: '/gone' } },
      browsers: { 'browser:b1': { url: 'http://localhost:5173/', title: '', projectRoot: '/p' } },
      plugins: {
        'plugin:hello-panel:hello': { title: 'Hello', pluginName: 'Hello', projectRoot: '/p' },
        'plugin:off:main': { title: 'Off', pluginName: 'Off', projectRoot: '' },
        'plugin:gone:main': { title: 'Gone', pluginName: 'Gone', projectRoot: '' },
        'plugin:hello-panel:dropped': { title: 'Dropped', pluginName: 'Hello', projectRoot: '' }
      }
    }
  }
}

function stubApi(over: { exists?: (p: string, kind: string) => Promise<boolean>; resolveLink?: (cwd: string, target: string) => Promise<unknown> } = {}) {
  const exists = vi.fn(over.exists ?? (async (p: string, kind: string) => (kind === 'file' ? p === '/p/a.ts' : p === '/p')))
  const resolveLink = vi.fn(over.resolveLink ?? (async (_cwd: string, target: string) => (target === '/p/i.png' ? { path: target } : null)))
  vi.stubGlobal('window', { api: { files: { exists, resolveLink } } })
  return { exists, resolveLink }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('what a saved layout can bring back', () => {
  it('asks main, inside the opened projects, whether each saved file and record folder is there; images through the link check', async () => {
    const { exists, resolveLink } = stubApi()
    const saved = layout(['session:s1', 'file:/p/a.ts', 'file:/p/gone.ts', 'file:/p/b.ts', 'file:/p/noinfo.ts', 'media:/p/i.png', 'media:/p/x.png', 'record:r1', 'record:r2', 'browser:b1', kube])
    const checks = await checkSavedTabs(saved)
    expect([...checks]).toEqual(['file:/p/a.ts', 'media:/p/i.png', 'record:r1'])
    expect(exists.mock.calls).toEqual([
      ['/p/a.ts', 'file'],
      ['/p/gone.ts', 'file'],
      ['/p', 'dir'],
      ['/gone', 'dir']
    ])
    // An image's own path admits it for the viewer again; a session, a preview or a cluster tab is never asked about
    expect(resolveLink.mock.calls.map((c) => c[1])).toEqual(['/p/i.png', '/p/x.png'])
  })

  it('reads a check that fails as gone, and nothing saved as nothing to check', async () => {
    stubApi({ exists: async () => Promise.reject(new Error('ipc')) })
    expect([...(await checkSavedTabs(layout(['file:/p/a.ts'])))]).toEqual([])
    expect([...(await checkSavedTabs(null))]).toEqual([])
  })

  // Final review C1: a spun-down disk or an absent network drive must not hold the restore for seconds
  it('keeps a tab whose check has not answered in time in its place, rather than waiting on a slow disk', async () => {
    vi.useFakeTimers()
    stubApi({ exists: () => new Promise<boolean>(() => {}) })
    const pending = checkSavedTabs(layout(['file:/p/a.ts']))
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS)
    expect([...(await pending)]).toEqual(['file:/p/a.ts'])
  })

  it('keeps a live session, a checked file, image or record, a preview with its address, and a cluster object', () => {
    const saved = layout([])
    const keep = keepSavedTab(saved, new Set(['file:/p/a.ts', 'media:/p/i.png', 'record:r1']), new Set(['s1']))
    expect(['session:s1', 'file:/p/a.ts', 'media:/p/i.png', 'record:r1', 'browser:b1', kube].every(keep)).toBe(true)
    expect(['session:s2', 'file:/p/gone.ts', 'media:/p/x.png', 'record:r2', 'browser:b2', 'kube:broken', 'app:s1', 'plugin:x'].some(keep)).toBe(false)
  })
})

// Remote workspace screens design §2.5: a server file tab comes back with no check here, its Runtime may be down at start
describe('server file tabs in a saved layout', () => {
  it('keeps a server file tab whose record was saved, and drops one without', () => {
    const saved = layout([])
    saved.tabs.remoteFiles = { 'rfile:rt:p1:a.ts': { runtimeName: 'box', projectName: 'repo', serverPath: '/srv/repo/a.ts' } }
    const keep = keepSavedTab(saved, new Set(), new Set())
    expect(keep('rfile:rt:p1:a.ts')).toBe(true)
    expect(keep('rfile:rt:p1:b.ts')).toBe(false)
    expect(keep('rdiff:rt:p1:f1')).toBe(false)
  })
})

// Phase 2 step 3: a plugin's panel tab comes back while its plugin is installed and still contributes that panel, held
// until loaded; turned off, it still comes back and says so when loaded. The Host is asked once for all of them.
describe('plugin panel tabs in a saved layout', () => {
  const plugins = ['plugin:hello-panel:hello', 'plugin:off:main', 'plugin:gone:main', 'plugin:hello-panel:dropped', 'plugin:noinfo:main']
  const listed = {
    ok: true,
    body: {
      plugins: [
        { id: 'hello-panel', enabled: true, status: 'ready', dir: '/i/h', ui: 'ui/index.html', permissions: [], contributes: { commands: [], panels: [{ id: 'hello', title: 'Hello' }] } },
        { id: 'off', enabled: false, status: 'disabled', dir: '/i/o', ui: 'ui/index.html', permissions: [], contributes: { commands: [], panels: [{ id: 'main', title: 'Off' }] } },
        { id: 'noinfo', enabled: true, status: 'ready', dir: '/i/n', ui: 'ui/index.html', permissions: [], contributes: { commands: [], panels: [{ id: 'main', title: 'N' }] } }
      ]
    }
  }
  const stubPlugins = (list: () => Promise<unknown>) => {
    const fn = vi.fn(list)
    vi.stubGlobal('window', { api: { files: { exists: vi.fn(), resolveLink: vi.fn() }, plugins: { list: fn } } })
    return fn
  }

  it('keeps the panels still installed, turned off or not, and drops a removed plugin’s or a panel no longer contributed', async () => {
    const list = stubPlugins(async () => listed)
    expect([...(await checkSavedTabs(layout(plugins)))]).toEqual(['plugin:hello-panel:hello', 'plugin:off:main'])
    // One question for every plugin tab, and none for a tab whose record was not saved beside it
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('keeps them when the Host does not answer, or answers late: the tab says what it finds once loaded', async () => {
    stubPlugins(async () => ({ ok: false, code: 'HOST_UNAVAILABLE', message: 'down' }))
    expect([...(await checkSavedTabs(layout(['plugin:gone:main'])))]).toEqual(['plugin:gone:main'])
    stubPlugins(() => Promise.reject(new Error('ipc')))
    expect([...(await checkSavedTabs(layout(['plugin:gone:main'])))]).toEqual(['plugin:gone:main'])
    vi.useFakeTimers()
    stubPlugins(() => new Promise(() => {}))
    const pending = checkSavedTabs(layout(['plugin:gone:main']))
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS)
    expect([...(await pending)]).toEqual(['plugin:gone:main'])
  })

  // Phase 4 final review I4: Safe Mode hides plugins, it does not remove them; a restore keeps their tabs
  it('keeps every plugin tab while Safe Mode is on', async () => {
    stubPlugins(async () => ({ ok: true, body: { ...listed.body, safeMode: true } }))
    expect([...(await checkSavedTabs(layout(['plugin:gone:main', 'plugin:hello-panel:hello'])))].sort()).toEqual(['plugin:gone:main', 'plugin:hello-panel:hello'])
  })

  it('brings back a plugin tab only when it was checked', () => {
    const keep = keepSavedTab(layout([]), new Set(['plugin:hello-panel:hello']), new Set())
    expect(keep('plugin:hello-panel:hello')).toBe(true)
    expect(keep('plugin:gone:main')).toBe(false)
  })
})

// S5 fix round 1, finding 1: an ACP agent session's tab comes back while the Host still lists the session, asked once per
// folder its calls go through; a tab saved without its record does not
describe('ACP agent session tabs in a saved layout', () => {
  const A = 'acp_0123456789ab'
  const B = 'acp_00000000000b'
  const C = 'acp_00000000000c'
  const D = 'acp_00000000000d'
  const info = (route: string, over: Record<string, string> = {}) => ({ route, cwd: route, title: '', agentName: 'Gemini CLI', ...over })
  const withAcp = (tabs: string[]): SavedLayout => {
    const s = layout(tabs)
    return { ...s, tabs: { ...s.tabs, acp: { [`session:${A}`]: info('D:/p'), [`session:${B}`]: info('D:/p'), [`session:${C}`]: info('D:/q', { cwd: 'D:/elsewhere', title: 'Fix' }) } } }
  }
  const stubHost = (lists: Record<string, string[]>) => {
    const command = vi.fn(async (route: string) => (route in lists ? { status: 200, body: lists[route].map((id) => ({ id, kind: 'chat', alive: true })) } : { status: 409, body: { code: 'HOST_NOT_RUNNING' } }))
    vi.stubGlobal('window', { api: { files: { exists: vi.fn(), resolveLink: vi.fn() }, orch: { command } } })
    return command
  }

  it('keeps the tabs whose session the Host lists, asking once per folder', async () => {
    const command = stubHost({ 'D:/p': [A], 'D:/q': [C] })
    const checked = await checkSavedTabs(withAcp([`session:${A}`, `session:${B}`, `session:${C}`, `session:${D}`, 'session:s1']))
    expect([...checked].sort()).toEqual([`session:${A}`, `session:${C}`].sort())
    expect(command.mock.calls).toEqual([
      ['D:/p', 'sessions-list', { acp: true }],
      ['D:/q', 'sessions-list', { acp: true }]
    ])
    const keep = keepSavedTab(withAcp([]), checked, new Set(['s1']))
    expect([`session:${A}`, `session:${C}`, 'session:s1'].every(keep)).toBe(true)
    expect([`session:${B}`, `session:${D}`].some(keep)).toBe(false)
  })

  it('drops them while the Host does not hold agent sessions', async () => {
    stubHost({})
    expect([...(await checkSavedTabs(withAcp([`session:${A}`])))]).toEqual([])
  })

  it('makes each kept tab again from its record, and records the open tabs the same way', () => {
    const tabs = restoredAcpTabs(withAcp([]), [`session:${C}`, 'session:s1', `session:${D}`, 'file:/p/a.ts'])
    expect(tabs).toEqual([{ id: C, route: 'D:/q', cwd: 'D:/elsewhere', title: 'Fix', agentName: 'Gemini CLI', alive: true, lifecycle: null }])
    expect(savedAcpTabs([...tabs, { id: A, route: 'D:/p', cwd: 'D:/p', title: null, agentName: null, alive: false, lifecycle: 'closed' }])).toEqual({
      [`session:${C}`]: info('D:/q', { cwd: 'D:/elsewhere', title: 'Fix' }),
      [`session:${A}`]: { route: 'D:/p', cwd: 'D:/p', title: '', agentName: '' }
    })
  })
})

// S5b Task 9: an agent terminal session's tab comes back while the Host still lists the session, alive or ended (it can
// be resumed from its tab), asked through the same one list per folder as the ACP tabs; a tab saved without its record
// does not
describe('agent terminal tabs in a saved layout', () => {
  const A = 'agt_0123456789ab'
  const B = 'agt_00000000000b'
  const C = 'agt_00000000000c'
  const ACP = 'acp_0123456789ab'
  const info = (route: string, over: Record<string, string> = {}) => ({ route, cwd: route, title: '', name: 'OpenCode', preset: 'opencode', ...over })
  const withAgents = (tabs: string[]): SavedLayout => {
    const s = layout(tabs)
    return {
      ...s,
      tabs: {
        ...s.tabs,
        acp: { [`session:${ACP}`]: { route: 'D:/p', cwd: 'D:/p', title: '', agentName: 'Copilot' } },
        agentTerminals: { [`session:${A}`]: info('D:/p'), [`session:${B}`]: info('D:/p', { name: 'Antigravity (work)', preset: 'antigravity', title: 'Fix' }) }
      }
    }
  }
  const stubHost = (lists: Record<string, Array<{ id: string; alive: boolean }>>) => {
    const agent = { id: 'opencode', instanceId: 'ext_0000000c', name: 'OpenCode', adapter: 'pty' }
    const command = vi.fn(async (route: string) =>
      route in lists
        ? {
            status: 200,
            body: lists[route].map((r) => (r.id.startsWith('acp_') ? { id: r.id, kind: 'chat', alive: r.alive } : { id: r.id, kind: 'terminal', title: null, cwd: route, alive: r.alive, state: 'unknown', agent }))
          }
        : { status: 409, body: { code: 'HOST_NOT_RUNNING' } }
    )
    vi.stubGlobal('window', { api: { files: { exists: vi.fn(), resolveLink: vi.fn() }, orch: { command } } })
    return command
  }

  it('keeps the tabs whose session the Host lists, ended ones too, with one list per folder shared with the ACP tabs', async () => {
    const command = stubHost({ 'D:/p': [{ id: A, alive: false }, { id: ACP, alive: true }] })
    const checked = await checkSavedTabs(withAgents([`session:${A}`, `session:${B}`, `session:${C}`, `session:${ACP}`]))
    expect([...checked].sort()).toEqual([`session:${A}`, `session:${ACP}`].sort())
    expect(command.mock.calls).toEqual([['D:/p', 'sessions-list', { acp: true }]])
    const keep = keepSavedTab(withAgents([]), checked, new Set())
    expect([`session:${A}`, `session:${ACP}`].every(keep)).toBe(true)
    expect([`session:${B}`, `session:${C}`].some(keep)).toBe(false)
  })

  it('makes each kept tab again from its record, and records the open tabs the same way', () => {
    const tabs = restoredAgentTerminalTabs(withAgents([]), [`session:${B}`, 'session:s1', `session:${C}`, `session:${ACP}`])
    expect(tabs).toEqual([
      {
        key: `session:${B}`,
        sessionId: B,
        termId: B,
        name: 'Antigravity (work)',
        preset: 'antigravity',
        cwd: 'D:/p',
        title: 'Fix',
        alive: true,
        state: 'unknown',
        prompt: null,
        route: 'D:/p'
      }
    ])
    expect(savedAgentTerminalTabs([...tabs, { ...tabs[0], key: `session:${A}`, sessionId: A, termId: A, title: null, alive: false }])).toEqual({
      [`session:${B}`]: info('D:/p', { name: 'Antigravity (work)', preset: 'antigravity', title: 'Fix' }),
      [`session:${A}`]: info('D:/p', { name: 'Antigravity (work)', preset: 'antigravity' })
    })
  })

  it('brings back a declared agent\u2019s terminal tab with its plugin key, and records it', () => {
    const s = withAgents([])
    const declared = { ...s, tabs: { ...s.tabs, agentTerminals: { [`session:${A}`]: info('D:/p', { name: 'Mock', preset: 'plugin', plugin: '@acme/mock-agents:mock' }) } } }
    const tabs = restoredAgentTerminalTabs(declared, [`session:${A}`])
    expect(tabs).toMatchObject([{ preset: 'plugin', plugin: '@acme/mock-agents:mock', name: 'Mock' }])
    expect(savedAgentTerminalTabs(tabs)).toEqual({ [`session:${A}`]: info('D:/p', { name: 'Mock', preset: 'plugin', plugin: '@acme/mock-agents:mock' }) })
    const keyless = { ...s, tabs: { ...s.tabs, agentTerminals: { [`session:${A}`]: info('D:/p', { preset: 'plugin' }) } } }
    expect(restoredAgentTerminalTabs(keyless, [`session:${A}`])).toEqual([])
  })

  it('does not bring back a record whose preset is not one that opens a terminal', () => {
    const s = withAgents([])
    const bad = { ...s, tabs: { ...s.tabs, agentTerminals: { [`session:${A}`]: info('D:/p', { preset: 'gemini' }) } } }
    expect(restoredAgentTerminalTabs(bad, [`session:${A}`])).toEqual([])
  })

  // Release step 7, Task 2 fix round 1: a renamed agent tab comes back under its name from its first draw, as a renamed
  // Claude tab does, never under its agent's label until the Host answers. A record written before has no name and comes
  // back as it always did
  it('brings a renamed tab back under its name, terminal and chat, and records the name it has', () => {
    const s = withAgents([])
    const named = {
      ...s,
      tabs: {
        ...s.tabs,
        acp: { [`session:${ACP}`]: { route: 'D:/p', cwd: 'D:/p', title: 'Fix', agentName: 'OpenCode', customTitle: '정리' } },
        agentTerminals: { [`session:${B}`]: info('D:/p', { title: 'Fix', customTitle: 'README 정리' }) }
      }
    }
    const [term] = restoredAgentTerminalTabs(named, [`session:${B}`])
    expect(term).toMatchObject({ title: 'Fix', customTitle: 'README 정리' })
    const [chat] = restoredAcpTabs(named, [`session:${ACP}`])
    expect(chat).toMatchObject({ title: 'Fix', customTitle: '정리' })
    expect(savedAgentTerminalTabs([term])).toEqual({ [`session:${B}`]: info('D:/p', { title: 'Fix', customTitle: 'README 정리' }) })
    expect(savedAcpTabs([chat])).toEqual({ [`session:${ACP}`]: { route: 'D:/p', cwd: 'D:/p', title: 'Fix', agentName: 'OpenCode', customTitle: '정리' } })
    // No name: none recorded, and none brought back
    expect(savedAgentTerminalTabs([{ ...term, customTitle: null }])[`session:${B}`]).not.toHaveProperty('customTitle')
    expect(savedAcpTabs([{ ...chat, customTitle: null }])[`session:${ACP}`]).not.toHaveProperty('customTitle')
    expect(restoredAgentTerminalTabs(withAgents([]), [`session:${B}`])[0].customTitle ?? null).toBeNull()
    expect(restoredAcpTabs(withAgents([]), [`session:${ACP}`])[0].customTitle ?? null).toBeNull()
  })
})

describe('git diff tabs after a restart', () => {
  it('a git diff tab is not brought back', () => {
    const tab = gitDiffTab({ root: '/repo', side: { commit: 'abc1234' }, path: 'a.ts' })
    const keep = keepSavedTab(layout([tab]), new Set([tab]), new Set())
    expect(keep(tab)).toBe(false)
  })
})

// Remote render and outputs design §7.2: a remote media tab's id is its whole record, so the paired list decides
describe('keepSavedTab, remote media', () => {
  it('keeps a remote media tab of a paired Runtime and drops one of a Runtime no longer paired', () => {
    const keep = keepSavedTab(null, new Set(), new Set(), new Set(['rt']))
    expect(keep('rmedia:rt:p1:out/a.mp4')).toBe(true)
    expect(keep('rmedia:gone:p1:out/a.mp4')).toBe(false)
    expect(keep('rmedia:rt:p1:')).toBe(false)
    // A Task's file, while the computer it is on is paired
    expect(keep('tmedia:local:rt:task_1:out/a.mp4')).toBe(true)
    expect(keep('tmedia:local:gone:task_1:out/a.mp4')).toBe(false)
    expect(keep('tmedia:local:rt:task_1:')).toBe(false)
    expect(keepSavedTab(null, new Set(), new Set())('rmedia:rt:p1:out/a.mp4')).toBe(false)
  })
  it('is not asked of main: its Runtime may be down at start', async () => {
    // no window.api at all: a call would throw
    expect([...(await checkSavedTabs(layout(['rmedia:rt:p1:out/a.mp4'])))]).toEqual([])
  })
})
