// A plugin panel's save into a file open in a clean editor tab (Plugin Ecosystem PE-B part 1): the text replaces the
// buffer as one edit, so the editor's undo reverts it. With the file's editor on screen the edit is one transaction on its
// view; otherwise it is one transaction on the state the tab keeps in the cache (or one built from the buffer), which
// the tab takes back when it is shown, its undo history with it (FileEditor's restoreOrBuild).
import type { EditorState, TransactionSpec } from '@codemirror/state'
import type { CachedEditorState } from './editorStateCache'

/** A live editor, read through the two members this needs. */
export type EditorTarget = { state: EditorState; dispatch: (spec: TransactionSpec) => void }

export function applyPanelEdit(o: {
  view: EditorTarget | undefined
  cached: CachedEditorState | undefined
  /** A state for the buffer as it is, when the cache holds none for it. */
  build: () => EditorState
  text: string
}): { kind: 'view' } | { kind: 'cached'; state: EditorState } {
  if (o.view) {
    o.view.dispatch({ changes: { from: 0, to: o.view.state.doc.length, insert: o.text }, userEvent: 'input.plugin' })
    return { kind: 'view' }
  }
  const base = o.cached?.state ?? o.build()
  return { kind: 'cached', state: base.update({ changes: { from: 0, to: base.doc.length, insert: o.text }, userEvent: 'input.plugin' }).state }
}

/** What a panel's save meets in a tab (final review m13): none, or a tab still loading or read only (too large, binary),
 *  which edits nothing, so the file is main's to write; a tab with unsaved changes; or a clean one, which takes it. */
export function tabForSave(buf: { loading: boolean; readOnly: boolean; content: string; savedContent: string } | undefined): 'absent' | 'dirty' | 'clean' {
  if (!buf || buf.loading || buf.readOnly) return 'absent'
  return buf.content !== buf.savedContent ? 'dirty' : 'clean'
}
