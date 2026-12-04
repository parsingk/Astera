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
    expect(masked.body).toContain('"user":"me"')
    expect(masked.body).toContain('"client_secret":"{{secret:cs}}"')
    expect(masked.headers[0].value).toBe('Bearer ••••')
    expect(d.headers[0].value).toBe('Bearer abc123')
  })

  it('leaves text with no field it can name alone', () => {
    expect(mask.maskText('not json')).toBe('not json')
    expect(mask.maskText('')).toBe('')
    expect(mask.maskText('a "quoted" word: and more')).toBe('a "quoted" word: and more')
  })

  // Review Focus 1 (final review C1): a body that is JSON only once its variables are filled in was kept as written
  it('masks a JSON body that reads as JSON only once its variables are filled in, keeping the rest as written', () => {
    const body = '{"id": {{id}}, "password": "hunter2", "n": 9007199254740993, "v": 1.10}'
    const d = { method: 'POST', url: 'https://a.example/', params: [], headers: [], bodyKind: 'json', body, timeoutS: 30 }
    expect(mask.maskDraft(d).body).toBe('{"id": {{id}}, "password": "••••", "n": 9007199254740993, "v": 1.10}')
  })

  it('masks a field whose value is an object, a number, a variable or a secret reference as JSON masking did', () => {
    expect(mask.maskText('{"auth": {"user": "u", "pass": "p"}, "ok": 1}')).toBe('{"auth": "••••", "ok": 1}')
    expect(mask.maskText('{"pin_key": 1234, "token": null, "x": [{"secret": "s"}]}')).toBe('{"pin_key": "••••", "token": "••••", "x": [{"secret": "••••"}]}')
    expect(mask.maskText('{"client_secret": "{{secret:cs}}", "token": {{secret:t}}, "api_key": {{k}}}')).toBe('{"client_secret": "{{secret:cs}}", "token": {{secret:t}}, "api_key": "••••"}')
    expect(mask.maskText('{"authorization": "Bearer abc", "a\\"key": "x"}')).toBe('{"authorization": "Bearer ••••", "a\\"key": "••••"}')
  })

  // Final review C1: a form-encoded token answer (GitHub's OAuth default) and a text body
  it('masks form fields and "name": value fields in a text body', () => {
    expect(mask.maskText('access_token=gho_x&token_type=bearer&scope=repo')).toBe('access_token=••••&token_type=••••&scope=repo')
    expect(mask.maskText('  password=p&user=me\n')).toBe('  password=••••&user=me\n')
    expect(mask.maskText('login: {"token": "abc"} done')).toBe('login: {"token": "••••"} done')
    const d = { method: 'POST', url: 'https://a.example/', params: [], headers: [], bodyKind: 'text', body: 'password=p&user=me', timeoutS: 30 }
    expect(mask.maskDraft(d).body).toBe('password=••••&user=me')
  })

  // Final review M10: a redirect's Location can carry a token in its query
  it('masks the query of a URL in a Location header', () => {
    expect(mask.maskHeaderObject({ Location: 'https://a.example/cb?access_token=x&state=1', 'content-location': '/r?api_key=k' })).toEqual({ Location: 'https://a.example/cb?access_token=••••&state=1', 'content-location': '/r?api_key=••••' })
  })

  // Final review I1: a value kept as •••• is not the value; a reopened request that holds one says so
  it('tells a draft that holds a masked value', () => {
    const d = { method: 'GET', url: 'https://a.example/', params: [row('q', '1')], headers: [row('Accept', '*/*')], bodyKind: 'none', body: '', timeoutS: 30 }
    expect(mask.holdsMask(d)).toBe(false)
    expect(mask.holdsMask({ ...d, headers: [row('Authorization', 'Bearer ••••')] })).toBe(true)
    expect(mask.holdsMask({ ...d, url: 'https://a.example/?api_key=••••' })).toBe(true)
    expect(mask.holdsMask({ ...d, bodyKind: 'json', body: '{"token": "••••"}' })).toBe(true)
    expect(mask.holdsMask({ ...d, params: [row('key', '••••', false)] })).toBe(false)
  })
})
