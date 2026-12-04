// Masking (PE-02 and the design's anti-goal: no secret, token or masked value in plain text in storage, an export, a
// snapshot or a log). Before anything is kept, exported or written, credentials become •••• while a {{secret:…}}
// reference, which holds no value, stays as it is.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { mask } = loadUi(['lib/mask.js'])
const row = (name: string, value: string, on = true) => ({ name, value, on })

describe('masking', () => {
  it('knows the sensitive names', () => {
    expect(mask.MASK).toBe('••••')
    for (const n of ['Authorization', 'cookie', 'Set-Cookie', 'X-API-KEY', 'x-auth-token', 'client_secret', 'PASSWORD', 'apikey', 'monkey']) expect(mask.isSensitive(n), n).toBe(true)
    for (const n of ['Accept', 'Content-Type', 'X-Request-Id', 'page']) expect(mask.isSensitive(n), n).toBe(false)
  })

  it('masks a value but keeps secret references and the auth scheme', () => {
    expect(mask.maskValue('Bearer abc123')).toBe('Bearer ••••')
    expect(mask.maskValue('Bearer {{secret:tok}}')).toBe('Bearer {{secret:tok}}')
    expect(mask.maskValue('abc {{secret:x}} def')).toBe('•••• {{secret:x}} ••••')
    expect(mask.maskValue('a=1; b=2')).toBe('••••')
    expect(mask.maskValue('')).toBe('')
  })

  it('masks rows and header objects by name', () => {
    expect(mask.maskRows([row('X-Api-Key', 'k1'), row('Accept', 'text/plain', false)])).toEqual([row('X-Api-Key', '••••'), row('Accept', 'text/plain', false)])
    expect(mask.maskHeaderObject({ 'set-cookie': 's=1; HttpOnly', 'content-type': 'application/json' })).toEqual({ 'set-cookie': '••••', 'content-type': 'application/json' })
  })

  it('masks sensitive query values and keeps the rest of the URL as written', () => {
    expect(mask.maskUrl('https://a.example/x?api_key=zzz&page=2#top')).toBe('https://a.example/x?api_key=••••&page=2#top')
    expect(mask.maskUrl('https://a.example/x?token={{secret:t}}')).toBe('https://a.example/x?token={{secret:t}}')
    expect(mask.maskUrl('{{base}}/x')).toBe('{{base}}/x')
  })

  // Review Focus 1
  it('masks a token typed into a header, a query value and a JSON field', () => {
    const d = {
      method: 'POST',
      url: 'https://a.example/x?api_key=zzz&page=2',
      params: [row('access_token', 'qqq')],
      headers: [row('Authorization', 'Bearer abc123')],
      bodyKind: 'json',
      body: '{"user":"me","password":"p","nested":[{"access_token":"t"}],"apiKey":42,"ref":{"client_secret":"{{secret:cs}}"}}',
      timeoutS: 30
    }
    const masked = mask.maskDraft(d)
    const all = JSON.stringify(masked)
    for (const leak of ['abc123', 'zzz', 'qqq', '"p"', '"t"', '42']) expect(all, leak).not.toContain(leak)
    expect(masked.url).toContain('page=2')
    expect(masked.body).toContain('"user": "me"')
    expect(masked.body).toContain('"client_secret": "{{secret:cs}}"')
    expect(masked.headers[0].value).toBe('Bearer ••••')
    expect(d.headers[0].value).toBe('Bearer abc123')
  })

  it('leaves text it cannot read alone', () => {
    expect(mask.maskJson('not json')).toBe('not json')
    expect(mask.maskDraft({ method: 'POST', url: 'https://a.example/', params: [], headers: [], bodyKind: 'text', body: 'password=p', timeoutS: 30 }).body).toBe('password=p')
  })
})
