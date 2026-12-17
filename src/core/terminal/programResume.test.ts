import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createProgramResumeScanner, resumedConversation } from './programResume'

const TOKEN = 'a-token'
const ID = 'session_381be8c9-33f9-4389-bc04-d7fffdb777b3'
const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')
/** A report as Kimi Code 2.10.1 and Pi 1.10.0 write it. */
function report(argv: string[], token = TOKEN, end = '\x1b\\'): string {
  const body = `pid=42312:time=1797475339:argv=${argv.map(b64).join(',')}`
  return `\x1b]7577;${body}:mac=${createHash('sha256').update(`${body}:${token}`, 'utf8').digest('hex')}${end}`
}

describe('what a program says brings it back (OSC 7577)', () => {
  it('is read whole, in pieces, and among other output', () => {
    const one = report(['kimi', '-r', ID])
    expect(createProgramResumeScanner(TOKEN).push(`a${one}b`)).toEqual([['kimi', '-r', ID]])
    const s = createProgramResumeScanner(TOKEN)
    const got = [...`x${one}y`].flatMap((c) => s.push(c))
    expect(got).toEqual([['kimi', '-r', ID]])
    expect(createProgramResumeScanner(TOKEN).push(report(['kimi', '-r', ID], TOKEN, '\x07') + report(['한글 폴더', 'x']))).toEqual([['kimi', '-r', ID], ['한글 폴더', 'x']])
  })
  // A file printed in the terminal can hold anything
  it('is not taken from anything that does not know the token', () => {
    const s = createProgramResumeScanner(TOKEN)
    const good = report(['kimi', '-r', ID])
    for (const bad of [
      report(['kimi', '-r', ID], 'another-token'),
      good.replace(/mac=[0-9a-f]+/, 'mac=00'),
      good.replace(/:mac=[0-9a-f]+/, ''),
      good.replace('time=1797475339', 'time=1'),
      good.replace('argv=', 'argv=!!!,'),
      '\x1b]7577;clear=1\x1b\\'
    ])
      expect(s.push(bad), JSON.stringify(bad)).toEqual([])
    expect(s.push(good)).toHaveLength(1)
  })
  it('gives up a report that never ends', () => {
    const s = createProgramResumeScanner(TOKEN)
    s.push('\x1b]7577;' + 'a'.repeat(10_000))
    expect(s.push('\x07' + report(['kimi', '-r', ID]))).toHaveLength(1)
  })
})

describe('the conversation in it', () => {
  it('is what follows the argument that reopens one', () => {
    expect(resumedConversation(['C:\\npm\\kimi.CMD', '-r', ID])).toBe(ID)
    expect(resumedConversation(['pi', '--session', '01a2825a-8af5-74eb-bae6-7e7088070bd7', '-e', 'ask.js'])).toBe('01a2825a-8af5-74eb-bae6-7e7088070bd7')
  })
  it('is none for a file, a flag or no such argument', () => {
    for (const argv of [['pi', '--session', '/tmp/a.jsonl'], ['kimi', '-r'], ['kimi', '-r', '--auto'], ['kimi'], []]) expect(resumedConversation(argv), argv.join(' ')).toBeNull()
  })
})
