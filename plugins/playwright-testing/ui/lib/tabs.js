// Where the page is drawn (plugin results in tabs), and the test a result's tab shows. The sidebar holds the folder, the
// tests and the runs; the result of the test picked there shows in one workbench tab (`panels.open`), which the next test
// picked takes over. The panel's own tab, and an Astera older than 1.5.12 (whose context says no view), draw it all side by
// side. A classic script with no DOM: tested in Node.
'use strict'
;(() => {
  /** The result's one tab. */
  const KEY = 'result'
  const STATUSES = ['passed', 'failed', 'timedOut', 'skipped', 'flaky', 'interrupted', 'none']
  const isText = (v) => typeof v === 'string' && v !== ''

  /** A picked test as its tab is told of it: what the tree knows of it, and the run whose result it is (null before one). */
  const testOf = (n, at) => ({
    dir: at.dir,
    runId: at.runId,
    key: n.key,
    path: n.path,
    title: n.title,
    file: at.file,
    line: n.line,
    status: n.status,
    durationMs: n.durationMs ?? null,
    ...(n.project !== undefined ? { project: n.project } : {})
  })

  /** A test read back from a tab's data or from the sidebar, or null when it is not one. */
  function readTest(d) {
    if (d === null || typeof d !== 'object' || ![d.key, d.path, d.title, d.file].every(isText) || typeof d.dir !== 'string' || !Number.isInteger(d.line)) return null
    if (!STATUSES.includes(d.status) || !(d.runId === null || isText(d.runId)) || !(d.durationMs === null || Number.isFinite(d.durationMs))) return null
    return testOf({ ...d, project: isText(d.project) ? d.project : undefined }, d)
  }

  /** The view this page is in, `side`, `tab` (with the test it shows) or `both`, from window.astera.context(). */
  function placeOf(ctx) {
    if (ctx && ctx.view === 'sidebar') return { view: 'side', test: null }
    const test = ctx && ctx.view === 'tab' && ctx.tab ? readTest(ctx.tab.data) : null
    return test === null ? { view: 'both', test: null } : { view: 'tab', test }
  }

  ;(globalThis.playwrightTesting ??= {}).tabs = { KEY, testOf, readTest, placeOf }
})()
