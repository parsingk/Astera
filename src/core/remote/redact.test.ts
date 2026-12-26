import { describe, it, expect } from 'vitest'
import { redactSecrets, redactShapes, redactTerms, redactionTerms, rememberSecretValues } from './redact'
import { redactAgentText } from '../acp/shared'

const TOKEN = 'q5c2X0p9-wVz8JkR7aLmN1oPqRsTuVwXyZ0123456_A'

describe('redactSecrets (remote runtime design §4.7)', () => {
  it('removes token, tokenHash and code values in JSON', () => {
    const out = redactSecrets(`{"t":"auth","token":"${TOKEN}","client":{"name":"x"}}`)
    expect(out).not.toContain(TOKEN)
    expect(out).toContain('[redacted]')
    expect(redactSecrets('{"conn":"c1","tokenHash":"abc"}')).not.toContain('abc')
    expect(redactSecrets('{"t":"redeem","code":"ABCDE23456"}')).not.toContain('ABCDE23456')
  })
  it('removes --token and --code arguments, a pairing string, and a token-looking run after the word token', () => {
    expect(redactSecrets('ran with --token abc123 and --code=XYZ')).not.toMatch(/abc123|XYZ/)
    expect(redactSecrets('pair: astera-pair:v1:10.0.0.2:47831:ABCDE23456:' + 'f'.repeat(43))).not.toContain('ABCDE23456')
    expect(redactSecrets(`bad token ${TOKEN} refused`)).not.toContain(TOKEN)
  })
  it('leaves an ordinary line alone', () => {
    const line = 'gateway: listening on 127.0.0.1:47831 (3 clients)'
    expect(redactSecrets(line)).toBe(line)
  })

  // Phase 3 minor: Node's inspect form (an Error or an object printed to stderr) quotes values with ' and leaves keys bare.
  it("redacts the inspect form: { token: '...', code: '...' }", () => {
    const out = redactSecrets("Error: x { token: 'abcdef', tokenHash: 'h1', code: 'ABCDEFGHJK', other: 'keep' }")
    expect(out).not.toContain('abcdef')
    expect(out).not.toContain("'h1'")
    expect(out).not.toContain('ABCDEFGHJK')
    expect(out).toContain("other: 'keep'")
  })
})

// Agent Control Plane release 1 (design §4.9): the exact-value redaction the plugin runtime does, shared
describe('redactTerms', () => {
  it('replaces every occurrence of each term, the longest first', () => {
    const terms = redactionTerms(['abcd1234', 'abcd1234-long-secret'])
    expect(redactTerms('a abcd1234-long-secret b abcd1234 c', terms)).toBe('a [redacted] b [redacted] c')
  })
  it('leaves a line with no term as it was, and skips values too short to take out', () => {
    expect(redactTerms('plain line', redactionTerms(['abc']))).toBe('plain line')
  })
})

describe('remembered secret values', () => {
  it('takes out a remembered secret value, raw and JSON-escaped, before the pattern rules', () => {
    rememberSecretValues(['zq"secret\\value9'])
    expect(redactSecrets('got zq"secret\\value9')).not.toContain('secret\\value9')
    expect(redactSecrets(JSON.stringify({ k: 'zq"secret\\value9' }))).not.toContain('secret')
    expect(redactAgentText('echo zq"secret\\value9', 1000)).toContain('[redacted]')
  })
  it('does not remember values shorter than REDACT_MIN', () => {
    rememberSecretValues(['abc']); expect(redactSecrets('abc')).toBe('abc')
  })
  it('keeps only the 512 most recent distinct values', () => {
    rememberSecretValues(Array.from({ length: 600 }, (_, i) => `cap-val-${String(i).padStart(4, '0')}`))
    expect(redactSecrets('cap-val-0000')).toBe('cap-val-0000')
    expect(redactSecrets('cap-val-0599')).toBe('[redacted]')
  })
})

// Remote logs and diagnosis design §5.2: the shapes a credential has wherever it is written, with no name beside it
describe('credentials by their shape', () => {
  const run = 'Ab3dEf6hIj9kLmN0pQrStUvWxYz12345'
  const shapes: Array<[string, string]> = [
    ['an Anthropic key', `sk-ant-api03-${run}-${run}AA`],
    ['an OpenAI key', `sk-proj-${run}`],
    ['a GitHub token', `ghp_${run}`],
    ['a fine-grained GitHub token', `github_pat_11ABCDEFG0_${run}`],
    ['a Slack bot token', 'xoxb-123456789012-1234567890123-AbCdEfGhIjKl'],
    ['a Slack app token', 'xapp-1-A0123456789-1234567890123-abcdef0123456789'],
    ['an AWS key id', 'AKIAIOSFODNN7EXAMPLE'],
    ['a JWT', `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.${run}`]
  ]
  it.each(shapes)('takes out %s and leaves the words around it', (_name, value) => {
    expect(redactSecrets(`refused ${value} (401)`)).toBe('refused [redacted] (401)')
    expect(redactSecrets(`{"env":"${value}"}`)).not.toContain(value)
  })
  it('takes the user and password out of an address, and leaves one without them', () => {
    expect(redactSecrets('fetching https://lee:hunter22@git.example.com/a.git failed')).toBe('fetching https://[redacted]@git.example.com/a.git failed')
    const plain = 'fetching https://git.example.com:8443/a@b.git failed'
    expect(redactSecrets(plain)).toBe(plain)
  })
  it('leaves a commit id, a UUID, a session id, a task name and a path alone', () => {
    for (const line of [
      'merge: 8afe3355f2026b3259132d5e3fa8a4d3318bd4b2 is not an ancestor',
      'agent terminal 3f2504e0-4f89-41d3-9a0c-0305e82c3301: opencode started in pty 12',
      'startReview failed task=task-fix-the-very-long-name-of-this-task: Error: gone',
      'media: ffprobe at /home/lee/.local/share/astera/host/risk-assessment-notes-2026.txt'
    ])
      expect(redactSecrets(line)).toBe(line)
  })
  it('stays linear over megabytes of near misses', () => {
    const started = Date.now()
    for (const unit of ['eyJ-', 'sk-', 'xoxb-', 'a.', '://a:', 'ghp_', 'AKIA']) redactSecrets(unit.repeat(500_000))
    expect(Date.now() - started).toBeLessThan(5_000)
  })
})

describe('redactShapes', () => {
  it('does what redactAgentText does, uncut', () => {
    const text = 'Authorization: Bearer abc.def-123 password=hunter22 {"clientSecret":"s p a c e","note":"kept"}'
    expect(redactShapes(text)).toBe(redactAgentText(text, 10_000))
    expect(redactShapes(text)).not.toMatch(/abc\.def|hunter22|s p a c e/)
    expect(redactShapes(text)).toContain('"note":"kept"')
  })
})
