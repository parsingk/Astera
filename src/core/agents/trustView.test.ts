import { describe, it, expect } from 'vitest'
import { canonicalOf } from './trustView'

describe('canonicalOf', () => {
  it('ignores name, preset, source, hidden and secret values, and env order', () => {
    const a = { id: 'ext_0000000a', command: 'C:\\a.exe', args: ['acp'], env: [{ name: 'B', secret: true as const }, { name: 'A', secret: false as const, value: 'x' }] }
    expect(canonicalOf({ ...a, name: 'other', preset: 'opencode', hidden: true } as never)).toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, env: [...a.env].reverse() })).toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, args: ['acp', '-x'] })).not.toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, env: [{ name: 'A', secret: false, value: 'y' }, a.env[0]] })).not.toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, env: undefined })).toBe(canonicalOf({ ...a, env: [] }))
  })
})
