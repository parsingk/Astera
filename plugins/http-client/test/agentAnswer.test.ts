// What an agent gets back from a request (HTTP Client agent tools design §4): credentials masked by the panel's rules,
// a text body cut so the answer fits, a binary body as its size, an error status as an answer.
import { describe, it, expect } from 'vitest'

const { agentAnswer, TEXT_MAX, DATA_MAX } = await import('../lib/agentAnswer.mjs')
const { loadUi } = await import('../lib/ui.mjs')

const mask = loadUi().mask
const req = { method: 'GET', url: 'https://api.example.com/v1/me?token=abc&x=1', headers: { Authorization: 'Bearer {{secret:t}}', Accept: 'application/json' } }
const res = (over: Record<string, unknown> = {}) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{}', bodyEncoding: 'text', ms: 7, ...over })

describe('an agent’s answer', () => {
  it('masks credentials in the request as sent and in the answer', () => {
    const r = agentAnswer(req, res({ headers: { 'set-cookie': 'sid=s3cret; Path=/', 'x-plain': 'ok' }, body: '{"token":"abc123","name":"Ann"}' }), mask)
    expect(r.data.request).toEqual({ method: 'GET', url: 'https://api.example.com/v1/me?token=••••&x=1', headers: { Authorization: 'Bearer {{secret:t}}', Accept: 'application/json' } })
    expect(r.data.response.headers).toEqual({ 'set-cookie': '••••', 'x-plain': 'ok' })
    expect(r.data.response.body).toBe('{"token":"••••","name":"Ann"}')
    expect(JSON.stringify(r)).not.toContain('abc123')
    expect(JSON.stringify(r)).not.toContain('s3cret')
  })

  it('cuts a long body, and a body JSON would grow, to fit', () => {
    const long = agentAnswer(req, res({ body: 'a'.repeat(100_000) }), mask)
    expect(long.data.response.body.length).toBe(TEXT_MAX)
    expect(long.data.response.bodyCut).toBe(true)
    expect(JSON.stringify(long.data).length).toBeLessThanOrEqual(DATA_MAX)
    const quotes = agentAnswer(req, res({ body: '"'.repeat(30_000) }), mask)
    expect(quotes.data.response.bodyCut).toBe(true)
    expect(JSON.stringify(quotes.data).length).toBeLessThanOrEqual(DATA_MAX)
    expect(TEXT_MAX).toBe(40_000)
    expect(DATA_MAX).toBe(46_000)
  })

  it('gives a binary body as its size and type', () => {
    const r = agentAnswer(req, res({ headers: { 'content-type': 'image/png' }, body: Buffer.from([1, 2, 3, 4, 5]).toString('base64'), bodyEncoding: 'base64' }), mask)
    expect(r.data.response.binary).toEqual({ bytes: 5, type: 'image/png' })
    expect(r.data.response.body).toBeUndefined()
    expect(r.summary).toBe('GET https://api.example.com/v1/me?token=••••&x=1: 200, 5 B, 7 ms')
  })

  it('answers a 500 as an answer, and says the broker cut it', () => {
    const r = agentAnswer(req, res({ status: 500, body: 'boom', truncated: true }), mask)
    expect(r.data.response).toMatchObject({ status: 500, body: 'boom', truncated: true })
  })
})
