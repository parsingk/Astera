import { describe, it, expect } from 'vitest'
import { redactCutOff, redactSecrets, redactShapes, redactTerms, redactionTerms, rememberSecretValues, unfinishedSecretAt } from './redact'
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
  // Mobile M1 design §6: whoever reads the one-time part of a QR code can ask to pair; the digits are what the person compares
  it('removes what a phone pairs with: the text of the QR code, the offer and the digits', () => {
    const offer = 'AbCdEfGhIjKlMnOpQrStUv'
    const text = `astera-phone:v1:192.168.0.10:47831:${offer}:${'f'.repeat(43)}:rt_1:1-1`
    expect(redactSecrets(`pair with ${text} now`)).toBe('pair with astera-phone:[redacted] now')
    expect(redactSecrets(`{"t":"phone-pair","offer":"${offer}","digits":"482190"}`)).not.toMatch(/AbCd|482190/)
    expect(redactSecrets(`Error: x { offer: '${offer}', digits: '482190' }`)).not.toMatch(/AbCd|482190/)
    expect(unfinishedSecretAt(`see ${text.slice(0, 40)}`)).toBe(4)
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
    ['a JWT', `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.${run}`],
    ['a GitLab token', `glpat-${run.slice(0, 20)}`],
    ['an npm token', `npm_${run}AbCd`],
    ['a Hugging Face token', `hf_${run}`],
    ['a Google key', `AIza${run}AbC`]
  ]
  // Final review I2: `n` of an escaped line end, and the `m` a colour ends with, are letters in front of the token
  it.each(shapes)('takes out %s after an escaped line end or a colour', (_name, value) => {
    for (const before of ['key:\\n', 'key:\\r\\n', 'a\\t', '\u001b[31m', '\\u001b[1;31m', '\\x1b[0m']) expect(redactSecrets(`{"stdout":"${before}${value}"}`), before).toBe(`{"stdout":"${before}[redacted]"}`)
  })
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
    for (const unit of ['eyJ-', 'sk-', 'xoxb-', 'a.', '://a:', 'ghp_', 'AKIA', '\\n', '\u001b[0m', '\u001b[0;0;', 'glpat-', 'hf_']) redactSecrets(unit.repeat(500_000))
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
  // Final review I2
  it('takes out a value beside a name that ends as a secret does', () => {
    for (const [line, out] of [
      ['AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCY', 'AWS_SECRET_ACCESS_KEY=[redacted]'],
      ['aws_secret_access_key = wJalrXUtnFEMI/K7MDENG', 'aws_secret_access_key = [redacted]'],
      ['GITLAB_TOKEN=abcd1234efgh', 'GITLAB_TOKEN=[redacted]'],
      ["NPM_TOKEN='abcd1234efgh' npm publish", 'NPM_TOKEN=[redacted] npm publish'],
      ['PRIVATE-TOKEN: abcd1234efgh', 'PRIVATE-TOKEN: [redacted]'],
      ['{"gitlab_token":"abc","authToken":"def","SECRET_ACCESS_KEY":"ghi"}', '{"gitlab_token":"[redacted]","authToken":"[redacted]","SECRET_ACCESS_KEY":"[redacted]"}'],
      ['Authorization: Basic bGVlOmh1bnRlcjIy', 'Authorization: Basic [redacted]'],
      ['proxy-authorization: Digest abcdefgh12345678', 'proxy-authorization: Digest [redacted]'],
      ['curl -H "Authorization: abcdefgh12345678ijkl" x', 'curl -H "Authorization: [redacted]" x']
    ])
      expect(redactShapes(line)).toBe(out)
  })
  // A log line is redacted as it is written and again as it is read
  it('leaves what is redacted already as it is', () => {
    for (const line of ['Edit with Authorization: Bearer [redacted]: allow-once', 'Authorization: Basic [redacted], then', 'NPM_TOKEN=[redacted] x', 'password=[redacted]: y', 'clientSecret=[redacted]: y'])
      expect(redactShapes(redactShapes(line)), line).toBe(line)
  })
  it('leaves words that only look like one', () => {
    for (const line of ['const next_token = readToken(input)', 'max_tokens: 4096', 'the token: none', 'tokens = 12345678901', 'authorization: required', 'no Authorization header', '{"token_type":"bearer","tokens":"12"}'])
      expect(redactShapes(line)).toBe(line)
  })
})

describe('a text that goes on', () => {
  it('unfinishedSecretAt is where a secret may have begun, or the end', () => {
    const at = (front: string, open: string): void => expect([front, unfinishedSecretAt(front + open)]).toEqual([front, front.length])
    at('the password: ', "'hun")
    at('the password=', 'hun')
    at('GITLAB_TOKEN=', 'abc')
    at('use ', 'ghp_A1b2')
    at('at https://', 'bob:s3')
    at('{"client_secret": "', 'q\\')
    at("the password: 'hunter2' ok", '')
    at('It is a secret, isn\'t it? See https://example.com/a', '')
  })
  it('waits no longer than 4,096 characters for an end', () => {
    expect(unfinishedSecretAt(`the password: '${'a '.repeat(1_000)}`)).toBe('the password: '.length)
    const long = `the password: '${'a '.repeat(3_000)}`
    expect(unfinishedSecretAt(long)).toBe(long.length)
  })
  it('redactCutOff hides what no word is, and leaves words that begin as a secret does', () => {
    rememberSecretValues(['Kt7!wq#Zp4mX'])
    expect(redactCutOff('the key is Kt7!wq#Z')).toBe('the key is [redacted]')
    expect(redactCutOff("password: 'hun")).toBe('password: [redacted]')
    expect(redactCutOff('use ghp_A1b2C3d4')).toBe('use [redacted]')
    expect(redactCutOff('use AKIAIOSF')).toBe('use [redacted]')
    for (const said of ['use sk-learn', 'npm_config_registry', 'the key is Kt7', 'an AKIA', "it's the password"]) expect(redactCutOff(said)).toBe(said)
  })
  it('both stay quick on a long text of near misses', () => {
    const started = Date.now()
    for (const unit of ['eyJ.', 'sk-', "password: '", '"a":"', '://a:', 'token ', "code: '", '"secret":']) {
      const long = unit.repeat(500_000)
      unfinishedSecretAt(long)
      redactCutOff(long)
    }
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})
