import { describe, it, expect } from 'vitest'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { applyPanelEdit, tabForSave } from './panelEdit'

const build = (doc: string): EditorState => EditorState.create({ doc, extensions: [history()] })

describe('a panel’s save into a clean editor tab', () => {
  it('a cached state takes the text as one undoable change', () => {
    const cached = { state: build('graph TD\nA-->B\n'), scroll: null }
    const r = applyPanelEdit({ view: undefined, cached, build: () => build('unused'), text: 'graph LR\nA-->C\n' })
    if (r.kind !== 'cached') throw new Error('expected a cached state')
    expect(r.state.doc.toString()).toBe('graph LR\nA-->C\n')
    let state = r.state
    expect(undo({ state, dispatch: (tr) => void (state = tr.state) })).toBe(true)
    expect(state.doc.toString()).toBe('graph TD\nA-->B\n')
  })

  it('builds a state from the buffer when none is cached', () => {
    const r = applyPanelEdit({ view: undefined, cached: undefined, build: () => build('old'), text: 'new' })
    if (r.kind !== 'cached') throw new Error('expected a cached state')
    let state = r.state
    undo({ state, dispatch: (tr) => void (state = tr.state) })
    expect(state.doc.toString()).toBe('old')
  })

  it('a live view takes it as one transaction', () => {
    const specs: TransactionSpec[] = []
    const view = {
      state: build('abc'),
      dispatch(spec: TransactionSpec) {
        specs.push(spec)
        view.state = view.state.update(spec).state
      }
    }
    expect(applyPanelEdit({ view, cached: undefined, build: () => build('x'), text: 'xyz' })).toEqual({ kind: 'view' })
    expect(specs).toHaveLength(1)
    expect(view.state.doc.toString()).toBe('xyz')
    undo({ state: view.state, dispatch: (tr) => void (view.state = tr.state) })
    expect(view.state.doc.toString()).toBe('abc')
  })
})


// Final review m13: a tab still loading, or read only (too large, binary), edits nothing: the file is main's to write
describe('which tab a panel save meets', () => {
  it('reads a loading or read-only tab as none, unsaved changes as dirty, and the rest as clean', () => {
    const buf = { loading: false, readOnly: false, content: 'a', savedContent: 'a' }
    expect(tabForSave(undefined)).toBe('absent')
    expect(tabForSave({ ...buf, loading: true })).toBe('absent')
    expect(tabForSave({ ...buf, readOnly: true, content: 'x' })).toBe('absent')
    expect(tabForSave({ ...buf, content: 'b' })).toBe('dirty')
    expect(tabForSave(buf)).toBe('clean')
  })
})
