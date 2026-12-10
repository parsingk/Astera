import { describe, it, expect } from 'vitest'
import { badRefName } from './refName'

describe('badRefName', () => {
  it('accepts names git takes', () => {
    for (const n of ['main', 'feature/x', '기능/한글', 'v1.0', 'release-2026.12']) expect(badRefName(n), n).toBe(false)
  })
  it('refuses names git refuses or that read as options', () => {
    const tab = 'a' + String.fromCharCode(9) + 'b'
    const backslash = 'a' + String.fromCharCode(92) + 'b'
    const bad = ['', '-x', 'a b', 'x..y', 'a:b', 'a*', 'a~1', 'a^', 'a?', 'a[', backslash, '/a', 'a/', 'a.', 'a.lock', 'a@{1}', 'a//b', tab, 'a'.repeat(256), '.foo', 'a/.b', 'a.lock/b', 'HEAD', '@']
    for (const n of bad) expect(badRefName(n), JSON.stringify(n)).toBe(true)
  })
})
