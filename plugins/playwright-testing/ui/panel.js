// Playwright Testing's panel (PE-06). It runs in the panel's sandboxed guest: no Node, no network, no file. Everything
// it shows comes from the plugin's own Host code through window.astera.host.send (answers) and host.onMessage (a run's
// output, progress and end); nothing runs before the person allowed this folder once, and nothing goes to an address
// outside this computer and its local network before they said so. A run goes on when this page goes: a page opened
// later finds it through status. The rules live in the DOM-free modules beside it (lib/, tested in Node); this file
// wires them to the page and is checked in the app on the hidden desktop. Text goes in with textContent. Where the page
// is (plugin results in tabs, lib/tabs.js): the sidebar's view has the tests and runs them, and the result of the test
// picked there shows in a workbench tab of this same page, the one tab following what is picked; the panel's own tab
// draws both side by side.
'use strict'
;(() => {
  const { text, tree, listbox, tabs } = globalThis.playwrightTesting
  const $ = (id) => document.getElementById(id)
  const bridge = window.astera

  /** Posts that arrive for a run before its start answered, kept a moment. */
  const EARLY_KEPT = 50
  /** The output tail the page keeps, as the Host code does. */
  const OUTPUT_KEPT = 65_536
  /** Other folders the folder list remembers. */
  const DIRS_KEPT = 5
  /** Screenshots kept as data: addresses for the detail. */
  const SHOTS_KEPT = 24
  const FILTERS = ['all', 'failed', 'passed', 'skipped', 'flaky']

  let lang = 'en'
  let t = text.translator(lang)
  /** The open project's folder, and this computer's name as the Host code gives it. */
  let root = null
  let host = ''
  /** The last status answer. */
  let st = null
  /** Other folders the person used, kept in the panel's storage. */
  let dirs = []
  /** The folder shown: the Host code's folder answer. */
  let folder = null
  let dir = ''
  /** The folder's tests and its list's summary (projects with their addresses, errors). */
  let tests = null
  let summary = null
  /** Where the config's testDir is in the project ('' the project, null outside it): a test's file is shown from the
   *  project, as a run's places are. */
  let testBase = null
  const place = (file) => (testBase ? `${testBase}/${file}` : file)
  /** The run shown: its record, its results and the tree built from them. */
  let shown = null
  let results = null
  let nodes = []
  /** The folder's runs, newest first. */
  let runsHere = []
  let selectedKey = null
  let attempt = 0
  /** Where this page is drawn and, in the result's tab, the test it shows. */
  let where = { view: 'both', test: null }
  /** The sidebar and the result's tab of this project: a test's new result goes to the tab, and the tab says which test it
   *  shows to a sidebar that has none picked (it was closed, or Astera started again). */
  let bus = null
  /** Bumped by each drawing of the detail: an answer to an older one is dropped. */
  let detailTurn = 0
  /** Folded groups and files, by node id. */
  const closed = new Set()
  let filterStatus = 'all'
  /** The run going on (test or install), as the page follows it. */
  let active = null
  let output = ''
  let ticker = null
  /** A run's start is being asked about or sent. */
  let runAsked = false
  const shots = new Map()
  /** This page's runs, by id: what to do with their posts. */
  const runs = new Map()
  const early = new Map()
  /** Runs of another view this view has seen posts of, once for their output and once for their end. */
  const foreign = new Set()
  let folderBox = null
  let filterBox = null
  let runsBox = null

  const el = (tag, props = {}, children = []) => {
    const e = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') e.textContent = v
      else if (k.startsWith('aria') || k === 'title') e.setAttribute(k.replace(/^aria([A-Z])/, (_, c) => `aria-${c.toLowerCase()}`), v)
      else e[k] = v
    }
    e.append(...children)
    return e
  }

  /** One of the page's icons (the sprite in index.html). */
  const icon = (name, cls = '') => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('class', `i ${cls}`.trim())
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
    use.setAttribute('href', `#i-${name}`)
    svg.append(use)
    return svg
  }
  const STATUS_ICONS = { passed: 'check', failed: 'x', timedOut: 'clock', skipped: 'skip', flaky: 'flaky', interrupted: 'x', none: 'pending' }
  const statusIcon = (status) => icon(STATUS_ICONS[status] ?? 'pending', `st st-${status}`)

  /** One message to the Host code; a refusal by Astera itself (the plugin not running, too many calls) reads as a failure. */
  async function call(message) {
    try {
      const answer = await window.astera.host.send({ v: 1, ...message })
      return answer !== null && typeof answer === 'object' ? answer : { ok: false, problem: 'failed', detail: 'no answer' }
    } catch (err) {
      return { ok: false, problem: 'failed', detail: String(err && err.message ? err.message : err) }
    }
  }

  // ---- Text

  function label() {
    document.documentElement.lang = lang
    for (const e of document.querySelectorAll('[data-text]')) e.textContent = t(e.dataset.text)
    for (const e of document.querySelectorAll('[data-placeholder]')) {
      e.setAttribute('placeholder', t(e.dataset.placeholder))
      e.setAttribute('aria-label', t(e.dataset.placeholder))
    }
    for (const e of document.querySelectorAll('[data-label]')) e.setAttribute('aria-label', t(e.dataset.label))
    for (const e of document.querySelectorAll('[data-title]')) {
      e.setAttribute('title', t(e.dataset.title))
      e.setAttribute('aria-label', t(e.dataset.title))
    }
    $('filter-value').textContent = t(`filter.${filterStatus}`)
    folderBox?.refresh()
    filterBox?.refresh()
    runsBox?.refresh()
  }

  const problem = (a) => {
    const key = `problem.${a && a.problem}`
    const sentence = t(key, { detail: (a && a.detail) || '', host })
    return sentence === key ? t('problem.failed', { detail: (a && a.detail) || String(a && a.problem) }) : sentence
  }
  const showStatus = (message) => {
    $('status').replaceChildren(el('span', { text: message }))
  }
  const pad = (n) => String(n).padStart(2, '0')
  /** "Today 14:02", "Yesterday 18:31", or the date. */
  function when(ms) {
    const d = new Date(ms)
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
    const days = Math.round((day(new Date()) - day(d)) / 86_400_000)
    if (days === 0) return t('today', { time })
    if (days === 1) return t('yesterday', { time })
    return `${d.toLocaleDateString(lang, { month: 'short', day: 'numeric' })} ${time}`
  }
  const elapsed = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000))
    return `${Math.floor(s / 60)}:${pad(s % 60)}`
  }

  // ---- Runs and posts

  function onMessage(m) {
    if (m === null || typeof m !== 'object' || m.v !== 1 || typeof m.runId !== 'string') return
    const run = runs.get(m.runId)
    if (run === undefined) {
      // Its start's answer may still be on its way
      const list = early.get(m.runId) ?? []
      if (list.length < EARLY_KEPT) list.push(m)
      early.set(m.runId, list)
      setTimeout(() => early.delete(m.runId), 5000)
      // The real run: a run another view of this panel started (the sidebar and a tab) went unseen here. Still unknown a
      // moment later, it is that: the folder's runs are read again, which follows it, or shows how it ended
      if (!foreign.has(`${m.runId}:${m.type === 'run.end'}`)) {
        foreign.add(`${m.runId}:${m.type === 'run.end'}`)
        setTimeout(() => {
          if (!runs.has(m.runId) && folder !== null && folder.ok) void reloadRuns()
        }, 1500)
      }
      return
    }
    deliver(run, m)
  }

  function deliver(run, m) {
    if (m.type === 'run.output') run.output?.(typeof m.text === 'string' ? m.text : '')
    else if (m.type === 'run.progress') run.progress?.(m.done, m.total)
    else if (m.type === 'run.end') {
      runs.delete(m.runId)
      run.end(m.summary && typeof m.summary === 'object' ? m.summary : { ok: false, problem: 'failed' })
    }
  }

  function track(runId, handlers) {
    runs.set(runId, handlers)
    const waiting = early.get(runId)
    early.delete(runId)
    for (const m of waiting ?? []) if (runs.has(runId)) deliver(handlers, m)
  }

  // ---- Cards: one at a time, above the toolbar

  function clearCard() {
    $('card').replaceChildren()
    $('card').hidden = true
  }

  /** @param {{ kind?: 'warn' | 'err' | 'plain', icon?: string, title: string, body?: string, paths?: string[], items?: Array<{ title: string, sub?: string }>, command?: string, check?: string, actions?: Array<{ label: string, primary?: boolean, onClick: (checked: boolean) => void }>, foot?: string, pre?: string }} c */
  function showCard(c) {
    const box = el('div', { className: `card ${c.kind ?? 'warn'}`, role: c.kind === 'err' ? 'alert' : 'group' })
    box.append(el('div', { className: 'card-title' }, [icon(c.icon ?? 'alert'), el('strong', { text: c.title })]))
    if (c.body) box.append(el('p', { className: 'body', text: c.body }))
    for (const p of c.paths ?? []) box.append(el('code', { className: 'path', text: p }))
    if (c.items && c.items.length > 0)
      box.append(el('ul', { className: 'plain' }, c.items.map((x) => el('li', {}, [el('span', { text: x.title }), ...(x.sub ? [el('code', { text: x.sub })] : [])]))))
    if (c.pre) box.append(el('pre', { text: c.pre }))
    if (c.command) {
      const copy = el('button', { type: 'button', className: 'icon-btn', title: t('copy'), ariaLabel: t('copy') }, [icon('copy')])
      copy.addEventListener('click', () => {
        bridge.clipboard.writeText(c.command).then(
          () => showStatus(t('copied')),
          (err) => showStatus(problem({ problem: 'failed', detail: String(err && err.message ? err.message : err) }))
        )
      })
      box.append(el('div', { className: 'cmd' }, [el('code', { text: c.command }), copy]))
    }
    let check = null
    if (c.check) {
      check = el('input', { type: 'checkbox' })
      box.append(el('label', { className: 'check' }, [check, el('span', { text: c.check })]))
    }
    if (c.actions && c.actions.length > 0) {
      const buttons = c.actions.map((a) => {
        const b = el('button', { type: 'button', className: a.primary ? 'primary' : '', text: a.label })
        b.addEventListener('click', () => a.onClick(check !== null && check.checked))
        return b
      })
      box.append(el('div', { className: 'actions' }, buttons))
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') buttons[buttons.length - 1].click()
      })
      // Focus on the last, which cancels: a held Enter must not approve
      setTimeout(() => buttons[buttons.length - 1].focus(), 0)
    }
    if (c.foot) box.append(el('span', { className: 'small faint', text: c.foot }))
    $('card').replaceChildren(box)
    $('card').hidden = false
  }

  // ---- The bar: the folder, Playwright and Node

  function folderOptions() {
    const rootLabel = st && st.configs && st.configs.length > 0 ? st.configs[0] : t('folderRoot')
    return [
      { label: rootLabel, extra: [{ className: 'sub', text: t('folderRoot') }], dir: '' },
      ...dirs.map((d) => ({ label: d, extra: [], dir: d })),
      { label: t('folderOther'), extra: [], dir: null }
    ]
  }

  function renderBar() {
    const opts = folderOptions()
    const here = opts.find((o) => o.dir === dir)
    $('folder-value').textContent = here ? here.label : dir
    $('folder-sub').textContent = dir === '' ? t('folderRoot') : ''
    const pw = folder && folder.ok ? folder.playwright : null
    $('pw-version').hidden = folder === null || !folder.ok
    $('pw-version').textContent = pw === null ? t('notFound') : pw.supported ? t('version', { version: pw.version }) : t('tooOld', { version: pw.version })
    $('pw-version').title = pw === null ? '' : pw.path
    $('pw-version').classList.toggle('bad', pw === null || !pw.supported)
    $('node-version').textContent = st && st.node ? t('nodeVersion', { version: st.node.replace(/^v/, '') }) : ''
  }

  function showOther(on) {
    $('other-row').hidden = !on
    if (on) {
      $('other-input').value = dir
      $('other-input').focus()
    }
  }

  async function useOther() {
    const want = $('other-input').value.trim()
    const a = await call({ type: 'folder', root, dir: want })
    if (!a.ok) {
      showStatus(problem(a))
      return
    }
    showOther(false)
    if (a.dir !== '' && !dirs.includes(a.dir)) {
      dirs = [a.dir, ...dirs].slice(0, DIRS_KEPT)
      await bridge.storage.set('dirs', dirs).catch(() => {})
    }
    await openFolder(a.dir)
  }

  // ---- Refresh: status, then the folder

  async function refresh() {
    showStatus(t('loading'))
    st = await call({ type: 'status', ...(root !== null ? { root } : {}) })
    if (typeof st.hostname === 'string') host = st.hostname
    if (!st.ok) {
      showStatus(problem(st))
      return
    }
    if (root === null || st.projectHere === false) {
      renderBar()
      showCard({ kind: 'plain', icon: 'info', title: t(root === null ? 'noProjectTitle' : 'elsewhereTitle', { host }), body: t(root === null ? 'noProjectBody' : 'elsewhereBody', { host }) })
      return
    }
    if (st.active !== null && (active === null || active.runId !== st.active.runId)) follow(st.active)
    await openFolder(dir)
  }

  /** After a run: the folder's runs again and the newest shown, without listing the tests again. */
  async function reloadRuns() {
    const s = await call({ type: 'status', root })
    if (!s.ok) return
    st = s
    if (st.active !== null && (active === null || active.runId !== st.active.runId)) follow(st.active)
    runsHere = (st.runs ?? []).filter((r) => folder !== null && folder.ok && r.dir === folder.dir)
    const newest = runsHere.find((r) => r.state !== 'running')
    if (newest !== undefined) await showRun(newest)
    renderToolbar()
  }

  async function openFolder(next) {
    dir = next
    tests = null
    summary = null
    selectedKey = null
    // The real run: the folder before's run and its Run failed stayed shown for a folder not yet listed
    shown = null
    results = null
    nodes = []
    runsHere = []
    testBase = null
    clearCard()
    renderTree()
    renderDetail()
    renderToolbar()
    renderStatus()
    folder = await call({ type: 'folder', root, dir })
    renderBar()
    if (!folder.ok) {
      showCard({ kind: 'err', title: problem(folder) })
      return
    }
    runsHere = (st.runs ?? []).filter((r) => r.dir === folder.dir)
    runsBox?.refresh()
    const newest = runsHere.find((r) => r.state !== 'running')
    if (newest !== undefined) await showRun(newest)
    else renderStatus()
    if (!(await ready(true))) return
    const allowed = (await bridge.storage.get(`consent:${folder.key}`).catch(() => undefined)) === true
    if (allowed) await list()
    else askConsent()
  }

  /** Whether the folder can be listed and run, showing the card that says why not. */
  async function ready(say) {
    if (!folder || !folder.ok) return false
    const card = (c) => {
      if (say) showCard(c)
      return false
    }
    if (st && st.node === null) return card({ kind: 'err', title: t('noNodeTitle'), body: t('noNodeBody') })
    if (folder.playwright === null) return card({ kind: 'plain', icon: 'info', title: t('noPlaywrightTitle'), body: t('noPlaywrightBody'), command: t('noPlaywrightCommand') })
    if (!folder.playwright.supported) return card({ kind: 'plain', icon: 'info', title: t('tooOldTitle', { version: folder.playwright.version }), body: t('tooOldBody') })
    if (folder.config === null) return card({ kind: 'plain', icon: 'info', title: t('noConfigTitle'), body: t('noConfigBody') })
    return true
  }

  function askConsent() {
    renderTree(t('notListed'))
    showCard({
      kind: 'warn',
      title: t('consentTitle'),
      body: t('consentBody'),
      paths: [folder.dir === '' ? root : `${root}${root.includes('\\') ? '\\' : '/'}${folder.dir.replaceAll('/', root.includes('\\') ? '\\' : '/')}`],
      foot: t('consentFoot'),
      actions: [
        {
          label: t('consentAllow'),
          primary: true,
          onClick: async () => {
            await bridge.storage.set(`consent:${folder.key}`, true).catch(() => {})
            clearCard()
            await list()
          }
        },
        { label: t('cancel'), onClick: () => clearCard() }
      ]
    })
  }

  // ---- Listing

  /** Lists the folder's tests; answers, once they are shown, whether that went well. */
  async function list() {
    renderTree(t('listing'))
    const asked = folder
    const a = await call({ type: 'list', root, dir: folder.dir })
    if (!a.ok) {
      renderTree('')
      showCard({ kind: 'err', title: t('listFailedTitle'), body: problem(a) })
      return false
    }
    return new Promise((resolve) => {
      track(a.runId, {
        end: async (s) => {
          let ok = false
          try {
            ok = await listed(s, asked)
          } finally {
            resolve(ok)
          }
        }
      })
    })
  }

  /** A list's end: its tests read in pages and shown, or why not. */
  async function listed(s, asked) {
    if (folder !== asked) return false
    if (!s.ok) {
      renderTree('')
      showCard({ kind: 'err', title: t('listFailedTitle'), body: problem(s), ...(s.detail ? { pre: s.detail } : {}) })
      return false
    }
    summary = s
    const all = []
    let offset = 0
    while (offset !== null) {
      const page = await call({ type: 'tests', root, dir: folder.dir, offset })
      if (!page.ok) {
        showCard({ kind: 'err', title: t('listFailedTitle'), body: problem(page) })
        return false
      }
      all.push(...page.items)
      if (page.offset === 0) testBase = typeof page.base === 'string' ? page.base : null
      offset = page.next
    }
    tests = all
    rebuild()
    renderStatus()
    if (s.errors.length > 0)
      showCard({ kind: 'err', title: t('listErrorsTitle'), items: s.errors.map((e) => ({ title: e.message, ...(e.file ? { sub: e.line ? `${e.file}:${e.line}` : e.file } : {}) })) })
    else if (s.truncated) showStatus(t('truncated'))
    return true
  }

  // ---- The tree

  function rebuild() {
    nodes = tests === null ? [] : tree.build(tests, results)
    renderTree()
    renderToolbar()
    renderDetail()
  }

  function renderToolbar() {
    const busy = active !== null
    const can = tests !== null && tests.length > 0 && !busy
    $('run-all').disabled = !can
    const last = runsHere.find((r) => r.state === 'done')
    const failed = last !== undefined && last.counts !== undefined && last.counts.failed + last.counts.timedOut + last.counts.interrupted > 0
    $('run-failed').hidden = !failed
    $('run-failed').disabled = !can
    filterBox?.refresh()
  }

  function renderTree(empty) {
    const box = $('tree')
    if (tests === null || empty !== undefined) {
      box.replaceChildren(...(empty ? [el('p', { className: 'empty', text: empty })] : []))
      return
    }
    if (tests.length === 0) {
      box.replaceChildren(el('p', { className: 'empty', text: t('noTests') }))
      return
    }
    const shownNodes = tree.filter(nodes, { text: $('search').value, status: filterStatus })
    if (shownNodes.length === 0) {
      box.replaceChildren(el('p', { className: 'empty', text: t('noMatch') }))
      return
    }
    const rows = []
    const searching = $('search').value.trim() !== '' || filterStatus !== 'all'
    const walk = (list, lvl) => {
      for (const n of list) {
        rows.push(row(n, lvl))
        if (n.kind !== 'test' && (searching || !closed.has(n.id))) walk(n.children, lvl + 1)
      }
    }
    walk(shownNodes, 0)
    box.replaceChildren(...rows)
  }

  function row(n, lvl) {
    const isTest = n.kind === 'test'
    const r = el('div', { className: `t-row${isTest && n.key === selectedKey ? ' selected' : ''}${!isTest && closed.has(n.id) ? ' closed' : ''}` })
    r.style.paddingLeft = `${6 + lvl * 16}px`
    const shownTitle = n.kind === 'file' ? place(n.title) : n.title
    const name = el('button', { type: 'button', className: 'name', text: shownTitle, title: isTest ? n.path : shownTitle })
    if (!isTest) name.setAttribute('aria-expanded', String(!closed.has(n.id)))
    name.addEventListener('click', () => {
      if (isTest) {
        selectedKey = n.key
        attempt = 0
        renderTree()
        if (where.view === 'side') void openTab(n)
        else void renderDetail()
        return
      }
      if (closed.has(n.id)) closed.delete(n.id)
      else closed.add(n.id)
      renderTree()
    })
    if (isTest) r.append(statusIcon(n.status))
    else r.append(icon('down', 'chev'), ...(n.kind === 'file' ? [icon('file', 'file-ico')] : []))
    r.append(name)
    if (isTest && n.project !== undefined) r.append(el('span', { className: 'proj', text: n.project }))
    if (isTest && n.durationMs !== null && n.status !== 'skipped') r.append(el('span', { className: 'ms', text: tree.duration(n.durationMs) }))
    if (!isTest && n.status !== 'none') {
      const c = tree.counts(collect(n))
      const bad = c.failed + c.timedOut + c.interrupted
      r.append(el('span', { className: 'tally' }, [el('span', { className: bad > 0 ? 'st-failed' : 'st-passed', text: bad > 0 ? `${t('status.failed')} ${bad}` : `${t('status.passed')} ${c.passed + c.flaky}` })]))
    }
    const runLabel = t(n.kind === 'file' ? 'runFile' : n.kind === 'group' ? 'runGroup' : 'runTest')
    const play = el('button', { type: 'button', className: 'icon-btn run-one', title: runLabel, ariaLabel: runLabel, disabled: active !== null }, [icon('play')])
    play.addEventListener('click', () => void startRun(tree.runTarget(n)))
    r.append(play)
    return r
  }

  /** A file's or a group's tests with a result, for its tally. */
  function collect(n) {
    if (n.kind === 'test') return n.status === 'none' ? [] : [{ status: n.status }]
    return n.children.flatMap(collect)
  }

  // ---- The detail

  const pickedTest = () => {
    const n = selectedKey === null ? null : tree.find(nodes, selectedKey)
    return n === null ? null : tabs.testOf(n, { dir: folder.dir, file: place(n.file), runId: shown !== null && results !== null ? shown.runId : null })
  }
  /** The picked test's result in its tab, which the next test picked takes over. */
  async function openTab(n) {
    try {
      await bridge.panels.open({ key: tabs.KEY, title: n.title, hint: 'Playwright', data: pickedTest() })
    } catch (err) {
      showStatus(problem({ problem: 'failed', detail: String(err && err.message ? err.message : err) }))
    }
  }
  /** A test handed to the tab: shown, its first attempt first unless it is the same run of the same test. */
  function showTest(test) {
    if (where.test.key !== test.key || where.test.runId !== test.runId) attempt = 0
    where.test = test
    void renderDetail()
  }
  function onPage(m) {
    if (m === null || typeof m !== 'object') return
    if (where.view === 'tab') {
      const test = m.type === 'test' ? tabs.readTest(m.test) : null
      if (test !== null) {
        // The sidebar draws often: the same result again is no news
        if (JSON.stringify(test) === JSON.stringify(where.test)) return
        showTest(test)
        bridge.panels.update({ title: test.title, data: test }).catch(() => {})
      } else if (m.type === 'none') bus.postMessage({ type: 'shows', dir: where.test.dir, key: where.test.key })
      return
    }
    // The sidebar's view picks up the test the tab shows, when it has none of its own
    if (m.type !== 'shows' || selectedKey !== null || !folder || !folder.ok || folder.dir !== m.dir || tree.find(nodes, m.key) === null) return
    selectedKey = m.key
    renderTree()
    void renderDetail()
  }

  async function renderDetail() {
    const turn = ++detailTurn
    const box = $('detail')
    const n = where.view === 'tab' ? where.test : pickedTest()
    if (where.view === 'side') {
      if (n !== null) bus.postMessage({ type: 'test', test: n })
      else if (tests !== null) bus.postMessage({ type: 'none' })
      return
    }
    if (n === null) {
      box.replaceChildren(el('p', { className: 'empty', text: tests !== null && tests.length > 0 ? t('pickTest') : '' }))
      return
    }
    const parts = n.path.split(' › ')
    const head = [
      el('div', { className: 'crumbs', text: [n.file, ...parts.slice(0, -1)].join(' › ') }),
      el('h2', { text: n.title }),
      el('div', { className: 'meta' }, [
        el('span', { className: `st-pill ${n.status}` }, [statusIcon(n.status), el('span', { text: t(`status.${n.status}`) })]),
        el('code', { text: `${n.file}:${n.line}` }),
        ...(n.project !== undefined ? [el('span', { className: 'proj', text: n.project })] : []),
        ...(n.durationMs !== null && n.status !== 'skipped' ? [el('span', { text: tree.duration(n.durationMs) })] : [])
      ])
    ]
    const note = (key) => el('p', { className: 'note' }, [icon('info'), el('span', { text: t(key) })])
    if (n.runId === null || n.status === 'none' || n.status === 'skipped') {
      box.replaceChildren(...head, note(n.status === 'skipped' ? 'skippedNote' : 'notRunNote'))
      return
    }
    box.replaceChildren(...head, el('p', { className: 'empty', text: t('loading') }))
    const runId = n.runId
    const a = await call({ type: 'test', runId, key: n.key })
    if (turn !== detailTurn) return
    if (!a.ok) {
      box.replaceChildren(...head, el('p', { className: 'note warn', text: problem(a) }))
      return
    }
    const attempts = a.attempts
    const parts2 = [...head]
    if (n.status === 'flaky') parts2.push(note('flakyNote'))
    if (attempts.length > 1) {
      const tabs = el('nav', { className: 'tabs attempts', role: 'tablist' })
      attempts.forEach((x, i) => {
        const b = el('button', { type: 'button', role: 'tab', text: i === 0 ? t('attemptFirst') : t('attemptRetry', { n: i }), ariaSelected: String(i === attempt), tabIndex: i === attempt ? 0 : -1 })
        b.prepend(statusIcon(x.status === 'passed' ? 'passed' : x.status === 'skipped' ? 'skipped' : x.status === 'timedOut' ? 'timedOut' : 'failed'))
        b.addEventListener('click', () => {
          attempt = i
          void renderDetail()
        })
        tabs.append(b)
      })
      listbox.rove(tabs, '[role=tab]', { vertical: false, onMove: (b) => b.click() })
      parts2.push(tabs)
    }
    const x = attempts[Math.min(attempt, attempts.length - 1)]
    if (x.error === undefined && x.status === 'passed') parts2.push(note('attemptPassed'))
    if (x.error !== undefined) {
      if (x.error.file) parts2.push(el('div', { className: 'meta' }, [el('span', { text: t('at') }), el('code', { text: x.error.line ? `${x.error.file}:${x.error.line}` : x.error.file })]))
      parts2.push(el('pre', { className: 'view err', text: x.error.message }))
    }
    const shotsOf = x.attachments.filter((y) => y.kind === 'screenshot')
    if (shotsOf.length > 0) {
      parts2.push(el('div', { className: 'group-head', text: t('screenshots') }))
      const strip = el('div', { className: 'shots' })
      const viewer = el('div', { className: 'viewer', hidden: true })
      for (const s of shotsOf) {
        const img = el('img', { className: 'shot-img', alt: t('screenshotAlt', { n: s.index + 1 }) })
        const b = el('button', { type: 'button', className: 'shot', title: t('viewLarger') }, [img])
        b.addEventListener('click', () => {
          if (!img.src) return
          const big = el('img', { className: 'shot-big', src: img.src, alt: img.alt })
          const close = el('button', { type: 'button', className: 'ghost small', text: t('close') })
          close.addEventListener('click', () => {
            viewer.hidden = true
            b.focus()
          })
          viewer.replaceChildren(el('div', { className: 'viewer-head' }, [el('span', { className: 'grow', text: img.alt }), close]), big)
          viewer.hidden = false
          close.focus()
        })
        strip.append(b)
        void loadShot(runId, n.key, Math.min(attempt, attempts.length - 1), s.index).then(
          (src) => {
            if (src) img.src = src
            else b.replaceChildren(el('span', { className: 'small faint', text: t('shotGone') }))
          }
        )
      }
      parts2.push(strip, viewer)
    }
    const traceOf = x.attachments.find((y) => y.kind === 'trace')
    if (traceOf !== undefined) {
      const open = el('button', { type: 'button' }, [icon('trace'), el('span', { text: t('openTrace') })])
      open.addEventListener('click', async () => {
        open.disabled = true
        const r = await call({ type: 'trace', runId, key: n.key, attempt: Math.min(attempt, attempts.length - 1), index: traceOf.index })
        open.disabled = false
        showStatus(r.ok ? t('traceOpened') : problem(r))
      })
      parts2.push(el('div', { className: 'actions' }, [open]))
    }
    box.replaceChildren(...parts2)
  }

  /** A screenshot as a data: address, fetched from the Host code in pieces; null when it could not be read. */
  async function loadShot(runId, key, att, index) {
    const id = `${runId}|${key}|${att}|${index}`
    if (shots.has(id)) return shots.get(id)
    const pieces = []
    let offset = 0
    let type = 'image/png'
    while (offset !== null) {
      const a = await call({ type: 'shot', runId, key, attempt: att, index, offset })
      if (!a.ok) return null
      pieces.push(a.data)
      type = a.type
      offset = a.next
    }
    // Each piece is whole bytes in base64: decoded and joined, then one address
    const bytes = pieces.map((p) => Uint8Array.from(atob(p), (c) => c.charCodeAt(0)))
    const all = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0))
    let at = 0
    for (const b of bytes) {
      all.set(b, at)
      at += b.length
    }
    let bin = ''
    for (let i = 0; i < all.length; i += 0x8000) bin += String.fromCharCode(...all.subarray(i, i + 0x8000))
    const src = `data:${type};base64,${btoa(bin)}`
    shots.set(id, src)
    while (shots.size > SHOTS_KEPT) shots.delete(shots.keys().next().value)
    return src
  }

  // ---- The shown run, and the status line

  async function showRun(record) {
    shown = record
    results = null
    runsBox?.refresh()
    if (record.state !== 'running') {
      const all = []
      let offset = 0
      while (offset !== null) {
        const page = await call({ type: 'results', runId: record.runId, offset })
        if (!page.ok) break
        all.push(...page.items)
        offset = page.next
      }
      if (shown === record) results = all.length > 0 ? all : null
    }
    if (shown === record) {
      rebuild()
      renderStatus()
    }
  }

  function scopeLabel(r) {
    if (r.scope === 'target' && r.target) {
      const at = r.target.line ? `${place(r.target.file)}:${r.target.line}` : place(r.target.file)
      return r.target.project ? `${at} · ${r.target.project}` : at
    }
    return t(r.scope === 'failed' ? 'runFailed' : 'runAll')
  }

  function tallies(counts) {
    const out = []
    for (const s of ['passed', 'failed', 'timedOut', 'flaky', 'skipped', 'interrupted'])
      if (counts[s] > 0) out.push(el('span', { className: `st-${s}` }, [statusIcon(s), el('span', { text: `${t(`status.${s}`)} ${counts[s]}` })]))
    return el('span', { className: 'tallies' }, out)
  }

  function renderStatus() {
    $('run-spin').hidden = active === null
    $('run-cancel').hidden = active === null
    $('run-cancel').disabled = false
    $('run-note').hidden = active === null
    if (active !== null) {
      const p = active.progress
      $('status').replaceChildren(
        el('strong', { text: t(active.kind === 'install' ? 'installing' : 'running') }),
        // Playwright's counter passes its total while it retries (the real run showed 7 / 6)
        ...(p ? [el('span', { className: 'sep', text: '·' }), el('span', { text: t('runningCount', { done: Math.min(p.done, p.total), total: p.total }) })] : []),
        el('span', { className: 'sep', text: '·' }),
        el('span', { className: 'faint', text: elapsed(Date.now() - active.startedAt) })
      )
      return
    }
    const r = shown
    if (r === null) {
      showStatus(tests !== null && tests.length > 0 ? t('noRuns') : '')
      return
    }
    const bits = [el('span', { text: `${when(r.startedAt)} · ${scopeLabel(r)}` })]
    if (r.commit) bits.push(el('span', { className: 'sep', text: '·' }), el('span', {}, [el('span', { text: `${t('commit')} ` }), el('code', { text: r.commit.slice(0, 7) }), ...(r.dirty ? [el('span', { text: `, ${t('dirty')}` })] : [])]))
    if (r.commit && folder && folder.ok && folder.head && folder.head !== r.commit) bits.push(el('span', { className: 'older', title: t('olderTitle'), text: t('older') }))
    if (r.state === 'done' && r.counts) bits.push(tallies(r.counts))
    else bits.push(el('span', { className: r.state === 'cancelled' ? 'faint' : 'st-failed', text: r.problem ? problem({ problem: r.problem, detail: r.detail }) : t(`state.${r.state}`) }))
    $('status').replaceChildren(...bits)
  }

  function runOptions() {
    return runsHere.map((r) => ({
      label: `${when(r.startedAt)} · ${scopeLabel(r)}`,
      extra: [{ className: `sub ${r.state === 'done' && r.counts && r.counts.failed + r.counts.timedOut > 0 ? 'st-failed' : r.state === 'done' ? 'st-passed' : 'faint'}`, text: r.state === 'done' && r.counts ? (r.counts.failed + r.counts.timedOut > 0 ? `${t('status.failed')} ${r.counts.failed + r.counts.timedOut}` : `${t('status.passed')} ${r.counts.passed + r.counts.flaky}`) : t(`state.${r.state}`) }]
    }))
  }

  // ---- Running

  /** Before a run whose config sends tests outside this computer and its local network, the person says so. */
  async function confirmRemote(scope) {
    const reached = tree.awayAddresses(summary?.projects ?? null, scope)
    const away = [...new Set(reached.map((p) => p.baseURL))]
    if (away.length === 0) return true
    const kept = (await bridge.storage.get(`remote:${folder.key}`).catch(() => undefined)) ?? []
    if (Array.isArray(kept) && away.every((u) => kept.includes(u))) return true
    return new Promise((resolve) => {
      showCard({
        kind: 'warn',
        title: t('remoteTitle'),
        body: t('remoteBody'),
        items: reached.map((p) => ({ title: p.name, sub: p.baseURL })),
        check: t('remoteRemember'),
        actions: [
          {
            label: t('runAnyway'),
            primary: true,
            onClick: async (remember) => {
              clearCard()
              if (remember) await bridge.storage.set(`remote:${folder.key}`, [...new Set([...(Array.isArray(kept) ? kept : []), ...away])]).catch(() => {})
              resolve(true)
            }
          },
          {
            label: t('cancel'),
            onClick: () => {
              clearCard()
              resolve(false)
            }
          }
        ]
      })
    })
  }

  async function startRun(scope) {
    // A second click while the first is still asking or waiting for its answer starts nothing (the final review)
    if (active !== null || runAsked || !folder || !folder.ok) return
    runAsked = true
    try {
      await askAndRun(scope)
    } finally {
      runAsked = false
    }
  }

  async function askAndRun(scope, relisted = false) {
    if (!(await confirmRemote(scope))) return
    clearCard()
    const a = await call({ type: 'run', root, dir: folder.dir, ...scope })
    if (!a.ok) {
      showStatus(problem(a))
      if (a.problem === 'busy') void refresh()
      // The config changed since the list: list again, then go on with this run, its addresses asked about afresh
      if (a.problem === 'stale-list' && !relisted && (await list())) await askAndRun(scope, true)
      return
    }
    output = ''
    $('output').textContent = ''
    follow({ runId: a.runId, kind: 'test', dir: folder.dir, progress: null, startedAt: Date.now() })
  }

  /** Follows a run going on: one this page started, or one a status answer names (the page was opened again). */
  function follow(run) {
    const startedAt = run.startedAt ?? (st?.runs ?? []).find((r) => r.runId === run.runId)?.startedAt ?? Date.now()
    active = { runId: run.runId, kind: run.kind, dir: run.dir, progress: run.progress ?? null, startedAt }
    if (ticker === null) ticker = setInterval(renderStatus, 1000)
    renderStatus()
    renderToolbar()
    renderTree()
    // Its output so far, for a page that opened after it began
    void call({ type: 'output', runId: run.runId }).then((a) => {
      if (!a.ok || active === null || active.runId !== run.runId) return
      if (output === '') output = a.text
      if (a.progress) active.progress = a.progress
      $('output').textContent = output
      renderStatus()
    })
    track(run.runId, {
      output: (chunk) => {
        output = (output + chunk).slice(-OUTPUT_KEPT)
        if (!$('output-wrap').hidden) $('output').textContent = output
      },
      progress: (done, total) => {
        if (active !== null && active.runId === run.runId) active.progress = { done, total }
        renderStatus()
      },
      end: (s) => void ended(run, s)
    })
  }

  async function ended(run, s) {
    active = null
    if (ticker !== null) clearInterval(ticker)
    ticker = null
    $('output').textContent = output
    if (run.kind === 'install') {
      clearCard()
      // Not a whole refresh: listing again ended by writing the status line, over the sentence below (the real run)
      await reloadRuns()
      showStatus(s.ok ? t('installed') : t('installFailed', { detail: problem(s) }))
      return
    }
    await reloadRuns()
    if (s.browsersMissing) showBrowsersMissing(s.browsersMissing)
  }

  function showBrowsersMissing(missing) {
    const chromium = missing.browser === 'chromium'
    showCard({
      kind: 'err',
      title: t('browsersTitle'),
      paths: [missing.path],
      ...(chromium ? { body: t('browsersBody') } : { body: t('otherBrowserBody'), command: 'npx playwright install' }),
      actions: chromium ? [{ label: t('installChromium'), primary: true, onClick: () => void planInstall() }, { label: t('cancel'), onClick: () => clearCard() }] : []
    })
  }

  async function planInstall() {
    showStatus(t('loading'))
    const plan = await call({ type: 'installPlan', root, dir: folder.dir })
    if (!plan.ok) {
      showStatus(problem(plan))
      return
    }
    showStatus('')
    showCard({
      kind: 'plain',
      icon: 'save',
      title: t('installTitle'),
      items: plan.browsers.map((b) => ({ title: b.title, sub: b.folder })),
      body: t('installBody'),
      actions: [
        {
          label: t('install'),
          primary: true,
          onClick: async () => {
            const a = await call({ type: 'install', planId: plan.planId })
            if (!a.ok) {
              showStatus(problem(a))
              return
            }
            clearCard()
            output = ''
            follow({ runId: a.runId, kind: 'install', dir: folder.dir, progress: null, startedAt: Date.now() })
          }
        },
        { label: t('cancel'), onClick: () => clearCard() }
      ]
    })
  }

  // ---- Start

  function start() {
    folderBox = listbox.attach($('folder'), $('folder-list'), {
      options: () => folderOptions(),
      selected: () => {
        const i = folderOptions().findIndex((o) => o.dir === dir)
        return i < 0 ? 0 : i
      },
      onPick: (i) => {
        const o = folderOptions()[i]
        if (o.dir === null) showOther(true)
        else void openFolder(o.dir)
      }
    })
    filterBox = listbox.attach($('filter'), $('filter-list'), {
      options: () => {
        const c = tree.counts(results)
        const n = { all: tests ? tests.length : 0, failed: c.failed + c.timedOut + c.interrupted, passed: c.passed, skipped: c.skipped, flaky: c.flaky }
        return FILTERS.map((f) => ({ label: t(`filter.${f}`), extra: [{ className: 'sub', text: String(n[f]) }] }))
      },
      selected: () => FILTERS.indexOf(filterStatus),
      onPick: (i) => {
        filterStatus = FILTERS[i]
        $('filter-value').textContent = t(`filter.${filterStatus}`)
        renderTree()
      }
    })
    runsBox = listbox.attach($('runs'), $('runs-list'), {
      options: () => (runsHere.length > 0 ? runOptions() : [{ label: t('noRuns'), disabled: true, extra: [] }]),
      selected: () => runsHere.findIndex((r) => shown !== null && r.runId === shown.runId),
      onPick: (i) => {
        if (runsHere[i]) void showRun(runsHere[i])
      }
    })
    label()
    $('refresh').addEventListener('click', () => void refresh())
    $('other-use').addEventListener('click', () => void useOther())
    $('other-cancel').addEventListener('click', () => showOther(false))
    $('other-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void useOther()
      if (e.key === 'Escape') showOther(false)
    })
    $('run-all').addEventListener('click', () => void startRun({ scope: 'all' }))
    $('run-failed').addEventListener('click', () => void startRun({ scope: 'failed' }))
    $('run-cancel').addEventListener('click', () => {
      if (active === null) return
      $('run-cancel').disabled = true
      void call({ type: 'cancel', runId: active.runId })
    })
    $('search').addEventListener('input', () => renderTree())
    $('output-toggle').addEventListener('click', async () => {
      const open = $('output-wrap').hidden
      $('output-wrap').hidden = !open
      $('output-toggle').setAttribute('aria-expanded', String(open))
      if (!open) return
      if (active === null && shown !== null) {
        const a = await call({ type: 'output', runId: shown.runId })
        output = a.ok ? a.text : ''
      }
      $('output').textContent = output || t('noOutput')
    })
    listbox.rove($('tree'), 'button.name', { vertical: true, onMove: (b) => b.focus() })
    bridge.host.onMessage((m) => where.view !== 'tab' && onMessage(m))
    window.astera.context().then(
      async (ctx) => {
        lang = text.langOf(ctx && ctx.lang)
        t = text.translator(lang)
        root = ctx && ctx.project && typeof ctx.project.root === 'string' ? ctx.project.root : null
        const kept = await bridge.storage.get('dirs').catch(() => undefined)
        dirs = Array.isArray(kept) ? kept.filter((d) => typeof d === 'string').slice(0, DIRS_KEPT) : []
        where = tabs.placeOf(ctx)
        label()
        begin()
      },
      begin
    )
  }
  /** Draws the page for where it is, then reads what it shows: a tab reads its test's result alone. */
  function begin() {
    document.body.classList.add(`view-${where.view}`)
    $('app').hidden = false
    if (where.view !== 'both') {
      bus = new BroadcastChannel(`playwright-testing:${root}`)
      bus.onmessage = (e) => onPage(e.data)
    }
    if (where.view !== 'tab') {
      void refresh()
      return
    }
    // What a press here says goes under the result
    $('detail').after($('status'))
    bridge.panels.onOpen((tab) => {
      const test = tabs.readTest(tab.data)
      if (test === null) return
      showTest(test)
      bridge.panels.update({ data: test }).catch(() => {})
    })
    void renderDetail()
    bus.postMessage({ type: 'shows', dir: where.test.dir, key: where.test.key })
  }

  start()
})()
