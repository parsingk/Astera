// Remote workspace polish design, M2: a tab whose lock changes (a link that drops and comes back, a pairing's
// permission) keeps its document, cursor and undo history; only the editability moves.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { undoDepth } from '@codemirror/commands'
import { buildEditorState, readOnlyChange, restoreOrBuild } from './FileEditor'
import type { EditorStateCache } from '../lib/editorStateCache'

const edited = () => {
  let s = buildEditorState('a.ts', 'ab', false)
  s = s.update({ changes: { from: 2, insert: 'c' } }).state
  return s.update({ selection: EditorSelection.cursor(1) }).state
}

describe('FileEditor lock changes', () => {
  it('a lock change keeps the document, the selection and the undo history', () => {
    const s = edited()
    expect(undoDepth(s)).toBe(1)
    const locked = s.update(readOnlyChange(true)).state
    expect(locked.readOnly).toBe(true)
    expect(locked.facet(EditorView.editable)).toBe(false)
    expect(locked.doc.toString()).toBe('abc')
    expect(locked.selection.main.head).toBe(1)
    expect(undoDepth(locked)).toBe(1)
    const open = locked.update(readOnlyChange(false)).state
    expect(open.readOnly).toBe(false)
    expect(open.facet(EditorView.editable)).toBe(true)
    expect(undoDepth(open)).toBe(1)
  })
  // Remote verification (A7 plays it in the real app): the link back after a silence, the save key alone did nothing
  it('a lock that took the cursor away gives it back as it goes, unless the person is elsewhere', () => {
    const source = readFileSync(path.join(__dirname, 'FileEditor.tsx'), 'utf8')
    expect(source).toMatch(/if \(readOnly\) lockTookFocus\.current = view\.hasFocus\s*view\.dispatch\(readOnlyChange\(readOnly\)\)\s*if \(!readOnly && lockTookFocus\.current && document\.activeElement === document\.body\) view\.focus\(\)/)
  })
  it('a cached state with another lock is reused, not rebuilt', () => {
    const s = edited()
    const cache = { get: () => ({ state: s, scroll: null }) } as unknown as EditorStateCache
    const r = restoreOrBuild(cache, [], 'a.ts', 'abc', true)
    expect(r.state.readOnly).toBe(true)
    expect(undoDepth(r.state)).toBe(1)
    expect(r.state.selection.main.head).toBe(1)
  })
})
