// The snapshot (PE-02: "only the selected redacted snapshot goes to the Context Bridge"): one request and its response
// as a Markdown file the person names in the project, masked, each body cut at 64 KiB. Nothing is sent anywhere by it.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { snapshot } = loadUi(['lib/mask.js', 'lib/response.js', 'lib/snapshot.js'])
const row = (name: string, value: string, on = true) => ({ name, value, on })
const draft = {
  method: 'POST',
  url: 'https://api.example.com/x?api_key=zzz',
  params: [],
  headers: [row('Authorization', 'Bearer {{secret:tok}}'), row('X-Api-Key', 'abc123'), row('Accept', 'application/json')],
  bodyKind: 'json',
  body: '{"name":"n","password":"pw"}',
  timeoutS: 30
}
const at = Date.UTC(2026, 11, 4, 9, 5)

describe('the snapshot', () => {
  it('writes the masked request and response', () => {
    const md = snapshot.snapshotMarkdown({
      draft,
      response: { status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 's=1' }, body: '{"access_token":"t0k3n","ok":true}', bodyEncoding: 'text', ms: 85 },
      at
    })
    for (const leak of ['abc123', 'zzz', 'pw', 't0k3n', 's=1']) expect(md, leak).not.toContain(leak)
    expect(md).toContain('Bearer {{secret:tok}}')
    expect(md).toContain('POST https://api.example.com/x?api_key=••••')
    expect(md).toContain('"ok": true')
    expect(md).toContain('200')
    expect(md).toContain('85 ms')
    expect(md).not.toMatch(/[—–]/)
  })

  // Final review C1 (b): a token answer served as text/plain, with no type, or form-encoded was written as it came
  it('masks a token answer whatever its content type says', () => {
    const answers: Array<[Record<string, string>, string, string]> = [
      [{ 'content-type': 'text/plain' }, '{"access_token":"gho_a1","ok":true}', 'gho_a1'],
      [{}, '{"refresh_token": "gho_b2"}', 'gho_b2'],
      [{ 'content-type': 'application/x-www-form-urlencoded' }, 'access_token=gho_c3&token_type=bearer&scope=repo', 'gho_c3']
    ]
    for (const [headers, body, token] of answers) {
      const md = snapshot.snapshotMarkdown({ draft, response: { status: 200, headers, body, bodyEncoding: 'text', ms: 1 }, at })
      expect(md, token).not.toContain(token)
      expect(md, token).toContain('••••')
    }
  })

  // Final review M10: a redirect's Location can carry a token in its query
  it('masks a token in the Location of a redirect', () => {
    const md = snapshot.snapshotMarkdown({ draft, response: { status: 302, headers: { location: 'https://b.example/cb?code=c&access_token=gho_d4' }, body: '', bodyEncoding: 'text', ms: 1, redirectedTo: 'https://b.example' }, at })
    expect(md).not.toContain('gho_d4')
    expect(md).toContain('code=c&access_token=••••')
  })

  it('writes a binary body as its size, and a request that got no answer', () => {
    const md = snapshot.snapshotMarkdown({ draft, response: { status: 200, headers: {}, body: 'AAEC/w==', bodyEncoding: 'base64', ms: 1 }, at })
    expect(md).toContain('4 B')
    expect(md).not.toContain('AAEC')
    expect(snapshot.snapshotMarkdown({ draft, response: null, at })).toContain('No answer')
  })

  it('cuts a body at 64 KiB and says so', () => {
    const md = snapshot.snapshotMarkdown({ draft, response: { status: 200, headers: {}, body: 'a'.repeat(70000), bodyEncoding: 'text', ms: 1 }, at })
    expect(md).toContain('a'.repeat(65536))
    expect(md).not.toContain('a'.repeat(65537))
    expect(md).toContain('4,464 bytes were left out')
  })

  it('fences a body holding backticks with a longer fence', () => {
    const md = snapshot.snapshotMarkdown({ draft, response: { status: 200, headers: {}, body: 'x\n```\ny', bodyEncoding: 'text', ms: 1 }, at })
    expect(md).toContain('````\nx\n```\ny\n````')
  })

  it('escapes a pipe in a header value, so the table holds', () => {
    const md = snapshot.snapshotMarkdown({ draft: { ...draft, headers: [row('X-List', 'a|b')] }, response: null, at })
    expect(md).toContain('a\\|b')
  })

  it('names the file after the method, host and time, in UTC', () => {
    expect(snapshot.snapshotName(draft, at)).toBe('request-POST-api.example.com-20261204-0905.md')
    expect(snapshot.snapshotName({ ...draft, url: '{{base}}/x' }, at)).toBe('request-POST-request-20261204-0905.md')
  })
})
