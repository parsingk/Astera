// A server run's console (server runs design §5.5): its pty's stream from a checkpoint, the run's kept tail when the
// stream is gone, and keys and sizes as consoles commands.
import { describe, it, expect, vi } from 'vitest'
import { serverRunSource } from './serverRunSource'
import type { Checkpoint } from './sessionBus'

function rig(o: { endedItself?: boolean; ptyId?: string | null; readOnly?: boolean; output?: { status: number; body: unknown } } = {}) {
  const resets = new Map<string, (c: Checkpoint) => void>()
  const outs = new Map<string, (d: string) => void>()
  const events = new Map<string, (e: unknown) => void>()
  const calls: Array<{ cmd: string; args: Record<string, unknown> }> = []
  const attached: string[] = []
  const detached: string[] = []
  const source = serverRunSource({
    runtimeId: 'rt_a',
    runId: 'run-1',
    ptyId: o.ptyId === undefined ? 'pty-9' : o.ptyId,
    readOnly: o.readOnly ?? false,
    endedItself: () => o.endedItself ?? false,
    call: async (_rt, cmd, args) => {
      calls.push({ cmd, args })
      if (cmd === 'consoles-output') return o.output ?? { status: 200, body: { text: 'kept tail', end: 9 } }
      if (cmd === 'consoles-link') return { status: 200, body: { rel: args.target === 'src/a.ts' ? 'src/a.ts' : null } }
      return { status: 200, body: { ok: true } }
    },
    bus: {
      onReset: (key, fn) => (resets.set(key, fn), () => void resets.delete(key)),
      attach: (key, fn) => (outs.set(key, fn), () => void outs.delete(key)),
      discard: vi.fn()
    },
    api: {
      attach: async (runtimeId: string, sessionId: string, ptyId: string) => (attached.push(`${runtimeId}:${sessionId}:${ptyId}`), true),
      detach: async (key: string) => void detached.push(key)
    },
    on: ((channel: string, fn: (e: unknown) => void) => (events.set(channel, fn), () => void events.delete(channel))) as never,
    t: (key) => key
  })
  const seen: string[] = []
  const notes: string[] = []
  const stop = source.connect({ reset: (s) => seen.push(`reset:${s}`), data: (d) => seen.push(`data:${d}`), ended: (n) => notes.push(n) })
  return { source, stop, resets, outs, events, calls, attached, detached, seen, notes }
}

describe('serverRunSource', () => {
  it('draws a checkpoint then the output after it', () => {
    const h = rig()
    expect(h.attached).toEqual(['rt_a:run-1:pty-9'])
    h.resets.get('rt_a:run-1')!({ state: 'compiled\r\n', pending: 'ready', cols: 80, rows: 24 })
    h.outs.get('rt_a:run-1')!(' on :5173')
    expect(h.seen).toEqual(['reset:compiled\r\nready', 'data: on :5173'])
    h.stop()
    expect(h.detached).toEqual(['rt_a:run-1'])
    expect(h.resets.size + h.outs.size + h.events.size).toBe(0)
  })

  it("shows the kept tail when the server no longer keeps the run's stream", async () => {
    const h = rig()
    h.events.get('session:remote-gone')!({ sessionId: 'rt_a:run-1', code: 'RUNTIME_NOT_FOUND', message: 'no pty' })
    await vi.waitFor(() => expect(h.seen).toEqual(['reset:kept tail']))
    expect(h.calls).toContainEqual({ cmd: 'consoles-output', args: { id: 'run-1' } })
    // A run with no pty any more reads its tail at once
    const g = rig({ ptyId: null })
    await vi.waitFor(() => expect(g.seen).toEqual(['reset:kept tail']))
    expect(g.attached).toEqual([])
  })

  it("says the run ended with the server's Host when neither stream nor tail is there", async () => {
    const h = rig({ ptyId: null, output: { status: 404, body: { code: 'RUN_NOT_FOUND' } } })
    await vi.waitFor(() => expect(h.notes).toEqual(['serverRun.endedWithHost']))
    expect(h.seen).toEqual([])
  })

  // Real check (remote update): a run stopped by hand, then a change of version: its tab said that the change ended it
  it('a run that had ended before the Host restarted is not said to have ended with it', async () => {
    const none = { status: 404, body: { code: 'RUN_NOT_FOUND' } }
    const h = rig({ endedItself: true, output: none })
    h.resets.get('rt_a:run-1')!({ state: 'tick 43', pending: '', cols: 80, rows: 24 })
    h.events.get('session:remote-gone')!({ sessionId: 'rt_a:run-1', code: 'RUNTIME_NOT_FOUND', message: 'no pty' })
    await vi.waitFor(() => expect(h.calls.filter((c) => c.cmd === 'consoles-output')).toHaveLength(1))
    await new Promise((res) => setTimeout(res, 20))
    expect(h.notes).toEqual([])
    // What it wrote stays on the screen
    expect(h.seen).toEqual(['reset:tick 43'])
  })

  it('attaches again after a gone it may retry', async () => {
    vi.useFakeTimers()
    try {
      const h = rig()
      h.events.get('session:remote-gone')!({ sessionId: 'rt_a:run-1', code: 'RUNTIME_UNREACHABLE', message: 'down' })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(h.detached).toEqual(['rt_a:run-1'])
      expect(h.attached).toEqual(['rt_a:run-1:pty-9', 'rt_a:run-1:pty-9'])
      // Another tab's event is not this one's
      h.events.get('session:remote-gone')!({ sessionId: 'rt_a:run-2', code: 'RUNTIME_NOT_FOUND', message: 'x' })
      expect(h.calls.filter((c) => c.cmd === 'consoles-output')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('types and sizes through the consoles commands, and not at all when read-only', async () => {
    const h = rig()
    h.source.write('y')
    h.source.write('\r')
    h.source.resize(100, 30)
    await vi.waitFor(() => expect(h.calls.filter((c) => c.cmd === 'consoles-input')).toEqual([{ cmd: 'consoles-input', args: { id: 'run-1', data: 'y\r' } }]))
    expect(h.calls).toContainEqual({ cmd: 'consoles-resize', args: { id: 'run-1', cols: 100, rows: 30 } })
    const r = rig({ readOnly: true })
    r.source.write('y')
    r.source.resize(100, 30)
    await new Promise((res) => setTimeout(res, 40))
    expect(r.calls.filter((c) => c.cmd === 'consoles-input' || c.cmd === 'consoles-resize')).toEqual([])
  })

  it('resolves a link to a path relative to the project, or null', async () => {
    const h = rig()
    await expect(h.source.resolveLink('src/a.ts')).resolves.toBe('src/a.ts')
    await expect(h.source.resolveLink('../x')).resolves.toBeNull()
  })
})
