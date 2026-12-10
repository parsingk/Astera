import { describe, it, expect } from 'vitest'
import type { ProcLike } from '../sessions/proc'
import { killOnce, redactAgentText, watchExit } from './shared'

describe('redactAgentText', () => {
  it('redactAgentText hides bearer headers and secret keys, keeps ordinary text, and cuts', () => {
    expect(redactAgentText('Authorization: Bearer abc.def', 500)).toBe('Authorization: Bearer [redacted]')
    expect(redactAgentText('{"apiKey":"x"}', 500)).toBe('{"apiKey":"[redacted]"}')
    expect(redactAgentText('Gemini API key is missing', 500)).toBe('Gemini API key is missing')
    // What redactSecrets already hides stays hidden
    expect(redactAgentText('{"token":"abc"}', 500)).toBe('{"token":"[redacted]"}')
    for (const key of ['api_key', 'password', 'secret', 'access_token', 'refresh_token', 'authorization', 'Authorization'])
      expect(redactAgentText(`{"${key}": "v\\"w"}`, 500)).toBe(`{"${key}": "[redacted]"}`)
    expect(redactAgentText('password=hunter2 and api_key: abc123', 500)).toBe('password=[redacted] and api_key: [redacted]')
    expect(redactAgentText('The secret is out; your password is wrong.', 500)).toBe('The secret is out; your password is wrong.')
    // Cut to max after the redaction, so a secret is never left half shown
    expect(redactAgentText('x'.repeat(50), 10)).toBe('x'.repeat(10))
    expect(redactAgentText(`Bearer ${'a'.repeat(100)}`, 20)).toBe('Bearer [redacted]')
    // A cut never leaves half of a character outside the Basic Multilingual Plane
    expect(redactAgentText('ab😀', 3)).toBe('ab')
  })
})

describe('the process wrappers', () => {
  it('killOnce and watchExit pass an oversize report through', () => {
    let report: (chars: number) => void = () => {}
    const p: ProcLike = { pid: 1, onLine: () => {}, onExit: () => {}, write: () => {}, kill: () => {}, onOversize: (cb) => (report = cb) }
    const seen: number[] = []
    watchExit(killOnce(p)).proc.onOversize?.((n) => seen.push(n))
    report(9)
    expect(seen).toEqual([9])
    // A handle without the report has none after wrapping either
    const bare: ProcLike = { pid: 1, onLine: () => {}, onExit: () => {}, write: () => {}, kill: () => {} }
    expect(watchExit(killOnce(bare)).proc.onOversize).toBeUndefined()
  })
})
