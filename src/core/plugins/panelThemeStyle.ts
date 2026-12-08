// The theme <style> a plugin panel's preload writes (plugin panel theme design): one element, put under the document's
// root as soon as there is one (before the page's first paint), its text replaced on every theme the app pushes. Written
// against the slice of Document it uses, so it is tested without a DOM; preload/pluginBridge.ts passes the real one.

/** The slice of `Document` the style needs. `onRoot` calls back once the document has its root element. */
export type ThemeDoc = {
  readonly documentElement: { appendChild(node: never): unknown } | null
  getElementById(id: string): { textContent: string | null } | null
  createElement(tag: 'style'): { id: string; textContent: string | null }
  onRoot(fn: () => void): void
}

/** The id of the one theme <style> in a panel page. */
export const THEME_STYLE_ID = 'astera-theme'

/** Writes `css` into the theme <style>, making it under the root the first time; does nothing before there is a root. */
export function applyThemeStyle(doc: ThemeDoc, css: string): void {
  const root = doc.documentElement
  if (root === null) return
  const known = doc.getElementById(THEME_STYLE_ID)
  if (known !== null) {
    known.textContent = css
    return
  }
  const style = doc.createElement('style')
  style.id = THEME_STYLE_ID
  style.textContent = css
  root.appendChild(style as never)
}

/** Calls `fn` now when the document has a root, or once it has one. */
export function whenRoot(doc: ThemeDoc, fn: () => void): void {
  if (doc.documentElement !== null) fn()
  else doc.onRoot(fn)
}
