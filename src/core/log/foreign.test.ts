import { describe, expect, it } from 'vitest'
import { foreignLine, withoutForeign } from './foreign'

const AT = '2026-12-26T05:03:21.000Z '
const left = (n: number): string => `[left out: ${n} characters another program wrote]`

describe('foreignLine (remote logs and diagnosis design §5.1)', () => {
  it('names who said it and keeps an entry on one line', () => {
    expect(foreignLine('proc pid 12', 'const a = 1\r\n  const b = 2\n')).toBe('proc pid 12 wrote: const a = 1 ⏎   const b = 2')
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
  it("leaves Astera's own lines, and what goes on after one", () => {
    const own = [
      `${AT}gateway: listening on 127.0.0.1:47831`,
      `${AT}gateway: github stopped; it starts again on the next request`,
      `${AT}gateway: github could not start (spawn ENOENT: no file)`,
      `${AT}gateway: the registry could not be read (SyntaxError: x)`,
      `${AT}acp session s-1: the agent exited while its turn ran`,
      `${AT}fatal: uncaught exception (TypeError)`,
      '    at leave (host.js:1:2)'
    ]
    expect(withoutForeign(own)).toEqual(own)
  })
})
