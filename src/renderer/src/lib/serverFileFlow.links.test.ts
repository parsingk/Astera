// Final review I1, I2: the server file flow wired as App wires it, with the real link store (subscribeServerLinks ->
// flow.onLinks) and the real server source over a fake call, so a link's change reaches the flow in the order it
// really does: before the read that found it has been taken.
import { describe, expect, it, vi } from 'vitest'
import { createServerFileFlow, type FlowDeps } from './serverFileFlow'
import { isServerDirty } from './serverFile'
import { serverSource } from './serverSource'
import { noteServerAnswer, serverLinkOf, subscribeServerLinks } from './serverLinks'
import type { RemoteRoot } from './workspaceRoot'

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
type Answer = { status: number; body: unknown }
const ok = (content: string, more: Record<string, unknown> = {}): Answer => ({
  status: 200,
  body: { content, revision: 'r1', size: content.length, mtime: 'm', binary: false, utf8: true, truncated: false, ...more }
})
const offline: Answer = { status: 503, body: { code: 'RUNTIME_OFFLINE', error: 'Runtime offline' } }

let n = 0
function wire(answer: (cmd: string) => Answer | Promise<Answer>, o: { permission?: () => 'full-control' | 'read-only' } = {}) {
  const runtimeId = `rt_links_${++n}`
  const root: RemoteRoot = { kind: 'remote', runtimeId, runtimeName: 'box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' }
  const calls: string[] = []
  const deps: FlowDeps = {
    source: (r) =>
      serverSource(r, async (_id, cmd) => {
        calls.push(cmd)
        return answer(cmd)
      }),
    permissionOf: () => (o.permission ? o.permission() : 'full-control'),
    platformOf: () => 'linux',
    linkOf: serverLinkOf,
    askConflict: async () => 'cancel',
    confirmClose: vi.fn(async () => false),
    toastError: () => {},
    toastLost: () => () => {},
    flush: () => {},
    describe: (f) => f.message || f.code,
    t: (k) => k,
    onSaved: () => {},
    onReloaded: () => {}
  }
  const flow = createServerFileFlow(deps)
  const stop = subscribeServerLinks(() => flow.onLinks())
  return { root, runtimeId, flow, stop, calls, deps }
}

describe('server file flow with the real link store (final review)', () => {
  it('a tab whose first read finds the link down waits, and opens once the link is back (T9)', async () => {
    let up = false
    const w = wire(() => (up ? ok('back') : offline))
    const { tab } = w.flow.open(w.root, 'a.ts')
    await settle()
    expect(w.flow.getState().buffers[tab.id]).toMatchObject({ lock: 'waiting', error: null, loading: true })
    up = true
    noteServerAnswer(w.runtimeId, false)
    await settle()
    expect(w.flow.getState().buffers[tab.id]).toMatchObject({ lock: null, error: null, content: 'back', loading: false })
    w.stop()
  })

  it('a paired list read during a first read leaves it alone: the answer sets the lock', async () => {
    let land: (a: Answer) => void = () => {}
    let permission: 'full-control' | 'read-only' = 'full-control'
    const w = wire(() => new Promise<Answer>((r) => (land = r)), { permission: () => permission })
    const { tab } = w.flow.open(w.root, 'a.ts')
    permission = 'read-only'
    w.flow.takePaired([{ runtimeId: w.runtimeId, permission: 'read-only' }])
    expect(w.flow.getState().buffers[tab.id]).toMatchObject({ lock: null, loading: true })
    land(ok('text'))
    await settle()
    expect(w.flow.getState().buffers[tab.id]).toMatchObject({ lock: 'pairing', error: null, content: 'text' })
    w.stop()
  })

  it('a clean tab paired again waits for its read: nothing can be typed or saved meanwhile, and a large file stays locked', async () => {
    let land: (a: Answer) => void = () => {}
    let first = true
    const w = wire((cmd) => {
      if (cmd !== 'files-read') return { status: 200, body: { revision: 'r2' } }
      if (first) {
        first = false
        return ok('head', { truncated: true, size: 2_000_000 })
      }
      return new Promise<Answer>((r) => (land = r))
    })
    const { tab } = w.flow.open(w.root, 'big.txt')
    await settle()
    expect(w.flow.getState().buffers[tab.id].lock).toBe('large')
    w.flow.takePaired([])
    expect(w.flow.getState().buffers[tab.id].lock).toBe('gone')
    w.flow.takePaired([{ runtimeId: w.runtimeId, permission: 'full-control' }])
    expect(w.flow.getState().buffers[tab.id]).toMatchObject({ lock: 'waiting', loading: true, content: 'head' })
    await w.flow.save(tab.id)
    expect(w.calls).not.toContain('files-write')
    land(ok('head', { truncated: true, size: 2_000_000 }))
    await settle()
    expect(w.flow.getState().buffers[tab.id]).toMatchObject({ lock: 'large', loading: false, error: null })
    w.stop()
  })

  it('a clean tab paired again whose read answers offline waits, then opens when the link is back', async () => {
    let mode: 'ok' | 'off' = 'ok'
    const w = wire(() => (mode === 'ok' ? ok('one') : offline))
    const { tab } = w.flow.open(w.root, 'a.ts')
    await settle()
    w.flow.takePaired([])
    mode = 'off'
    w.flow.takePaired([{ runtimeId: w.runtimeId, permission: 'full-control' }])
    await settle()
    expect(w.flow.getState().buffers[tab.id]).toMatchObject({ lock: 'waiting', error: null, content: 'one' })
    mode = 'ok'
    noteServerAnswer(w.runtimeId, false)
    await settle()
    expect(w.flow.getState().buffers[tab.id]).toMatchObject({ lock: null, error: null, loading: false, content: 'one' })
    w.stop()
  })

  it('unsaved text of a Runtime paired again read-only still counts as unsaved, so closing asks', async () => {
    const w = wire(() => ok('a'))
    const { tab } = w.flow.open(w.root, 'a.ts')
    await settle()
    w.flow.setContent(tab.id, 'typed')
    w.flow.takePaired([])
    w.flow.takePaired([{ runtimeId: w.runtimeId, permission: 'read-only' }])
    const b = w.flow.getState().buffers[tab.id]
    expect(b).toMatchObject({ lock: 'pairing', content: 'typed' })
    expect(isServerDirty(b)).toBe(true)
    expect(await w.flow.close(tab.id)).toBe(false)
    expect(w.deps.confirmClose).toHaveBeenCalledTimes(1)
    w.stop()
  })
})
