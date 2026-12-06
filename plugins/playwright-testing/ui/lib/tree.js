// The panel's test tree (PE-06): files sorted by path, then the describe groups and tests in the order Playwright lists
// them, each test with its status in the shown run and a group's the worst of its tests'. The search and the status
// filter keep a group when one of its tests matches; a row's ▶ becomes the Host code's run target. A classic script with
// no DOM: tested in Node (test/tree.test.ts).
'use strict'
;(() => {
  /** From worst to best: a group shows the first of these any of its tests has. Not run outranks skipped, so a group
   *  whose only result is a skip does not look finished. */
  const ORDER = ['failed', 'timedOut', 'interrupted', 'flaky', 'passed', 'none', 'skipped']
  const STATUSES = ['passed', 'failed', 'timedOut', 'skipped', 'flaky', 'interrupted']
  /** What each status filter shows. */
  const SHOWS = {
    all: null,
    failed: ['failed', 'timedOut', 'interrupted'],
    passed: ['passed'],
    skipped: ['skipped'],
    flaky: ['flaky']
  }

  /** @param {string[]} statuses */
  function worst(statuses) {
    let at = ORDER.length
    for (const s of statuses) {
      const i = ORDER.indexOf(s)
      if (i >= 0 && i < at) at = i
    }
    return at === ORDER.length ? 'none' : ORDER[at]
  }

  /**
   * @param {Array<{ key: string, file: string, line: number, titles: string[], groupLines: number[], project: string, skipped: boolean }>} tests
   * @param {Array<{ key: string, status: string, durationMs: number }> | null} results
   */
  function build(tests, results) {
    const byKey = new Map((results ?? []).map((r) => [r.key, r]))
    const several = new Set(tests.map((t) => t.project)).size > 1
    /** @type {Map<string, any>} */
    const files = new Map()
    for (const t of tests) {
      let file = files.get(t.file)
      if (file === undefined) {
        file = { kind: 'file', id: `f:${t.file}`, title: t.file, file: t.file, children: [], status: 'none' }
        files.set(t.file, file)
      }
      let parent = file
      for (let i = 0; i < t.titles.length - 1; i++) {
        const id = `${parent.id}\u0000${t.titles[i]}`
        let group = parent.children.find((c) => c.kind === 'group' && c.id === id)
        if (group === undefined) {
          group = { kind: 'group', id, title: t.titles[i], file: t.file, line: t.groupLines[i] ?? 0, children: [], status: 'none' }
          parent.children.push(group)
        }
        parent = group
      }
      const result = byKey.get(t.key) ?? null
      parent.children.push({
        kind: 'test',
        id: `t:${t.key}`,
        key: t.key,
        title: t.titles[t.titles.length - 1] ?? '',
        path: t.titles.join(' › '),
        file: t.file,
        line: t.line,
        ...(several ? { project: t.project } : {}),
        status: result !== null ? result.status : t.skipped ? 'skipped' : 'none',
        durationMs: result !== null ? result.durationMs : null
      })
    }
    const settle = (node) => {
      if (node.kind === 'test') return node.status
      node.status = worst(node.children.map(settle))
      return node.status
    }
    const out = [...files.values()].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
    for (const f of out) settle(f)
    return out
  }

  /**
   * @param {any[]} nodes
   * @param {{ text: string, status: keyof typeof SHOWS }} o
   */
  function filter(nodes, o) {
    const text = (o.text ?? '').trim().toLowerCase()
    const shows = SHOWS[o.status] ?? null
    const keep = (node) => {
      if (node.kind === 'test') {
        const okStatus = shows === null || shows.includes(node.status)
        const okText = text === '' || node.path.toLowerCase().includes(text) || node.file.toLowerCase().includes(text)
        return okStatus && okText ? node : null
      }
      const children = node.children.map(keep).filter((c) => c !== null)
      return children.length > 0 ? { ...node, children } : null
    }
    return nodes.map(keep).filter((n) => n !== null)
  }

  /** @param {Array<{ status: string }> | null} results */
  function counts(results) {
    const out = Object.fromEntries(STATUSES.map((s) => [s, 0]))
    for (const r of results ?? []) if (r.status in out) out[r.status]++
    return out
  }

  /** A row's ▶: a file whole, a group by its line, a test by its line and, when the config has several, its project. */
  function runTarget(node) {
    if (node.kind === 'file') return { scope: 'target', file: node.file }
    return { scope: 'target', file: node.file, line: node.line, ...(node.kind === 'test' && node.project !== undefined ? { project: node.project } : {}) }
  }

  /** @param {any[]} nodes @param {string} key */
  function find(nodes, key) {
    for (const n of nodes) {
      if (n.kind === 'test' && n.key === key) return n
      if (n.children) {
        const hit = find(n.children, key)
        if (hit !== null) return hit
      }
    }
    return null
  }

  /**
   * The projects whose base address is outside this computer and its local network that a run reaches: the one project
   * a test is run in, or every project.
   * @param {Array<{ name: string, baseURL?: string, local?: boolean }> | null} projects
   * @param {{ project?: string }} scope
   */
  function awayAddresses(projects, scope) {
    const away = (projects ?? []).filter((p) => typeof p.baseURL === 'string' && p.local === false)
    return scope && typeof scope.project === 'string' ? away.filter((p) => p.name === scope.project) : away
  }

  /** @param {number} ms */
  function duration(ms) {
    const tenths = Math.round(ms / 100) / 10
    if (tenths < 10) return `${tenths.toFixed(1)} s`
    const s = Math.round(ms / 1000)
    if (s < 60) return `${s} s`
    return `${Math.floor(s / 60)} m ${s % 60} s`
  }

  ;(globalThis.playwrightTesting ??= {}).tree = { worst, build, filter, counts, runTarget, find, awayAddresses, duration }
})()
