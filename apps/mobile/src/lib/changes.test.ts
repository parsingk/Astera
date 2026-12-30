import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChangeEnd, OpenChange, Turn } from '../../../../packages/mobile-client/src'
import { CATALOGS, sayIn, type Language } from '../words'
import { createSends, endSaid, TEXT_MAX, type Sent } from './changes'

const LANGUAGES = Object.keys(CATALOGS) as Language[]
const t = sayIn('ko')
const user = (id: string, text: string): Turn => ({ id, role: 'user', parts: [{ kind: 'text', text }] })
const refused = (say: string, over = {}): ChangeEnd => ({ at: 'refused', said: { say, ...over }, body: {} }) as ChangeEnd

/** What was asked of the computer, each with the way to answer it. */
let asked: { computer: string; cmd: string; args: Record<string, unknown>; end(e: ChangeEnd): Promise<void> }[]
let sends: ReturnType<typeof createSends>
const of = (id = 's'): readonly Sent[] => sends.of('pc', id)
const open = (id: string, over: Partial<OpenChange> = {}): OpenChange => ({ id, cmd: 'sessions-send', target: 's', at: 1, boot: 'b', grant: 'g', ...over })

beforeEach(() => {
  vi.useFakeTimers()
  asked = []
  sends = createSends({
    run: (computer, cmd, args) => {
      let give!: (e: ChangeEnd) => void
      const end = new Promise<ChangeEnd>((r) => (give = r))
      const id = `c${asked.length + 1}`
      asked.push({ computer, cmd, args, end: async (e) => { give(e); sends.settled(computer, open(id), e); await vi.advanceTimersByTimeAsync(0) } })
      return { id, end }
    }
  })
})
afterEach(() => vi.useRealTimers())

describe('a message', () => {
  it('is in the conversation from the press on, until the conversation has it', async () => {
    expect(sends.send('pc', 's', 'go on', 'u1')).toBe(true)
    expect(asked.map((a) => [a.computer, a.cmd, a.args])).toEqual([['pc', 'sessions-send', { id: 's', text: 'go on' }]])
    expect(of()).toMatchObject([{ change: 'c1', text: 'go on', end: null }])
    expect(of('other')).toEqual([])
    await asked[0].end({ at: 'done', body: {} })
    expect(of()).toMatchObject([{ end: { at: 'done' } }])
    // The same words of before are not these
    sends.heard('pc', 's', [user('u0', 'go on'), user('u1', 'yes')])
    expect(of()).toHaveLength(1)
    sends.heard('pc', 's', [user('u0', 'go on'), user('u1', 'yes'), user('u2', ' go\non ')])
    expect(of()).toEqual([])
  })
  it('is one of the conversation each, where the same was sent twice', async () => {
    sends.send('pc', 's', 'go on', null)
    await asked[0].end({ at: 'done', body: {} })
    sends.send('pc', 's', 'go on', null)
    sends.heard('pc', 's', [user('u1', 'go on')])
    expect(of()).toMatchObject([{ change: 'c2' }])
    sends.heard('pc', 's', [user('u1', 'go on')])
    expect(of()).toHaveLength(1)
    sends.heard('pc', 's', [user('u1', 'go on'), user('u2', 'go on')])
    expect(of()).toEqual([])
  })
  it('that a conversation never shows, as a command of the terminal, leaves after a while', async () => {
    sends.send('pc', 's', '/clear', null)
    await asked[0].end({ at: 'done', body: {} })
    await vi.advanceTimersByTimeAsync(29_000)
    expect(of()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(of()).toEqual([])
  })
  it('is sent alone: a press while one is on its way does nothing', async () => {
    sends.send('pc', 's', 'one', null)
    expect(sends.send('pc', 's', 'two', null)).toBe(false)
    expect(sends.send('pc', 'other', 'two', null)).toBe(true)
    await asked[0].end({ at: 'done', body: {} })
    expect(sends.send('pc', 's', 'two', null)).toBe(true)
    expect(asked).toHaveLength(3)
  })
  it('is not sent where it says nothing, or more than fits', () => {
    expect(sends.send('pc', 's', ' \n ', null)).toBe(false)
    expect(sends.send('pc', 's', 'x'.repeat(TEXT_MAX + 1), null)).toBe(false)
    expect(sends.send('pc', 's', 'x'.repeat(TEXT_MAX), null)).toBe(true)
  })
  it('is text alone: what a copied piece of a terminal hides in it is left out', () => {
    const esc = String.fromCharCode(27)
    sends.send('pc', 's', `a${esc}[31mb\r\n\tc${String.fromCharCode(0)}`, null)
    expect(asked[0].args.text).toBe('a[31mb\n\tc')
  })
  it('goes again as a new change, and only where the first did nothing', async () => {
    for (const e of [{ at: 'not-sent' }, { at: 'not-landed' }, refused('busy')] as ChangeEnd[]) {
      sends.send('pc', 's', 'go on', null)
      await asked.at(-1)!.end(e)
      const before = asked.length
      sends.again(of()[0].key)
      expect(asked).toHaveLength(before + 1)
      expect(of()).toMatchObject([{ change: `c${before + 1}`, end: null }])
      await asked.at(-1)!.end({ at: 'done', body: {} })
      sends.drop(of()[0].key)
    }
    for (const e of [{ at: 'lost' }, refused('left-in-input'), refused('unknown')] as ChangeEnd[]) {
      sends.send('pc', 's', 'go on', null)
      await asked.at(-1)!.end(e)
      const before = asked.length
      sends.again(of()[0].key)
      expect(asked).toHaveLength(before)
      sends.drop(of()[0].key)
    }
  })
  it('stays where it did not land, whatever the conversation has, and leaves where that has one nobody could tell of', async () => {
    sends.send('pc', 's', 'go on', null)
    await asked[0].end({ at: 'not-landed' })
    sends.heard('pc', 's', [user('u1', 'go on')])
    expect(of()).toHaveLength(1)
    sends.drop(of()[0].key)
    sends.send('pc', 's', 'go on', null)
    await asked[1].end({ at: 'lost' })
    sends.heard('pc', 's', [user('u1', 'go on')])
    expect(of()).toEqual([])
  })
  it('of an earlier run is told of without its words, once and not where it arrived', () => {
    sends.settled('pc', open('old'), { at: 'lost' })
    sends.settled('pc', open('old2'), { at: 'done', body: {} })
    sends.settled('pc', open('old3', { cmd: 'runs-stop' }), { at: 'lost' })
    expect(of()).toMatchObject([{ change: 'old', text: null, end: { at: 'lost' } }])
    sends.again(of()[0].key)
    expect(asked).toEqual([])
    sends.drop(of()[0].key)
    expect(of()).toEqual([])
  })
  it('goes with its computer', () => {
    sends.send('pc', 's', 'one', null)
    sends.send('mac', 's', 'two', null)
    sends.forget('pc')
    expect([of().length, sends.of('mac', 's').length]).toEqual([0, 1])
  })
  it('gives the same list while nothing changed, and tells of what did', async () => {
    let n = 0
    const stop = sends.on(() => n++)
    expect(of()).toBe(of())
    sends.send('pc', 's', 'one', null)
    expect(of()).toBe(of())
    expect(n).toBe(1)
    sends.heard('pc', 's', [user('u1', 'another')])
    expect(n).toBe(1)
    await asked[0].end({ at: 'not-sent' })
    expect(n).toBe(2)
    stop()
    sends.drop(of()[0].key)
    expect(n).toBe(2)
  })
})

describe('what became of a message', () => {
  const ENDS: [string, ChangeEnd, 'again' | 'copy' | undefined][] = [
    ['not sent', { at: 'not-sent' }, 'again'],
    ['not landed', { at: 'not-landed' }, 'again'],
    ['lost', { at: 'lost' }, 'copy'],
    ['lost to a restart', { at: 'lost', restarted: true }, 'copy'],
    ['working', refused('not-waiting', { reason: 'working' }), 'again'],
    ['a prompt', refused('not-waiting', { reason: 'prompt' }), 'again'],
    ['nobody knows', refused('not-waiting', { reason: 'unknown' }), 'again'],
    ['busy', refused('busy'), 'again'],
    ['left', refused('left-in-input', { reason: 'prompt' }), undefined],
    ['left by something else', refused('left-in-input', { reason: 'working' }), undefined],
    ['not allowed', refused('not-allowed'), 'copy'],
    ['names only', refused('names-only'), 'copy'],
    ['gone', refused('gone'), 'copy'],
    ['older', refused('older-astera'), 'copy'],
    ['unknown', refused('unknown', { code: 'NEW' }), 'copy'],
    ['answered before', { at: 'answered-before' }, 'copy']
  ]
  it.each(ENDS)('is said in every language: %s', (_, end, act) => {
    for (const l of LANGUAGES) {
      const said = endSaid(end, sayIn(l), 'go on')!
      expect([l, said.title.length > 0, said.act]).toEqual([l, true, act])
    }
  })
  it('is nothing where it arrived', () => expect(endSaid({ at: 'done', body: {} }, t, 'go on')).toBeNull())
  it('says that it did not arrive only where that is known', () => {
    const sure = ENDS.filter(([, e]) => endSaid(e, t, 'x')!.title === t('sent.no')).map(([name]) => name)
    expect(sure).toEqual(['not sent', 'not landed', 'working', 'a prompt', 'nobody knows', 'busy', 'not allowed', 'names only', 'gone', 'older'])
    for (const e of [{ at: 'lost' }, refused('unknown'), { at: 'answered-before' }] as ChangeEnd[]) expect(endSaid(e, t, 'x')!.title).toBe(t('sent.lost'))
  })
  it('tells of a restart of the computer only where there was one', () => {
    expect(endSaid({ at: 'lost', restarted: true }, t, 'x')!.sub).toContain('다시 시작')
    expect(endSaid({ at: 'lost' }, t, 'x')!.sub).not.toContain('다시 시작')
  })
  it('says why a command was not let through, which is no matter of replies', () => {
    expect(endSaid(refused('not-allowed'), t, ' !rm')!.sub).toBe(t('sent.why.command'))
    expect(endSaid(refused('not-allowed'), t, 'go on')!.sub).toBe(t('sent.why.not-allowed'))
  })
})
