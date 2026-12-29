import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OWNER_ANSWER_MS, OwnerAnswer } from './ownerAnswer'

// What Claude Code 2.1.358 wrote to an 82x26 terminal (recorded 2026-12-29, the addresses and the organization replaced):
// the first question, after one Down, after the second, after Enter on the copy, and after one Up in the second question.
// It writes only the cells that changed, so "Copy this session" comes as "Copy", "thi" and " session", its "s" already
// on the screen: only the screen itself holds the words.
const recorded = JSON.parse(readFileSync(path.join(__dirname, 'ownerQuestions.recorded.json'), 'utf8')) as Record<'organization' | 'personal', string[]>

const DOWN = '\x1b[B'
const UP = '\x1b[A'

describe('OwnerAnswer', () => {
  // setImmediate stays real: the terminal is loaded on demand, and only real time brings it
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }))
  afterEach(() => vi.useRealTimers())

  const start = (size = { cols: 82, rows: 26 }) => {
    const keys: string[] = []
    const asked: boolean[] = []
    const log: string[] = []
    const answer = new OwnerAnswer({ ...size, write: (k) => keys.push(k), asked: (on) => asked.push(on), log: (l) => log.push(l) })
    /** Until what was pushed is on the terminal's screen. */
    const drawn = async (): Promise<void> => {
      await answer.ready
      await vi.advanceTimersByTimeAsync(50)
    }
    return {
      keys, asked, log, answer, drawn,
      says: async (data: string): Promise<void> => {
        answer.push(data)
        await drawn()
        await vi.advanceTimersByTimeAsync(400)
      }
    }
  }

  for (const kind of ['organization', 'personal'] as const)
    it(`goes from Exit to the copy and through its confirmation, one key per screen (${kind} account)`, async () => {
      const { keys, says } = start()
      const seen: string[][] = []
      for (const step of recorded[kind]) {
        await says(step)
        seen.push([...keys])
      }
      expect(seen).toEqual([[DOWN], [DOWN, DOWN], [DOWN, DOWN, '\r'], [DOWN, DOWN, '\r', UP], [DOWN, DOWN, '\r', UP, '\r']])
    })

  it('types nothing more until the screen shows where the cursor went', async () => {
    const { keys, says } = start()
    await says(recorded.organization[0])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(keys).toEqual([DOWN])
  })

  it('reads a screen that comes in pieces, before the terminal is loaded and an escape cut in two included', async () => {
    const { keys, answer, drawn } = start()
    for (const c of recorded.organization[0]) answer.push(c)
    await drawn()
    await vi.advanceTimersByTimeAsync(400)
    expect(keys).toEqual([DOWN])
  })

  it('types nothing when the screen changed while it waited', async () => {
    const { keys, answer, drawn } = start()
    answer.push(recorded.organization[0])
    await drawn()
    answer.push('\x1b[2J\x1b[H❯ ')
    await drawn()
    await vi.advanceTimersByTimeAsync(400)
    expect(keys).toEqual([])
  })

  it('confirms no copy it did not choose itself', async () => {
    const { keys, says } = start()
    await says(recorded.organization.slice(0, 4).join(''))
    await says(recorded.organization[4])
    expect(keys).toEqual([])
  })

  it('takes no conversation that shows the question for the question', async () => {
    const { keys, says } = start()
    await says(recorded.organization[0] + '\x1b[26;1H\r\n\r\n❯ \r\n  [Opus 5.6] | chat2')
    expect(keys).toEqual([])
  })

  it('leaves the trust question to whoever answers it, and answers its own after it', async () => {
    const { keys, asked, says } = start()
    await says(' Trust this repository?\r\n\r\n ❯ No, exit\r\n   Yes, I trust this repository\r\n\r\n enter to confirm · esc to exit')
    expect([keys, asked]).toEqual([[], []])
    await says('\x1b[2J\x1b[H' + recorded.organization[0])
    expect(keys).toEqual([DOWN])
  })

  it('reads the screen at the size the terminal was given since', async () => {
    const { keys, answer, says } = start({ cols: 120, rows: 30 })
    answer.resize(82, 26)
    await says(recorded.organization[0])
    await says(recorded.organization[1])
    expect(keys).toEqual([DOWN, DOWN])
  })

  it('tells when the question comes up, once, and when it is gone', async () => {
    const { asked, says } = start()
    for (const step of recorded.organization) await says(step)
    expect(asked).toEqual([true])
    await says('\x1b[2J\x1b[HCopied to person@example.com. The original stays with the account that started it.\r\n❯ ')
    expect(asked).toEqual([true, false])
  })

  it('tells the end while Claude keeps writing', async () => {
    const { asked, answer, says } = start()
    for (const step of recorded.organization) await says(step)
    for (let i = 0; i < 10; i++) {
      answer.push(`\x1b[2J\x1b[H${i}`)
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(asked).toEqual([true, false])
  })

  it('is over once the copy is made, once stopped, and after its time', async () => {
    const done = start()
    for (const step of recorded.organization) await done.says(step)
    await done.says('\x1b[2J\x1b[H❯ ')
    await done.says('\x1b[2J\x1b[H' + recorded.organization[0])
    expect(done.keys).toHaveLength(5)

    const stopped = start()
    stopped.answer.push(recorded.organization[0])
    await stopped.drawn()
    stopped.answer.stop()
    await vi.advanceTimersByTimeAsync(400)
    expect(stopped.keys).toEqual([])

    const late = start()
    await vi.advanceTimersByTimeAsync(OWNER_ANSWER_MS)
    await late.says(recorded.organization[0])
    expect(late.keys).toEqual([])
  })
})
