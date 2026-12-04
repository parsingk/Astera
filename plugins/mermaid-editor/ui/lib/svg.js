// The Mermaid editor's SVG cleaner (PE-01): what goes into the preview and out to an exported file holds no script, no
// event handler and no link out of the drawing. Mermaid's strict mode already drops these; this is the second guard,
// since an exported SVG is opened later by other programs. It works on any tree with a DOM Element's members
// (localName, attributes, removeAttribute, children, remove), so it is tested in Node (test/svg.test.ts).
'use strict'
;(() => {
  const LINKS = new Set(['href', 'xlink:href'])

  /** An animation that would set a link (`<animate attributeName="href" values="javascript:…">`). */
  function setsLink(el, name) {
    if (name !== 'set' && !name.startsWith('animate')) return false
    for (const a of [...el.attributes]) if (a.name.toLowerCase() === 'attributename' && LINKS.has(a.value.trim().toLowerCase())) return true
    return false
  }

  /** Cleans `root` in place and answers how many elements and attributes it removed. */
  function cleanSvg(root) {
    let removed = 0
    const visit = (el) => {
      for (const a of [...el.attributes]) {
        const name = a.name.toLowerCase()
        if (name.startsWith('on') || (LINKS.has(name) && !a.value.trim().startsWith('#'))) {
          el.removeAttribute(a.name)
          removed++
        }
      }
      for (const child of [...el.children]) {
        const name = child.localName.toLowerCase()
        if (name === 'script' || setsLink(child, name)) {
          child.remove()
          removed++
        } else visit(child)
      }
    }
    visit(root)
    return removed
  }

  ;(globalThis.mermaidEditor ??= {}).svg = { cleanSvg }
})()
