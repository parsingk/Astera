// A message against a real Host, with the connection cut at every step of it (Mobile M2 design §7, §11): it is typed once or
// not at all, and the phone never says otherwise.
import { describe, expect, it } from 'vitest'
import { until } from '../../../src/host/placements/testHost'
import type { NodePlatform } from '../test/nodePlatform'
import { computer, furnished, pair, phone, type Furnished, type Phone } from '../test/realHost'

describe('a message whose connection is cut', () => {
  const ready = async (): Promise<{ c: Furnished; p: Phone }> => {
    const c = await furnished('studio')
    const p = phone()
    await pair(p, c)
    return { c, p }
  }
  /** Cuts where `when` says, as often as `times`. */
  const cutAt = (node: NodePlatform, when: (way: 'out' | 'in', f: Record<string, unknown>) => boolean, times = 1): { done(): number } => {
    let done = 0
    node.at.cut = (way, f) => done < times && when(way, f) && ++done > 0
    return { done: () => done }
  }
  /** The answer to the last call of this command. */
  const answerTo = (cmd: string): ((way: 'out' | 'in', f: Record<string, unknown>) => boolean) => {
    const ids = new Set<unknown>()
    return (way, f) => {
      if (way === 'out' && f.cmd === cmd) ids.add(f.id)
      return way === 'in' && f.t === 'result' && ids.has(f.id)
    }
  }
  const send = (p: Phone, c: Furnished) => p.of(c.h).run('sessions-send', { id: 'ses_studio', text: 'once' }).end

  it('before it is sent was not sent, and is not typed', async () => {
    const { c, p } = await ready()
    await c.h.unplug()
    await until(() => expect(p.of(c.h).state.at).not.toBe('live'))
    expect(await send(p, c)).toEqual({ at: 'not-sent' })
    await c.h.plug()
    await until(() => expect(p.of(c.h).state.at).toBe('live'))
    expect(c.sessions.typed).toEqual([])
  })

  it('on its way there did not land, and is not typed', async () => {
    const { c, p } = await ready()
    const cut = cutAt(p.node, (way, f) => way === 'out' && f.cmd === 'sessions-send')
    expect(await send(p, c)).toEqual({ at: 'not-landed' })
    expect([cut.done(), c.sessions.typed]).toEqual([1, []])
  })

  it('and reaches the computer after the phone was told that it did not is not typed', async () => {
    const { c, p } = await ready()
    let held = 0
    p.node.at.cut = (way, f) => (held === 0 && way === 'out' && f.cmd === 'sessions-send' && ++held > 0 ? 'late' : false)
    expect(await send(p, c)).toEqual({ at: 'not-landed' })
    p.node.at.late()
    expect(await p.of(c.h).run('sessions-send', { id: 'ses_studio', text: 'pressed again' }).end).toMatchObject({ at: 'done' })
    // What was on its way has long arrived by then
    await new Promise((r) => setTimeout(r, 300))
    expect([held, c.sessions.typed]).toEqual([1, ['pressed again']])
  })

  it('after it was left in the input is told so', async () => {
    const { c, p } = await ready()
    c.sessions.typing = () => void (c.sessions.prompt = 'permission')
    const cut = cutAt(p.node, answerTo('sessions-send'))
    expect(await send(p, c)).toMatchObject({ at: 'refused', said: { say: 'left-in-input' } })
    expect([cut.done(), c.sessions.typed]).toEqual([1, []])
  })

  it('after it ran is done, and typed once', async () => {
    const { c, p } = await ready()
    const cut = cutAt(p.node, answerTo('sessions-send'))
    expect(await send(p, c)).toMatchObject({ at: 'done' })
    expect([cut.done(), c.sessions.typed]).toEqual([1, ['once']])
    expect(p.of(c.h).unknown).toEqual([])
  })

  it('and again while it is asked about is done, and typed once', async () => {
    const { c, p } = await ready()
    const [sent, asked] = [answerTo('sessions-send'), answerTo('requests-show')]
    const cut = cutAt(p.node, (way, f) => [sent(way, f), asked(way, f)].some(Boolean), 3)
    expect(await send(p, c)).toMatchObject({ at: 'done' })
    expect([cut.done(), c.sessions.typed]).toEqual([3, ['once']])
  })

  it('by a Host that started again meanwhile is one nobody can tell of, and typed once', async () => {
    const { c, p } = await ready()
    const answer = answerTo('sessions-send')
    let cut = false
    // The new one must be the one that is asked: from the cut on, none gets through to the old one
    p.node.at.cut = (way, f) => (cut ? way === 'in' && f.t === 'phone-ready' && f.bootId === 'b1b1b1b1b1b1' : answer(way, f) && (cut = true))
    const end = send(p, c)
    await until(() => expect(cut).toBe(true))
    await c.h.stop()
    const again = await computer('studio', { at: c.h.folders, port: c.h.port, bootId: 'b2b2b2b2b2b2', sessions: c.sessions })
    expect(await end).toEqual({ at: 'lost', restarted: true })
    expect(c.sessions.typed).toEqual(['once'])
    expect(p.of(again.h).state).toMatchObject({ at: 'live', ready: { bootId: 'b2b2b2b2b2b2' } })
  })
})
