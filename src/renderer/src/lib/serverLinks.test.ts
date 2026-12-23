// Remote workspace screens design §2.8: whether a Runtime's link is down, and when the screen last read from it.
import { describe, expect, it, vi } from 'vitest'
import { canTurnOnServer, downServers, isHostOff, noteServerAnswer, noteServerList, noteServerPing, reconnectingKey, serverLinkOf, subscribeServerLinks } from './serverLinks'

describe('server links', () => {
  it('an offline answer marks the Runtime down, the next answer up with the time it was read', () => {
    expect(serverLinkOf('rt_l1')).toEqual({ down: false, lastReadAt: null, hostOff: false })
    noteServerAnswer('rt_l1', false, 1000)
    // an answer while up is kept quietly: the link a screen holds does not change
    expect(serverLinkOf('rt_l1')).toEqual({ down: false, lastReadAt: null, hostOff: false })
    noteServerAnswer('rt_l1', true, 2000)
    expect(serverLinkOf('rt_l1')).toEqual({ down: true, lastReadAt: 1000, hostOff: false })
    noteServerAnswer('rt_l1', false, 3000)
    expect(serverLinkOf('rt_l1')).toEqual({ down: false, lastReadAt: 3000, hostOff: false })
  })
  it('the paired list marks a Runtime it says is offline down, and leaves an unknown one as it was', () => {
    noteServerAnswer('rt_l2', false, 10)
    noteServerList([{ runtimeId: 'rt_l2', offline: null }])
    expect(serverLinkOf('rt_l2').down).toBe(false)
    noteServerList([{ runtimeId: 'rt_l2', offline: true }])
    expect(serverLinkOf('rt_l2')).toEqual({ down: true, lastReadAt: 10, hostOff: false })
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
    expect(held).toEqual({ down: true, lastReadAt: 2, hostOff: false })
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
    expect(serverLinkOf('rt_h3')).toEqual({ down: false, lastReadAt: 2, hostOff: false })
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
