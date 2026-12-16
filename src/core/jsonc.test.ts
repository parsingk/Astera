import { describe, it, expect } from 'vitest'
import { parseJsonc } from './jsonc'

describe('parseJsonc', () => {
  it('reads JSON with comments and trailing commas', () => {
    expect(parseJsonc('// one\n{\n  "a": 1, // two\n  /* three\n */ "b": [1, 2, /* last */ ], // four\n}\n')).toEqual({ a: 1, b: [1, 2] })
  })

  it('leaves a string as it is, whatever it looks like', () => {
    const v = { url: 'https://a/b', c: '/* no */', d: 'x,}', e: 'q"// ,]', f: 'C:\\' }
    expect(parseJsonc(JSON.stringify(v))).toEqual(v)
  })

  it('throws on what is not JSON either way', () => {
    for (const s of ['', '{ half', '{ "a": 1 /* open }', '[1,,2]']) expect(() => parseJsonc(s)).toThrow()
  })
})
