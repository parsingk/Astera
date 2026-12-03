// PE-D part 2a: the Settings dot shows plugin notices the person has not seen yet.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { markNoticesSeen, readSeenNotices, unseenNotices } from './pluginNotices'
import type { PluginRow } from '../../../core/plugins/pluginRows'

const row = (notices?: string[]): PluginRow => ({ id: 'a', enabled: true, status: 'running', dir: '/a', permissions: [], ...(notices ? { notices } : {}) })

const memoryStorage = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('plugin notices and the Settings dot', () => {
  // Review Focus 5
  it('unseen notices come back only for a new version or a new revocation', () => {
    vi.stubGlobal('localStorage', memoryStorage())
    expect(unseenNotices([row(['update:a@1.3.0'])], readSeenNotices())).toEqual(['update:a@1.3.0'])
    markNoticesSeen(['update:a@1.3.0'])
    expect(unseenNotices([row(['update:a@1.3.0'])], readSeenNotices())).toEqual([])
    expect(unseenNotices([row(['update:a@1.4.0'])], readSeenNotices())).toEqual(['update:a@1.4.0'])
    expect(unseenNotices([row(['update:a@1.3.0', 'revoked:a@1.3.0'])], readSeenNotices())).toEqual(['revoked:a@1.3.0'])
    expect(unseenNotices([row()], readSeenNotices())).toEqual([])
  })

  it('reads storage that throws as nothing seen, and marking does not throw', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      }
    })
    expect(readSeenNotices().size).toBe(0)
    expect(() => markNoticesSeen(['update:a@1.3.0'])).not.toThrow()
  })
})
