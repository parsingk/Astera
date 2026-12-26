import { describe, expect, it } from 'vitest'
import { createHider } from './hider'

const B64 = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj'
const hideAll = (lines: string[], values: string[] = []): string[] => {
  const h = createHider(values)
  return lines.map((l) => h.line(l))
}

describe('createHider (remote logs and diagnosis design §5.2)', () => {
  it('hides the shapes and the stored values, and leaves an ordinary line as it was', () => {
    expect(hideAll(['gateway: github: token refused', 'sent Tr0ub4dor to it', 'Authorization: Bearer abc.def'], ['Tr0ub4dor'])).toEqual([
      'gateway: github: token refused',
      'sent [redacted] to it',
      'Authorization: Bearer [redacted]'
    ])
  })
  it('hides a stored value of many lines line by line', () => {
    expect(hideAll(['first-long-line', 'and', 'second-long-line'], ['first-long-line\nand\nsecond-long-line'])).toEqual(['[redacted]', 'and', '[redacted]'])
  })
  it('hides a key block over its lines and goes on after its end', () => {
    expect(hideAll(['before', '-----BEGIN PRIVATE KEY-----', B64, 'Ab3=', '-----END PRIVATE KEY-----', 'after'])).toEqual([
      'before',
      '[redacted]',
      '[redacted]',
      '[redacted]',
      '[redacted]',
      'after'
    ])
  })
  it('hides a key written on one line, and only the key', () => {
    expect(hideAll([`read "-----BEGIN RSA PRIVATE KEY-----\\n${B64}\\n-----END RSA PRIVATE KEY-----" from disk`, 'next'])).toEqual(['read "[redacted]" from disk', 'next'])
  })
  it('hides a key each line of which was logged apart, times and all', () => {
    const at = '2026-12-26T05:03:21.000Z gateway: vault: '
    const out = hideAll([`${at}-----BEGIN EC PRIVATE KEY-----`, `${at}${B64}`, `${at}Ab3=`, `${at}-----END EC PRIVATE KEY-----`, `${at}ready`])
    expect(out.join('\n')).not.toMatch(/MIIE|Ab3=/)
    expect(out[4]).toBe(`${at}ready`)
  })
  it('a block with no end hides what follows, up to the length a key can have', () => {
    const out = hideAll(['-----BEGIN OPENSSH PRIVATE KEY-----', ...Array.from({ length: 250 }, (_, i) => `line ${i}`)])
    expect(out[150]).toBe('[redacted]')
    expect(out[250]).toBe('line 249')
  })
  it('a page that starts inside a key hides its bare lines', () => {
    expect(hideAll([B64, `${B64.slice(0, 41)}=`, '-----END PRIVATE KEY-----', 'after'])).toEqual(['[redacted]', '[redacted]', '-----END PRIVATE KEY-----', 'after'])
  })
  it('a line that is only a commit id stays', () => {
    const sha = '8afe3355f2026b3259132d5e3fa8a4d3318bd4b2'
    expect(hideAll([sha])).toEqual([sha])
  })
  it('a public certificate is not a key', () => {
    expect(hideAll(['-----BEGIN CERTIFICATE-----'])[0]).toBe('-----BEGIN CERTIFICATE-----')
  })
})
