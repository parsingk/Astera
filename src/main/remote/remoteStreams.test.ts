// A remote session tab's output (remote runtime design Phase 9b): main subscribes to the Runtime's pty through that
// Runtime's client and forwards it to the renderer under the tab's key, `<runtimeId>:<sessionId>`.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { REMOTE_RESET_MAX, createRemoteStreams } from './remoteStreams'
import type { PtyStreamHandlers } from '../../core/remote/link'

function fakeClient() {
  const subs: Array<{ pty: string; h: PtyStreamHandlers; stopped: boolean }> = []
  return {
    subs,
    client: {
      subscribePty: (pty: string, h: PtyStreamHandlers) => {
        const s = { pty, h, stopped: false }
        subs.push(s)
        return () => void (s.stopped = true)
      }
    }
  }
}

function rig() {
  const sent: Array<[string, unknown]> = []
  const clients = new Map<string, ReturnType<typeof fakeClient>>([['rt_1', fakeClient()]])
  const streams = createRemoteStreams({
    clientOf: async (id) => clients.get(id)?.client ?? { code: 'RUNTIME_NOT_FOUND', message: `no runtime ${id}` },
    send: (channel, payload) => void sent.push([channel, payload])
  })
  return { sent, clients, streams, rt: () => clients.get('rt_1')! }
}

describe('createRemoteStreams', () => {
  it('forwards a checkpoint as a reset and events as data, size and exit, under the tab key', async () => {
    const r = rig()
    expect(await r.streams.attach('rt_1', 's1', 'pty-1')).toBe(true)
    const h = r.rt().subs[0].h
    h.onReset({ watermark: 3, cols: 100, rows: 30, state: 'S', pending: 'P' })
    h.onEvents([
      { seq: 4, kind: 'data', data: 'a' },
      { seq: 5, kind: 'data', data: 'b' },
      { seq: 6, kind: 'resize', cols: 90, rows: 20 },
      { seq: 7, kind: 'data', data: 'c' },
      { seq: 8, kind: 'exit', code: 0 }
    ])
    expect(r.sent).toEqual([
      ['session:reset', { sessionId: 'rt_1:s1', state: 'S', pending: 'P', cols: 100, rows: 30 }],
      ['session:data', { sessionId: 'rt_1:s1', data: 'ab' }],
      ['session:remote-size', { sessionId: 'rt_1:s1', cols: 90, rows: 20 }],
      ['session:data', { sessionId: 'rt_1:s1', data: 'c' }],
      ['session:remote-exit', { sessionId: 'rt_1:s1', code: 0 }]
    ])
  })

  // Security audit SEC-5: a Runtime could send output without end, and the renderer's terminal took all of it. Past
  // its bytes a second the stream is cut, and it starts again from a checkpoint when the second ends, which shows the
  // right screen; a checkpoint too large to show ends the stream.
  it('a flood is cut for the rest of its second, and the tab starts again from a checkpoint', async () => {
    let t = 0
    const later: Array<() => void> = []
    const sent: Array<[string, unknown]> = []
    const c = fakeClient()
    const streams = createRemoteStreams({
      clientOf: async () => c.client,
      send: (channel, payload) => void sent.push([channel, payload]),
      bytesPerSecond: 10,
      now: () => t,
      later: (f) => void later.push(f)
    })
    await streams.attach('rt_1', 's1', 'pty-1')
    c.subs[0].h.onEvents([{ seq: 1, kind: 'data', data: '12345678' }])
    c.subs[0].h.onEvents([{ seq: 2, kind: 'data', data: 'abcdefgh' }])
    c.subs[0].h.onEvents([{ seq: 3, kind: 'data', data: 'more' }])
    expect(sent).toEqual([['session:data', { sessionId: 'rt_1:s1', data: '12345678' }]])
    expect(later).toHaveLength(1)
    t = 1000
    later[0]()
    await new Promise((r) => setImmediate(r))
    expect(c.subs[0].stopped).toBe(true)
    expect(c.subs).toHaveLength(2)
    c.subs[1].h.onReset({ watermark: 3, cols: 80, rows: 24, state: 'S', pending: '' })
    c.subs[1].h.onEvents([{ seq: 4, kind: 'data', data: 'next' }])
    expect(sent.slice(1)).toEqual([
      ['session:reset', { sessionId: 'rt_1:s1', state: 'S', pending: '', cols: 80, rows: 24 }],
      ['session:data', { sessionId: 'rt_1:s1', data: 'next' }]
    ])
  })
  it('a checkpoint over REMOTE_RESET_MAX ends the stream as gone', async () => {
    const r = rig()
    await r.streams.attach('rt_1', 's1', 'pty-1')
    r.rt().subs[0].h.onReset({ watermark: 3, cols: 80, rows: 24, state: 'x'.repeat(REMOTE_RESET_MAX + 1), pending: '' })
    expect(r.sent).toEqual([['session:remote-gone', { sessionId: 'rt_1:s1', code: 'REMOTE_REPLY_TOO_LARGE', message: expect.any(String) }]])
    expect(r.rt().subs[0].stopped).toBe(true)
  })
  it('a checkpoint of an ended pty carries its exit code', async () => {
    const r = rig()
    await r.streams.attach('rt_1', 's1', 'pty-1')
    r.rt().subs[0].h.onReset({ watermark: 3, cols: 80, rows: 24, state: '', pending: '', exitCode: 2 })
    expect(r.sent[0]).toEqual(['session:reset', { sessionId: 'rt_1:s1', state: '', pending: '', cols: 80, rows: 24, exitCode: 2 }])
  })

  it('a stream the Runtime gives up is reported gone', async () => {
    const r = rig()
    await r.streams.attach('rt_1', 's1', 'pty-1')
    r.rt().subs[0].h.onGone?.('RUNTIME_PTY_NOT_FOUND', 'no such pty')
    expect(r.sent).toEqual([['session:remote-gone', { sessionId: 'rt_1:s1', code: 'RUNTIME_PTY_NOT_FOUND', message: 'no such pty' }]])
    // Why ssh did not get there goes along: a refused login has the code of a pairing taken back
    await r.streams.attach('rt_1', 's1', 'pty-1')
    r.rt().subs.at(-1)!.h.onGone?.('RUNTIME_AUTH_FAILED', 'refused', 'ssh-auth')
    expect(r.sent.at(-1)).toEqual(['session:remote-gone', { sessionId: 'rt_1:s1', code: 'RUNTIME_AUTH_FAILED', message: 'refused', reason: 'ssh-auth' }])
  })

  // Phase 9b review I2: a stream kept past a renderer reload must not hand the new view a tail with no checkpoint before
  // it. Attaching again subscribes afresh, so a checkpoint comes first; one subscription stays live.
  it('attaching the same pty again subscribes afresh with one live; another pty (a roll) replaces it', async () => {
    const r = rig()
    await r.streams.attach('rt_1', 's1', 'pty-1')
    await r.streams.attach('rt_1', 's1', 'pty-1')
    expect(r.rt().subs.map((s) => [s.pty, s.stopped])).toEqual([
      ['pty-1', true],
      ['pty-1', false]
    ])
    await r.streams.attach('rt_1', 's1', 'pty-2')
    expect(r.rt().subs.map((s) => [s.pty, s.stopped])).toEqual([
      ['pty-1', true],
      ['pty-1', true],
      ['pty-2', false]
    ])
    // The old stream's late output is not forwarded.
    r.rt().subs[0].h.onEvents([{ seq: 9, kind: 'data', data: 'late' }])
    expect(r.sent).toEqual([])
  })

  it('detach unsubscribes; an unknown Runtime is not attached and says why', async () => {
    const r = rig()
    await r.streams.attach('rt_1', 's1', 'pty-1')
    r.streams.detach('rt_1:s1')
    expect(r.rt().subs[0].stopped).toBe(true)
    expect(await r.streams.attach('rt_x', 's1', 'pty-1')).toBe(false)
    expect(r.sent).toEqual([['session:remote-gone', { sessionId: 'rt_x:s1', code: 'RUNTIME_NOT_FOUND', message: 'no runtime rt_x' }]])
  })

  // Second pass RR-10: a client lookup that threw (an unreadable registry) left the entry with nothing subscribed and sent
  // nothing, and the tab stayed blank.
  it('a client lookup that throws reports the stream gone and keeps nothing', async () => {
    const sent: Array<[string, unknown]> = []
    const streams = createRemoteStreams({
      clientOf: async () => {
        throw new Error('the registry could not be read')
      },
      send: (channel, payload) => void sent.push([channel, payload])
    })
    expect(await streams.attach('rt_1', 's1', 'pty-1')).toBe(false)
    expect(sent).toEqual([['session:remote-gone', { sessionId: 'rt_1:s1', code: 'RUNTIME_OFFLINE', message: 'the registry could not be read' }]])
    await streams.rebind('rt_1')
    expect(sent).toHaveLength(1)
  })

  it('a re-paired Runtime gets its streams subscribed again on its new client; a removed one reports them gone', async () => {
    const r = rig()
    await r.streams.attach('rt_1', 's1', 'pty-1')
    const old = r.rt()
    r.clients.set('rt_1', fakeClient())
    await r.streams.rebind('rt_1')
    expect(old.subs[0].stopped).toBe(true)
    expect(r.rt().subs.map((s) => s.pty)).toEqual(['pty-1'])
    r.clients.delete('rt_1')
    await r.streams.rebind('rt_1')
    expect(r.sent.at(-1)).toEqual(['session:remote-gone', { sessionId: 'rt_1:s1', code: 'RUNTIME_NOT_FOUND', message: 'no runtime rt_1' }])
  })

  // Remote status design §7.8: a disconnect takes the path a removal takes
  it('a disconnected Runtime reports each of its streams gone with that code and subscribes nothing', async () => {
    const sent: Array<[string, unknown]> = []
    const first = fakeClient()
    const other = fakeClient()
    let cut = false
    const streams = createRemoteStreams({
      clientOf: async (id) => (id === 'rt_2' ? other.client : cut ? { code: 'RUNTIME_DISCONNECTED', message: 'Office is disconnected on this computer.' } : first.client),
      send: (channel, payload) => void sent.push([channel, payload])
    })
    await streams.attach('rt_1', 's1', 'pty-1')
    await streams.attach('rt_1', 's2', 'pty-2')
    await streams.attach('rt_2', 's3', 'pty-3')
    cut = true
    await streams.rebind('rt_1')
    expect(first.subs.map((s) => s.stopped)).toEqual([true, true])
    expect(sent.filter(([c]) => c === 'session:remote-gone')).toEqual([
      ['session:remote-gone', { sessionId: 'rt_1:s1', code: 'RUNTIME_DISCONNECTED', message: 'Office is disconnected on this computer.' }],
      ['session:remote-gone', { sessionId: 'rt_1:s2', code: 'RUNTIME_DISCONNECTED', message: 'Office is disconnected on this computer.' }]
    ])
    expect(other.subs.map((s) => s.stopped)).toEqual([false])
    // Forgotten: a later change of the Runtime subscribes nothing for them
    cut = false
    await streams.rebind('rt_1')
    expect(first.subs).toHaveLength(2)
  })

  it('a detach while the client is still being found leaves nothing subscribed', async () => {
    const r = rig()
    const attaching = r.streams.attach('rt_1', 's1', 'pty-1')
    r.streams.detach('rt_1:s1')
    expect(await attaching).toBe(false)
    expect(r.rt().subs.every((s) => s.stopped)).toBe(true)
  })

  it('forwards a dropped and a restored connection as the tab’s link state', async () => {
    const r = rig()
    await r.streams.attach('rt_1', 's1', 'pty-1')
    r.rt().subs[0].h.onLinkState?.('down')
    r.rt().subs[0].h.onLinkState?.('up')
    expect(r.sent).toEqual([
      ['session:remote-link', { sessionId: 'rt_1:s1', state: 'down' }],
      ['session:remote-link', { sessionId: 'rt_1:s1', state: 'up' }]
    ])
  })

  // Phase 9b review I2: a reload drops every remote tab from the new renderer, so their streams are closed with the
  // old document, as the conversation sessions are.
  it('ipc closes the remote streams when the window starts a new document', () => {
    const ipc = readFileSync(path.join(__dirname, '../ipc.ts'), 'utf8')
    const nav = ipc.slice(ipc.indexOf("win.webContents.on('did-start-navigation'"))
    expect(nav.slice(0, nav.indexOf('\n  })'))).toContain('remoteStreams?.close()')
  })

  // Performance audit M10: a stream the Runtime gave up, or one whose Runtime could not be found, stayed in the map until
  // its tab detached, and a rebind subscribed it again for nothing. It is forgotten once it is reported gone.
  it('forgets a stream once it is reported gone: a rebind does not subscribe it again', async () => {
    const r = rig()
    await r.streams.attach('rt_1', 's1', 'pty-1')
    r.rt().subs[0].h.onGone!('PTY_NOT_FOUND', 'gone')
    expect(r.rt().subs[0].stopped).toBe(true)
    await r.streams.attach('rt_x', 's2', 'pty-2')
    r.clients.set('rt_x', fakeClient())
    await r.streams.rebind('rt_1')
    await r.streams.rebind('rt_x')
    expect(r.rt().subs).toHaveLength(1)
    expect(r.clients.get('rt_x')!.subs).toHaveLength(0)
  })

})
