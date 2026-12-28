// Settings › Remote Runtimes reads (remote governance design §5.4, §10.1, ruling R16-1): the paired list shows at once
// while the Runtimes' reports are read once in the background, a Details button opens a Runtime's detail, and a finding
// that names a Runtime opens its detail. This suite has no DOM, so the component is called as a function with a
// stand-in for React's hooks, as FindingsSection.reload.test.ts does: each call is a render that reads the state the last
// one left, and an effect is what React would run.
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import type { ReactElement } from 'react'

const hooks = vi.hoisted(() => {
  let slots: unknown[] = []
  let at = 0
  let effects: Array<{ run: () => unknown; deps?: unknown[] }> = []
  return {
    reset(): void {
      slots = []
      at = 0
      effects = []
    },
    render<P, R>(component: (props: P) => R, props: P): R {
      at = 0
      effects = []
      return component(props)
    },
    effects: () => effects,
    useState<T>(init: T | (() => T)): [T, (v: T | ((old: T) => T)) => void] {
      const k = at++
      if (!(k in slots)) slots[k] = typeof init === 'function' ? (init as () => T)() : init
      return [slots[k] as T, (v) => void (slots[k] = typeof v === 'function' ? (v as (old: T) => T)(slots[k] as T) : v)]
    },
    useRef<T>(init: T): { current: T } {
      const k = at++
      if (!(k in slots)) slots[k] = { current: init }
      return slots[k] as { current: T }
    },
    useEffect(run: () => unknown, deps?: unknown[]): void {
      effects.push({ run, deps })
    },
    useCallback: <F>(f: F): F => f
  }
})

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: hooks.useState, useRef: hooks.useRef, useEffect: hooks.useEffect, useCallback: hooks.useCallback }
})
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string) => key, tm: (m: { key: string } | null) => (m === null ? null : m.key) })
}))
vi.mock('../lib/confirm', () => ({ confirmModal: vi.fn(async () => true) }))
vi.mock('../lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))

import { RemoteRuntimesSettings, RuntimeDetailView } from './RemoteRuntimesSettings'
import { RemoteDiagnostics, RemoteDiagnosticsWindows } from './RemoteDiagnostics'
import { ServerDownloadsStrip } from './ServerDownloads'
import { RemoteNowSection } from './RemoteNowSection'
import { RuntimeConnectCard } from './RuntimeConnectCard'
import { toast } from '../lib/toast'
import { noteServerAnswer, noteServerDisconnected, serverLinkOf } from '../lib/serverLinks'

function elements(node: unknown): ReactElement[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as ReactElement<{ children?: unknown }>
  return [el, ...elements(el.props.children)]
}
/** The effects React would run again between two renders: those whose dependencies changed, or that have none. */
const rerun = (before: ReturnType<typeof hooks.effects>, after: ReturnType<typeof hooks.effects>) =>
  after.filter((e, k) => e.deps === undefined || before[k]?.deps === undefined || e.deps.some((d, j) => !Object.is(d, before[k]!.deps![j])))
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
/** One render and its effects run, as React would on mount. */
const mount = (props: Parameters<typeof RemoteRuntimesSettings>[0]): void => {
  hooks.render(RemoteRuntimesSettings, props)
  for (const e of hooks.effects()) e.run()
}
const detailsButton = (tree: unknown) =>
  elements(tree).find((e) => e.type === 'button' && (e.props as { children?: unknown }).children === 'settings.remote.detail.open')
const detailShown = (tree: unknown) => elements(tree).find((e) => e.type === RuntimeDetailView)?.props as Parameters<typeof RuntimeDetailView>[0] | undefined

type Call = Mock<(...args: any[]) => any>
const RUNTIME = { runtimeId: 'rt_a', name: 'Office', address: '10.0.0.2', port: 47831, permission: 'read-only', lastSeenAt: null, offline: null }
const DETAIL = {
  runtimeId: 'rt_a', name: 'Office', fingerprint: 'F', permission: 'read-only', createdAt: '2026-09-01T00:00:00.000Z', lastSeenAt: null,
  facts: null, here: '1.5.0', older: false, answering: true, snapshot: null, comparison: []
}
let api: { remote: Record<'list' | 'thisMachine' | 'addresses' | 'readReports' | 'detail' | 'expect' | 'startServer' | 'disconnect' | 'reconnect' | 'shutdownServer', Call>; system: Record<'appVersion', Call> }
beforeEach(() => {
  hooks.reset()
  api = {
    remote: {
      list: vi.fn(async () => [RUNTIME]),
      thisMachine: vi.fn(async () => null),
      addresses: vi.fn(async () => []),
      readReports: vi.fn(async () => undefined),
      detail: vi.fn(async () => DETAIL),
      expect: vi.fn(async () => ({ ok: true, expected: [] })),
      startServer: vi.fn(async () => ({ ok: true, ping: { ok: true, hello: null } })),
      disconnect: vi.fn(async () => ({ ok: true })),
      reconnect: vi.fn(async () => ({ ok: true, ping: { ok: true, hello: null } })),
      shutdownServer: vi.fn(async () => ({ ok: true, ping: { ok: false, code: 'RUNTIME_OFFLINE', message: 'off', reason: 'gateway-closed' } }))
    },
    system: { appVersion: vi.fn(async () => '1.5.0') }
  }
  vi.stubGlobal('window', { api })
})

describe('Settings › Remote Runtimes reads', () => {
  it("lists at once, asks for the Runtimes' reports once when it opens, and lists again after them", async () => {
    let reportsIn = (): void => {}
    api.remote.readReports.mockImplementation(() => new Promise<void>((resolve) => (reportsIn = resolve)))
    mount({})
    const first = hooks.effects()
    expect(api.remote.readReports).toHaveBeenCalledTimes(1)
    expect(api.remote.list).toHaveBeenCalledTimes(1)
    reportsIn()
    await settle()
    expect(api.remote.list).toHaveBeenCalledTimes(2)
    // A later render asks no Runtime again
    hooks.render(RemoteRuntimesSettings, {})
    for (const e of rerun(first, hooks.effects())) e.run()
    expect(api.remote.readReports).toHaveBeenCalledTimes(1)
  })

  it('a Details button opens the detail below its row, and Refresh reads it anew', async () => {
    mount({})
    await settle()
    let tree = hooks.render(RemoteRuntimesSettings, {})
    expect(detailShown(tree)).toBeUndefined()
    const open = elements(tree).find((e) => e.type === 'button' && (e.props as { children?: unknown }).children === 'settings.remote.detail.open')
    ;(open!.props as { onClick: () => void }).onClick()
    await settle()
    tree = hooks.render(RemoteRuntimesSettings, {})
    expect(api.remote.detail).toHaveBeenCalledWith('rt_a')
    expect(detailShown(tree)?.detail).toEqual(DETAIL)
    detailShown(tree)!.onRefresh()
    await settle()
    expect(api.remote.detail).toHaveBeenLastCalledWith('rt_a', true)
  })

  it('a focused Runtime opens its detail, scrolled to, with keyboard focus on its Details button', async () => {
    mount({ focusRuntimeId: 'rt_a' })
    await settle()
    let tree = hooks.render(RemoteRuntimesSettings, { focusRuntimeId: 'rt_a' })
    // What React would attach: the row and its Details button
    const row = { scrollIntoView: vi.fn() }
    const button = { focus: vi.fn() }
    const refOf = (e: ReactElement) => (e.props as { ref?: (el: unknown) => void }).ref
    refOf(elements(tree).find((e) => e.type === 'div' && refOf(e) !== undefined)!)!(row)
    refOf(detailsButton(tree)!)!(button)
    for (const e of hooks.effects()) e.run()
    await settle()
    tree = hooks.render(RemoteRuntimesSettings, { focusRuntimeId: 'rt_a' })
    expect(api.remote.detail).toHaveBeenCalledWith('rt_a')
    expect(detailShown(tree)?.detail).toEqual(DETAIL)
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
    expect(button.focus).toHaveBeenCalledTimes(1)
    // The scroll above already moved the screen: focus must not scroll it a second time
    expect(button.focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  // Remote verification design F5: who comes from the install screen comes to connect, and the button that stands out
  // above lets others connect to this computer
  it('opened to connect: the form is told to take the focus, once what is above it has been read', async () => {
    const card = (tree: ReactElement) => elements(tree).find((e) => e.type === RuntimeConnectCard)!.props as { takeFocus?: boolean }
    mount({ toConnect: true })
    expect(card(hooks.render(RemoteRuntimesSettings, { toConnect: true })).takeFocus).toBe(false)
    await settle()
    expect(card(hooks.render(RemoteRuntimesSettings, { toConnect: true })).takeFocus).toBe(true)
    expect(card(hooks.render(RemoteRuntimesSettings, {})).takeFocus).toBe(false)
  })

  it('says the detail is being read in words, while it is', async () => {
    let answer = (_d: unknown): void => {}
    api.remote.detail.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    mount({})
    await settle()
    let tree = hooks.render(RemoteRuntimesSettings, {})
    ;(detailsButton(tree)!.props as { onClick: () => void }).onClick()
    tree = hooks.render(RemoteRuntimesSettings, {})
    const status = (t: unknown) => elements(t).find((e) => (e.props as { role?: string }).role === 'status')?.props as { children?: unknown } | undefined
    expect(status(tree)?.children).toBe('settings.remote.detail.loading')
    // The same live region stays while the detail shows, its text emptied, so a screen reader hears each change
    answer(DETAIL)
    await settle()
    tree = hooks.render(RemoteRuntimesSettings, {})
    expect(detailShown(tree)?.detail).toEqual(DETAIL)
    expect(status(tree)).toBeDefined()
    expect(status(tree)?.children).toBe('')
  })

  // Ruling R17-1 minor 1: the checkboxes wait while an edit is on its way, and an answer for a detail closed since
  // reads nothing
  it('disables the checkboxes while an edit is in flight, and skips the read again once that detail closed', async () => {
    mount({})
    await settle()
    let tree = hooks.render(RemoteRuntimesSettings, {})
    ;(detailsButton(tree)!.props as { onClick: () => void }).onClick()
    await settle()
    tree = hooks.render(RemoteRuntimesSettings, {})
    expect(detailShown(tree)?.busy).toBe(false)
    let edited = (): void => {}
    api.remote.expect.mockImplementationOnce(() => new Promise((resolve) => (edited = () => resolve({ ok: true, expected: ['skill-a'] }))))
    detailShown(tree)!.onExpect('skill-a', true)
    tree = hooks.render(RemoteRuntimesSettings, {})
    expect(detailShown(tree)?.busy).toBe(true)
    const reads = api.remote.detail.mock.calls.length
    // Closed before the answer came
    ;(detailsButton(tree)!.props as { onClick: () => void }).onClick()
    edited()
    await settle()
    tree = hooks.render(RemoteRuntimesSettings, {})
    expect(api.remote.detail.mock.calls.length).toBe(reads)
    expect(detailShown(tree)).toBeUndefined()
  })

  // Ruling R16-1: the screen's own sentence for an id gone from this computer, then the detail read again
  it('a checkbox edits the expected list, and an id gone from this computer is said in the app language', async () => {
    mount({})
    await settle()
    let tree = hooks.render(RemoteRuntimesSettings, {})
    ;(elements(tree).find((e) => e.type === 'button' && (e.props as { children?: unknown }).children === 'settings.remote.detail.open')!.props as { onClick: () => void }).onClick()
    await settle()
    tree = hooks.render(RemoteRuntimesSettings, {})
    detailShown(tree)!.onExpect('skill-a', true)
    await settle()
    expect(api.remote.expect).toHaveBeenCalledWith('rt_a', ['skill-a'], [])
    api.remote.expect.mockResolvedValueOnce({ ok: false, code: 'INVALID_ARGUMENTS', message: 'skill-a is not an extension on this computer; `astera ext list` names them' })
    const reads = api.remote.detail.mock.calls.length
    tree = hooks.render(RemoteRuntimesSettings, {})
    detailShown(tree)!.onExpect('skill-a', false)
    await settle()
    expect(api.remote.expect).toHaveBeenLastCalledWith('rt_a', [], ['skill-a'])
    expect(toast.error).toHaveBeenCalledWith('settings.remote.detail.expectGone')
    // Read again without asking the Runtime: the kept report is compared with this computer's list as it is now
    expect(api.remote.detail.mock.calls.length).toBe(reads + 1)
    expect(api.remote.detail).toHaveBeenLastCalledWith('rt_a')
  })
})

describe('Settings › Remote Runtimes rows (remote workspace screens design §1.4)', () => {
  it('an SSH Runtime reads SSH and its destination, a direct one the pairing string and its address', async () => {
    api.remote.list.mockImplementation(async () => [RUNTIME, { ...RUNTIME, runtimeId: 'rt_s', name: 'build-box', ssh: { destination: 'dev@build-box' } }])
    mount({})
    await settle()
    const tree = hooks.render(RemoteRuntimesSettings, {})
    const words = elements(tree).flatMap((e) => {
      const c = (e.props as { children?: unknown }).children
      return (Array.isArray(c) ? c : [c]).filter((x): x is string => typeof x === 'string')
    })
    expect(words.filter((w) => w === 'settings.remote.connect.list.ssh')).toHaveLength(1)
    expect(words.filter((w) => w === 'settings.remote.connect.list.pair')).toHaveLength(1)
  })
})

// R3 gap 2 (2026-12-22 design): a row whose server Astera is off says so, and a pairing with full control over SSH can
// turn it on from the row
describe('Settings › Remote Runtimes: a server whose Astera is off', () => {
  const OFF = { ...RUNTIME, runtimeId: 'rt_s', name: 'build-box', permission: 'full-control', offline: true, offlineReason: 'gateway-closed', ssh: { destination: 'build-box' } }
  const turnOn = (tree: unknown) =>
    elements(tree).find((e) => e.type === 'button' && (e.props as { children?: unknown }).children === 'workspace.server.link.turnOn')
  const words = (tree: unknown) =>
    elements(tree).flatMap((e) => {
      const c = (e.props as { children?: unknown }).children
      return (Array.isArray(c) ? c : [c]).filter((x): x is string => typeof x === 'string')
    })
  it('says it is off, and offers to turn it on only with full control over SSH', async () => {
    api.remote.list.mockImplementation(async () => [OFF, { ...OFF, runtimeId: 'rt_r', permission: 'read-only' }, { ...OFF, runtimeId: 'rt_d', ssh: undefined }])
    mount({})
    await settle()
    const tree = hooks.render(RemoteRuntimesSettings, {})
    expect(words(tree).filter((w) => w === 'settings.remote.paired.hostOff')).toHaveLength(3)
    expect(elements(tree).filter((e) => e.type === 'button' && (e.props as { children?: unknown }).children === 'workspace.server.link.turnOn')).toHaveLength(1)
  })
  // Remote logs and diagnosis design §5.7: why it is off is in its files, read over the same route as 켜기
  it('offers its logs and its diagnostic file beside 켜기, where it can give them', async () => {
    const CAN = { ...OFF, capabilities: ['remote.diagnostics'] }
    const offered = (tree: unknown) => elements(tree).filter((e) => e.type === RemoteDiagnostics)
    api.remote.list.mockImplementation(async () => [
      CAN,
      // An older one, a read-only pairing, one with no SSH, one that does not answer at all, one that is on, one left on purpose
      { ...OFF, runtimeId: 'rt_1' },
      { ...CAN, runtimeId: 'rt_2', permission: 'read-only' },
      { ...CAN, runtimeId: 'rt_3', ssh: undefined },
      { ...CAN, runtimeId: 'rt_4', offlineReason: 'timeout' },
      { ...CAN, runtimeId: 'rt_5', offline: false, offlineReason: null },
      { ...CAN, runtimeId: 'rt_6', disconnected: true }
    ])
    mount({})
    await settle()
    const tree = hooks.render(RemoteRuntimesSettings, {})
    expect(offered(tree)).toHaveLength(1)
    expect(offered(tree)[0].props).toMatchObject({ place: 'row', bytes: null })
    ;(offered(tree)[0].props as { onOpen(what: string): void }).onOpen('logs')
    const windows = (t: unknown) => elements(t).filter((e) => e.type === RemoteDiagnosticsWindows).map((e) => e.props as { open: unknown; off: boolean; onClose(): void })
    const [open] = windows(hooks.render(RemoteRuntimesSettings, {}))
    expect(open).toMatchObject({ open: { what: 'logs', runtimeId: 'rt_s', name: 'build-box' }, off: true })
    // Held by the list: it stays when the remote is on again, and is told so
    api.remote.list.mockImplementation(async () => [{ ...CAN, offline: false, offlineReason: null }])
    mount({})
    await settle()
    open.onClose()
    expect(windows(hooks.render(RemoteRuntimesSettings, {}))).toEqual([])
  })
  it('shows the row of a file on its way under the remote it is about', async () => {
    api.remote.list.mockImplementation(async () => [OFF, { ...RUNTIME, runtimeId: 'rt_b' }])
    mount({})
    await settle()
    expect(elements(hooks.render(RemoteRuntimesSettings, {})).filter((e) => e.type === ServerDownloadsStrip).map((e) => (e.props as { about?: string }).about)).toEqual(['rt_s', 'rt_b'])
  })
  it('turns it on, lists again and says what the server answered', async () => {
    api.remote.list.mockImplementation(async () => [OFF])
    mount({})
    await settle()
    ;(turnOn(hooks.render(RemoteRuntimesSettings, {}))!.props as { onClick(): void }).onClick()
    await settle()
    expect(api.remote.startServer).toHaveBeenCalledWith('rt_s')
    expect(api.remote.list.mock.calls.length).toBeGreaterThan(1)
    expect(words(hooks.render(RemoteRuntimesSettings, {}))).toContain('settings.remote.paired.online')
  })
  // R3 final review: a row that cannot be turned on from here says how to on the server
  it('a row it cannot turn on says the command to run on the server', async () => {
    api.remote.list.mockImplementation(async () => [OFF, { ...OFF, runtimeId: 'rt_r', permission: 'read-only' }, { ...OFF, runtimeId: 'rt_d', ssh: undefined }])
    mount({})
    await settle()
    expect(words(hooks.render(RemoteRuntimesSettings, {})).filter((w) => w === 'workspace.server.link.hostOffHelp')).toHaveLength(2)
  })
  it('a turn-on that worked clears the banner the app shows for that server', async () => {
    api.remote.list.mockImplementation(async () => [OFF])
    noteServerAnswer('rt_s', true, 1, true)
    mount({})
    await settle()
    ;(turnOn(hooks.render(RemoteRuntimesSettings, {}))!.props as { onClick(): void }).onClick()
    await settle()
    expect(serverLinkOf('rt_s')).toMatchObject({ down: false, hostOff: false })
  })
  it('says why it could not', async () => {
    api.remote.list.mockImplementation(async () => [OFF])
    api.remote.startServer.mockImplementation(async () => ({ ok: false, code: 'FAILED', message: 'the Gateway did not listen' }))
    mount({})
    await settle()
    ;(turnOn(hooks.render(RemoteRuntimesSettings, {}))!.props as { onClick(): void }).onClick()
    await settle()
    expect(toast.error).toHaveBeenCalledWith('the Gateway did not listen')
  })
})

// Remote status design §7.7, §7.8: "지금" opens a connected Runtime's detail, and a Runtime this computer disconnected
// from has a row of its own
describe('Settings › Remote Runtimes: 지금, and a disconnected Runtime', () => {
  const SSH = { ...RUNTIME, runtimeId: 'rt_s', name: 'build-box', permission: 'full-control', ssh: { destination: 'build-box' } }
  const CUT = { ...SSH, disconnected: true }
  const button = (tree: unknown, label: string) => elements(tree).find((e) => e.type === 'button' && (e.props as { children?: unknown }).children === label)
  const press = (tree: unknown, label: string): void => (button(tree, label)!.props as { onClick(): void }).onClick()
  const words = (tree: unknown) =>
    elements(tree).flatMap((e) => {
      const c = (e.props as { children?: unknown }).children
      return (Array.isArray(c) ? c : [c]).filter((x): x is string => typeof x === 'string')
    })
  const nowShown = (tree: unknown) => elements(tree).find((e) => e.type === RemoteNowSection)?.props as Parameters<typeof RemoteNowSection>[0] | undefined
  /** The list as given, the screen mounted and the row's detail opened. */
  const opened = async (props: Parameters<typeof RemoteRuntimesSettings>[0] = {}): Promise<unknown> => {
    mount(props)
    await settle()
    press(hooks.render(RemoteRuntimesSettings, props), 'settings.remote.detail.open')
    await settle()
    return hooks.render(RemoteRuntimesSettings, props)
  }
  beforeEach(() => {
    noteServerDisconnected('rt_s', false)
    vi.mocked(toast.error).mockClear()
    api.remote.list.mockImplementation(async () => [SSH])
  })

  it('an open detail draws 지금 before identity', async () => {
    const all = elements(await opened())
    const now = all.findIndex((e) => e.type === RemoteNowSection)
    const detail = all.findIndex((e) => e.type === RuntimeDetailView)
    expect(now).toBeGreaterThan(-1)
    expect(detail).toBeGreaterThan(now)
    expect((all[now]!.props as { runtime: unknown }).runtime).toEqual(SSH)
  })

  it('지금 does not wait for the detail to be read', async () => {
    api.remote.detail.mockImplementation(() => new Promise(() => {}))
    const tree = await opened()
    expect(detailShown(tree)).toBeUndefined()
    expect(nowShown(tree)).toBeDefined()
  })

  it('a closed detail has no 지금', async () => {
    mount({})
    await settle()
    expect(nowShown(hooks.render(RemoteRuntimesSettings, {}))).toBeUndefined()
  })

  it("hands 지금 this app's previews of that Runtime and the way to close one", async () => {
    const previewsOf = vi.fn((id: string) => (id === 'rt_s' ? [{ tabId: 'browser:1', title: 'localhost:3000' }] : []))
    const onClosePreview = vi.fn()
    const tree = await opened({ previewsOf, onClosePreview })
    expect(nowShown(tree)!.previews).toEqual([{ tabId: 'browser:1', title: 'localhost:3000' }])
    nowShown(tree)!.onClosePreview('browser:1')
    expect(onClosePreview).toHaveBeenCalledWith('browser:1')
  })

  it('with no previews told, 지금 has none and closing one does nothing', async () => {
    const tree = await opened()
    expect(nowShown(tree)!.previews).toEqual([])
    expect(() => nowShown(tree)!.onClosePreview('browser:1')).not.toThrow()
  })

  it('a Runtime whose Astera is off has no 지금 in its detail', async () => {
    api.remote.list.mockImplementation(async () => [{ ...SSH, offline: true, offlineReason: 'gateway-closed' }])
    const tree = await opened()
    expect(nowShown(tree)).toBeUndefined()
    expect(detailShown(tree)).toBeDefined()
  })

  it('one that only did not answer keeps 지금, which says why it could not be read', async () => {
    api.remote.list.mockImplementation(async () => [{ ...SSH, offline: true, offlineReason: null }])
    expect(nowShown(await opened())).toBeDefined()
  })

  it('what 지금 changed is listed again and told to whoever listens', async () => {
    const onChanged = vi.fn()
    const tree = await opened({ onChanged })
    const lists = api.remote.list.mock.calls.length
    nowShown(tree)!.onChanged()
    await settle()
    expect(api.remote.list.mock.calls.length).toBeGreaterThan(lists)
    expect(onChanged).toHaveBeenCalledTimes(1)
    // Still connected: the detail stays open
    expect(nowShown(hooks.render(RemoteRuntimesSettings, { onChanged }))).toBeDefined()
  })

  it('a disconnect from 지금 closes the detail, and it is not open again after a reconnect', async () => {
    let tree = await opened()
    api.remote.list.mockImplementation(async () => [CUT])
    noteServerDisconnected('rt_s', true)
    nowShown(tree)!.onChanged()
    await settle()
    tree = hooks.render(RemoteRuntimesSettings, {})
    expect(nowShown(tree)).toBeUndefined()
    expect(detailShown(tree)).toBeUndefined()
    api.remote.list.mockImplementation(async () => [SSH])
    press(tree, 'settings.remote.now.reconnect')
    await settle()
    tree = hooks.render(RemoteRuntimesSettings, {})
    expect((detailsButton(tree)!.props as { 'aria-expanded': boolean })['aria-expanded']).toBe(false)
    expect(nowShown(tree)).toBeUndefined()
  })

  it('a row the list says is disconnected draws no detail even when one was open', async () => {
    let tree = await opened()
    expect(detailShown(tree)).toBeDefined()
    // Disconnected from elsewhere (this computer's CLI), and the list read again
    api.remote.list.mockImplementation(async () => [CUT])
    nowShown(tree)!.onChanged()
    await settle()
    tree = hooks.render(RemoteRuntimesSettings, {})
    expect(nowShown(tree)).toBeUndefined()
    expect(detailShown(tree)).toBeUndefined()
    expect(elements(tree).some((e) => (e.props as { role?: string }).role === 'status')).toBe(false)
  })

  it('a disconnected row says so, with 다시 연결 in the place of 확인 and neither 자세히 nor 켜기; 지우기 stays', async () => {
    api.remote.list.mockImplementation(async () => [{ ...CUT, offline: true, offlineReason: 'gateway-closed' }])
    mount({})
    await settle()
    const tree = hooks.render(RemoteRuntimesSettings, {})
    expect(words(tree)).toContain('settings.remote.now.disconnected.state')
    expect(button(tree, 'settings.remote.now.reconnect')).toBeDefined()
    expect(button(tree, 'settings.remote.paired.ping')).toBeUndefined()
    expect(detailsButton(tree)).toBeUndefined()
    expect(button(tree, 'workspace.server.link.turnOn')).toBeUndefined()
    expect(button(tree, 'settings.remote.paired.remove')).toBeDefined()
    // Nothing is said of a Runtime nobody asked
    expect(words(tree)).not.toContain('settings.remote.paired.hostOff')
    expect(words(tree)).not.toContain('settings.remote.paired.notAnswering')
    expect(words(tree)).not.toContain('workspace.server.link.hostOffHelp')
  })

  it('a connected row keeps 확인 and 자세히 and says nothing of a disconnect', async () => {
    mount({})
    await settle()
    const tree = hooks.render(RemoteRuntimesSettings, {})
    expect(button(tree, 'settings.remote.paired.ping')).toBeDefined()
    expect(detailsButton(tree)).toBeDefined()
    expect(button(tree, 'settings.remote.now.reconnect')).toBeUndefined()
    expect(words(tree)).not.toContain('settings.remote.now.disconnected.state')
  })

  it('다시 연결 asks main, lists again and tells whoever listens', async () => {
    api.remote.list.mockImplementation(async () => [CUT])
    noteServerDisconnected('rt_s', true)
    const onChanged = vi.fn()
    mount({ onChanged })
    await settle()
    const lists = api.remote.list.mock.calls.length
    press(hooks.render(RemoteRuntimesSettings, { onChanged }), 'settings.remote.now.reconnect')
    await settle()
    expect(api.remote.reconnect).toHaveBeenCalledWith('rt_s')
    expect(api.remote.list.mock.calls.length).toBeGreaterThan(lists)
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(serverLinkOf('rt_s').disconnected).toBe(false)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('while one reconnect is on its way the button waits, and a second press asks nothing more', async () => {
    api.remote.list.mockImplementation(async () => [CUT])
    let answer = (_: unknown): void => {}
    api.remote.reconnect.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    mount({})
    await settle()
    press(hooks.render(RemoteRuntimesSettings, {}), 'settings.remote.now.reconnect')
    const tree = hooks.render(RemoteRuntimesSettings, {})
    expect((button(tree, 'settings.remote.now.reconnect')!.props as { disabled?: boolean }).disabled).toBe(true)
    press(tree, 'settings.remote.now.reconnect')
    expect(api.remote.reconnect).toHaveBeenCalledTimes(1)
    answer({ ok: true, ping: { ok: true, hello: null } })
    await settle()
    expect((button(hooks.render(RemoteRuntimesSettings, {}), 'settings.remote.now.reconnect')!.props as { disabled?: boolean }).disabled).toBe(false)
  })

  it('a reconnect main refuses is said', async () => {
    api.remote.list.mockImplementation(async () => [CUT])
    noteServerDisconnected('rt_s', true)
    api.remote.reconnect.mockImplementation(async () => ({ ok: false, code: 'FAILED', message: 'could not write the pairing' }))
    mount({})
    await settle()
    vi.mocked(toast.error).mockClear()
    press(hooks.render(RemoteRuntimesSettings, {}), 'settings.remote.now.reconnect')
    await settle()
    // Final review M4: with its code, as every other refusal on this screen
    expect(toast.error).toHaveBeenCalledWith('settings.remote.failed')
  })
})
