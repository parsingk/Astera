import { describe, it, expect } from 'vitest'
import { parseStrictJson } from './strictJson'

// PE-C: the catalog, the key list and the website read one text one way, so a key named twice is refused, not
// silently taken as its last value (JSON.parse's rule)
describe('parseStrictJson', () => {
  it('reads JSON', () => {
    expect(parseStrictJson('{"a":1,"b":{"a":2}}')).toEqual({ ok: true, value: { a: 1, b: { a: 2 } } })
    expect(parseStrictJson('[{"x":1},{"x":2}]').ok).toBe(true)
    expect(parseStrictJson(' "text" ')).toEqual({ ok: true, value: 'text' })
  })

  it('refuses a key named twice in one object, written with escapes or not', () => {
    expect(parseStrictJson('{"a":1,"a":2}')).toEqual({ ok: false, problem: 'the key "a" appears twice in one object' })
    expect(parseStrictJson('{"a":1,"\\u0061":2}')).toEqual({ ok: false, problem: 'the key "a" appears twice in one object' })
    expect(parseStrictJson('{"x":{"b":[{"c":1,"c":2}]}}')).toEqual({ ok: false, problem: 'the key "c" appears twice in one object' })
  })

  it('reads keys inside a string as text', () => {
    expect(parseStrictJson('{"s":"{\\"a\\":1,\\"a\\":2}"}').ok).toBe(true)
    expect(parseStrictJson('{"a\\"":1,"a":2}').ok).toBe(true)
  })

  it('refuses what is not JSON', () => {
    expect(parseStrictJson('{')).toEqual({ ok: false, problem: 'not JSON' })
    expect(parseStrictJson('')).toEqual({ ok: false, problem: 'not JSON' })
  })
})
