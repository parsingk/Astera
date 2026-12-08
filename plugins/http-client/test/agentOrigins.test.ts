// The origins agents may reach (HTTP Client agent tools design §3): an allowance keeps the grant it was given under, and
// a grant removed and given again, or one that newly reaches this computer or the local network, switches it off.
import { describe, it, expect } from 'vitest'

const { AGENTS_KEY, readAllowed, allowedNow, originRows, setAllowed } = await import('../lib/agentOrigins.mjs')

const A = 'https://api.example.com'
const L = 'http://localhost:3000'
const held = (origin: string, over: Record<string, unknown> = {}) => ({ origin, access: 'send', private: false, grantedAt: 5, ...over })
const store = (kept: Record<string, unknown> = {}) => ({
  kept,
  get: async (k: string) => kept[k],
  set: async (k: string, v: unknown) => void (kept[k] = v),
  delete: async (k: string) => void delete kept[k],
  keys: async () => Object.keys(kept)
})

describe('the origins agents may reach', () => {
  it('reads only well-formed entries', async () => {
    const s = store({ [AGENTS_KEY]: [{ origin: A, private: false, grantedAt: 5 }, { origin: 7 }, 'x', { origin: L, private: 'no', grantedAt: 1 }] })
    expect(await readAllowed(s)).toEqual([{ origin: A, private: false, grantedAt: 5 }])
    expect(await readAllowed(store({ [AGENTS_KEY]: 'nope' }))).toEqual([])
    expect(await readAllowed(store())).toEqual([])
  })

  it('counts an allowance only while its grant is the one it was given under', () => {
    const entry = { origin: A, private: false, grantedAt: 5 }
    expect(allowedNow([entry], [held(A)])).toEqual([A])
    // the grant removed
    expect(allowedNow([entry], [])).toEqual([])
    // removed and given again
    expect(allowedNow([entry], [held(A, { grantedAt: 9 })])).toEqual([])
    // it now reaches this computer or the local network, and did not
    expect(allowedNow([entry], [held(A, { private: true })])).toEqual([])
    // it no longer does, and did
    expect(allowedNow([{ ...entry, private: true }], [held(A)])).toEqual([A])
    // send access added under the same grant
    expect(allowedNow([entry], [held(A, { access: 'read' })])).toEqual([A])
    expect(allowedNow([entry], [held(A, { access: 'send' })])).toEqual([A])
  })

  it('lists every origin the plugin holds, allowed or not, and those an allowance no longer covers', () => {
    const entries = [
      { origin: A, private: false, grantedAt: 5 },
      { origin: L, private: false, grantedAt: 1 }
    ]
    expect(originRows(entries, [held(A), held(L, { private: true, access: 'read', grantedAt: 1 }), held('https://x.test')])).toEqual([
      { origin: A, access: 'send', local: false, allowed: true, dropped: false },
      { origin: L, access: 'read', local: true, allowed: false, dropped: true },
      { origin: 'https://x.test', access: 'send', local: false, allowed: false, dropped: false }
    ])
  })

  it('keeps the grant an allowance is given under, and refuses an origin the plugin does not hold', async () => {
    const s = store({ [AGENTS_KEY]: [{ origin: A, private: false, grantedAt: 1 }] })
    await setAllowed(s, [held(A, { grantedAt: 5 }), held(L, { private: true, grantedAt: 3 })], L, true)
    await setAllowed(s, [held(A, { grantedAt: 5 }), held(L, { private: true, grantedAt: 3 })], A, true)
    expect(s.kept[AGENTS_KEY]).toEqual([
      { origin: L, private: true, grantedAt: 3 },
      { origin: A, private: false, grantedAt: 5 }
    ])
    await setAllowed(s, [held(A, { grantedAt: 5 })], L, false)
    expect(s.kept[AGENTS_KEY]).toEqual([{ origin: A, private: false, grantedAt: 5 }])
    await expect(setAllowed(s, [held(A)], 'https://other.test', true)).rejects.toThrow('not-held')
  })
})
