// The Mermaid editor's files (PE-01): a .mmd or .mermaid file is one diagram; a Markdown file holds ```mermaid (or
// ~~~mermaid) blocks, found by CommonMark's fence rules. Writing a diagram back replaces that content and no other byte
// of the file, in the file's own line end. A classic script with no DOM: tested in Node (test/doc.test.ts).
'use strict'
;(() => {
  const toLf = (s) => s.replace(/\r\n/g, '\n')
  const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n')
  const toEol = (s, eol) => toLf(s).replace(/\n/g, eol)

  /** 'diagram' for .mmd and .mermaid, 'markdown' for .md, in any case; null for anything else. */
  function kindOf(fileName) {
    const ext = /\.([^./\\]+)$/.exec(String(fileName))
    const e = ext === null ? '' : ext[1].toLowerCase()
    return e === 'mmd' || e === 'mermaid' ? 'diagram' : e === 'md' ? 'markdown' : null
  }

  /** The lines of `text`: each one's start offset, its text without the line end, and the offset after its end. */
  function linesOf(text) {
    const out = []
    for (let at = 0; at < text.length; ) {
      const nl = text.indexOf('\n', at)
      const next = nl === -1 ? text.length : nl + 1
      let body = text.slice(at, nl === -1 ? text.length : nl)
      if (body.endsWith('\r')) body = body.slice(0, -1)
      out.push({ start: at, body, next })
      at = next
    }
    return out
  }

  /** The fence a line opens: at most 3 spaces, then 3 or more backticks or tildes, then an info string (one with a
   *  backtick does not open a backtick fence). Null when the line opens none. */
  function opening(body) {
    const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(body)
    if (m === null) return null
    const char = m[2][0]
    if (char === '`' && m[3].includes('`')) return null
    return { char, length: m[2].length, indent: m[1].length, info: m[3].trim() }
  }

  /** Whether a line closes `fence`: at most 3 spaces, the same character at least as many times, then only blanks. */
  function closes(body, fence) {
    const m = /^ {0,3}(`+|~+)[ \t]*$/.exec(body)
    return m !== null && m[1][0] === fence.char && m[1].length >= fence.length
  }

  /** A Markdown file's mermaid blocks. Every fence is followed, so a mermaid fence inside another code block is content. */
  function blocksOf(text) {
    const found = []
    let open = null
    linesOf(text).forEach((l, i) => {
      if (open === null) {
        const f = opening(l.body)
        if (f !== null) open = { ...f, mermaid: f.info.split(/[ \t]/)[0].toLowerCase() === 'mermaid', start: l.next, line: i + 2 }
      } else if (closes(l.body, open)) {
        if (open.mermaid) found.push({ start: open.start, end: l.start, line: open.line })
        open = null
      }
    })
    // An unclosed block runs to the end of the file, as CommonMark reads it
    if (open !== null && open.mermaid) found.push({ start: open.start, end: text.length, line: open.line })
    return found.map((b, index) => ({ index, start: b.start, end: b.end, source: toLf(text.slice(b.start, b.end)), line: b.line }))
  }

  /** The diagrams of a file: the whole text for a diagram file, the mermaid blocks for Markdown, none otherwise. Each
   *  names where its content is in the text, that content with LF line ends, and the file line it starts on. */
  function diagramsOf(fileName, text) {
    const kind = kindOf(fileName)
    if (kind === 'diagram') return [{ index: 0, start: 0, end: text.length, source: toLf(text), line: 1 }]
    return kind === 'markdown' ? blocksOf(text) : []
  }

  /** The fence of the block whose content starts at `start`: the line just before it. */
  function fenceAt(text, start) {
    const before = text.slice(0, start).replace(/\r?\n$/, '')
    return opening(before.slice(before.lastIndexOf('\n') + 1))
  }

  /** The file text with `diagram`'s content replaced by `source`, in the file's line end. A Markdown block's content
   *  ends with a line end before its closing fence. Refused: a source with a line that would close the block, since it
   *  would cut the block and turn the rest of the file inside out; and, for a fence indented (as in a list item), a
   *  line indented less than the fence, which would end the list item and the block with it. */
  function withDiagram(text, diagram, source, kind) {
    const eol = eolOf(text)
    const head = text.slice(0, diagram.start)
    const tail = text.slice(diagram.end)
    if (kind === 'diagram') return { ok: true, text: head + toEol(source, eol) + tail }
    const fence = fenceAt(text, diagram.start)
    const lines = toLf(source).split('\n')
    if (fence !== null && lines.some((line) => closes(line, fence))) return { ok: false, reason: 'closes-fence' }
    if (fence !== null && fence.indent > 0 && lines.some((line) => line.trim() !== '' && /^ */.exec(line)[0].length < fence.indent))
      return { ok: false, reason: 'outdented' }
    let body = toEol(source, eol)
    // A closed block's end is its closing fence line, which needs a line end before it
    if (diagram.end < text.length && body !== '' && !body.endsWith(eol)) body += eol
    // A fence on the file's last line, with no line end, needs one before the content
    const lead = diagram.start > 0 && text[diagram.start - 1] !== '\n' && body !== '' ? eol : ''
    return { ok: true, text: head + lead + body + tail }
  }

  ;(globalThis.mermaidEditor ??= {}).doc = { kindOf, diagramsOf, withDiagram }
})()
