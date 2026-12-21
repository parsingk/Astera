// Remote workspace screens design §2.8: whether a Runtime's link is down, and when the screen last read from it.
import { describe, expect, it, vi } from 'vitest'
import { noteServerAnswer, noteServerList, serverLinkOf, subscribeServerLinks } from './serverLinks'

describe('server links', () => {
  it('an offline answer marks the Runtime down, the next answer up with the time it was read', () => {
    expect(serverLinkOf('rt_l1')).toEqual({ down: false, lastReadAt: null })
    noteServerAnswer('rt_l1', false, 1000)
    // an answer while up is kept quietly: the link a screen holds does not change
    expect(serverLinkOf('rt_l1')).toEqual({ down: false, lastReadAt: null })
    noteServerAnswer('rt_l1', true, 2000)
    expect(serverLinkOf('rt_l1')).toEqual({ down: true, lastReadAt: 1000 })
    noteServerAnswer('rt_l1', false, 3000)
    expect(serverLinkOf('rt_l1')).toEqual({ down: false, lastReadAt: 3000 })
  })
  it('the paired list marks a Runtime it says is offline down, and leaves an unknown one as it was', () => {
    noteServerAnswer('rt_l2', false, 10)
    noteServerList([{ runtimeId: 'rt_l2', offline: null }])
    expect(serverLinkOf('rt_l2').down).toBe(false)
    noteServerList([{ runtimeId: 'rt_l2', offline: true }])
    expect(serverLinkOf('rt_l2')).toEqual({ down: true, lastReadAt: 10 })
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
    expect(held).toEqual({ down: true, lastReadAt: 2 })
    noteServerAnswer('rt_l4', true, 4)
    expect(serverLinkOf('rt_l4')).toBe(held)
    stop()
  })
})
