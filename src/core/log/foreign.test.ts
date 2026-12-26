import { describe, expect, it } from 'vitest'
import { firstWords, foreignLine, lastWords, withoutForeign } from './foreign'

const AT = '2026-12-26T05:03:21.000Z '
const left = (n: number): string => `[left out: ${n} characters another program wrote]`

describe('foreignLine (remote logs and diagnosis design §5.1)', () => {
  it('names who said it and keeps an entry on one line', () => {
    expect(foreignLine('proc pid 12', 'const a = 1\r\n  const b = 2\n')).toBe('proc pid 12 wrote: const a = 1 ⏎   const b = 2')
  })
})

describe('firstWords and lastWords', () => {
  // Final review, minor 2: cut first, a secret across the cut left its beginning, which no rule knows
  it('take the secrets out before they cut', () => {
    const key = `sk-ant-api03-${'Ab3dEf6h'.repeat(4)}`
    expect(firstWords(`${'x'.repeat(390)} ${key} tail`, 400)).toBe(`${'x'.repeat(390)} [redacted`)
    expect(lastWords(`${key}${' y'.repeat(195)}`, 400)).toBe(`[redacted]${' y'.repeat(195)}`)
    expect(firstWords('short', 400)).toBe('short')
  })
  it('are quick with megabytes', () => {
    const started = Date.now()
    firstWords('sk-'.repeat(5_000_000), 200)
    lastWords('sk-'.repeat(5_000_000), 200)
    expect(Date.now() - started).toBeLessThan(500)
  })
})

describe('withoutForeign', () => {
  it('takes the words out of a marked line, says how many, and keeps who and when', () => {
    for (const who of ['proc pid 12', 'acp session s-1', 'gateway: github', 'gateway: my server (beta)', 'desktop helper clicks'])
      expect(withoutForeign([`${AT}${foreignLine(who, 'const a = 1')}`])).toEqual([`${AT}${who} wrote: ${left(11)}`])
  })
  it('knows the forms a log from before the mark has, over the lines that went on', () => {
    expect(
      withoutForeign([
        `${AT}proc pid 77 stderr: Error: bad token in`,
        '    const secretPlan = 1',
        '',
        `${AT}acp session s-9: the agent's last words: import x`,
        `${AT}gateway: echo: abcdef`,
        `${AT}desktop helper clicks wrote a line that is not a message: title`,
        `${AT}leaving`
      ])
    ).toEqual([
      `${AT}proc pid 77 stderr: ${left(44)}`,
      `${AT}acp session s-9: the agent's last words: ${left(8)}`,
      `${AT}gateway: echo: ${left(6)}`,
      `${AT}desktop helper clicks wrote a line that is not a message: ${left(5)}`,
      `${AT}leaving`
    ])
  })
  // Final review C1: a terminal's last screen, a dialog a roll could not read, a frame nobody knows, a report nobody took
  it('knows every other line somebody else\'s words were written into before the mark', () => {
    const heads = [
      'pty p1 last screen: ',
      '[host] limit choice not found session=s-1 waitPhrase=true textLen=40 tail=',
      '[host] auto-prompt held — unrecognised dialog on screen session=s-1 tail=',
      'auto-prompt fallback — no statusline session=s-1 tail=',
      'acp session s-1: permission execute ',
      '[host] hook event parse skipped: ',
      'unknown message: ',
      'line that is not JSON, ignored: ',
      'message failed: ',
      'a malformed session signal was dropped: ',
      'understanding agent output not json: ',
      'pending reports: the app refused worker_done t1 — not known. The report said: ',
      'agent profiles: the Windows sandbox setup of a1 failed: '
    ]
    for (const head of heads) expect(withoutForeign([`${AT}${head}const plan = 1`]), head).toEqual([`${AT}${head}${left(14)}`])
  })
  it('knows the mark whoever is named in front of it', () => {
    expect(withoutForeign([`${AT}[host] ${foreignLine('limit choice not found session=s-1; the screen', 'a > b')}`])).toEqual([`${AT}[host] limit choice not found session=s-1; the screen wrote: ${left(5)}`])
  })
  // Final review I9: an agent's own log line, to the microsecond, is not the start of an entry of Astera's
  it('goes on over a line that begins with a time that is not written as Astera writes it', () => {
    expect(withoutForeign([`${AT}proc pid 7 stderr: one`, '2026-12-26T05:03:20.223456Z  INFO secretPlan', '2026-12-26T05:03:20Z two', `${AT}leaving`])).toEqual([
      `${AT}proc pid 7 stderr: ${left(3 + 1 + 44 + 1 + 24)}`,
      `${AT}leaving`
    ])
  })
  it("leaves Astera's own lines, and what goes on after one", () => {
    const own = [
      `${AT}gateway: listening on 127.0.0.1:47831`,
      `${AT}gateway: github stopped; it starts again on the next request`,
      `${AT}gateway: github could not start (spawn ENOENT: no file)`,
      `${AT}gateway: the registry could not be read (SyntaxError: x)`,
      `${AT}acp session s-1: the agent exited while its turn ran`,
      `${AT}acp session s-1: a permission for execute: allow_once (selected)`,
      `${AT}pty p1 exited 1`,
      `${AT}[host] choice injected claudeSession=c tail=ok`,
      `${AT}fatal: uncaught exception (TypeError)`,
      '    at leave (host.js:1:2)'
    ]
    expect(withoutForeign(own)).toEqual(own)
  })
})
