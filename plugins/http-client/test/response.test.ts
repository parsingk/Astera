// Showing a response (PE-02): JSON pretty-printed, anything else as text (HTML never rendered), a binary body as its
// size, and what the broker says about a cut body or a redirect it stopped at.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { response } = loadUi(['lib/response.js'])
const res = (over: Record<string, unknown> = {}) => ({ status: 200, headers: {}, body: '', bodyEncoding: 'text', ms: 5, ...over })

// Final review (declined to judge, ruled a finding): a card shows the request it sends, so a character that reads as
// nothing or turns the text around is shown as what it is
describe('showing text whose characters may hide', () => {
  it('names bidi controls, zero-width and other control characters, and keeps line breaks and tabs', () => {
    expect(response.visibleText('a\u202Eb\u200Bc\u2066d\u0007e\tf\ng')).toBe('a\u27e8U+202E\u27e9b\u27e8U+200B\u27e9c\u27e8U+2066\u27e9d\u27e8U+0007\u27e9e\tf\ng')
    expect(response.visibleText('plain {"k":"\uac00"}')).toBe('plain {"k":"\uac00"}')
  })
})

describe('showing a response', () => {
  // Review Focus 5
  it('shows JSON pretty, HTML and anything else as text, and binary as its size', () => {
    expect(response.viewOf(res({ headers: { 'content-type': 'application/json; charset=utf-8' }, body: '{"a":[1,2]}' }))).toEqual({
      kind: 'json',
      text: '{\n  "a": [\n    1,\n    2\n  ]\n}',
      bytes: 11,
      truncated: false,
      redirectedTo: null
    })
    expect(response.viewOf(res({ headers: { 'Content-Type': 'application/problem+json' }, body: '{"t":1}' })).kind).toBe('json')
    expect(response.viewOf(res({ headers: { 'content-type': 'application/json' }, body: '{oops' }))).toMatchObject({ kind: 'text', text: '{oops' })
    const html = '<script>alert(1)</script><h1>Hi</h1>'
    expect(response.viewOf(res({ headers: { 'content-type': 'text/html' }, body: html }))).toMatchObject({ kind: 'text', text: html })
    expect(response.viewOf(res({ body: '한글' })).bytes).toBe(6)
    expect(response.viewOf(res({ bodyEncoding: 'base64', body: 'AAEC/w==' }))).toEqual({ kind: 'binary', text: null, bytes: 4, truncated: false, redirectedTo: null })
    expect(response.viewOf(res({ bodyEncoding: 'base64', body: 'AAECAw' })).bytes).toBe(4)
  })

  // Final review I2: parsing and writing JSON again turned 9007199254740993 into …992 and 1.10 into 1.1
  it('pretty-prints JSON keeping every number, string and literal as written', () => {
    const body = '{"id":9007199254740993,"v":1.10,"e":1E2,"a":[],"o":{ },"s":"x\\"y\\u00e9","n":[true,null,{"k":-0.5}]}'
    expect(response.viewOf(res({ headers: { 'content-type': 'application/json' }, body })).text).toBe(
      '{\n  "id": 9007199254740993,\n  "v": 1.10,\n  "e": 1E2,\n  "a": [],\n  "o": {},\n  "s": "x\\"y\\u00e9",\n  "n": [\n    true,\n    null,\n    {\n      "k": -0.5\n    }\n  ]\n}'
    )
    expect(response.viewOf(res({ headers: { 'content-type': 'application/json' }, body: ' 42 ' })).text).toBe('42')
  })

  it('says when the body was cut and where a redirect stopped', () => {
    expect(response.viewOf(res({ body: 'x', truncated: true }))).toMatchObject({ truncated: true })
    expect(response.viewOf(res({ status: 302, redirectedTo: 'http://localhost:9' }))).toMatchObject({ redirectedTo: 'http://localhost:9' })
  })

  it('formats sizes and times', () => {
    expect(response.formatBytes(512)).toBe('512 B')
    expect(response.formatBytes(1536)).toBe('1.5 KiB')
    expect(response.formatBytes(20 * 1024 * 1024)).toBe('20.0 MiB')
    expect(response.formatMs(85)).toBe('85 ms')
    expect(response.formatMs(1234)).toBe('1.2 s')
  })
})

// Plugin panel theme design: Copy takes the body as it came, and refuses what it cannot copy whole
describe('copying a response body', () => {
  const MAX = 10 * 1024 * 1024
  it('copies a JSON body as received, not as shown', () => {
    const r = res({ headers: { 'content-type': 'application/json' }, body: '{"a":[1,2]}' })
    expect(response.copyTextOf(r, MAX)).toEqual({ ok: true, text: '{"a":[1,2]}' })
  })
  it('refuses a binary body', () => {
    expect(response.copyTextOf(res({ bodyEncoding: 'base64', body: 'AAEC' }), MAX)).toEqual({ ok: false, why: 'binary' })
  })
  it('refuses a body the broker cut', () => {
    expect(response.copyTextOf(res({ body: 'abc', truncated: true }), MAX)).toEqual({ ok: false, why: 'truncated' })
  })
  it('refuses a missing body', () => {
    expect(response.copyTextOf({ status: 200, headers: {}, ms: 5 }, MAX)).toEqual({ ok: false, why: 'none' })
    expect(response.copyTextOf(null, MAX)).toEqual({ ok: false, why: 'none' })
  })
  it('refuses past the limit, measured as the clipboard call is', () => {
    const body = 'x'.repeat(100)
    expect(response.copyTextOf(res({ body }), JSON.stringify({ text: body }).length)).toEqual({ ok: true, text: body })
    expect(response.copyTextOf(res({ body }), JSON.stringify({ text: body }).length - 1)).toEqual({ ok: false, why: 'tooLarge' })
  })
})

// Plugin panel theme design: a JSON body is coloured through text nodes, never HTML
describe('colouring a JSON body', () => {
  it('splits pretty JSON into keys, strings, numbers, literals and the rest, losing nothing', () => {
    const text = '{\n  "a": [1, -2.5e3, true, null, "x \\" y"],\n  "b": {}\n}'
    const tokens = response.jsonTokens(text)
    expect(tokens.map((x: { text: string }) => x.text).join('')).toBe(text)
    const kinds = (k: string) => tokens.filter((x: { kind: string }) => x.kind === k).map((x: { text: string }) => x.text)
    expect(kinds('key')).toEqual(['"a"', '"b"'])
    expect(kinds('string')).toEqual(['"x \\" y"'])
    expect(kinds('number')).toEqual(['1', '-2.5e3'])
    expect(kinds('literal')).toEqual(['true', 'null'])
  })

  it('colours at most 200,000 characters: a longer body shows as plain text', () => {
    expect(response.COLOUR_MAX).toBe(200_000)
  })
})
