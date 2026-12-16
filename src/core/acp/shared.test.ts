import { describe, it, expect, vi } from 'vitest'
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

describe('redactAgentText keys', () => {
  it('hides prefixed and hyphenated keys, bare and in JSON', () => {
    expect(redactAgentText('GEMINI_API_KEY=AIzaSyABC123', 500)).toBe('GEMINI_API_KEY=[redacted]')
    expect(redactAgentText('OPENAI_API_KEY: sk-abc', 500)).toBe('OPENAI_API_KEY: [redacted]')
    expect(redactAgentText('x-api-key: sk-ant-xyz', 500)).toBe('x-api-key: [redacted]')
    expect(redactAgentText('{"GEMINI_API_KEY":"AIza"}', 500)).toBe('{"GEMINI_API_KEY":"[redacted]"}')
    expect(redactAgentText('{"x-api-key": "sk-ant-xyz", "client_secret": "s3"}', 500)).toBe('{"x-api-key": "[redacted]", "client_secret": "[redacted]"}')
    expect(redactAgentText('MY_APP_CLIENT_SECRET=abc and api-key=def', 500)).toBe('MY_APP_CLIENT_SECRET=[redacted] and api-key=[redacted]')
    // Ordinary words around the keys stay
    expect(redactAgentText('Gemini API key is missing; set GEMINI_API_KEY first', 500)).toBe('Gemini API key is missing; set GEMINI_API_KEY first')
    expect(redactAgentText('secretary: Bob, password_hint: blue', 500)).toBe('secretary: Bob, password_hint: blue')
  })

  it('hides camel-case secret names, bare and in JSON, and keeps look-alike words', () => {
    expect(redactAgentText('{"accessToken":"a","refreshToken":"b","clientSecret":"c"}', 500)).toBe(
      '{"accessToken":"[redacted]","refreshToken":"[redacted]","clientSecret":"[redacted]"}'
    )
    expect(redactAgentText('clientSecret=abc accessToken: def', 500)).toBe('clientSecret=[redacted] accessToken: [redacted]')
    expect(redactAgentText('{"dbPassword":"p","myApiKey":"k"}', 500)).toBe('{"dbPassword":"[redacted]","myApiKey":"[redacted]"}')
    expect(redactAgentText('secretary=x', 500)).toBe('secretary=x')
    expect(redactAgentText('passwordHint=y', 500)).toBe('passwordHint=y')
    expect(redactAgentText('mySecretary=z', 500)).toBe('mySecretary=z')
  })

  it('a short unclosed JSON value is hidden to the end of the text', () => {
    const out = redactAgentText('{"apiKey":"ab} more text', 500)
    expect(out).toContain('{"apiKey":"[redacted]')
    expect(out).not.toContain('ab}')
  })

  it('a token run glued to a marker is taken in, so a chunk redacted alone leaves no tail once merged', () => {
    // `Bearer eyJhbG` was one chunk (redacted alone), `ciOiJIUzI1NiJ9.e30.sig` the next
    expect(redactAgentText('Authorization: Bearer [redacted]ciOiJIUzI1NiJ9.e30.sig', 500)).toBe('Authorization: Bearer [redacted]')
    expect(redactAgentText('Bearer [redacted]ciOi+/_~-== then text', 500)).toBe('Bearer [redacted] then text')
    expect(redactAgentText('password=[redacted]ter2 ok', 500)).toBe('password=[redacted] ok')
    expect(redactAgentText('{"apiKey":"[redacted]def", "x": 1}', 500)).toBe('{"apiKey":"[redacted]", "x": 1}')
    // A marker followed by a space or punctuation outside a token keeps what follows
    expect(redactAgentText('see [redacted] here, and [redacted]: done', 500)).toBe('see [redacted] here, and [redacted]: done')
    // Twice is the same as once
    const once = redactAgentText('Authorization: Bearer abc.def and password=x', 500)
    expect(redactAgentText(once, 500)).toBe(once)
  })

  it('takes an 8 MiB text without overflowing the regular expression stack', () => {
    const n = 8 * 1024 * 1024
    expect(redactAgentText(`{"apiKey":"${'a'.repeat(n)}"}`, 100)).toBe('{"apiKey":"[redacted]"}')
    expect(redactAgentText(`"${'a_'.repeat(n / 2)}`, 4)).toBe('"a_a')
    expect(redactAgentText(`{"GEMINI_${'A_'.repeat(n / 4)}API_KEY": "x"}`, n)).toBe(`{"GEMINI_${'A_'.repeat(n / 4)}API_KEY": "[redacted]"}`)
  })

  it('a secret value of 4M escapes, closed or not, is redacted without a throw', () => {
    const value = `sk-start${'\\n'.repeat(4 * 1024 * 1024)}sk-end`
    const closed = redactAgentText(`{"apiKey":"${value}","path":"a.txt"}`, 100)
    expect(closed).toBe('{"apiKey":"[redacted]","path":"a.txt"}')
    // A value cut before its closing quote is hidden to the end of the text
    const open = redactAgentText(`{"apiKey":"${value}`, 100)
    expect(open).toBe('{"apiKey":"[redacted]')
    for (const out of [closed, open]) expect(out).not.toMatch(/sk-start|sk-end/)
  })

  it('a redaction that throws answers a placeholder, never the text', () => {
    const replace = vi.spyOn(String.prototype, 'replace').mockImplementationOnce(() => {
      throw new RangeError('Maximum call stack size exceeded')
    })
    try {
      expect(redactAgentText('{"apiKey":"sk-secret"} Bearer abc.def', 500)).toBe('[redacted: the text could not be checked for secrets]')
    } finally {
      replace.mockRestore()
    }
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
