// IDE-04 (needs-you design): what the Host says of a terminal session's wait, read into the one attention verdict, and
// what kind of wait it is, kept for the list of what needs a person
import { describe, expect, it } from 'vitest'
import { createSessionAttention } from './sessionAttention'
import type { HostMessage } from '../core/host/protocol'

const harness = () => {
  const calls: string[] = []
  const logs: string[] = []
  const s = createSessionAttention({
    attention: {
      set: (id, value, o) => void calls.push(`${id} ${value}${o?.quiet ? ' quiet' : ''}${o?.watched ? ' watched' : ''}`),
      answered: (id) => void calls.push(`${id} answered`)
    },
    log: (m) => void logs.push(m)
  })
  const push = (over: Record<string, unknown>): void =>
    s.pushed({ t: 'session-attention', id: 's1', state: 'waiting', prompt: null, notify: false, watched: false, ...over } as unknown as HostMessage)
  return { s, push, calls, logs }
}

describe('createSessionAttention', () => {
  it('moves the verdict, quietly for a wait the Host does not say to tell', () => {
    const h = harness()
    h.push({ notify: true })
    h.push({ state: 'working' })
    h.push({ notify: false })
    h.push({ state: 'idle' })
    h.push({ state: 'answered' })
    expect(h.calls).toEqual(['s1 waiting', 's1 working', 's1 waiting quiet', 's1 idle', 's1 answered'])
  })

  it('says of a wait whether the Host goes on reading the screen it is on', () => {
    const h = harness()
    h.push({ prompt: 'permission', watched: true })
    h.push({ prompt: 'permission', watched: false })
    expect(h.calls).toEqual(['s1 waiting quiet watched', 's1 waiting quiet'])
  })

  it('keeps what a waiting session asks, until it waits no more', () => {
    const h = harness()
    h.push({ prompt: 'permission' })
    expect(h.s.promptOf('s1')).toBe('permission')
    h.push({ prompt: 'question' })
    expect(h.s.promptOf('s1')).toBe('question')
    h.push({ prompt: null })
    expect(h.s.promptOf('s1')).toBeNull()
    for (const state of ['working', 'idle', 'answered']) {
      h.push({ prompt: 'permission' })
      h.push({ state })
      expect(h.s.promptOf('s1')).toBeNull()
    }
    h.push({ prompt: 'permission' })
    h.s.forget('s1')
    expect(h.s.promptOf('s1')).toBeNull()
  })

  it('has the kind in hand before anyone hears of the wait', () => {
    const seen: Array<string | null> = []
    const s = createSessionAttention({ attention: { set: (id) => void seen.push(s.promptOf(id)), answered: () => {} } })
    s.pushed({ t: 'session-attention', id: 's1', state: 'waiting', prompt: 'permission', notify: true, watched: false })
    expect(seen).toEqual(['permission'])
  })

  it('drops what this build cannot read, and leaves every other message alone', () => {
    const h = harness()
    for (const bad of [{ id: 7 }, { id: '' }, { state: 'gone' }, { prompt: 'x' }, { notify: 'yes' }, { watched: 1 }]) h.push(bad)
    expect(h.calls).toEqual([])
    expect(h.logs).toHaveLength(6)
    h.s.pushed({ t: 'pty-closed' } as unknown as HostMessage)
    h.s.pushed(null as unknown as HostMessage)
    expect(h.calls).toEqual([])
    expect(h.logs).toHaveLength(6)
  })
})
