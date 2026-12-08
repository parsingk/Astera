// The SVG cleaner (PE-01: an exported SVG holds no script, no event handler and no link out). It works on any tree of
// elements with a DOM Element's members, so it is tested here on a small fake and on the real SVG in the app.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { svg } = loadUi(['lib/svg.js'])

interface Fake {
  localName: string
  attrs: Array<{ name: string; value: string }>
  kids: Fake[]
  parent: Fake | null
  text: string
  textContent: string
  readonly attributes: Array<{ name: string; value: string }>
  readonly children: Fake[]
  removeAttribute(name: string): void
  setAttribute(name: string, value: string): void
  remove(): void
}

/** An element with a DOM Element's members the cleaner uses: live lists, as the DOM's are. `text` is a leaf's own text
 *  (a <style>'s CSS). */
function el(localName: string, attrs: Record<string, string> = {}, kids: Fake[] = [], text = ''): Fake {
  const node: Fake = {
    localName,
    attrs: Object.entries(attrs).map(([name, value]) => ({ name, value })),
    kids,
    parent: null,
    text,
    get textContent() {
      return this.text + this.kids.map((k) => k.textContent).join('')
    },
    set textContent(v: string) {
      this.text = v
      this.kids = []
    },
    get attributes() {
      return this.attrs
    },
    get children() {
      return this.kids
    },
    removeAttribute(name: string) {
      this.attrs = this.attrs.filter((a) => a.name !== name)
    },
    setAttribute(name: string, value: string) {
      const a = this.attrs.find((x) => x.name === name)
      if (a) a.value = value
      else this.attrs.push({ name, value })
    },
    remove() {
      if (this.parent) this.parent.kids = this.parent.kids.filter((k) => k !== this)
    }
  }
  for (const k of kids) k.parent = node
  return node
}

const outline = (n: Fake): string =>
  `${n.localName}${n.attrs.map((a) => ` ${a.name}="${a.value}"`).join('')}${n.kids.length ? `(${n.kids.map(outline).join(' ')})` : ''}`

describe('the SVG cleaner', () => {
  it('removes script elements at any depth', () => {
    const root = el('svg', {}, [el('script'), el('g', {}, [el('g', {}, [el('SCRIPT'), el('path', { d: 'M0' })])])])
    expect(svg.cleanSvg(root)).toBe(2)
    expect(outline(root)).toBe('svg(g(g(path d="M0")))')
  })

  it('removes event attributes in any case', () => {
    const root = el('svg', { onload: 'x()', class: 'a' }, [el('rect', { onclick: 'y()', ONMOUSEOVER: 'z()', style: 'fill:red' })])
    expect(svg.cleanSvg(root)).toBe(3)
    expect(outline(root)).toBe('svg class="a"(rect style="fill:red")')
  })

  it('keeps only fragment links', () => {
    const root = el('svg', {}, [
      el('use', { href: '#arrow' }),
      el('use', { 'xlink:href': ' #m' }),
      el('a', { href: 'javascript:alert(1)' }),
      el('image', { 'xlink:href': 'https://x.example/a.svg' }),
      el('a', { href: 'data:text/html,x' })
    ])
    expect(svg.cleanSvg(root)).toBe(3)
    expect(outline(root)).toBe('svg(use href="#arrow" use xlink:href=" #m" a image a)')
  })

  it('removes animations that set a link, and keeps others', () => {
    const root = el('svg', {}, [
      el('a', {}, [el('animate', { attributeName: 'href', values: 'javascript:alert(1)' }), el('set', { attributeName: 'XLINK:HREF', to: 'javascript:x' })]),
      el('rect', {}, [el('animate', { attributeName: 'opacity', values: '0;1' })]),
      el('a', {}, [el('animateTransform', { attributeName: 'href' })])
    ])
    expect(svg.cleanSvg(root)).toBe(3)
    expect(outline(root)).toBe('svg(a rect(animate attributeName="opacity" values="0;1") a)')
  })

  it('leaves a clean diagram untouched', () => {
    const root = el('svg', { xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 10 10' }, [
      el('style'),
      el('g', { class: 'root' }, [el('path', { d: 'M0 0L1 1', 'marker-end': 'url(#arrow)' }), el('text', { x: '1' }), el('marker', { id: 'arrow' })])
    ])
    const before = outline(root)
    expect(svg.cleanSvg(root)).toBe(0)
    expect(outline(root)).toBe(before)
  })

  // PE-F final review: Mermaid's strict mode keeps url() in themeCSS, and an exported file opened in a browser would
  // fetch it. Every url() but a fragment, in a <style>, a style attribute or any other attribute, becomes none
  it('neutralizes every url() that is not a fragment, and drops @import', () => {
    const css = '#m .node rect{fill:url(https://x.example/a.png);mask-image:url( "//x.example/b" )}#m .e{marker-end:url(#arrow)}@import url(https://x.example/c.css);.q{cursor:URL(data:image/png;base64,AAAA),auto}'
    const root = el('svg', { style: "background:url('https://x.example/bg')" }, [
      el('style', {}, [], css),
      el('rect', { fill: 'url(#grad)', filter: 'url(https://x.example/f#a)', style: 'mask:url(#m);stroke:red' })
    ])
    expect(svg.cleanSvg(root)).toBe(6)
    const style = root.kids[0].textContent
    expect(style).not.toMatch(/https?:|\/\/x\.example|data:|@import/i)
    expect(style).toContain('fill:none')
    expect(style).toContain('marker-end:url(#arrow)')
    expect(outline(root.kids[1])).toBe('rect fill="url(#grad)" filter="none" style="mask:url(#m);stroke:red"')
    expect(root.attrs).toEqual([{ name: 'style', value: 'background:none' }])
  })

  it('answers how much it removed', () => {
    const root = el('svg', { onload: 'a()' }, [el('script', { onload: 'inside()' }), el('g', { onclick: 'b()' }, [el('a', { href: 'https://x.example' })])])
    expect(svg.cleanSvg(root)).toBe(4)
  })
})
