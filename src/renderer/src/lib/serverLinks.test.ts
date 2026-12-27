// Remote workspace screens design §2.8: whether a Runtime's link is down, and when the screen last read from it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { linkFailureOf } from '../../../core/remote/linkFailures'
import {
  DISCONNECTED_CODE,
  canTurnOnServer,
  disconnectServer,
  downServers,
  isHostOff,
  linkUsable,
  noteServerAnswer,
  noteServerCode,
  noteServerDisconnected,
  noteServerList,
  noteServerPing,
  pingDue,
  pingServer,
  reconnectServer,
  reconnectingKey,
  serverLinkOf,
  subscribeServerLinks
} from './serverLinks'

describe('server links', () => {
  it('an offline answer marks the Runtime down, the next answer up with the time it was read', () => {
    expect(serverLinkOf('rt_l1')).toEqual({ down: false, lastReadAt: null, hostOff: false, disconnected: false })
    noteServerAnswer('rt_l1', false, 1000)
    // an answer while up is kept quietly: the link a screen holds does not change
    expect(serverLinkOf('rt_l1')).toEqual({ down: false, lastReadAt: null, hostOff: false, disconnected: false })
    noteServerAnswer('rt_l1', true, 2000)
    expect(serverLinkOf('rt_l1')).toEqual({ down: true, lastReadAt: 1000, hostOff: false, disconnected: false })
    noteServerAnswer('rt_l1', false, 3000)
    expect(serverLinkOf('rt_l1')).toEqual({ down: false, lastReadAt: 3000, hostOff: false, disconnected: false })
  })
  it('the paired list marks a Runtime it says is offline down, and leaves an unknown one as it was', () => {
    noteServerAnswer('rt_l2', false, 10)
    noteServerList([{ runtimeId: 'rt_l2', offline: null }])
    expect(serverLinkOf('rt_l2').down).toBe(false)
    noteServerList([{ runtimeId: 'rt_l2', offline: true }])
    expect(serverLinkOf('rt_l2')).toEqual({ down: true, lastReadAt: 10, hostOff: false, disconnected: false })
  })
  it('tells a listener only when something changed, and the same object stands while nothing does', () => {
    const fn = vi.fn()
    const stop = subscribeServerLinks(fn)
    noteServerAnswer('rt_l3', true, 5)
    const held = serverLinkOf('rt_l3')
    noteServerAnswer('rt_l3', true, 6)
    expect(serverLinkOf('rt_l3')).toBe(held)
    expect(fn).toHaveBeenCalledTimes(1)
    stop()
    noteServerAnswer('rt_l3', false, 7)
    expect(fn).toHaveBeenCalledTimes(1)
  })
  it("answers while the link is up notify nobody; going down carries the last answer's time", () => {
    const fn = vi.fn()
    const stop = subscribeServerLinks(fn)
    noteServerAnswer('rt_l4', false, 1)
    noteServerAnswer('rt_l4', false, 2)
    expect(fn).toHaveBeenCalledTimes(0)
    noteServerAnswer('rt_l4', true, 3)
    expect(fn).toHaveBeenCalledTimes(1)
    const held = serverLinkOf('rt_l4')
    expect(held).toEqual({ down: true, lastReadAt: 2, hostOff: false, disconnected: false })
    noteServerAnswer('rt_l4', true, 4)
    expect(serverLinkOf('rt_l4')).toBe(held)
    stop()
  })
})

// R3 gap 2 (2026-12-22 design): SSH reached the server and nothing listens on its Gateway, "the server's Astera is off"
describe('a server whose Astera is off', () => {
  it('is the offline code with the gateway-closed reason, nothing else', () => {
    expect(isHostOff('RUNTIME_OFFLINE', 'gateway-closed')).toBe(true)
    expect(isHostOff('RUNTIME_OFFLINE', 'ssh-network')).toBe(false)
    expect(isHostOff('RUNTIME_OFFLINE', undefined)).toBe(false)
    expect(isHostOff('RUNTIME_AUTH_FAILED', 'gateway-closed')).toBe(false)
    expect(isHostOff(undefined, null)).toBe(false)
  })
  it('the paired list says it, and an already-down link learns it', () => {
    noteServerList([{ runtimeId: 'rt_h1', offline: true, offlineReason: null }])
    expect(serverLinkOf('rt_h1')).toMatchObject({ down: true, hostOff: false })
    noteServerList([{ runtimeId: 'rt_h1', offline: true, offlineReason: 'gateway-closed' }])
    expect(serverLinkOf('rt_h1')).toMatchObject({ down: true, hostOff: true })
  })
  it('a failure that does not say why keeps what the link knew', () => {
    noteServerAnswer('rt_h2', true, 1, true)
    noteServerAnswer('rt_h2', true, 2)
    expect(serverLinkOf('rt_h2')).toMatchObject({ down: true, hostOff: true })
  })
  // R3 final review: a list read while the Runtime was not asked yet says no reason, and the banner does not flip back
  it('a list that does not say why keeps what the link knew, and one that names another reason clears it', () => {
    noteServerAnswer('rt_h4', true, 1, true)
    noteServerList([{ runtimeId: 'rt_h4', offline: true, offlineReason: null }])
    noteServerList([{ runtimeId: 'rt_h4', offline: true }])
    expect(serverLinkOf('rt_h4')).toMatchObject({ down: true, hostOff: true })
    noteServerList([{ runtimeId: 'rt_h4', offline: true, offlineReason: 'ssh-network' }])
    expect(serverLinkOf('rt_h4')).toMatchObject({ down: true, hostOff: false })
  })
  it('a ping, or the answer a turn-on came back with, is noted as the link it shows', () => {
    noteServerPing('rt_h5', { ok: false, code: 'RUNTIME_OFFLINE', reason: 'gateway-closed' })
    expect(serverLinkOf('rt_h5')).toMatchObject({ down: true, hostOff: true })
    noteServerPing('rt_h5', { ok: false, code: 'RUNTIME_OFFLINE' })
    expect(serverLinkOf('rt_h5')).toMatchObject({ down: true, hostOff: true })
    noteServerPing('rt_h5', { ok: true })
    expect(serverLinkOf('rt_h5')).toMatchObject({ down: false, hostOff: false })
    // Any failed ping is the link down, as a ping always was; one with no reason says nothing of the server's Astera
    noteServerPing('rt_h6', { ok: false, code: 'RUNTIME_AUTH_FAILED' })
    expect(serverLinkOf('rt_h6')).toMatchObject({ down: true, hostOff: false })
  })
  it('clears when the link answers again', () => {
    noteServerAnswer('rt_h3', true, 1, true)
    noteServerAnswer('rt_h3', false, 2)
    expect(serverLinkOf('rt_h3')).toEqual({ down: false, lastReadAt: 2, hostOff: false, disconnected: false })
  })
})

// R3 re-check: an open session tab says the server's Astera is off rather than that the session goes on there
describe('what an open session says while its link is down', () => {
  it('names the server being off, and otherwise a link coming back', () => {
    expect(reconnectingKey({ hostOff: true })).toBe('remote.session.hostOff')
    expect(reconnectingKey({ hostOff: false })).toBe('remote.session.reconnecting')
  })
  it('both remote session views use it', async () => {
    const { readFileSync } = await import('node:fs')
    for (const f of ['../components/RemoteTerminalView.tsx', '../components/conversation/RemoteConversationPane.tsx']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8')
      expect(src).toContain('reconnectingKey(serverLink)')
      expect(src).toContain('const serverLink = useServerLink(runtimeId)')
      expect(src).not.toMatch(/t\(["']remote\.session\.reconnecting["']\)/)
    }
  })
})

describe('who may turn it on', () => {
  it('a pairing with full control over SSH, no other', () => {
    expect(canTurnOnServer({ permission: 'full-control', ssh: { destination: 'box' } })).toBe(true)
    expect(canTurnOnServer({ permission: 'read-only', ssh: { destination: 'box' } })).toBe(false)
    expect(canTurnOnServer({ permission: 'full-control' })).toBe(false)
    expect(canTurnOnServer(undefined)).toBe(false)
  })
})

// Real check (server runs): a server project opened only in the explorer is not the workspace root, and nothing asked
// its Runtime again after the link dropped, so the Run tab said the server was out of reach long after it was back
describe('the servers in view whose link is down', () => {
  it('lists each down one once, in order, and leaves out the ones up and the empty places', () => {
    noteServerAnswer('rt-dv-a', true)
    noteServerAnswer('rt-dv-b', false)
    noteServerAnswer('rt-dv-c', true)
    expect(downServers([null, 'rt-dv-c', 'rt-dv-a', 'rt-dv-b', 'rt-dv-c', 'rt-dv-unknown'])).toEqual(['rt-dv-c', 'rt-dv-a'])
    expect(downServers([null, null])).toEqual([])
  })
})

// Remote status design §7.8: a Runtime this computer disconnected from is asked nothing, and says so
describe('a disconnected Runtime', () => {
  afterEach(() => vi.unstubAllGlobals())
  const api = (remote: Record<string, unknown>): void => void vi.stubGlobal('window', { api: { remote } })

  it('is marked, down with when it last answered, and its listeners are told once', () => {
    noteServerAnswer('rt_d1', false, 100)
    const fn = vi.fn()
    const stop = subscribeServerLinks(fn)
    noteServerDisconnected('rt_d1', true)
    expect(serverLinkOf('rt_d1')).toEqual({ down: true, lastReadAt: 100, hostOff: false, disconnected: true })
    noteServerDisconnected('rt_d1', true)
    expect(fn).toHaveBeenCalledTimes(1)
    stop()
  })
  it('forgets that its Astera was off: nothing is known of a Runtime nobody asks', () => {
    noteServerAnswer('rt_d1b', true, 1, true)
    noteServerDisconnected('rt_d1b', true)
    expect(serverLinkOf('rt_d1b')).toMatchObject({ down: true, hostOff: false, disconnected: true })
  })
  it('no answer moves it, offline or not, a ping neither', () => {
    noteServerDisconnected('rt_d2', true)
    const held = serverLinkOf('rt_d2')
    noteServerAnswer('rt_d2', false, 5)
    noteServerAnswer('rt_d2', true, 6, true)
    noteServerPing('rt_d2', { ok: true })
    noteServerPing('rt_d2', { ok: false, code: 'RUNTIME_OFFLINE', reason: 'gateway-closed' })
    expect(serverLinkOf('rt_d2')).toBe(held)
  })
  it('the paired list sets it and clears it', () => {
    noteServerList([{ runtimeId: 'rt_d3', offline: null, disconnected: true }])
    expect(serverLinkOf('rt_d3')).toMatchObject({ down: true, disconnected: true })
    noteServerList([{ runtimeId: 'rt_d3', offline: true, offlineReason: 'gateway-closed', disconnected: true }])
    expect(serverLinkOf('rt_d3')).toMatchObject({ down: true, disconnected: true, hostOff: false })
    // Cleared elsewhere (a re-pair, the CLI): the link is as one not asked yet, so the next answer says how it is
    const fn = vi.fn()
    const stop = subscribeServerLinks(fn)
    noteServerList([{ runtimeId: 'rt_d3', offline: null }])
    expect(serverLinkOf('rt_d3')).toMatchObject({ down: false, disconnected: false, hostOff: false })
    expect(fn).toHaveBeenCalledTimes(1)
    stop()
    // And a list that says it is back and offline marks it down as any other
    noteServerList([{ runtimeId: 'rt_d3', offline: null, disconnected: true }])
    noteServerList([{ runtimeId: 'rt_d3', offline: true, offlineReason: 'gateway-closed' }])
    expect(serverLinkOf('rt_d3')).toMatchObject({ down: true, disconnected: false, hostOff: true })
  })
  it('the code of a refusal says it, and no other code does', () => {
    expect(DISCONNECTED_CODE).toBe('RUNTIME_DISCONNECTED')
    expect(noteServerCode('rt_d4', 'RUNTIME_OFFLINE')).toBe(false)
    expect(noteServerCode('rt_d4', undefined)).toBe(false)
    expect(serverLinkOf('rt_d4').disconnected).toBe(false)
    expect(noteServerCode('rt_d4', 'RUNTIME_DISCONNECTED')).toBe(true)
    expect(serverLinkOf('rt_d4')).toMatchObject({ down: true, disconnected: true })
  })
  // Remote verification (A7): while the network was silent a save's lost answer counted as the Runtime answering, so the
  // banner went away for a moment and "Last read" gave a time at which nothing was read
  it('the lost answer to a change is no answer: the link stays as it was, down or up', () => {
    noteServerAnswer('rt_lost1', false, 1_000)
    noteServerAnswer('rt_lost1', true, 2_000)
    expect(noteServerCode('rt_lost1', 'RUNTIME_OUTCOME_UNKNOWN')).toBe(true)
    expect(serverLinkOf('rt_lost1')).toMatchObject({ down: true, lastReadAt: 1_000, disconnected: false })
    noteServerAnswer('rt_lost2', false, 1_000)
    noteServerCode('rt_lost2', 'RUNTIME_OUTCOME_UNKNOWN')
    expect(serverLinkOf('rt_lost2')).toMatchObject({ down: false, disconnected: false })
  })
  // Remote verification (V4, a remote set up again at the same address): the refusal counted as the Runtime answering,
  // then the app said "Reconnecting" for as long as one cared to wait
  it('another computer at its address, a pairing taken back and another protocol are no answer, and are told apart from a lost link', () => {
    for (const code of ['RUNTIME_IDENTITY_CHANGED', 'RUNTIME_AUTH_FAILED', 'RUNTIME_PROTOCOL_MISMATCH']) {
      const id = `rt_${code}`
      noteServerAnswer(id, false, 1_000)
      expect(noteServerCode(id, code)).toBe(true)
      expect(serverLinkOf(id)).toEqual({ down: true, lastReadAt: 1_000, hostOff: false, disconnected: false, refused: linkFailureOf(code) })
      // The list says only that it is offline: why was heard from the answer
      noteServerList([{ runtimeId: id, offline: true }])
      expect(serverLinkOf(id).refused).toBe(linkFailureOf(code))
      noteServerPing(id, { ok: false, code })
      expect(serverLinkOf(id).refused).toBe(linkFailureOf(code))
      // It does not answer now, whoever it was
      noteServerPing(id, { ok: false, code: 'RUNTIME_OFFLINE', reason: 'ssh-network' })
      expect(serverLinkOf(id)).toEqual({ down: true, lastReadAt: 1_000, hostOff: false, disconnected: false })
      noteServerCode(id, code)
      noteServerAnswer(id, false, 2_000)
      expect(serverLinkOf(id)).toEqual({ down: false, lastReadAt: 2_000, hostOff: false, disconnected: false })
    }
  })
  it('a login that ssh refused is not a pairing taken back, and a tunnel that is blocked is no answer', () => {
    noteServerCode('rt_ssh', 'RUNTIME_AUTH_FAILED', 'ssh-auth')
    expect(serverLinkOf('rt_ssh').refused).toBe(linkFailureOf('RUNTIME_AUTH_FAILED', 'ssh-auth'))
    noteServerPing('rt_ssh', { ok: false, code: 'RUNTIME_AUTH_FAILED', reason: 'ssh-auth' })
    expect(serverLinkOf('rt_ssh').refused).toBe(linkFailureOf('RUNTIME_AUTH_FAILED', 'ssh-auth'))
    expect(noteServerCode('rt_ssh', 'RUNTIME_PERMISSION_DENIED', 'ssh-forwarding-refused')).toBe(true)
    // The Runtime's own refusal of a command is its answer
    expect(noteServerCode('rt_ssh', 'RUNTIME_PERMISSION_DENIED')).toBe(false)
  })
  it('a ping, or a turn-on, answered with the code marks it rather than "does not answer"', () => {
    noteServerPing('rt_d5', { ok: false, code: 'RUNTIME_DISCONNECTED' })
    expect(serverLinkOf('rt_d5')).toMatchObject({ down: true, disconnected: true, hostOff: false })
  })
  it('is not usable, and neither is a link that is down', () => {
    expect(linkUsable({ down: false, lastReadAt: null, hostOff: false, disconnected: false })).toBe(true)
    expect(linkUsable({ down: true, lastReadAt: null, hostOff: false, disconnected: false })).toBe(false)
    expect(linkUsable({ down: true, lastReadAt: null, hostOff: false, disconnected: true })).toBe(false)
    expect(linkUsable({ down: false, lastReadAt: null, hostOff: false, disconnected: true })).toBe(false)
  })
  it('a ping is due of a link that is down and not disconnected, no other', () => {
    expect(pingDue({ down: true, lastReadAt: null, hostOff: false, disconnected: false })).toBe(true)
    expect(pingDue({ down: true, lastReadAt: null, hostOff: true, disconnected: false })).toBe(true)
    expect(pingDue({ down: true, lastReadAt: null, hostOff: false, disconnected: true })).toBe(false)
    expect(pingDue({ down: false, lastReadAt: null, hostOff: false, disconnected: false })).toBe(false)
  })
  it('is not among the servers asked every ten seconds', () => {
    noteServerDisconnected('rt_d6', true)
    noteServerAnswer('rt_d6b', true, 1)
    expect(downServers(['rt_d6', 'rt_d6b'])).toEqual(['rt_d6b'])
  })
  it('where a tab says it is reconnecting, it says 연결 끊음', () => {
    expect(reconnectingKey({ hostOff: false, disconnected: true })).toBe('settings.remote.now.disconnected.state')
    expect(reconnectingKey({ hostOff: true, disconnected: true })).toBe('settings.remote.now.disconnected.state')
    expect(reconnectingKey({ hostOff: true, disconnected: false })).toBe('remote.session.hostOff')
  })
  it('a ping of it asks nothing and answers false', async () => {
    const ping = vi.fn(async () => ({ ok: true }))
    api({ ping })
    noteServerDisconnected('rt_d7', true)
    expect(await pingServer('rt_d7')).toBe(false)
    expect(ping).not.toHaveBeenCalled()
  })
  it('a ping that hears the code marks it', async () => {
    api({ ping: vi.fn(async () => ({ ok: false, code: 'RUNTIME_DISCONNECTED', message: 'x' })) })
    expect(await pingServer('rt_d8')).toBe(false)
    expect(serverLinkOf('rt_d8').disconnected).toBe(true)
  })
  it('disconnectServer asks main, and marks the link once main did it', async () => {
    const disconnect = vi.fn(async (_id: string): Promise<{ ok: boolean; code?: string; message?: string }> => ({ ok: true }))
    api({ disconnect })
    expect(await disconnectServer('rt_d9')).toBe(true)
    expect(disconnect).toHaveBeenCalledWith('rt_d9')
    expect(serverLinkOf('rt_d9').disconnected).toBe(true)
    disconnect.mockImplementation(async () => ({ ok: false, code: 'RUNTIME_NOT_FOUND', message: 'no paired Runtime has the id rt_d9b' }))
    const said = vi.fn()
    expect(await disconnectServer('rt_d9b', said)).toBe(false)
    expect(serverLinkOf('rt_d9b').disconnected).toBe(false)
    // Final review M4: with its code, so the screen words it as it words every other refusal
    expect(said).toHaveBeenCalledWith({ code: 'RUNTIME_NOT_FOUND', message: 'no paired Runtime has the id rt_d9b' })
    disconnect.mockImplementation(async () => Promise.reject(new Error('ipc gone')))
    said.mockClear()
    expect(await disconnectServer('rt_d9c', said)).toBe(false)
    expect(said).toHaveBeenCalledWith({ code: 'FAILED', message: 'ipc gone' })
    expect(serverLinkOf('rt_d9c').disconnected).toBe(false)
  })
  it('reconnectServer asks main, clears the mark and notes what the Runtime answered', async () => {
    const reconnect = vi.fn(async (_id: string): Promise<unknown> => ({ ok: true, ping: { ok: true, hello: null } }))
    api({ reconnect })
    noteServerDisconnected('rt_d10', true)
    expect(await reconnectServer('rt_d10')).toBe(true)
    expect(reconnect).toHaveBeenCalledWith('rt_d10')
    expect(serverLinkOf('rt_d10')).toMatchObject({ down: false, disconnected: false })
    // Back, and its Astera is off: connected again, and the link says what it found
    noteServerDisconnected('rt_d10', true)
    reconnect.mockImplementation(async () => ({ ok: true, ping: { ok: false, code: 'RUNTIME_OFFLINE', message: 'm', reason: 'gateway-closed' } }))
    expect(await reconnectServer('rt_d10')).toBe(true)
    expect(serverLinkOf('rt_d10')).toMatchObject({ down: true, disconnected: false, hostOff: true })
  })
  it('a reconnect main refused reads the paired list for what stands', async () => {
    const list = vi.fn(async (): Promise<unknown[]> => [{ runtimeId: 'rt_d11', offline: null, disconnected: true }])
    api({ reconnect: vi.fn(async () => ({ ok: false, code: 'FAILED', message: 'the registry could not be written' })), list })
    noteServerDisconnected('rt_d11', true)
    const said = vi.fn()
    expect(await reconnectServer('rt_d11', said)).toBe(false)
    expect(serverLinkOf('rt_d11').disconnected).toBe(true)
    expect(said).toHaveBeenCalledWith({ code: 'FAILED', message: 'the registry could not be written' })
    said.mockClear()
    // The mark went and the Runtime could not be asked: connected again, whatever it answers next
    list.mockImplementation(async () => [{ runtimeId: 'rt_d11', offline: null }])
    expect(await reconnectServer('rt_d11', said)).toBe(true)
    expect(serverLinkOf('rt_d11').disconnected).toBe(false)
    expect(said).not.toHaveBeenCalled()
    // Main not reached at all
    noteServerDisconnected('rt_d11', true)
    api({ reconnect: vi.fn(async () => Promise.reject(new Error('ipc gone'))), list: vi.fn(async () => Promise.reject(new Error('ipc gone'))) })
    expect(await reconnectServer('rt_d11')).toBe(false)
    expect(serverLinkOf('rt_d11').disconnected).toBe(true)
  })
})
