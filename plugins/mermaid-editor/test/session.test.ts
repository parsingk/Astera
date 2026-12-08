// The editing session (PE-01): the file the panel holds, the diagram being edited, whether it changed, what a save
// writes, and Undo save. Pure: each step answers a new state, and the panel does the calls between them.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { doc, session } = loadUi(['lib/doc.js', 'lib/session.js'])
const F = '```'
const file = (name: string) => ({ handle: 'h1', name })
const DOCS = ['intro', `${F}mermaid`, 'A-->B', F, '', `${F}mermaid`, 'C-->D', F, 'end', ''].join('\r\n')

describe('the editing session', () => {
  it('opens a diagram file clean, its CRLF read as LF', () => {
    const s = session.openFile(file('flow.mmd'), { text: 'graph TD\r\nA-->B\r\n', revision: 'r1' })
    expect(s).toMatchObject({ handle: 'h1', name: 'flow.mmd', kind: 'diagram', revision: 'r1', index: 0, source: 'graph TD\nA-->B\n', saved: 'graph TD\nA-->B\n', undo: null })
    expect(session.isDirty(s)).toBe(false)
  })

  it('refuses a file that is neither a diagram nor Markdown', () => {
    expect(session.openFile(file('x.txt'), { text: 'x', revision: 'r1' })).toEqual({ error: 'unsupported' })
  })

  it('opens a Markdown file on its first block, and selects another', () => {
    const s = session.openFile(file('docs.md'), { text: DOCS, revision: 'r1' })
    expect(s.kind).toBe('markdown')
    expect(s.diagrams).toHaveLength(2)
    expect(s.index).toBe(0)
    expect(s.source).toBe('A-->B\n')
    const t = session.selectDiagram(s, 1)
    expect(t.index).toBe(1)
    expect(t.source).toBe('C-->D\n')
    expect(t.saved).toBe('C-->D\n')
    expect(s.index).toBe(0)
  })

  it('a Markdown file with no block has no current diagram', () => {
    const s = session.openFile(file('notes.md'), { text: '# Notes\n', revision: 'r1' })
    expect(s).toMatchObject({ index: -1, source: '', saved: '', diagrams: [] })
    expect(session.isDirty(s)).toBe(false)
  })

  it('is dirty only while the source differs from the saved one', () => {
    const s = session.openFile(file('flow.mmd'), { text: 'A', revision: 'r1' })
    const edited = session.editSource(s, 'B')
    expect(session.isDirty(edited)).toBe(true)
    expect(session.isDirty(session.editSource(edited, 'A'))).toBe(false)
  })

  it('saves the current block of a CRLF file', () => {
    const s = session.editSource(session.selectDiagram(session.openFile(file('docs.md'), { text: DOCS, revision: 'r1' }), 1), 'X-->Y\n')
    const r = session.textToSave(s)
    expect(r).toEqual(doc.withDiagram(DOCS, s.diagrams[1], 'X-->Y\n', 'markdown'))
    const saved = session.afterSave(s, r.text, 'r2')
    expect(saved).toMatchObject({ revision: 'r2', text: r.text, index: 1, source: 'X-->Y\n', saved: 'X-->Y\n', undo: { text: DOCS } })
    expect(session.isDirty(saved)).toBe(false)
    expect(saved.diagrams[1].source).toBe('X-->Y\n')
    expect(saved.diagrams[0].source).toBe('A-->B\n')
    // A source typed with no final line end stays as typed, though the block's content gains one in the file
    const bare = session.editSource(s, 'X-->Y')
    const savedBare = session.afterSave(bare, session.textToSave(bare).text, 'r2')
    expect(savedBare).toMatchObject({ source: 'X-->Y', saved: 'X-->Y' })
    expect(savedBare.diagrams[1].source).toBe('X-->Y\n')
    expect(session.isDirty(savedBare)).toBe(false)
  })

  it('undoes a save', () => {
    const s = session.editSource(session.selectDiagram(session.openFile(file('docs.md'), { text: DOCS, revision: 'r1' }), 1), 'X-->Y\n')
    const saved = session.afterSave(s, session.textToSave(s).text, 'r2')
    const undone = session.afterUndo(saved, 'r3')
    expect(undone).toMatchObject({ text: DOCS, revision: 'r3', undo: null, index: 1, source: 'C-->D\n', saved: 'C-->D\n' })
  })

  // An Undo save after more edits would throw those edits away without a word
  it('an edit after a save drops its undo, and choosing another block keeps it', () => {
    const s = session.editSource(session.openFile(file('docs.md'), { text: DOCS, revision: 'r1' }), 'Q\n')
    const saved = session.afterSave(s, session.textToSave(s).text, 'r2')
    expect(session.selectDiagram(saved, 1).undo).toEqual({ text: DOCS })
    expect(session.editSource(saved, 'R\n').undo).toBeNull()
  })

  it('reload keeps the block when it still exists', () => {
    const s = session.editSource(session.selectDiagram(session.openFile(file('docs.md'), { text: DOCS, revision: 'r1' }), 1), 'mine\n')
    const changed = DOCS.replace('C-->D', 'C-->E')
    const r = session.afterReload(s, { text: changed, revision: 'r9' })
    expect(r).toMatchObject({ text: changed, revision: 'r9', index: 1, source: 'C-->E\n', saved: 'C-->E\n', undo: null })
  })

  it('reload falls back to the first block when the block is gone', () => {
    const s = session.selectDiagram(session.openFile(file('docs.md'), { text: DOCS, revision: 'r1' }), 1)
    const r = session.afterReload(s, { text: `x\n${F}mermaid\nZ\n${F}\n`, revision: 'r9' })
    expect(r).toMatchObject({ index: 0, source: 'Z\n' })
    expect(session.afterReload(s, { text: 'no blocks\n', revision: 'r10' })).toMatchObject({ index: -1, source: '' })
  })

  it('passes a source that would end its block back as refused', () => {
    const s = session.editSource(session.openFile(file('docs.md'), { text: DOCS, revision: 'r1' }), `A\n${F}\nB`)
    expect(session.textToSave(s)).toEqual({ ok: false, reason: 'closes-fence' })
  })

  // PE-F final review: an answer (a draft offered, a save or undo finished) applies only to the file, revision and block
  // it was asked about
  it('knows whether two states are the same diagram of the same revision of the same file', () => {
    const s = session.openFile(file('docs.md'), { text: DOCS, revision: 'r1' })
    expect(session.sameTarget(s, session.editSource(s, 'Q'))).toBe(true)
    expect(session.sameTarget(s, session.selectDiagram(s, 1))).toBe(false)
    expect(session.sameTarget(s, session.afterReload(s, { text: DOCS, revision: 'r2' }))).toBe(false)
    expect(session.sameTarget(s, session.openFile({ handle: 'h2', name: 'docs.md' }, { text: DOCS, revision: 'r1' }))).toBe(false)
    expect(session.sameTarget(s, null)).toBe(false)
  })

  it('names the export after the file and block', () => {
    expect(session.exportName(session.openFile(file('flow.mmd'), { text: 'A', revision: 'r' }))).toBe('flow.svg')
    expect(session.exportName(session.openFile(file('a.b.mermaid'), { text: 'A', revision: 'r' }))).toBe('a.b.svg')
    expect(session.exportName(session.selectDiagram(session.openFile(file('docs.md'), { text: DOCS, revision: 'r' }), 1))).toBe('docs-2.svg')
  })
})
