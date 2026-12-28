// What the Docker panel shows, as DOM-free rules (PE-04): the state filter and search, containers grouped by Compose
// project, the log it keeps, its view id, and the sentence for each problem and each run's end. A classic script with
// no DOM: tested in Node (test/view.test.ts).
'use strict'
;(() => {
  const STATES = ['running', 'exited', 'paused', 'all']
  const LOG_LINES_KEPT = 5000
  /** A line that never ends (a progress bar redrawn with \r) is cut into lines of this length. */
  const PARTIAL_MAX = 16384

  /** Which filter a container's state falls under: restarting counts as running; created, exited and dead as stopped. */
  const stateGroup = (state) => (state === 'running' || state === 'restarting' ? 'running' : state === 'paused' ? 'paused' : 'exited')

  /** The containers in the chosen state whose name, image or Compose project holds the search, any case. */
  function filterContainers(items, o) {
    const q = typeof o.query === 'string' ? o.query.trim().toLowerCase() : ''
    return items.filter(
      (c) =>
        (o.state === 'all' || stateGroup(c.state) === o.state) &&
        (q === '' || [c.name, c.image, c.project ?? ''].some((s) => String(s).toLowerCase().includes(q)))
    )
  }

  /** Containers by Compose project, projects in name order, those in none last. */
  function groupByProject(items) {
    const by = new Map()
    for (const c of items) {
      const k = c.project ?? null
      if (!by.has(k)) by.set(k, [])
      by.get(k).push(c)
    }
    const named = [...by.keys()].filter((k) => k !== null).sort()
    const groups = named.map((project) => ({ project, items: by.get(project) }))
    if (by.has(null)) groups.push({ project: null, items: by.get(null) })
    return groups
  }

  /** The log with `text` added: whole lines kept (the last LOG_LINES_KEPT), a line not yet ended kept as `partial`, cut
   *  into lines of PARTIAL_MAX when it grows past it. */
  function appendLog(state, text) {
    const parts = (state.partial + text).split('\n')
    let partial = parts.pop()
    const lines = state.lines.concat(parts.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l)))
    while (partial.length > PARTIAL_MAX) {
      lines.push(partial.slice(0, PARTIAL_MAX))
      partial = partial.slice(PARTIAL_MAX)
    }
    return { lines: lines.length > LOG_LINES_KEPT ? lines.slice(lines.length - LOG_LINES_KEPT) : lines, partial }
  }

  /** This panel view's id: 16 random bytes as hex. The runs it starts are its own. */
  function newViewId(random) {
    return Array.from(random(16), (b) => b.toString(16).padStart(2, '0')).join('')
  }

  const isText = (v) => typeof v === 'string' && v !== ''
  const DETAILS = ['inspect', 'logs', 'stats']
  /** Where the page is drawn (plugin results in tabs), from window.astera.context(): the sidebar's view, which picks; a tab
   *  of one container, which shows it; or the whole panel side by side, in its own tab and on an Astera older than 1.5.12,
   *  whose context says no view. */
  function placeOf(ctx) {
    if (ctx && ctx.view === 'sidebar') return { view: 'side', container: null }
    const d = ctx && ctx.view === 'tab' && ctx.tab ? ctx.tab.data : null
    if (d === null || typeof d !== 'object' || ![d.context, d.endpoint, d.id, d.name].every(isText)) return { view: 'both', container: null }
    return { view: 'tab', container: { context: d.context, endpoint: d.endpoint, id: d.id, name: d.name, detail: DETAILS.includes(d.detail) ? d.detail : 'inspect' } }
  }
  /** The key of a container's tab: its name in its context, which a container made again keeps and its id does not. */
  function keyOf(c) {
    // cyrb53, 53 bits: an endpoint and a name may be longer than a tab's key
    let a = 0xdeadbeef
    let b = 0x41c6ce57
    for (const ch of JSON.stringify([c.context, c.endpoint, c.name])) {
      a = Math.imul(a ^ ch.codePointAt(0), 2654435761)
      b = Math.imul(b ^ ch.codePointAt(0), 1597334677)
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
    return `container:${(4294967296 * (2097151 & b) + (a >>> 0)).toString(16).padStart(14, '0')}`
  }
  /** The container a tab is of among the ones there now: the same one, or the one made again under its name. */
  const containerOf = (items, c) => items.find((x) => x.id === c.id) ?? items.find((x) => x.name === c.name) ?? null

  /** What an approved action does, in the panel's words. */
  const effectSentence = (t, effect, target) => t(`effect.${effect}`, { target })

  /** A refusal in words: its problem's sentence, or a failure with its detail for a problem the panel has no words for. */
  function problemSentence(t, answer, host) {
    const params = {
      detail: answer.detail ?? '',
      name: answer.now?.name ?? '',
      endpoint: answer.now?.endpoint ?? '',
      host: host ?? ''
    }
    const key = `problem.${answer.problem}`
    return t(key) === key ? t('problem.failed', params) : t(key, params)
  }

  /** How a run ended: done, an exit code, or why it stopped. */
  function runEndSentence(t, end, command) {
    if (end.failure === undefined) return end.code === 0 ? t('runDone', { command }) : t('runFailed', { code: end.code, command })
    if (end.failure === 'cancelled') return end.detail === 'lease' ? t('problem.lease') : t('problem.cancelled')
    if (end.failure === 'timeout' || end.failure === 'not-found') return t(`problem.${end.failure}`)
    return t('problem.failed', { detail: end.detail ?? end.failure })
  }

  ;(globalThis.dockerExplorer ??= {}).view = { STATES, LOG_LINES_KEPT, PARTIAL_MAX, filterContainers, groupByProject, appendLog, newViewId, placeOf, keyOf, containerOf, effectSentence, problemSentence, runEndSentence }
})()
