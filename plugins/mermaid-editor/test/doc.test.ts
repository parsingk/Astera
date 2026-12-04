// A file's Mermaid diagrams (PE-01): a .mmd or .mermaid file is one diagram, a Markdown file holds ```mermaid blocks,
// found by CommonMark's fence rules. Writing one back changes that block's content and no other byte of the file.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { doc } = loadUi(['lib/doc.js'])
const F = '```'

describe('the file’s diagrams', () => {
  it('knows a diagram file from a Markdown file, in any case', () => {
    expect(doc.kindOf('flow.mmd')).toBe('diagram')
    expect(doc.kindOf('A.MERMAID')).toBe('diagram')
    expect(doc.kindOf('README.md')).toBe('markdown')
    expect(doc.kindOf('x.txt')).toBeNull()
  })

  it('a diagram file is one diagram, its CRLF read as LF', () => {
    expect(doc.diagramsOf('flow.mmd', 'graph TD\r\nA-->B\r\n')).toEqual([{ index: 0, start: 0, end: 17, source: 'graph TD\nA-->B\n', line: 1 }])
  })

  it('finds backtick and tilde mermaid blocks with their lines, and skips other code', () => {
    const text = `# T\n\n${F}mermaid\nA-->B\n${F}\n\n${F}js\nx\n${F}\n~~~ Mermaid\nC-->D\n~~~\n`
    const d = doc.diagramsOf('README.md', text)
    expect(d.map((x: { source: string }) => x.source)).toEqual(['A-->B\n', 'C-->D\n'])
    expect(d.map((x: { line: number }) => x.line)).toEqual([4, 11])
    expect(d.map((x: { index: number }) => x.index)).toEqual([0, 1])
    expect(text.slice(d[0].start, d[0].end)).toBe('A-->B\n')
  })

  it('does not take a mermaid fence inside another code block', () => {
    expect(doc.diagramsOf('a.md', `\`\`\`\`markdown\n${F}mermaid\nA\n${F}\n\`\`\`\`\n`)).toEqual([])
  })

  it('does not take an indented code line as a fence', () => {
    expect(doc.diagramsOf('a.md', `    ${F}mermaid\n    A\n`)).toEqual([])
  })

  it('a closing fence needs the same character and at least the opening length', () => {
    const d = doc.diagramsOf('a.md', `\`\`\`\`mermaid\n${F}\nA\n\`\`\`\`\n`)
    expect(d.map((x: { source: string }) => x.source)).toEqual([`${F}\nA\n`])
    expect(doc.diagramsOf('a.md', `${F}mermaid\nA\n~~~\nB\n${F}\n`)[0].source).toBe('A\n~~~\nB\n')
  })

  it('an unclosed block runs to the end', () => {
    const d = doc.diagramsOf('a.md', `${F}mermaid\nA-->B\n`)
    expect(d).toHaveLength(1)
    expect(d[0].end).toBe(17)
    expect(d[0].source).toBe('A-->B\n')
  })

  // Review Focus 4
  it('saving one block of a CRLF file keeps every other byte and writes the block in CRLF', () => {
    const text = ['intro', `${F}mermaid`, 'A-->B', F, '', `${F}mermaid`, 'C-->D', 'E-->F', F, 'end', ''].join('\r\n')
    const d = doc.diagramsOf('docs.md', text)
    expect(d.map((x: { source: string }) => x.source)).toEqual(['A-->B\n', 'C-->D\nE-->F\n'])
    const r = doc.withDiagram(text, d[1], 'X-->Y', 'markdown')
    expect(r).toEqual({ ok: true, text: text.slice(0, d[1].start) + 'X-->Y\r\n' + text.slice(d[1].end) })
    expect(doc.withDiagram(text, d[1], 'X-->Y\n', 'markdown').text).toBe(r.text)
  })

  it('a diagram file gets the source in its own line end, adding none', () => {
    const d = doc.diagramsOf('a.mmd', 'a\r\nb')
    expect(doc.withDiagram('a\r\nb', d[0], 'c\nd', 'diagram')).toEqual({ ok: true, text: 'c\r\nd' })
    const lf = doc.diagramsOf('a.mmd', 'a\nb\n')
    expect(doc.withDiagram('a\nb\n', lf[0], 'c\r\nd\n', 'diagram').text).toBe('c\nd\n')
  })

  it('an empty block takes a source', () => {
    const text = `${F}mermaid\n${F}\n`
    const d = doc.diagramsOf('a.md', text)
    expect(d[0].source).toBe('')
    expect(doc.withDiagram(text, d[0], 'A', 'markdown').text).toBe(`${F}mermaid\nA\n${F}\n`)
  })

  it('an unclosed block takes the source as it is', () => {
    const text = `x\n${F}mermaid\nA\n`
    const d = doc.diagramsOf('a.md', text)
    expect(doc.withDiagram(text, d[0], 'B', 'markdown').text).toBe(`x\n${F}mermaid\nB`)
  })

  it('a block opened on the last line, with no line end, takes the source on the next line', () => {
    const text = `x\r\n${F}mermaid`
    const d = doc.diagramsOf('a.md', text)
    expect(d).toEqual([{ index: 0, start: text.length, end: text.length, source: '', line: 3 }])
    expect(doc.withDiagram(text, d[0], 'A', 'markdown').text).toBe(`x\r\n${F}mermaid\r\nA`)
  })

  // PE-F final review: a fence indented inside a list item; a line indented less than the fence would end the item, and
  // the old closing fence would then open a block running to the end of the file
  it('refuses a line indented less than an indented fence', () => {
    const text = `- a step\n\n  ${F}mermaid\n  A --> B\n  ${F}\n\n- next\n`
    const [d] = doc.diagramsOf('a.md', text)
    expect(d.source).toBe('  A --> B\n')
    expect(doc.withDiagram(text, d, '  A --> B\nB --> C', 'markdown')).toEqual({ ok: false, reason: 'outdented' })
    expect(doc.withDiagram(text, d, '  A --> B\n\n  B --> C', 'markdown')).toEqual({ ok: true, text: `- a step\n\n  ${F}mermaid\n  A --> B\n\n  B --> C\n  ${F}\n\n- next\n` })
  })

  // Review Focus 2
  it('refuses a source that would end its block', () => {
    const text = `${F}mermaid\nA\n${F}\n`
    const [d] = doc.diagramsOf('a.md', text)
    expect(doc.withDiagram(text, d, `A\n${F}\nB`, 'markdown')).toEqual({ ok: false, reason: 'closes-fence' })
    expect(doc.withDiagram(text, d, 'A\n  ````', 'markdown')).toEqual({ ok: false, reason: 'closes-fence' })
    expect(doc.withDiagram(text, d, 'A\n~~~', 'markdown').ok).toBe(true)
    expect(doc.withDiagram(text, d, 'A\n``', 'markdown').ok).toBe(true)
    expect(doc.withDiagram(text, d, `A\n    ${F}`, 'markdown').ok).toBe(true)
    expect(doc.withDiagram(text, d, `A\n${F}js`, 'markdown').ok).toBe(true)
  })
})
