// The left rail's plugins, as the person arranged them (2026-12-08): their order, and those left to the More menu
import { describe, it, expect } from 'vitest'
import { PLUGIN_RAIL_KEYS_MAX, readPluginRail, writablePluginRail } from './pluginRail'

describe('readPluginRail', () => {
  it('reads each list as its text keys, each once, in order, and drops anything else', () => {
    expect(readPluginRail({ order: ['b:side', 'a:side', 'b:side', 3], hidden: ['a:side', null, '', 'c:x'] })).toEqual({
      order: ['b:side', 'a:side'],
      hidden: ['a:side', 'c:x']
    })
    expect(readPluginRail({ hidden: ['x'.repeat(301), 'ok:side'] })).toEqual({ order: [], hidden: ['ok:side'] })
    expect(readPluginRail({ order: 'a:side', hidden: { a: 1 } })).toEqual({ order: [], hidden: [] })
  })

  it('reads anything but a record as nothing arranged', () => {
    for (const v of [undefined, null, 'a:side', ['a:side'], 7]) expect(readPluginRail(v), JSON.stringify(v)).toEqual({ order: [], hidden: [] })
  })

  it('keeps at most PLUGIN_RAIL_KEYS_MAX in each list', () => {
    const many = Array.from({ length: 250 }, (_, i) => `p${i}:side`)
    const r = readPluginRail({ order: many, hidden: many })
    expect(r.order).toHaveLength(PLUGIN_RAIL_KEYS_MAX)
    expect(r.hidden).toHaveLength(PLUGIN_RAIL_KEYS_MAX)
  })
})

describe('writablePluginRail', () => {
  it('stores nothing while nothing is ordered or hidden, and the read lists otherwise', () => {
    expect(writablePluginRail({ order: [], hidden: [] })).toBeUndefined()
    expect(writablePluginRail({ order: ['a:side', 'a:side'], hidden: [] })).toEqual({ order: ['a:side'], hidden: [] })
    expect(writablePluginRail({ order: [], hidden: ['b:side'] })).toEqual({ order: [], hidden: ['b:side'] })
  })
})
