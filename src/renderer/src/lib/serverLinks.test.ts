// Remote workspace screens design §2.8: whether a Runtime's link is down, and when the screen last read from it.
import { describe, expect, it, vi } from 'vitest'
import { canTurnOnServer, isHostOff, noteServerAnswer, noteServerList, serverLinkOf, subscribeServerLinks } from './serverLinks'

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
  it('clears when the link answers again', () => {
    noteServerAnswer('rt_h3', true, 1, true)
    noteServerAnswer('rt_h3', false, 2)
    expect(serverLinkOf('rt_h3')).toEqual({ down: false, lastReadAt: 2, hostOff: false })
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
