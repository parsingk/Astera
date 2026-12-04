// The Mermaid editor's SVG cleaner (PE-01): what goes into the preview and out to an exported file holds no script, no
// event handler and no link or address out of the drawing. Mermaid's strict mode already drops most of these, but it
// keeps url() in theme CSS; this is the second guard, since an exported SVG is opened later by other programs. It works
// on any tree with a DOM Element's members (localName, attributes, removeAttribute, setAttribute, children, remove,
// textContent), so it is tested in Node (test/svg.test.ts).
'use strict'
;(() => {
  const LINKS = new Set(['href', 'xlink:href'])

  /** An animation that would set a link (`<animate attributeName="href" values="javascript:…">`). */
  function setsLink(el, name) {
    if (name !== 'set' && !name.startsWith('animate')) return false
    for (const a of [...el.attributes]) if (a.name.toLowerCase() === 'attributename' && LINKS.has(a.value.trim().toLowerCase())) return true
    return false
  }

  /** CSS with every url() that is not a fragment turned to `none` and every @import dropped, and how many it changed. */
  function cleanCss(css) {
    let changed = 0
    const out = css
      .replace(/@import[^;]*;?/gi, () => {
        changed++
        return ''
      })
      .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (all, quote, inner) => {
        if (inner.trim().startsWith('#')) return all
        changed++
        return 'none'
      })
    return { out, changed }
  }

  const carriesCss = (value) => /url\(|@import/i.test(value)

  /** Cleans `root` in place and answers how many elements, attributes and addresses it removed. */
  function cleanSvg(root) {
    let removed = 0
    const visit = (el) => {
      for (const a of [...el.attributes]) {
        const name = a.name.toLowerCase()
        if (name.startsWith('on') || (LINKS.has(name) && !a.value.trim().startsWith('#'))) {
          el.removeAttribute(a.name)
          removed++
        } else if (carriesCss(a.value)) {
          const css = cleanCss(a.value)
          if (css.changed > 0) {
            el.setAttribute(a.name, css.out)
            removed += css.changed
          }
        }
      }
      if (el.localName.toLowerCase() === 'style' && carriesCss(el.textContent)) {
        const css = cleanCss(el.textContent)
        if (css.changed > 0) {
          el.textContent = css.out
          removed += css.changed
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
