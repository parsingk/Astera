// Drafts (PE-F design): a panel cannot stop its own close, so unsaved source is kept in the panel's storage and offered
// back when that file opens again. One storage write carries at most 64 KiB of JSON and the bridge answers 20 calls a
// second, so each draft is its own key, listed in one small index.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { draft } = loadUi(['lib/draft.js'])
const entry = (key: string, savedAt: number, over: Record<string, unknown> = {}) => ({ key, name: 'flow.mmd', revision: 'r1', index: 0, line: 1, savedAt, ...over })

describe('drafts', () => {
  it('makes a draft under its revision and block', () => {
    expect(draft.INDEX_KEY).toBe('drafts:index')
    expect(draft.DRAFTS_KEPT).toBe(20)
    expect(draft.DRAFT_MAX_JSON).toBe(60000)
    expect(draft.draftKey('r1', 2)).toBe('draft:r1:2')
    const d = draft.makeDraft({ name: 'flow.mmd', revision: 'r1', index: 0, line: 1, source: 'A', now: 1000 })
    expect(d).toEqual({
      ok: true,
      key: 'draft:r1:0',
      value: { v: 1, name: 'flow.mmd', revision: 'r1', index: 0, line: 1, source: 'A', savedAt: 1000 },
      entry: { key: 'draft:r1:0', name: 'flow.mmd', revision: 'r1', index: 0, line: 1, savedAt: 1000 }
    })
  })

  // Review Focus 3
  it('refuses a draft one storage write cannot carry, measured as JSON', () => {
    const make = (source: string) => draft.makeDraft({ name: 'a.mmd', revision: 'r1', index: 0, line: 1, source, now: 1 })
    expect(make('x'.repeat(60001))).toEqual({ ok: false, reason: 'too-large' })
    expect(make('"'.repeat(30001))).toEqual({ ok: false, reason: 'too-large' })
    expect(make('x'.repeat(50000)).ok).toBe(true)
  })

  it('keeps one entry per key, newest first, and at most 20', () => {
    const once = draft.indexAfterWrite([], entry('draft:r1:0', 1))
    const twice = draft.indexAfterWrite(once.index, entry('draft:r1:0', 2))
    expect(twice).toEqual({ index: [entry('draft:r1:0', 2)], drop: [] })
    let index: unknown[] = []
    for (let i = 0; i < 20; i++) index = draft.indexAfterWrite(index, entry(`draft:r${i}:0`, 100 + i)).index
    const full = draft.indexAfterWrite(index, entry('draft:new:0', 500))
    expect(full.index).toHaveLength(20)
    expect(full.index[0].key).toBe('draft:new:0')
    expect(full.drop).toEqual(['draft:r0:0'])
  })

  it('removes one entry', () => {
    expect(draft.indexAfterRemove([entry('draft:a:0', 2), entry('draft:b:0', 1)], 'draft:a:0')).toEqual([entry('draft:b:0', 1)])
  })

  it('reads a missing or malformed index as empty', () => {
    expect(draft.readIndex(undefined)).toEqual([])
    expect(draft.readIndex({})).toEqual([])
    expect(draft.readIndex([{ key: 1 }])).toEqual([])
    expect(draft.readIndex([entry('draft:a:0', 1), { key: 'draft:b:0', name: 'x' }, null])).toEqual([entry('draft:a:0', 1)])
  })

  it('offers drafts of this revision, and older drafts of a file of the same name', () => {
    const index = [entry('draft:r2:1', 30, { revision: 'r2', index: 1 }), entry('draft:r0:0', 20, { revision: 'r0' }), entry('draft:r1:0', 25), entry('draft:o:0', 40, { name: 'other.mmd', revision: 'o' })]
    expect(draft.draftsFor(index, { name: 'flow.mmd', revision: 'r2' })).toEqual({
      exact: [entry('draft:r2:1', 30, { revision: 'r2', index: 1 })],
      older: [entry('draft:r1:0', 25), entry('draft:r0:0', 20, { revision: 'r0' })]
    })
  })

  // Review Focus 5: a save refused as CONFLICT, then Reload: the edit made against the old revision is not lost
  it('after a reload the draft of the old revision is offered as older', () => {
    const index = [entry('draft:r1:0', 10)]
    expect(draft.draftsFor(index, { name: 'flow.mmd', revision: 'r2' })).toEqual({ exact: [], older: [entry('draft:r1:0', 10)] })
  })
})
