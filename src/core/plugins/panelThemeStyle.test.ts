// The panel preload's theme <style> (plugin panel theme design): one element, written as soon as the document has a root,
// its text replaced on every push.
import { describe, it, expect } from 'vitest'
import { applyThemeStyle, whenRoot, type ThemeDoc } from './panelThemeStyle'

type El = { id: string; tagName: string; textContent: string; children: El[]; appendChild: (c: El) => El }
const el = (tagName: string): El => {
  const e: El = { id: '', tagName, textContent: '', children: [], appendChild: (c) => (e.children.push(c), c) }
  return e
}
const fakeDoc = (withRoot: boolean): ThemeDoc & { root: El | null; head: El | null; grow: () => void } => {
  const all = (): El[] => {
    const out: El[] = []
    const walk = (e: El | null): void => {
      if (!e) return
      out.push(e)
      e.children.forEach(walk)
    }
    walk(doc.root)
    return out
  }
  const waiting: (() => void)[] = []
  const doc = {
    root: withRoot ? el('HTML') : null,
    head: null as El | null,
    get documentElement() {
      return doc.root as never
    },
    getElementById: (id: string) => (all().find((e) => e.id === id) ?? null) as never,
    createElement: (tag: string) => el(tag.toUpperCase()) as never,
    onRoot: (fn: () => void) => void waiting.push(fn),
    grow: () => {
      doc.root = el('HTML')
      for (const fn of waiting.splice(0)) fn()
    }
  }
  return doc as never
}

describe('the panel theme style', () => {
  it('writes one style element with the css', () => {
    const doc = fakeDoc(true)
    applyThemeStyle(doc, ':root { --astera-bg: #0a0a0a; }')
    const styles = doc.root!.children.filter((c) => c.tagName === 'STYLE')
    expect(styles).toHaveLength(1)
    expect(styles[0].id).toBe('astera-theme')
    expect(styles[0].textContent).toBe(':root { --astera-bg: #0a0a0a; }')
  })

  it('replaces its text on a second call', () => {
    const doc = fakeDoc(true)
    applyThemeStyle(doc, 'a')
    applyThemeStyle(doc, 'b')
    const styles = doc.root!.children.filter((c) => c.tagName === 'STYLE')
    expect(styles).toHaveLength(1)
    expect(styles[0].textContent).toBe('b')
  })

  it('waits for the root when the document has none yet', () => {
    const doc = fakeDoc(false)
    let ran = 0
    whenRoot(doc, () => void ran++)
    expect(ran).toBe(0)
    doc.grow()
    expect(ran).toBe(1)
    const now = fakeDoc(true)
    whenRoot(now, () => void ran++)
    expect(ran).toBe(2)
  })
})
