// The Mermaid editor's session (PE-01): the file the panel holds, the diagram being edited, whether it changed, what a
// save writes, Undo save and Reload. Pure: each function answers a new state; the panel makes the calls to Astera
// between them. A classic script with no DOM, using mermaidEditor.doc: tested in Node (test/session.test.ts).
'use strict'
;(() => {
  const doc = () => globalThis.mermaidEditor.doc

  /** The state on `index` of `diagrams`: its source as both the edited and the saved one; -1 when there is none. */
  const at = (state, diagrams, index) => {
    const i = diagrams.length === 0 ? -1 : index >= 0 && index < diagrams.length ? index : 0
    const source = i === -1 ? '' : diagrams[i].source
    return { ...state, diagrams, index: i, source, saved: source }
  }

  /** A file opened in the panel, on its first diagram; `{ error: 'unsupported' }` for a file that is neither a diagram
   *  file nor Markdown. */
  function openFile(file, read) {
    const kind = doc().kindOf(file.name)
    if (kind === null) return { error: 'unsupported' }
    const base = { handle: file.handle, name: file.name, kind, text: read.text, revision: read.revision, undo: null }
    return at(base, doc().diagramsOf(file.name, read.text), 0)
  }

  /** Another diagram of the file; the panel asks first when the current one has unsaved changes. */
  const selectDiagram = (state, index) => at(state, state.diagrams, index)

  /** The edited source. An Undo save after more edits would throw them away unseen, so an edit drops it. */
  const editSource = (state, source) => (source === state.source ? state : { ...state, source, undo: null })

  const isDirty = (state) => state.source !== state.saved

  /** The whole file text a save writes: the current diagram's content replaced, the rest kept byte for byte. */
  const textToSave = (state) => doc().withDiagram(state.text, state.diagrams[state.index], state.source, state.kind)

  /** After `written` was saved as `revision`: Undo save writes back the text it replaced. The source stays as typed
   *  (a block's content gains a line end in the file), so the source box is left as it is. */
  function afterSave(state, written, revision) {
    const next = at({ ...state, text: written, revision }, doc().diagramsOf(state.name, written), state.index)
    return { ...next, source: state.source, saved: state.source, undo: { text: state.text } }
  }

  /** After Undo save wrote the text back as `revision`. */
  const afterUndo = (state, revision) =>
    at({ ...state, text: state.undo.text, revision, undo: null }, doc().diagramsOf(state.name, state.undo.text), state.index)

  /** After the file was read again (Reload after a refused save): its text now, on the same diagram when it is there. */
  const afterReload = (state, read) =>
    at({ ...state, text: read.text, revision: read.revision, undo: null }, doc().diagramsOf(state.name, read.text), state.index)

  /** Whether `b` is the same diagram of the same revision of the same file as `a`: an answer (a draft offered, a save
   *  or an undo finished) applies only to what it was asked about. */
  const sameTarget = (a, b) => a !== null && b !== null && a.handle === b.handle && a.revision === b.revision && a.index === b.index

  /** The suggested name of an exported SVG: the file's name without its extension, and the block's number in Markdown. */
  function exportName(state) {
    const stem = state.name.replace(/\.[^.]+$/, '')
    return state.kind === 'markdown' ? `${stem}-${state.index + 1}.svg` : `${stem}.svg`
  }

  ;(globalThis.mermaidEditor ??= {}).session = {
    openFile,
    selectDiagram,
    editSource,
    isDirty,
    textToSave,
    afterSave,
    afterUndo,
    afterReload,
    sameTarget,
    exportName
  }
})()
