// Where the page is drawn (plugin results in tabs). The sidebar holds what a person picks from: the environment, the
// history, the collections, the secrets, and what agents ask. A request opens as a workbench tab of this panel
// (`panels.open`): a new one, one of the history, or a collection's. The panel's own tab, and an Astera older than 1.5.12
// (whose context says no view), draw it all side by side. A classic script with no DOM: tested in Node.
'use strict'
;(() => {
  /** What Astera keeps of a tab is at most 16 KiB of JSON (PANEL_TAB_LIMITS): a little of it is left over. */
  const KEPT_MAX = 15 * 1024
  const isText = (v) => typeof v === 'string' && v !== ''
  /** What names a request of each kind. */
  const NAMED_BY = { new: ['id'], history: ['id'], saved: ['collection', 'request'] }

  /** The view this page is in, `side`, `tab` (with the request it is for) or `both`, from window.astera.context(). */
  function placeOf(ctx) {
    if (ctx && ctx.view === 'sidebar') return { view: 'side', what: null }
    const d = ctx && ctx.view === 'tab' && ctx.tab ? ctx.tab.data : null
    if (d !== null && typeof d === 'object' && Object.hasOwn(NAMED_BY, d.kind) && NAMED_BY[d.kind].every((k) => isText(d[k]))) return { view: 'tab', what: d }
    return { view: 'both', what: null }
  }

  /** The key a request's tab is opened under: the same one opened again comes back to its tab. */
  const keyOf = (what) => [what.kind, ...NAMED_BY[what.kind].map((k) => what[k])].join(':')

  /** A request's tab, named by its method and path (a collection's keeps the name it has there); '' with no URL yet. */
  function titleOf(draft) {
    const page = draft.url.trim().replace(/[?#].*$/, '')
    if (page === '') return ''
    const host = page.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, '')
    const slash = host.indexOf('/')
    return `${draft.method} ${slash < 0 || slash === host.length - 1 ? host : host.slice(slash)}`
  }

  /** What the tab keeps for the next start: its request as it is now (`draft`, masked). Too long for a tab, one the person
   *  did not change is read again from where it came, and a changed one is kept without its body, which is said. */
  function kept(what, draft, changed) {
    const { draft: _draft, bodyDropped: _dropped, ...rest } = what
    const fits = (v) => JSON.stringify(v).length <= KEPT_MAX
    const whole = { ...rest, draft }
    if (fits(whole)) return whole
    const short = { ...rest, draft: { ...draft, body: '' }, bodyDropped: true }
    return changed && fits(short) ? short : rest
  }

  ;(globalThis.httpClient ??= {}).tabs = { placeOf, keyOf, titleOf, kept }
})()
