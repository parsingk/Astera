// Docker Explorer's panel (PE-04). It runs in the panel's sandboxed guest: no Node, no network, no file. Everything it
// shows comes from the plugin's own Host code through window.astera.host.send (answers) and host.onMessage (a run's
// output and end); nothing changes a container or a Compose project until the person approves the exact command the
// Host code planned. The rules live in the DOM-free modules beside it (lib/, tested in Node); this file wires them to
// the page and is checked in the app on the hidden desktop. Text goes in with textContent. Agents (plugin agent tools
// design §3 to §5): the context shown is allowed for them with its switch, an action an agent asks for waits on a card
// here until the person runs or declines it, and a section lists what agents asked of the plugin in this project. Where
// the page is (plugin results in tabs, lib/view.js placeOf): the sidebar's view lists and acts, and a container picked
// there opens its details and log in a workbench tab of this same page; the panel's own tab draws both side by side.
'use strict'
;(() => {
  const { text, view, listbox } = globalThis.dockerExplorer
  const $ = (id) => document.getElementById(id)
  const bridge = window.astera

  /** How often this view renews the runs it started (the Host code stops one not renewed for 30 s). */
  const RENEW_MS = 10_000
  const STATS_MS = 5_000
  const ACTIVITY_MS = 15_000
  /** Posts that arrive for a run before its start answered, kept a moment. */
  const EARLY_KEPT = 50

  let lang = 'en'
  let t = text.translator(lang)
  const viewId = view.newViewId((n) => crypto.getRandomValues(new Uint8Array(n)))
  /** The open project's folder, and this computer's name as the Host code gives it. */
  let root = null
  let host = ''
  /** The last status answer. */
  let st = null
  let containers = []
  let images = []
  let projects = []
  const TABS = ['containers', 'images', 'compose']
  let tab = 'containers'
  /** The state filter's value (view.js STATES), and the listbox that picks it. */
  const STATES = ['running', 'exited', 'paused', 'all']
  let stateFilter = 'all'
  let stateBox = null
  let selected = null
  let detailTab = 'inspect'
  /** Where this page is drawn and, in a tab, the container it is of. */
  let place = { view: 'both', container: null }
  /** The plugin's other open pages: a tab hears that an action ended, which the sidebar ran. */
  const bus = new BroadcastChannel('docker-explorer')
  let logRun = null
  /** Bumped by each logs start and by leaving the logs: an answer to an older start is cancelled when it arrives. */
  let logGeneration = 0
  let logs = { lines: [], partial: '' }
  /** What the Host code dropped of this log so far, said in the note. */
  let droppedTotal = 0
  let statsTimer = null
  /** A container was just picked: bring its details into view once they are filled. */
  let reveal = false
  /** The action waiting for the person's approval: its plan, what it names, and which approval it is at. */
  let pending = null
  /** The run id of the newest approved action while it runs, which Cancel stops. */
  let action = null
  /** This view's runs, by id: what to do with their output and their end. */
  const runs = new Map()
  const early = new Map()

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
  const icon = (name) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('class', 'i')
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
    use.setAttribute('href', `#i-${name}`)
    svg.append(use)
    return svg
  }
  /** A container's state dot: running (and restarting) green, paused yellow, anything else an empty ring. */
  const dotOf = (state) => (state === 'running' || state === 'restarting' ? '' : state === 'paused' ? 'paused' : 'off')
  const ACTION_ICONS = { start: 'play', stop: 'stop', restart: 'restart' }

  /** One message to the Host code; a refusal by Astera itself (the plugin not running, too many calls) reads as a failure. */
  async function call(message) {
    try {
      const answer = await window.astera.host.send({ v: 1, ...message })
      return answer !== null && typeof answer === 'object' ? answer : { ok: false, problem: 'failed', detail: 'no answer' }
    } catch (err) {
      return { ok: false, problem: 'failed', detail: String(err && err.message ? err.message : err) }
    }
  }

  // ---- Text and messages

  function label() {
    document.documentElement.lang = lang
    for (const e of document.querySelectorAll('[data-text]')) e.textContent = t(e.dataset.text)
    for (const e of document.querySelectorAll('[data-label]')) e.setAttribute('aria-label', t(e.dataset.label))
    for (const e of document.querySelectorAll('[data-placeholder]')) e.setAttribute('placeholder', t(e.dataset.placeholder))
    for (const e of document.querySelectorAll('[data-title]')) {
      e.setAttribute('title', t(e.dataset.title))
      e.setAttribute('aria-label', t(e.dataset.title))
    }
    $('state-value').textContent = t(`state.${stateFilter}`)
    stateBox?.refresh()
  }

  const showStatus = (message) => {
    $('status').textContent = message
  }
  const showAlert = (message) => {
    $('alert-text').textContent = message
    $('alert').hidden = false
  }
  const clearAlert = () => {
    $('alert').hidden = true
  }
  const problem = (answer) => view.problemSentence(t, answer, host)
  const formatBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1048576).toFixed(1)} MiB`)

  // ---- Runs

  function onMessage(m) {
    if (m !== null && typeof m === 'object' && m.v === 1 && (m.type === 'agent.request' || m.type === 'agent.request-end')) {
      void loadAgentRequests()
      return
    }
    if (m === null || typeof m !== 'object' || m.v !== 1 || typeof m.runId !== 'string') return
    const run = runs.get(m.runId)
    if (run === undefined) {
      // Its start's answer may still be on its way
      const list = early.get(m.runId) ?? []
      if (list.length < EARLY_KEPT) list.push(m)
      early.set(m.runId, list)
      setTimeout(() => early.delete(m.runId), 5000)
      return
    }
    deliver(run, m)
  }

  function deliver(run, m) {
    if (m.type === 'run.output') run.output(typeof m.text === 'string' ? m.text : '', typeof m.dropped === 'number' ? m.dropped : 0)
    else if (m.type === 'run.end') {
      runs.delete(m.runId)
      run.end(m)
    }
  }

  function track(runId, handlers) {
    runs.set(runId, handlers)
    const waiting = early.get(runId)
    early.delete(runId)
    for (const m of waiting ?? []) if (runs.has(runId)) deliver(handlers, m)
  }

  function cancelRun(runId) {
    runs.delete(runId)
    void call({ type: 'cancel', runId })
  }

  /** Renews this view's runs, saying whether it is hidden; a run the Host code no longer has (the plugin restarted, or it
   *  ended and its end was lost) ends here too. */
  function renew() {
    if (runs.size === 0) return
    const sent = [...runs.keys()].slice(0, 50)
    void call({ type: 'renew', view: viewId, runIds: sent, hidden: document.visibilityState === 'hidden' }).then((a) => {
      if (!a.ok || !Array.isArray(a.alive)) return
      const alive = a.alive
      for (const runId of sent) if (!alive.includes(runId)) {
        const run = runs.get(runId)
        if (run === undefined) continue
        runs.delete(runId)
        run.end({ v: 1, type: 'run.end', runId, code: null, failure: 'cancelled' })
      }
    })
  }

  // ---- The header

  function renderHead() {
    const s = st
    if (s === null) return
    $('ctx-override').hidden = true
    if (s.ok) {
      $('ctx-name').textContent = s.context.name
      $('ctx-endpoint').textContent = s.context.endpoint
      $('ctx-where').textContent = s.context.local ? t('thisComputer', { host }) : t('otherComputer', { endpoint: s.context.endpoint })
      $('ctx-where').classList.toggle('remote', !s.context.local)
      $('ctx-versions').textContent = t('clientServer', { client: s.client, server: s.server ?? '?' })
      if (s.overriddenBy.length > 0) {
        $('ctx-override').textContent = t('overridden', { names: s.overriddenBy.join(', ') })
        $('ctx-override').hidden = false
      }
      if (s.problem !== undefined) showAlert(problem(s.problem))
      void renderAgentsRow()
    } else {
      $('agents-row').hidden = true
      $('ctx-name').textContent = ''
      $('ctx-endpoint').textContent = ''
      $('ctx-where').textContent = t('thisComputer', { host })
      $('ctx-where').classList.remove('remote')
      $('ctx-versions').textContent = ''
      showAlert(problem(s))
    }
  }

  async function refresh() {
    clearAlert()
    showStatus(t('loading'))
    st = await call({ type: 'status', ...(root !== null ? { root } : {}) })
    if (typeof st.hostname === 'string') host = st.hostname
    renderHead()
    showStatus('')
    // Every tab's count from the start, the shown tab first
    if (st.ok && st.server !== null) {
      await loadTab(tab)
      for (const other of TABS) if (other !== tab) await loadTab(other)
    } else renderCompose()
  }

  /** Every page of a list, each cut from the list the first page came from (its snapshot); when that list is gone the
   *  Host code starts over at 0, and so does this. Null when a page is refused (said in the alert). */
  async function loadList(what) {
    let items = []
    let offset = 0
    let snapshot = null
    for (let restarts = 0; ; ) {
      const a = await call({ type: 'list', what, offset, ...(snapshot !== null ? { snapshot } : {}), ...(root !== null ? { root } : {}) })
      if (!a.ok) {
        showAlert(problem(a))
        return null
      }
      if (offset !== 0 && a.offset === 0) {
        if (++restarts > 3) return items
        items = []
      }
      items.push(...a.items)
      snapshot = typeof a.snapshot === 'string' ? a.snapshot : null
      if (typeof a.next !== 'number') return items
      offset = a.next
    }
  }

  async function loadTab(which) {
    if (which === 'containers') {
      containers = (await loadList('containers')) ?? containers
      $('count-containers').textContent = String(containers.length)
      if (selected !== null) selected = containers.find((c) => c.id === selected.id) ?? null
      renderContainers()
      if (selected === null) showDetailEmpty()
    } else if (which === 'images') {
      images = (await loadList('images')) ?? images
      $('count-images').textContent = String(images.length)
      renderImages()
    } else {
      projects = (await loadList('projects')) ?? projects
      $('count-compose').textContent = String(projects.length)
      renderCompose()
    }
  }

  // ---- Tabs

  function showTab(which) {
    tab = which
    for (const name of TABS) {
      $(`tab-${name}`).setAttribute('aria-selected', String(name === which))
      // One Tab stop, on the tab picked; the arrows reach the others
      $(`tab-${name}`).tabIndex = name === which ? 0 : -1
      $(`pane-${name}`).hidden = name !== which
    }
    if (st !== null && st.ok && st.server !== null) void loadTab(which)
    else if (which === 'compose') renderCompose()
  }

  // ---- Containers

  const RUNNING = new Set(['running', 'restarting', 'paused'])

  function renderContainers() {
    const list = $('containers')
    list.replaceChildren()
    const shown = view.filterContainers(containers, { state: stateFilter, query: $('search').value })
    if (shown.length === 0) list.append(el('p', { className: 'note', text: t('noContainers') }))
    for (const g of view.groupByProject(shown)) {
      list.append(el('div', { className: 'group-head' }, [el('span', { className: 'grow', text: g.project ?? t('ungrouped') }), el('span', { text: String(g.items.length) })]))
      const ul = el('ul', { className: 'rows' })
      for (const c of g.items) {
        const li = el('li', { className: `row${selected !== null && c.id === selected.id ? ' selected' : ''}` })
        li.append(el('span', { className: `dot ${dotOf(c.state)}`, ariaHidden: 'true' }))
        li.append(el('button', { type: 'button', className: 'name', text: c.name, title: `${c.image} · ${c.status}`, onclick: () => select(c) }))
        li.append(el('span', { className: 'sub', text: c.status }))
        const acts = el('span', { className: 'acts' })
        for (const action of RUNNING.has(c.state) ? ['stop', 'restart'] : ['start'])
          acts.append(el('button', { type: 'button', className: 'icon-btn', title: t(action), ariaLabel: t(action), onclick: () => void askAction(action, { kind: 'container', id: c.id, name: c.name }, c.name) }, [icon(ACTION_ICONS[action])]))
        li.append(acts)
        ul.append(li)
      }
      list.append(ul)
    }
  }

  function showDetailEmpty() {
    stopDetail()
    $('detail-empty').hidden = false
    $('detail-body').hidden = true
  }

  function select(c) {
    if (place.view === 'side') {
      selected = c
      renderContainers()
      void openTab(c)
      return
    }
    if (selected === null || selected.id !== c.id) stopDetail()
    selected = c
    renderContainers()
    $('detail-empty').hidden = true
    $('detail-body').hidden = false
    $('detail-title').textContent = c.name
    reveal = true
    revealDetail()
    showDetail(detailTab)
  }

  /** A container's details and log in a tab of their own, under its name in this context. */
  async function openTab(c) {
    if (st === null || !st.ok) return
    clearAlert()
    const data = { context: st.context.name, endpoint: st.context.endpoint, id: c.id, name: c.name }
    try {
      await bridge.panels.open({ key: view.keyOf(data), title: c.name, hint: 'Docker', data })
    } catch (err) {
      showAlert(problem({ problem: 'failed', detail: String(err && err.message ? err.message : err) }))
    }
  }
  /** A tab's start: its container in the context docker uses now, shown as the tab was left. */
  async function startTab() {
    clearAlert()
    const want = place.container
    $('detail-empty').hidden = true
    st = await call({ type: 'status', ...(root !== null ? { root } : {}) })
    if (typeof st.hostname === 'string') host = st.hostname
    if (!st.ok || st.problem !== undefined) {
      showAlert(problem(st.ok ? st.problem : st))
      return
    }
    if (st.context.name !== want.context || st.context.endpoint !== want.endpoint) {
      showAlert(t('tabOtherContext', { name: want.context }))
      return
    }
    await findContainer()
  }
  /** Finds the tab's container again: after an action, or when the tab is asked for again. */
  async function findContainer() {
    const items = await loadList('containers')
    if (items === null) return
    containers = items
    const c = view.containerOf(items, place.container)
    if (c === null) {
      showDetailEmpty()
      $('detail-empty').hidden = true
      showAlert(t('tabGone', { name: place.container.name }))
      return
    }
    clearAlert()
    // A log being read goes on; what is shown once is shown as it is now
    if (selected !== null && selected.id === c.id && detailTab === 'logs') selected = c
    else select(c)
  }

  /** In the one-column layout (the narrow sidebar view; panel.css's 720 px) the details sit below the list: their top
   *  goes to the top on picking, and again once they are filled, since the page is only that long then. */
  function revealDetail() {
    if (reveal && window.matchMedia('(max-width: 719px)').matches) $('detail-body').scrollIntoView({ block: 'start' })
  }

  /** After the details' first content since a pick. */
  function revealed() {
    revealDetail()
    reveal = false
  }

  /** Ends what the detail area runs: a log run (one still starting too) and the stats refresh. */
  function stopDetail() {
    logGeneration++
    if (logRun !== null) cancelRun(logRun)
    logRun = null
    $('follow').checked = false
    stopStats()
  }

  function showDetail(which) {
    if (which !== 'logs') {
      logGeneration++
      if (logRun !== null) cancelRun(logRun)
      logRun = null
      $('follow').checked = false
    }
    detailTab = which
    // Follow and Clear belong to the logs: they sit at the right end of the detail tab row while it shows them
    $('log-tools').hidden = which !== 'logs'
    for (const name of ['inspect', 'logs', 'stats']) {
      $(`d-tab-${name}`).setAttribute('aria-selected', String(name === which))
      $(`d-tab-${name}`).tabIndex = name === which ? 0 : -1
      $(`d-${name}`).hidden = name !== which
    }
    stopStats()
    if (selected === null) return
    if (place.view === 'tab' && place.container.detail !== which) {
      // Kept with the tab, so it comes back on the same one after a restart
      place.container.detail = which
      bridge.panels.update({ data: place.container }).catch(() => {})
    }
    if (which === 'inspect') void loadInspect()
    else if (which === 'logs') void startLogs($('follow').checked)
    else startStats()
  }

  async function loadInspect() {
    const id = selected.id
    $('inspect-note').hidden = true
    $('inspect-text').textContent = t('loading')
    const a = await call({ type: 'inspect', id })
    if (selected === null || selected.id !== id) return
    if (!a.ok) {
      $('inspect-text').textContent = problem(a)
      revealed()
      return
    }
    $('inspect-text').textContent = a.text
    if (a.truncated) {
      $('inspect-note').textContent = t('inspectCut')
      $('inspect-note').hidden = false
    }
    revealed()
  }

  function renderLogs() {
    const pre = $('logs-text')
    const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 24
    const body = logs.lines.join('\n') + (logs.partial !== '' ? `${logs.lines.length > 0 ? '\n' : ''}${logs.partial}` : '')
    pre.textContent = body === '' ? t('logsEmpty') : body
    if (atEnd) pre.scrollTop = pre.scrollHeight
  }

  async function startLogs(follow) {
    const generation = ++logGeneration
    if (logRun !== null) cancelRun(logRun)
    logRun = null
    logs = { lines: [], partial: '' }
    droppedTotal = 0
    $('logs-note').hidden = true
    renderLogs()
    const id = selected.id
    const a = await call({ type: 'logs', view: viewId, id, follow })
    if (!a.ok) {
      if (generation !== logGeneration) return
      $('logs-note').textContent = problem(a)
      $('logs-note').hidden = false
      $('follow').checked = false
      return
    }
    // A newer start, another container or another tab since: this one is not wanted
    if (generation !== logGeneration || selected === null || selected.id !== id || detailTab !== 'logs') {
      cancelRun(a.runId)
      return
    }
    logRun = a.runId
    track(a.runId, {
      kind: 'logs',
      output(chunk, dropped) {
        if (dropped > 0) {
          droppedTotal += dropped
          // What came after the gap starts a line of its own
          if (logs.partial !== '') logs = view.appendLog(logs, '\n')
          $('logs-note').textContent = t('logsDropped', { size: formatBytes(droppedTotal) })
          $('logs-note').hidden = false
        }
        logs = view.appendLog(logs, chunk)
        renderLogs()
        revealed()
      },
      end(m) {
        if (logRun === m.runId) logRun = null
        if (follow) $('follow').checked = false
        if (m.failure !== undefined && m.failure !== 'cancelled') {
          $('logs-note').textContent = view.runEndSentence(t, m, 'docker logs')
          $('logs-note').hidden = false
        }
      }
    })
  }

  function stopStats() {
    if (statsTimer !== null) clearInterval(statsTimer)
    statsTimer = null
  }

  function startStats() {
    stopStats()
    const tick = async () => {
      if (tab !== 'containers' || detailTab !== 'stats' || selected === null || document.visibilityState !== 'visible') return
      const id = selected.id
      const a = await call({ type: 'stats', id })
      if (selected === null || selected.id !== id) return
      if (!a.ok) $('stats-text').textContent = problem(a)
      else if (a.items.length === 0 || !RUNNING.has(selected.state)) $('stats-text').textContent = t('statsNone')
      else {
        const s = a.items[0]
        $('stats-text').textContent = t('statsLine', { cpu: s.cpu, mem: s.memUsage, memPerc: s.memPerc, net: s.netIO, block: s.blockIO, pids: s.pids })
      }
      revealed()
    }
    $('stats-text').textContent = t('loading')
    void tick()
    statsTimer = setInterval(() => void tick(), STATS_MS)
  }

  // ---- Images

  function renderImages() {
    const body = $('images')
    body.replaceChildren()
    for (const i of images)
      body.append(el('tr', {}, [el('td', { text: `${i.repository}:${i.tag}` }), el('td', { text: i.id }), el('td', { text: i.size }), el('td', { text: i.created })]))
    $('images-empty').hidden = images.length > 0
  }

  // ---- Compose

  function renderCompose() {
    const files = $('compose-files')
    files.replaceChildren()
    const note = $('compose-note')
    const found = st !== null && Array.isArray(st.composeFiles) ? st.composeFiles : []
    if (root === null) note.textContent = t('noProject')
    else if (st !== null && st.projectHere === false) note.textContent = t('projectElsewhere', { host })
    else if (found.length === 0) note.textContent = t('composeNone')
    else note.textContent = ''
    note.hidden = note.textContent === ''
    for (const file of found) {
      const li = el('li', { className: 'row' }, [icon('file'), el('span', { className: 'file', text: file, title: file })])
      for (const action of ['up', 'down'])
        li.append(el('button', { type: 'button', className: 'ghost small', text: t(action), onclick: () => void askAction(action, { kind: 'file', file }, file) }))
      files.append(li)
    }
    const list = $('compose-projects')
    list.replaceChildren()
    for (const p of projects) {
      const li = el('li', { className: 'row' }, [el('span', { className: 'file', text: p.name, title: p.configFiles.join('\n') }), el('span', { className: 'sub', text: p.status })])
      if (p.inProject) li.append(el('span', { className: 'badge', text: t('thisProject') }))
      const target = { kind: 'project', name: p.name, configFiles: p.configFiles }
      if (p.configFiles.length > 0) li.append(el('button', { type: 'button', className: 'ghost small', text: t('up'), onclick: () => void askAction('up', target, p.name) }))
      li.append(el('button', { type: 'button', className: 'ghost small', text: t('down'), onclick: () => void askAction('down', target, p.name) }))
      list.append(li)
    }
    $('compose-projects-empty').hidden = projects.length > 0 || tab !== 'compose'
  }

  // ---- Actions: plan, approve (twice for another computer), run

  async function askAction(action, target, name) {
    clearAlert()
    const a = await call({ type: 'plan', action, target, root })
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    pending = { plan: a.plan, name, stage: 1 }
    renderAsk()
  }

  function renderAsk() {
    const p = pending
    if (p === null) {
      $('ask').hidden = true
      return
    }
    const second = p.stage === 2
    const endpoint = p.plan.context.endpoint
    $('ask-title').textContent = second ? t('remoteTitle', { endpoint }) : t('approveTitle')
    $('ask-command').textContent = p.plan.command
    $('ask-context').textContent = t('approveContext', { name: p.plan.context.name, endpoint })
    $('ask-effect').textContent = view.effectSentence(t, p.plan.effect, p.name)
    $('ask-run').textContent = second ? t('remoteRun', { endpoint }) : t('approveRun')
    $('ask').hidden = false
    // On Cancel: a held or doubled Enter must not run a Down the moment its plan arrives
    $('ask-cancel').focus()
  }

  async function approve() {
    const p = pending
    if (p === null) return
    if (p.plan.remote && p.stage === 1) {
      p.stage = 2
      renderAsk()
      return
    }
    pending = null
    renderAsk()
    await runAction(p.plan)
  }
  /** Runs an approved plan, the person's or an agent's: its output under the status line, its end said. */
  async function runAction(plan) {
    const a = await call({ type: 'act', view: viewId, planId: plan.id })
    if (!a.ok) {
      showAlert(problem(a))
      if (a.problem === 'context-changed') void refresh()
      return
    }
    const command = plan.command
    const effect = plan.effect
    const out = $('run-output')
    let output = { lines: [], partial: '' }
    out.textContent = ''
    out.hidden = false
    showStatus(t('running', { command }))
    // Cancel is for the newest action: the Host code ends its process tree, and its end comes as any run's does
    action = a.runId
    $('run-spin').hidden = false
    $('run-cancel').hidden = false
    $('run-cancel').disabled = false
    track(a.runId, {
      kind: 'action',
      output(chunk) {
        output = view.appendLog(output, chunk)
        out.textContent = [...output.lines.slice(-200), output.partial].join('\n')
        out.scrollTop = out.scrollHeight
      },
      end(m) {
        if (action === m.runId) {
          action = null
          $('run-spin').hidden = true
          $('run-cancel').hidden = true
        }
        // After the refresh, which says it is reading and then clears the line
        const sentence = m.failure === 'cancelled' && effect === 'up' ? t('upCancelled') : view.runEndSentence(t, m, command)
        void refresh().then(() => showStatus(sentence))
        bus.postMessage({ type: 'changed' })
        // The agent's call is recorded once the plugin answered it
        if (plan.agentRequest !== undefined) setTimeout(() => void loadActivity(), 1500)
      }
    })
  }

  function decline() {
    pending = null
    renderAsk()
  }

  // ---- Agents: the switch for the context shown, an action an agent asked for (Decline or Run), what agents asked

  /** Allow AI agents for the context shown, kept with its endpoint; a warning when that is another computer. */
  async function renderAgentsRow() {
    const s = st
    $('agents-row').hidden = !(s !== null && s.ok)
    if (s === null || !s.ok) return
    $('agents-remote').hidden = s.context.local
    $('agents-remote').textContent = t('agentsRemote', { endpoint: s.context.endpoint })
    const a = await call({ type: 'agents.allowed' })
    const list = a.ok && Array.isArray(a.contexts) ? a.contexts : []
    $('agents-allow').checked = list.some((x) => x.name === s.context.name && x.endpoint === s.context.endpoint)
  }
  async function setAgents(on) {
    const s = st
    if (s === null || !s.ok) return
    $('agents-allow').disabled = true
    const a = await call({ type: 'agents.allow', context: s.context.name, endpoint: s.context.endpoint, on })
    $('agents-allow').disabled = false
    if (!a.ok) {
      showAlert(problem(a))
      if (a.problem === 'context-changed') void refresh()
    }
    void renderAgentsRow()
  }

  /** The cards shown, by request id: a card stays in place (and keeps the focus) while it waits. */
  const requestCards = new Map()
  const vendorName = (v) => ({ claude: 'Claude', codex: 'Codex' })[v] ?? String(v ?? '')
  /** A time today as hours and minutes, another day with its date. */
  function whenOf(ms) {
    const d = new Date(ms)
    if (d.toDateString() === new Date().toDateString()) return d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })
    return d.toLocaleString(lang, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }
  function requestCard(r) {
    const by = r.agent === null ? t('agentOwnTerminal') : `${r.agent.name} · ${vendorName(r.agent.vendor)}`
    const decline = el('button', { type: 'button', text: t('agentDecline') })
    const runButton = el('button', { type: 'button', className: 'primary', text: t('agentRun') })
    let stage = 1
    decline.addEventListener('click', () => void declineRequest(r.id))
    runButton.addEventListener('click', () => {
      // Another computer asks twice, as the panel's own approval does
      if (r.remote && stage === 1) {
        stage = 2
        runButton.textContent = t('remoteRun', { endpoint: r.endpoint })
        decline.focus()
        return
      }
      void runRequest(r)
    })
    const card = el('section', { className: 'card agent', ariaLabel: t('agentActionTitle') }, [
      el('div', { className: 'card-title' }, [el('span', { className: 'agent-pill', text: t('agentPill') }), el('span', { text: t('agentActionTitle') })]),
      el('dl', { className: 'meta' }, [
        el('dt', { text: t('agentBy') }),
        el('dd', { text: by }),
        el('dt', { text: t('agentTarget') }),
        el('dd', { text: r.target }),
        el('dt', { text: t('agentContext') }),
        el('dd', { text: `${r.context} (${r.endpoint})` })
      ]),
      el('pre', { text: r.command }),
      el('p', { className: 'small', text: view.effectSentence(t, r.action, r.target) }),
      ...(r.remote ? [el('p', { className: 'note warn small', text: t('remoteTitle', { endpoint: r.endpoint }) })] : []),
      el('p', { className: 'note faint small', text: t('agentNote', { time: whenOf(r.expiresAt) }) }),
      el('div', { className: 'actions' }, [decline, runButton])
    ])
    return { card, decline }
  }
  async function loadAgentRequests() {
    if (place.view === 'tab') return
    const a = await call({ type: 'agent.pending' })
    if (!a.ok) return
    const requests = Array.isArray(a.requests) ? a.requests : []
    const box = $('agent-requests')
    for (const [id, c] of requestCards)
      if (!requests.some((r) => r.id === id)) {
        c.card.remove()
        requestCards.delete(id)
      }
    const fresh = []
    for (const r of requests)
      if (!requestCards.has(r.id)) {
        const c = requestCard(r)
        requestCards.set(r.id, c)
        box.append(c.card)
        fresh.push(c)
      }
    box.hidden = requestCards.size === 0
    // A new card takes the focus on Decline only in a panel where nothing has it (one just opened): a held Enter then
    // declines, never runs it, and nothing the person is doing moves under the pointer
    const idle = document.activeElement === null || document.activeElement === document.body
    if (fresh.length > 0 && idle) fresh[0].decline.focus()
  }
  async function declineRequest(id) {
    await call({ type: 'agent.decline', id })
    void loadAgentRequests()
  }
  async function runRequest(r) {
    clearAlert()
    const a = await call({ type: 'plan', agentRequest: r.id })
    void loadAgentRequests()
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    await runAction(a.plan)
  }

  /** What agents asked of the plugin in this project, newest first, as Astera recorded each call. */
  async function loadActivity() {
    if (place.view === 'tab') return
    let calls
    try {
      calls = (await bridge.agentCalls()).calls
    } catch {
      $('activity').hidden = true
      return
    }
    const list = Array.isArray(calls) ? calls : []
    $('activity').hidden = false
    $('activity-empty').hidden = list.length > 0
    $('activity-list').replaceChildren(
      ...list.map((c) =>
        el('li', {}, [
          el('div', { className: 'activity-head' }, [
            el('span', { className: 'faint', text: whenOf(c.at) }),
            el('span', { text: c.agent === null ? t('agentOwnTerminal') : `${c.agent} · ${vendorName(c.vendor)}` }),
            el('code', { text: c.tool }),
            el('span', { className: `outcome ${c.outcome}`, text: t(`outcome.${c.outcome}`) })
          ]),
          el('div', { className: 'activity-summary', text: c.summary })
        ])
      )
    )
  }

  // ---- Start

  function start() {
    stateBox = listbox.attach($('state'), $('state-list'), {
      options: () => STATES.map((x) => ({ label: t(`state.${x}`) })),
      selected: () => STATES.indexOf(stateFilter),
      onPick: (i) => {
        stateFilter = STATES[i]
        $('state-value').textContent = t(`state.${stateFilter}`)
        renderContainers()
      }
    })
    label()
    $('refresh').addEventListener('click', () => void refresh())
    for (const name of TABS) $(`tab-${name}`).addEventListener('click', () => showTab(name))
    listbox.rove($('main-tabs'), '[role=tab]', { vertical: false, onMove: (b) => showTab(b.id.slice('tab-'.length)) })
    for (const name of ['inspect', 'logs', 'stats']) $(`d-tab-${name}`).addEventListener('click', () => showDetail(name))
    listbox.rove($('detail-tabs'), '[role=tab]', { vertical: false, onMove: (b) => showDetail(b.id.slice('d-tab-'.length)) })
    $('search').addEventListener('input', renderContainers)
    $('follow').addEventListener('change', () => {
      if (selected === null) return
      if ($('follow').checked) void startLogs(true)
      else if (logRun !== null) {
        cancelRun(logRun)
        logRun = null
      }
    })
    $('logs-clear').addEventListener('click', () => {
      logs = { lines: [], partial: '' }
      renderLogs()
    })
    $('run-cancel').addEventListener('click', () => {
      if (action === null) return
      $('run-cancel').disabled = true
      void call({ type: 'cancel', runId: action })
    })
    $('agents-allow').addEventListener('change', () => void setAgents($('agents-allow').checked))
    $('activity-load').addEventListener('click', () => void loadActivity())
    $('activity-fold').addEventListener('click', () => {
      const open = $('activity-body').hidden
      $('activity-body').hidden = !open
      $('activity-fold').setAttribute('aria-expanded', String(open))
    })
    // Agents read at any time: the list is read again while the panel is in view, and when it gets the focus
    setInterval(() => {
      if (document.visibilityState === 'visible') void loadActivity()
    }, ACTIVITY_MS)
    window.addEventListener('focus', () => void loadActivity())
    $('ask-run').addEventListener('click', () => void approve())
    $('ask-cancel').addEventListener('click', decline)
    $('ask').addEventListener('keydown', (e) => {
      if (e.key === 'Escape') decline()
    })
    bridge.host.onMessage(onMessage)
    setInterval(renew, RENEW_MS)
    document.addEventListener('visibilitychange', () => {
      // Hidden, this view's timers may soon wake once a minute: the Host code keeps its log runs longer for that
      renew()
      if (document.visibilityState === 'visible' && detailTab === 'stats' && statsTimer !== null) startStats()
    })
    // A log follow ends with the page; an approved action runs to its end (the Host code does not lease actions)
    window.addEventListener('pagehide', () => {
      for (const [runId, run] of [...runs]) if (run.kind === 'logs') cancelRun(runId)
    })
    window.astera.context().then(
      (ctx) => {
        lang = text.langOf(ctx && ctx.lang)
        t = text.translator(lang)
        root = ctx && ctx.project && typeof ctx.project.root === 'string' ? ctx.project.root : null
        place = view.placeOf(ctx)
        label()
        begin()
      },
      begin
    )
  }
  /** Draws the page for where it is, then reads what it shows. */
  function begin() {
    document.body.classList.add(`view-${place.view}`)
    $('app').hidden = false
    if (place.view === 'tab') {
      detailTab = place.container.detail
      bridge.panels.onOpen(() => {
        // Astera now keeps what the sidebar said: the detail tab shown is kept again
        bridge.panels.update({ data: place.container }).catch(() => {})
        void (selected === null ? startTab() : findContainer())
      })
      bus.onmessage = () => void (selected === null ? startTab() : findContainer())
      void startTab()
      return
    }
    void refresh()
    void loadAgentRequests()
    void loadActivity()
  }

  start()
})()
