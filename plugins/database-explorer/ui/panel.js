// Database Explorer's panel (PE-05). It runs in the panel's sandboxed guest: no Node and no network. Connections are
// made by the plugin's own Host code, reached through window.astera.host.send (answers) and host.onMessage (a job's end,
// an open transaction); the broker is used only to pick a CA file, to write the file Save for agent makes, and to put
// copied rows on the clipboard. Profiles and the statement history are kept in the panel's storage, per project; a
// password goes once to the Host code, which keeps it in the plugin's secret store, and the field is emptied. The page
// draws from the theme Astera hands it (plugin panel theme design): the connection picker atop the left sidebar, the
// schema list under it, the statement and the result beside them. The rules live in the DOM-free modules beside it (lib/,
// tested in Node); this file wires them to the page and is checked in the app on the hidden desktop. Text goes in with
// textContent. Agents (plugin agent tools design §3 to §5): a connection is allowed for them in its form, a write an
// agent asks for waits on a card here until the person runs or declines it, and the sidebar lists what agents asked of
// the plugin in this project. Where the page is (plugin results in tabs, lib/tabs.js): the sidebar's view picks, and a
// table's rows, its structure (structure.js), a statement, an export, an import, a Redis's keys and an agent's write each
// open as a workbench tab of this same page, which draws only that; the panel's own tab draws it all.
'use strict'
;(() => {
  const { text, profiles, grid, context, listbox, copy, schemaFile, tabs, structure, structureTab } = globalThis.databaseExplorer
  const $ = (id) => document.getElementById(id)
  const bridge = window.astera

  const RENEW_MS = 10_000
  const ACTIVITY_MS = 15_000
  const TX_MAX_S = 120
  const CELL_MAX = 1024 * 1024
  const EARLY_KEPT = 50
  const KINDS = ['mysql', 'postgres', 'redis']
  const TLS = ['verify', 'off']
  const SVG = 'http://www.w3.org/2000/svg'

  let lang = 'en'
  let t = text.translator(lang)
  const random = (n) => crypto.getRandomValues(new Uint8Array(n))
  const viewId = profiles.newId(random) + profiles.newId(random)
  /** Where this page is drawn and, in a tab, what it is for; the statement that tab starts with. */
  let place = { view: 'both', what: null }
  let firstSql = ''
  let keepTimer = null
  /** A tab that has not finished starting: asked for again meanwhile, it does not start twice. */
  let starting = true
  let startup = Promise.resolve()
  /** The plugin's other open pages (the sidebar's view and its tabs): told when one changes what another shows. */
  const bus = new BroadcastChannel('database-explorer')
  let projectKeyNow = 'none'
  let K = profiles.keys(projectKeyNow)
  let list = []
  /** The profile picked, whether it is connected, and the one in the form (a copy, saved on Save). */
  let current = null
  /** Counts the picks (and the deletion of the picked one): an answer that was on its way is dropped when it changed.
   *  `current` itself is swapped for a fresh object whenever the profiles are read again, so objects cannot be compared. */
  let picks = 0
  let connected = false
  let editing = null
  let formKind = 'mysql'
  let formTls = 'verify'
  let tlsTouched = false
  let mode = 'read'
  /** This view's jobs (a statement, a transaction), by id: what to do when they end. */
  const jobs = new Map()
  const early = new Map()
  let statementJob = null
  let tx = null
  /** The result shown: its id, columns, rows on the page, where pages start, and whether it was cut. */
  let result = null
  let schemaState = { database: null, table: null, columns: null, indexes: null }
  let lastPlan = ''
  let pendingPlan = null
  let confirmAction = null
  let agentHandle = null
  let redisCursor = '0'
  let redisSkip = 0
  let history = []
  /** The rows of this page picked for a copy, the row clicked last, the format, and a copy loaded and waiting for one
   *  more press (its loading outlasted the click it came from). */
  let picked = []
  let lastPick = null
  let copyFormat = copy.FORMATS[0]
  let pendingCopy = null
  let copyBusy = false
  let copyFlash = null
  let pickerBox = null
  let kindBox = null
  let tlsBox = null
  /** Export (schema export and import design): the database it is of, the tables chosen, the file kept by the Host
   *  code, the job building it, a Save's file, and a copy loaded and waiting for one more press. */
  let exportState = null
  let exportJob = null
  let exportHandle = null
  let exportTimer = null
  let exportPending = null
  let exportBusy = false
  /** Import: the file sent and its plan, the import this view follows (or found by import.status), the target list. */
  let importState = null
  let importShown = null
  let targetBox = null
  let restHandle = null
  let restPending = null
  let restBusy = false
  let treeMenuFor = null
  /** An agent's tab: the person ran its request here, so its leaving the waiting ones is no news. */
  let requestTaken = false

  const el = (tag, props = {}, children = []) => {
    const e = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') e.textContent = v
      else if (k.startsWith('aria') || k === 'title' || k === 'role') e.setAttribute(k === 'ariaLabel' ? 'aria-label' : k.replace(/^aria([A-Z])/, (_, c) => `aria-${c.toLowerCase()}`), v)
      else e[k] = v
    }
    e.append(...children)
    return e
  }
  /** One of the page's icons (the sprite in index.html). */
  const icon = (name, className = '') => {
    const svg = document.createElementNS(SVG, 'svg')
    svg.setAttribute('class', `i ${className}`.trim())
    const use = document.createElementNS(SVG, 'use')
    use.setAttribute('href', `#i-${name}`)
    svg.append(use)
    return svg
  }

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
    for (const e of document.querySelectorAll('[data-title]')) {
      e.setAttribute('title', t(e.dataset.title))
      e.setAttribute('aria-label', t(e.dataset.title))
    }
    renderPicker()
    renderFormChoices()
    renderAgentsBox()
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
  /** A refusal or a job's end in words. */
  function problem(a) {
    const key = `problem.${a.problem ?? a.failure}`
    const params = { detail: a.detail ?? '' }
    if (a.failure === 'cancelled' && a.detail === 'lease') return t('problem.lease')
    return t(key) === key ? t('problem.failed', params) : t(key, params)
  }
  const bridgeError = (err) => {
    const code = text.codeOf(err)
    const key = `err.${code}`
    return t(key) === key ? t('failedCode', { code, reason: String(err && err.message ? err.message : err) }) : t(key)
  }

  /** A button that opens a menu of its own (history, the copy format): the arrows move through it, Escape or a click
   *  outside closes it, and a focus that was in it goes back to the button. */
  function popover(button, menu, build) {
    const close = () => {
      const inside = menu.contains(document.activeElement)
      menu.hidden = true
      button.setAttribute('aria-expanded', 'false')
      if (inside) button.focus()
    }
    listbox.rove(menu, 'button', { vertical: true })
    button.addEventListener('click', (e) => {
      e.stopPropagation()
      if (!menu.hidden) return close()
      build(close)
      menu.hidden = false
      button.setAttribute('aria-expanded', 'true')
      menu.querySelector('button')?.focus()
    })
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close()
    })
    document.addEventListener('mousedown', (e) => {
      if (!menu.hidden && !menu.contains(e.target) && !button.contains(e.target)) close()
    })
    return close
  }

  // ---- Jobs: a statement or a transaction, renewed while this view lives

  function onMessage(m) {
    if (m === null || typeof m !== 'object' || m.v !== 1) return
    if (m.type === 'agent.request' || m.type === 'agent.request-end') {
      void loadAgentRequests()
      return
    }
    const id = m.type === 'tx.open' ? m.txId : m.jobId
    if (typeof id !== 'string') return
    const job = jobs.get(id)
    if (job === undefined) {
      const kept = early.get(id) ?? []
      if (kept.length < EARLY_KEPT) kept.push(m)
      early.set(id, kept)
      setTimeout(() => early.delete(id), 5000)
      return
    }
    deliver(id, job, m)
  }
  function deliver(id, job, m) {
    if (m.type === 'tx.open') job.open?.(m)
    else if (m.type === 'import.progress' || m.type === 'structure.progress') job.progress?.(m)
    else if (m.type === 'job.end') {
      jobs.delete(id)
      job.end(m)
    }
  }
  function track(id, handlers) {
    jobs.set(id, handlers)
    const waiting = early.get(id) ?? []
    early.delete(id)
    for (const m of waiting) if (jobs.has(id)) deliver(id, handlers, m)
  }
  /** Renews this view's jobs, saying whether it is hidden; a job the Host code no longer has ends here too. */
  function renew() {
    if (jobs.size === 0) return
    const sent = [...jobs.keys()].slice(0, 50)
    void call({ type: 'renew', view: viewId, jobIds: sent, hidden: document.visibilityState === 'hidden' }).then((a) => {
      if (!a.ok || !Array.isArray(a.alive)) return
      const alive = a.alive
      for (const id of sent) if (!alive.includes(id)) {
        const job = jobs.get(id)
        if (job === undefined) continue
        jobs.delete(id)
        // An import is never cancelled by Astera's side: its end went to another view, and its record says how it ended
        if (job.lost) job.lost()
        else job.end({ v: 1, type: 'job.end', jobId: id, failure: 'cancelled' })
      }
    })
  }

  // ---- Profiles: the picker atop the sidebar, new, edit and delete on its title row

  async function loadProfiles() {
    list = profiles.readProfiles(await bridge.storage.get(K.profiles))
    if (current !== null) {
      current = list.find((p) => p.id === current.id) ?? null
      // Marked production in another view while this one had it picked
      if (current !== null) {
        $('mode-write').hidden = current.production
        const shown = tabs.parts(place, current.kind)
        // A structure's tab says it in its own words, and closes its fields
        $('production-banner').hidden = !current.production || shown.structure
        if (shown.structure) void startup.then(() => editor.connection(current))
        if (current.production && mode === 'write') setMode('read')
      } else if (place.view === 'tab') {
        // Deleted in the sidebar: the tab has nothing left to ask
        connected = false
        renderCurrent()
        showAlert(t('tabNoProfile'))
      }
    }
    renderPicker()
    renderTabConn()
  }
  async function saveProfiles() {
    await bridge.storage.set(K.profiles, list)
    bus.postMessage({ type: 'profiles' })
  }
  /** The picker's face (the picked connection, its kind and whether it is production and connected) and its list. */
  function renderPicker() {
    const p = current
    $('conn-picked').textContent = p === null ? t('noProfilePicked') : p.name
    $('conn-badge').hidden = p === null || !p.production
    $('conn-kind').hidden = p === null
    $('conn-kind').textContent = p === null ? '' : t(`kind.${p.kind}`)
    $('conn-dot').className = `dot${p !== null && connected ? '' : ' off'}`
    $('edit-profile').disabled = p === null
    $('delete-profile').disabled = p === null
    $('no-profiles').hidden = list.length > 0
    pickerBox?.refresh()
  }

  /** A tab's connection: whether it is connected, its name and the database the tab is of. */
  function renderTabConn() {
    if (place.view !== 'tab') return
    const p = current
    $('tab-conn').hidden = p === null
    if (p === null) return
    $('tab-dot').className = `dot${connected ? '' : ' off'}`
    $('tab-name').textContent = p.name
    $('tab-badge').hidden = !p.production
    const database = String(place.what.database ?? p.database)
    $('tab-database').hidden = database === ''
    $('tab-database').textContent = database
  }

  function openForm(p) {
    editing = JSON.parse(JSON.stringify(p))
    tlsTouched = false
    formKind = editing.kind
    formTls = editing.tls
    $('f-name').value = editing.name
    $('f-host').value = editing.host
    $('f-port').value = String(editing.port)
    $('f-database').value = String(editing.database)
    $('f-user').value = editing.user
    $('f-production').checked = editing.production
    $('f-agents').checked = editing.agents === true
    renderAgentsBox()
    $('f-error').hidden = true
    $('password').value = ''
    $('saved-note').hidden = true
    $('forget-password').hidden = true
    renderFormChoices()
    renderFormNotes()
    $('form').hidden = false
    void refreshPasswordState()
    $('f-name').focus()
  }
  function renderFormChoices() {
    $('f-kind-value').textContent = t(`kind.${formKind}`)
    $('f-tls-value').textContent = t(`tls.${formTls}`)
    kindBox?.refresh()
    tlsBox?.refresh()
  }
  function readForm() {
    const kind = formKind
    const port = Number($('f-port').value)
    const db = $('f-database').value
    return profiles.withAgents(
      {
        ...editing,
        kind,
        name: $('f-name').value.trim(),
        host: $('f-host').value.trim(),
        port: Number.isInteger(port) ? port : NaN,
        database: kind === 'redis' ? (db.trim() === '' ? 0 : Number(db)) : db,
        user: $('f-user').value,
        tls: formTls,
        production: $('f-production').checked
      },
      $('f-agents').checked
    )
  }
  /** Allow AI agents: off and disabled while the form says production (plugin agent tools design §4). */
  function renderAgentsBox() {
    const production = $('f-production').checked
    // Agents use their own project's connections: a panel opened with no project has none for them
    if (production || projectKeyNow === 'none') $('f-agents').checked = false
    $('f-agents').disabled = production || projectKeyNow === 'none'
    $('f-agents-note').textContent = production ? t('agentsProduction') : projectKeyNow === 'none' ? t('agentsNoProject') : t('agentsNote')
  }
  function renderFormNotes() {
    const draft = readForm()
    $('f-database-label').textContent = t(draft.kind === 'redis' ? 'databaseRedis' : 'database')
    const note = $('f-tls-note')
    note.hidden = draft.tls !== 'off'
    note.textContent = profiles.isLoopback(draft.host) ? t('tlsOffLocal') : t('tlsOffRemote')
    $('f-ca-state').textContent = editing && editing.ca !== undefined ? t('caSet') : ''
    $('f-clear-ca').hidden = !(editing && editing.ca !== undefined)
  }
  async function saveForm() {
    const draft = readForm()
    if (draft.ca === undefined) delete draft.ca
    const v = profiles.validate(draft)
    if (!v.ok) {
      $('f-error').textContent = t(`field.${v.field}`)
      $('f-error').hidden = false
      return
    }
    $('f-error').hidden = true
    // The list kept now, read again: the sidebar and a tab may both have changed it since this view read it
    try {
      list = profiles.upsert(profiles.readProfiles(await bridge.storage.get(K.profiles)), draft)
      await saveProfiles()
    } catch (err) {
      // Astera's store refused it (a project's connections are kept in one entry of at most 64 KiB)
      showAlert(bridgeError(err))
      return
    }
    editing = JSON.parse(JSON.stringify(draft))
    renderPicker()
    if (!(await savePassword())) return
    $('form').hidden = true
    const reconnect = profiles.reconnectsAfterSave(current, connected, draft.id)
    // The Host's pool ignores the password: close the connection first, so the reconnect tries what was just saved
    if (reconnect) await call({ type: 'disconnect', profileId: draft.id })
    await pick(draft, reconnect)
    if (reconnect) $(connected ? 'disconnect' : 'connect').focus()
    else {
      $('saved-note-text').textContent = t('profileSaved', { name: draft.name })
      $('saved-note').hidden = false
      $('connect').focus()
    }
  }
  async function refreshPasswordState() {
    if (editing === null) return
    const a = await call({ type: 'secret.has', profileId: editing.id })
    $('password-state').textContent = a.ok && a.has ? t('passwordSet') : t('passwordNone')
    $('forget-password').hidden = !(a.ok && a.has)
  }
  async function savePassword() {
    if (editing === null || $('password').value === '') return true
    const a = await call({ type: 'secret.set', profileId: editing.id, password: $('password').value })
    // The password never stays in the page
    $('password').value = ''
    if (!a.ok) showAlert(problem(a))
    await refreshPasswordState()
    return a.ok
  }
  async function forgetPassword() {
    if (editing === null) return
    await call({ type: 'secret.delete', profileId: editing.id })
    await refreshPasswordState()
  }
  async function pickCa() {
    try {
      const f = await bridge.files.pick({ extensions: ['pem', 'crt', 'cer'] })
      if (f === null) return
      const { text: pem } = await bridge.files.read(f.handle)
      if (!pem.includes('-----BEGIN CERTIFICATE-----') || pem.length > 16384) {
        $('f-error').textContent = t('field.ca')
        $('f-error').hidden = false
        return
      }
      editing.ca = pem
      renderFormNotes()
    } catch (err) {
      showAlert(bridgeError(err))
    }
  }

  function askDelete(p) {
    confirmAction = async () => {
      try {
        list = profiles.without(profiles.readProfiles(await bridge.storage.get(K.profiles)), p.id)
        await saveProfiles()
      } catch (err) {
        showAlert(bridgeError(err))
        return
      }
      await call({ type: 'secret.delete', profileId: p.id })
      await call({ type: 'disconnect', profileId: p.id })
      await bridge.storage.delete(K.history(p.id))
      if (current !== null && current.id === p.id) {
        picks++
        current = null
        connected = false
        renderCurrent()
      }
      if (editing !== null && editing.id === p.id) $('form').hidden = true
      renderPicker()
    }
    $('confirm-text').textContent = t('askDelete', { name: p.name })
    $('confirm').hidden = false
    $('confirm-no').focus()
  }

  // ---- The connection picked

  async function pick(p, connectNow = true) {
    picks++
    current = p
    connected = false
    clearAlert()
    renderPicker()
    renderCurrent()
    history = (await bridge.storage.get(K.history(p.id))) ?? []
    if (!Array.isArray(history)) history = []
    if (connectNow) await connect()
  }
  function renderCurrent() {
    const p = current
    $('saved-note').hidden = true
    $('conn-state').hidden = p === null
    $('conn-server').textContent = p === null ? '' : t('notConnected')
    $('connect').hidden = p === null
    $('disconnect').hidden = true
    const shown = tabs.parts(place, p === null ? null : p.kind)
    $('production-banner').hidden = p === null || !p.production || shown.structure
    $('sql').hidden = !shown.sql
    $('structure').hidden = !shown.structure
    $('schema').hidden = !shown.schema
    $('redis').hidden = !shown.redis
    $('new-query').hidden = shown.open === null
    $('new-query-label').textContent = t(shown.open === 'redis' ? 'browseKeys' : 'newQuery')
    $('agent').hidden = true
    $('agent-toggle').setAttribute('aria-expanded', 'false')
    $('result').hidden = true
    result = null
    if (p !== null) {
      $('mode-write').hidden = current.production
      if (current.production) setMode('read')
      else setMode(mode)
    }
    schemaState = { database: null, table: null, columns: null, indexes: null }
    $('schema-tree').replaceChildren()
    $('schema-cut').hidden = true
    $('schema-table').hidden = true
    $('r-keys').replaceChildren()
    $('r-next').hidden = true
    // Export and import belong to the connection they were opened on
    closeExport()
    closeImportCard()
    importShown = null
    renderImportEnd()
    renderSchemaTools()
    renderTabConn()
  }
  async function connect() {
    if (current === null) return
    const seq = picks
    showStatus(t('loading'))
    const a = await call({ type: 'connect', profile: current })
    showStatus('')
    // The person picked another connection while this one's answer was on its way
    if (seq !== picks || current === null) return
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    connected = true
    $('conn-server').textContent = t('connected', { server: a.server, tls: a.tls === 'verified' ? t('tlsVerified') : t('tlsOff') })
    $('connect').hidden = true
    $('disconnect').hidden = false
    renderPicker()
    // An import of this connection running or ended while no view was open
    void refreshImportStatus()
    if (editing !== null && editing.id === current.id) {
      $('form').hidden = true
      $('password').value = ''
    }
    $('saved-note').hidden = true
    if (current.kind === 'redis') return
    // Connecting opens the schema it is about to fill, in the narrow view too
    $('schema-body').hidden = false
    $('schema-fold').setAttribute('aria-expanded', 'true')
    const names = await loadSchema()
    if (seq !== picks || current === null) return
    const open = names === null ? null : profiles.databaseToOpen(current.kind, current.database, names)
    if (open !== null) await loadTables(open)
  }
  async function disconnect() {
    if (current === null) return
    await call({ type: 'disconnect', profileId: current.id })
    connected = false
    $('conn-server').textContent = t('notConnected')
    $('connect').hidden = false
    $('disconnect').hidden = true
    renderPicker()
  }
  function setMode(m) {
    mode = current !== null && current.production ? 'read' : m
    $('mode-read').setAttribute('aria-checked', String(mode === 'read'))
    $('mode-write').setAttribute('aria-checked', String(mode === 'write'))
    // One Tab stop, on the mode checked; the arrows reach the other
    $('mode-read').tabIndex = mode === 'read' ? 0 : -1
    $('mode-write').tabIndex = mode === 'write' ? 0 : -1
    $('mode-note-text').textContent = t(mode === 'read' ? 'readNote' : 'writeNote')
    $('mode-note').classList.toggle('warn', mode === 'write')
    $('explain').disabled = mode === 'write'
    $('explain-analyze').disabled = mode === 'write'
    renderSchemaTools()
  }
  /** Import is offered in write mode only, never on production (schema export and import design, call 8); an approval
   *  open when the mode goes back to read closes with it. The sidebar's view has no mode: its icon opens the import's own
   *  tab, where the file is picked and approved. */
  function renderSchemaTools() {
    const offered = current !== null && current.kind !== 'redis' && !current.production && (mode === 'write' || place.view === 'side')
    $('schema-import').hidden = !offered
    if (!offered && importState !== null) closeImportCard()
  }

  // ---- Schema: one list, the open database's tables under it, the picked table's columns below

  async function schemaLevel(level, database, table) {
    const a = await call({ type: 'schema', view: viewId, profile: current, level, ...(database ? { database } : {}), ...(table ? { table } : {}) })
    if (!a.ok) {
      showAlert(problem(a))
      return null
    }
    // As many rows as one answer holds; `cut` when there were more
    return { rows: a.rows, cut: a.cut === true }
  }
  /** Whether a tab of its own can be opened (Astera 1.5.12); and whether a database's structure can be changed. */
  const canOpen = () => typeof bridge.panels?.open === 'function'
  const changeable = (database) => !current.production && !structure.isSystem(current.kind, database)
  /** A row of the list: a database (a button that says whether its tables are open under it) or a table. Right-click,
   *  the context-menu key or Shift+F10 opens its menu (the rows, the SELECT of `ctx.rows`, the structure of
   *  `ctx.structure`, Export), and a double-click on a table or view reads its first rows. */
  function treeRow(kind, name, onclick, title, ctx) {
    const b = el('button', { type: 'button', title: title ?? name, onclick })
    if (kind === 'db') b.append(icon('down', 'chev'))
    b.append(icon(kind, 'ico'), el('span', { className: 'label', text: name }))
    if (kind === 'db') b.setAttribute('aria-expanded', 'false')
    const row = el('li', {}, [b])
    if (kind === 'db' && canOpen() && changeable(name)) row.append(el('button', { type: 'button', className: 'icon-btn row-open db-add', title: t('menuNewTable'), ariaLabel: `${t('menuNewTable')}: ${name}`, onclick: () => openNewTable(name) }, [icon('plus')]))
    if (ctx?.structure) {
      const said = structureLabel(ctx.database)
      row.append(el('button', { type: 'button', className: 'icon-btn row-open before', title: said, ariaLabel: `${said}: ${name}`, onclick: () => openStructure(ctx.structure) }, [icon('sliders')]))
    }
    if (ctx?.rows) {
      b.addEventListener('dblclick', () => showRows(ctx.rows, true))
      row.append(el('button', { type: 'button', className: 'icon-btn row-open', title: t('menuRows'), ariaLabel: `${t('menuRows')}: ${name}`, onclick: () => showRows(ctx.rows, true) }, [icon('play')]))
    }
    if (ctx) {
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        openTreeMenu(b, ctx)
      })
      b.addEventListener('keydown', (e) => {
        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          e.preventDefault()
          openTreeMenu(b, ctx)
        }
      })
    }
    return row
  }
  function openTreeMenu(button, ctx) {
    const menu = $('tree-menu')
    const box = $('schema').getBoundingClientRect()
    const at = button.getBoundingClientRect()
    menu.style.top = `${at.bottom - box.top + 2}px`
    menu.style.left = `${Math.max(4, Math.min(at.left - box.left + 16, box.width - 224))}px`
    const item = (iconName, text, act) =>
      el('li', { role: 'none' }, [
        el(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            onclick: () => {
              closeTreeMenu()
              act()
            }
          },
          [icon(iconName), el('span', { className: 'name', text })]
        )
      ])
    const change = canOpen() && changeable(ctx.database)
    menu.replaceChildren(
      ...(ctx.rows ? [item('play', t('menuRows'), () => showRows(ctx.rows, true)), item('edit', t(place.view === 'side' ? 'menuSelectTab' : 'menuSelect'), () => showRows(ctx.rows, false))] : []),
      ...(ctx.structure ? [item('sliders', structureLabel(ctx.database), () => openStructure(ctx.structure))] : []),
      ...(!ctx.rows && change ? [item('plus', t('menuNewTable'), () => openNewTable(ctx.database)), ...(current.kind === 'mysql' ? [item('sliders', t('menuSettings'), () => openSettings(ctx.database))] : [])] : []),
      item('export', t('menuExport'), () => void openExport(ctx)),
      ...(ctx.structure && change ? [item('trash', t('menuDropTable'), () => openStructure(ctx.structure, true))] : [])
    )
    menu.hidden = false
    treeMenuFor = button
    menu.querySelector('button')?.focus()
  }
  function closeTreeMenu() {
    const menu = $('tree-menu')
    if (menu.hidden) return
    const inside = menu.contains(document.activeElement)
    menu.hidden = true
    if (inside) treeMenuFor?.focus()
    treeMenuFor = null
  }
  async function loadSchema() {
    clearAlert()
    const seq = picks
    const r = await schemaLevel('databases')
    // The person picked another connection while the list was on its way
    if (seq !== picks || current === null) return null
    if (r === null) return null
    // PostgreSQL's first level is the connected database's schemas (Task 5's ruling)
    $('schema-tree').setAttribute('aria-label', t(current.kind === 'postgres' ? 'schemas' : 'databases'))
    $('schema-tree').replaceChildren(...r.rows.map(([name]) => treeRow('db', name, () => void loadTables(name), undefined, { database: name })))
    $('schema-cut').hidden = !r.cut
    $('schema-table').hidden = true
    return r.rows.map(([name]) => String(name))
  }
  /** Marks the row of `list` named `name` as the one picked (and only it). */
  function markPicked(list, name) {
    for (const li of list.children) {
      const button = li.querySelector('button')
      const isIt = button !== null && button.querySelector('.label')?.textContent === name
      if (isIt) button.setAttribute('aria-current', 'true')
      else button?.removeAttribute('aria-current')
    }
  }
  /** Reads an open database's tables again, and the picked table's columns, after its structure changed in a tab. */
  async function refreshTables(database) {
    const row = [...$('schema-tree').children].find((li) => li.querySelector('.label')?.textContent === database)
    if (!row || row.querySelector('ul') === null) return
    const table = schemaState.database === database && !$('schema-table').hidden ? schemaState.table : null
    await loadTables(database, true)
    const again = [...row.querySelectorAll('ul .label')].find((x) => x.textContent === table)
    if (again) again.closest('button').click()
  }
  async function loadTables(database, again = false) {
    const tree = $('schema-tree')
    const row = [...tree.children].find((li) => li.querySelector('.label')?.textContent === database)
    // A click on the open database closes it
    if (!again && row && row.querySelector('ul') !== null) {
      row.querySelector('ul').remove()
      row.querySelector('button').setAttribute('aria-expanded', 'false')
      return
    }
    schemaState = { database, table: null, columns: null, indexes: null }
    const seq = picks
    const r = await schemaLevel('tables', database)
    if (seq !== picks || current === null) return
    if (r === null) return
    for (const li of tree.children) {
      li.querySelector('ul')?.remove()
      li.querySelector('button')?.setAttribute('aria-expanded', 'false')
    }
    markPicked(tree, database)
    if (!row) return
    row.querySelector('button').setAttribute('aria-expanded', 'true')
    // A table's menu exports it alone; a view's, its database (a view goes with the tables it reads)
    const tables = el(
      'ul',
      {},
      r.rows.map(([name, type]) => {
        const isTable = /BASE TABLE/i.test(String(type))
        const ctx = { database, rows: { database, table: name }, ...(isTable ? { table: name } : {}), ...(isTable && canOpen() ? { structure: { database, table: name } } : {}) }
        return treeRow('table', name, () => void loadTable(database, name, isTable), type, ctx)
      })
    )
    if (r.cut) tables.append(el('li', { className: 'note small', text: t('schemaCut') }))
    row.append(tables)
    $('schema-table').hidden = true
  }
  /** Puts the first rows of a table in the statement box; `runNow` runs it, as a read whatever the mode. From the sidebar's
   *  view the rows open in the table's own tab, and the statement alone in a new one. */
  function showRows(at, runNow) {
    if (current === null) return
    if (place.view === 'side') {
      if (runNow) void openTab({ kind: 'table', profileId: current.id, database: at.database, table: at.table }, at.table, at.database)
      else void openQuery(copy.rowsStatement(current.kind, at.database, at.table))
      return
    }
    if (runNow && statementJob !== null) return
    $('sql-text').value = copy.rowsStatement(current.kind, at.database, at.table)
    if (runNow) void run(undefined, true)
    else $('sql-text').focus()
  }
  async function loadTable(database, table, isTable) {
    const cols = await schemaLevel('columns', database, table)
    const idx = await schemaLevel('indexes', database, table)
    if (cols === null || idx === null) return
    const tables = [...$('schema-tree').children].find((li) => li.querySelector('.label')?.textContent === database)?.querySelector('ul')
    if (tables) markPicked(tables, table)
    schemaState = { database, table, columns: cols.rows, indexes: idx.rows }
    $('schema-table-name').textContent = `${database}.${table}`
    $('schema-structure').hidden = !isTable || !canOpen()
    $('schema-structure-label').textContent = structureLabel(database)
    const lines = [...cols.rows.map((c) => c.slice(0, 3).join('  ')), '', ...idx.rows.map((i) => i.join('  '))]
    if (cols.cut || idx.cut) lines.push('', t('schemaCut'))
    $('schema-cols').textContent = lines.join('\n')
    $('schema-table').hidden = false
  }

  // ---- Tabs (plugin results in tabs): the sidebar's view opens them, right after a press, and each starts by itself

  async function openTab(what, title, hint) {
    clearAlert()
    try {
      await bridge.panels.open({ key: tabs.keyOf(what), title, ...(hint ? { hint } : {}), data: what })
    } catch (err) {
      showAlert(bridgeError(err))
    }
  }
  /** A statement's own tab, numbered per project; `sql` is in its box when it opens. */
  async function openQuery(sql) {
    const p = current
    const n = (Number(await bridge.storage.get(K.queries).catch(() => 0)) || 0) + 1
    await bridge.storage.set(K.queries, n).catch(() => {})
    await openTab({ kind: 'query', profileId: p.id, n, id: profiles.newId(random), ...(sql !== undefined ? { sql } : {}) }, t('queryTab', { n }), p.name)
  }
  const structureLabel = (database) => t(changeable(database) ? 'menuStructure' : 'menuStructureView')
  /** A table's structure in its own tab, with the card of its drop up when `drop`. */
  function openStructure(at, drop = false) {
    void openTab({ kind: 'structure', profileId: current.id, database: at.database, table: at.table, ...(drop ? { drop: true } : {}) }, t('st.tabTitle', { table: at.table }), at.database)
  }
  function openNewTable(database) {
    void openTab({ kind: 'newtable', profileId: current.id, database, id: profiles.newId(random) }, t('menuNewTable'), database)
  }
  function openSettings(database) {
    void openTab({ kind: 'database', profileId: current.id, database }, t('st.settingsTab', { database }), current.name)
  }
  const editor = structureTab.create({
    root: $('structure'),
    el,
    icon,
    t: (key, params) => t(key, params),
    number: (n) => n.toLocaleString(lang),
    call,
    problem,
    say: showStatus,
    track,
    viewId,
    keptDraft: tabs.keptDraft,
    newPlace: (what, change = {}) => {
      place.what = what
      bridge.panels.update({ ...change, data: what }).catch(() => {})
      renderTabConn()
    },
    tell: (profileId, database) => bus.postMessage({ type: 'schema', profileId, database }),
    restart: () => {
      clearAlert()
      void startTab()
    }
  })
  function openFromSide() {
    if (current === null) return
    if (current.kind === 'redis') void openTab({ kind: 'redis', profileId: current.id }, t('keysTab'), current.name)
    else void openQuery()
  }
  /** Keeps what is in the box with the tab, so the next start of Astera brings it back (the tab opens held, and reads
   *  nothing until the person loads it). */
  function keepTab() {
    if (place.view !== 'tab' || (place.what.kind !== 'table' && place.what.kind !== 'query')) return
    clearTimeout(keepTimer)
    keepTimer = setTimeout(() => {
      place.what = tabs.kept(place.what, $('sql-text').value, firstSql)
      bridge.panels.update({ data: place.what }).catch(() => {})
    }, 400)
  }
  /** A tab's start: its connection, then what it is for. A table's first rows are read at once; a statement the person
   *  wrote waits for Run. */
  async function startTab() {
    starting = true
    startup = startFor(place.what)
    try {
      await startup
    } finally {
      starting = false
    }
  }
  async function startFor(what) {
    const p = list.find((x) => x.id === what.profileId)
    if (p === undefined) {
      showAlert(t('tabNoProfile'))
      return
    }
    // An import's tab is only for the import, which its own approval guards
    if (what.kind === 'import') mode = 'write'
    await pick(p, false)
    if (what.kind === 'table') {
      schemaState = { database: what.database, table: what.table, columns: null, indexes: null }
      firstSql = copy.rowsStatement(p.kind, what.database, what.table)
    }
    $('sql-text').value = what.sql ?? firstSql
    $('inc-schema').closest('label').hidden = what.kind !== 'table'
    if (what.long === true) showStatus(t('sqlNotKept'))
    if (what.kind === 'agent') void loadAgentRequests()
    const seq = picks
    const a = await call({ type: 'connect', profile: p })
    if (seq !== picks || current === null) return
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    connected = true
    renderTabConn()
    if (what.kind === 'table' && what.sql === undefined && what.long !== true) void run(undefined, true)
    else if (what.kind === 'table' || what.kind === 'query') $('sql-text').focus()
    else if (what.kind === 'export') void openExport(place.what)
    else if (what.kind === 'import') void refreshImportStatus()
    else if (what.kind === 'redis') void scanKeys('0')
    else if (tabs.parts(place, p.kind).structure) await editor.start(p, place.what)
  }
  /** This tab asked for again in the sidebar: an export is made of what was asked now, and a structure's tab may be asked to
   *  drop its table; any other tab is as it was left, and a table whose rows never came is read again. */
  function openedAgain(tab) {
    const next = tabs.placeOf({ view: 'tab', tab })
    if (place.view !== 'tab' || next.view !== 'tab' || next.what.kind !== place.what.kind) return
    if (next.what.kind === 'export') {
      place.what = next.what
      bridge.panels.update({ data: next.what }).catch(() => {})
      if (!starting) void openExport(next.what)
      return
    }
    if (next.what.kind === 'structure') {
      void startup.then(() => (connected ? editor.again(next.what) : startTab()))
      return
    }
    if (!starting && next.what.kind === 'table' && result === null && statementJob === null && (!connected || place.what.sql === undefined)) void startTab()
  }

  // ---- Statements

  function buildHistory(close) {
    const menu = $('history')
    menu.replaceChildren(
      ...(history.length === 0
        ? [el('li', { className: 'note small', text: t('historyEmpty') })]
        : history.map((s) =>
            el('li', { role: 'none' }, [
              el('button', {
                type: 'button',
                role: 'menuitem',
                className: 'mono',
                title: s,
                text: s,
                onclick: () => {
                  $('sql-text').value = s
                  keepTab()
                  close()
                  $('sql-text').focus()
                }
              })
            ])
          ))
    )
  }
  async function readHistory() {
    if (current === null) return
    const kept = await bridge.storage.get(K.history(current.id)).catch(() => null)
    if (Array.isArray(kept)) history = kept
  }
  async function remember(sql) {
    // Read again first: every tab of the connection adds to it
    await readHistory()
    history = profiles.historyAfterAdd(history, sql)
    await bridge.storage.set(K.history(current.id), history).catch(() => {})
  }
  async function run(explain, asRead = false) {
    if (current === null || statementJob !== null) return
    clearAlert()
    const sql = $('sql-text').value
    const timeoutS = Number($('timeout').value) || 30
    // One transaction at a time: a second write would take over the open one's Commit and Roll back
    if (mode === 'write' && explain === undefined && !asRead && tx !== null) {
      showAlert(t('txFirst'))
      return
    }
    if (mode === 'write' && explain === undefined && !asRead) return planWrite(sql, timeoutS)
    // A read beside the person's open transaction runs on another connection: it holds committed rows only
    const outsideTx = asRead && tx !== null
    const a = await call({ type: 'query', view: viewId, profile: current, sql, timeoutS, ...(explain ? { explain } : {}) })
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    void remember(sql)
    statementJob = a.jobId
    $('cancel-run').hidden = false
    showStatus(t('running'))
    track(a.jobId, {
      kind: 'statement',
      end(m) {
        statementJob = null
        $('cancel-run').hidden = true
        showStatus('')
        if (m.failure !== undefined) {
          showAlert(problem(m))
          return
        }
        if (place.view === 'tab' && !connected) {
          connected = true
          renderTabConn()
        }
        void showResult(m, explain !== undefined, outsideTx)
      }
    })
  }

  async function showResult(m, isPlan, outsideTx = false) {
    result = { id: m.resultId, columns: m.columns, rows: [], rowCount: m.rowCount, ms: m.ms, offset: 0, starts: [0], next: null, cut: m.cut, truncatedBytes: m.truncatedBytes }
    const notes = []
    if (outsideTx) notes.push(t('readOutsideTx'))
    if (m.cut) notes.push(t('resultCut'))
    if (m.truncatedBytes) notes.push(t('resultBytes'))
    if (typeof m.affectedRows === 'number') notes.push(t('affected', { n: m.affectedRows }))
    if (m.rowCount === 0 && m.columns.length > 0) notes.push(t('noRows'))
    $('result-note').textContent = notes.join(' ')
    $('result-note').className = outsideTx || m.cut || m.truncatedBytes ? 'warn' : ''
    $('result').hidden = false
    $('copy-pick').hidden = current === null || current.kind === 'redis'
    await loadPage(0)
    if (isPlan) lastPlan = context.planText(result.columns, result.rows.map((r) => r.map((c) => c.text)))
  }
  async function loadPage(offset) {
    if (result === null) return
    const a = await call({ type: 'rows', resultId: result.id, offset })
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    result.rows = a.rows
    result.offset = offset
    result.next = a.next
    // A new page, or a new result, starts with nothing picked
    picked = []
    lastPick = null
    pendingCopy = null
    renderGrid()
  }
  const pickable = () => current !== null && current.kind !== 'redis'
  function renderGrid() {
    const head = $('grid-head')
    const body = $('grid-body')
    const rowsPickable = pickable()
    const headCells = result.columns.map((c) => el('th', { text: c }))
    if (rowsPickable) {
      const all = el('input', { type: 'checkbox', id: 'pick-all', ariaLabel: t('pickAll') })
      all.addEventListener('change', () => {
        picked = all.checked ? result.rows.map((_, i) => i) : []
        drawPicks()
      })
      headCells.unshift(el('th', { className: 'pick' }, [all]))
    }
    head.replaceChildren(el('tr', {}, headCells))
    body.replaceChildren()
    result.rows.forEach((row, r) => {
      const cells = row.map((c, col) => {
        const f = grid.formatCell(c)
        const td = el('td', { className: f.kind, text: f.kind === 'cut' ? c.text : f.text })
        if (f.kind === 'cut') {
          const more = el('button', { type: 'button', className: 'more', title: t('cellTitle'), ariaLabel: t('cellTitle') }, [icon('more')])
          more.addEventListener('click', (e) => {
            e.stopPropagation()
            void openCell(result.offset + r, col, c.clipped === true)
          })
          td.append(more)
        }
        return td
      })
      const tr = el('tr', {}, cells)
      if (rowsPickable) {
        const box = el('input', { type: 'checkbox', ariaLabel: t('pickRow', { n: result.offset + r + 1 }) })
        tr.prepend(el('td', { className: 'pick' }, [box]))
        // Shift+click picks a run of rows: it must not also select the cells' text, or Ctrl+C would copy that text.
        // Preventing the selection also keeps the focus where it was, so the grid takes it and Ctrl+C copies the rows
        tr.addEventListener('mousedown', (e) => {
          if (!e.shiftKey) return
          e.preventDefault()
          $('grid-wrap').focus({ preventScroll: true })
        })
        tr.addEventListener('click', (e) => {
          const onBox = e.target === box
          const next = copy.pick(picked, r, { shift: e.shiftKey, ctrl: onBox || e.ctrlKey || e.metaKey }, lastPick)
          picked = next.picked
          lastPick = next.last
          drawPicks()
        })
      }
      body.append(tr)
    })
    $('prev').disabled = result.offset === 0
    $('next').disabled = result.next === null
    $('result-line').textContent = grid.resultLine(t, { rowCount: result.rowCount, offset: result.offset, shown: result.rows.length, ms: result.ms })
    $('cell').hidden = true
    drawPicks()
  }
  function drawPicks() {
    const rows = $('grid-body').children
    for (let i = 0; i < rows.length; i++) {
      const on = picked.includes(i)
      rows[i].classList.toggle('picked', on)
      const box = rows[i].querySelector('td.pick input')
      if (box) box.checked = on
    }
    const all = $('pick-all')
    if (all) {
      all.checked = result !== null && result.rows.length > 0 && picked.length === result.rows.length
      all.indeterminate = picked.length > 0 && !all.checked
    }
    $('sel-count').hidden = picked.length === 0
    $('sel-count').textContent = t('rowsPicked', { n: picked.length })
    $('row-copy').disabled = picked.length === 0
    $('row-copy-more').disabled = picked.length === 0
  }
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  /** A whole cell of result `resultId` (its hex for bytes), read in pieces paced under Astera's call limit; `progress`
   *  hears how far it got. */
  async function loadCell(resultId, row, col, progress) {
    const piece = async (offset) => {
      const a = await call({ type: 'cell', resultId, row, col, offset })
      if (!a.ok) throw Object.assign(new Error(String(a.problem)), { answer: a })
      return a
    }
    return grid.loadWhole(piece, { max: CELL_MAX, sleep, progress })
  }
  /** Shows a cell's whole value; one the Host code kept cut (`clipped`) says that it shows only its start. */
  async function openCell(row, col, clipped) {
    const progress = (done, total) => {
      if (done < total) showStatus(t('loadingCell', { percent: Math.floor((done / total) * 100) }))
    }
    try {
      const whole = await loadCell(result.id, row, col, progress)
      showStatus('')
      $('cell-text').textContent = whole
      $('cell-note').textContent = clipped ? t('cellClipped') : ''
      $('cell-note').hidden = !clipped
      $('cell').hidden = false
    } catch (err) {
      showStatus('')
      showAlert(err && err.answer ? problem(err.answer) : String(err))
    }
  }

  // ---- Copying picked rows: whole values loaded first, never a value kept cut, the clipboard right after a click

  function setCopyButton(iconName, words) {
    if (copyFlash !== null) clearTimeout(copyFlash)
    copyFlash = null
    $('row-copy-icon').setAttribute('href', `#i-${iconName}`)
    $('row-copy-label').textContent = words
  }
  const resetCopyButton = () => setCopyButton('copy', t('copy'))
  function flashCopyButton(iconName, words) {
    setCopyButton(iconName, words)
    copyFlash = setTimeout(resetCopyButton, 1600)
  }
  /** The INSERT's table: the one picked in the schema list. */
  const copyTable = () => schemaState.table
  /** The copy shortcut as this computer names it. */
  const copyKeys = navigator.userAgent.includes('Mac') ? '⌘C' : 'Ctrl+C'
  function buildCopyMenu(close) {
    $('copy-menu').replaceChildren(
      ...copy.FORMATS.map((f) =>
        el('li', { role: 'none' }, [
          el(
            'button',
            {
              type: 'button',
              role: 'menuitemradio',
              ariaChecked: String(f === copyFormat),
              onclick: () => {
                copyFormat = f
                close()
                void copyRows()
              }
            },
            [
              f === copyFormat ? icon('check', 'pick') : el('span', { className: 'sp' }),
              el('span', { className: 'name', text: t(`format.${f}`, { table: copyTable() ?? 'table_name' }) }),
              ...(f === copyFormat ? [el('kbd', { text: copyKeys })] : [])
            ]
          )
        ])
      )
    )
  }
  async function copyRows() {
    if (result === null || picked.length === 0 || copyBusy || !pickable()) return
    clearAlert()
    // The result and page this copy is of: another page or run while values load stops it
    const { id, offset, columns } = result
    const key = `${id}:${offset}:${picked.join(',')}:${copyFormat}:${copyTable() ?? ''}`
    if (pendingCopy !== null && pendingCopy.key === key) {
      const ready = pendingCopy
      pendingCopy = null
      return writeCopy(ready.text, ready.rows, key)
    }
    pendingCopy = null
    const rows = picked.map((i) => ({ index: i, cells: result.rows[i] }))
    // A value longer than the Host code keeps would be copied in part: nothing is copied, and the rows are named
    const clipped = rows.filter((r) => r.cells.some((c) => c.clipped)).map((r) => offset + r.index + 1)
    if (clipped.length > 0) {
      showAlert(t('copyClipped', { rows: clipped.join(', ') }))
      return
    }
    const startedAt = Date.now()
    copyBusy = true
    try {
      // Short bytes come with the page; a cut text and longer bytes are loaded whole
      const known = (c) => (c.text === null && c.binary === undefined ? { kind: 'null' } : c.text !== null && !c.cut ? { kind: 'text', text: c.text } : c.hex !== undefined ? { kind: 'hex', hex: c.hex } : null)
      const values = rows.map((r) => r.cells.map(known))
      const needs = []
      rows.forEach((r, ri) => r.cells.forEach((c, col) => values[ri][col] === null && needs.push({ ri, row: r.index, col, hex: c.text === null })))
      const loaded = await copy.loadValues(needs, {
        load: (need) => loadCell(id, offset + need.row, need.col),
        sleep,
        gap: grid.PIECE_GAP_MS,
        still: () => result !== null && result.id === id && result.offset === offset,
        progress: (done, total) => setCopyButton('copy', t('copyLoading', { percent: Math.floor((done / total) * 100) }))
      })
      if (!loaded.ok) {
        resetCopyButton()
        showAlert(t('copyChanged'))
        return
      }
      needs.forEach((need, n) => (values[need.ri][need.col] = need.hex ? { kind: 'hex', hex: loaded.values[n] } : { kind: 'text', text: loaded.values[n] }))
      const body = copy.rowsText(columns, values, copyFormat, { dialect: current.kind === 'postgres' ? 'postgres' : 'mysql', table: copyTable() })
      if (copy.callSize(body) > copy.CLIPBOARD_MAX) {
        resetCopyButton()
        showAlert(t('copyTooLarge'))
        return
      }
      // The click this copy came from is gone once loading outlasted it: one more press writes the text kept
      if (copy.pressAgain(startedAt, Date.now())) {
        pendingCopy = { key, text: body, rows: rows.length }
        setCopyButton('copy', t('copyPressAgain'))
        return
      }
      await writeCopy(body, rows.length, key)
    } catch (err) {
      resetCopyButton()
      showAlert(err && err.answer ? problem(err.answer) : String(err))
    } finally {
      copyBusy = false
    }
  }
  async function writeCopy(body, n, key) {
    try {
      await bridge.clipboard.writeText(body)
      flashCopyButton('check', t('copied', { n }))
    } catch (err) {
      if (text.codeOf(err) === 'NO_GESTURE') {
        pendingCopy = { key, text: body, rows: n }
        setCopyButton('copy', t('copyPressAgain'))
      } else {
        resetCopyButton()
        showAlert(t('copyFailed', { detail: bridgeError(err) }))
      }
    }
  }

  // ---- Writes: a plan, the approval (focus on Cancel), the open transaction

  async function planWrite(sql, timeoutS) {
    const a = await call({ type: 'write.plan', profile: current, sql, timeoutS })
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    pendingPlan = a.plan
    $('ask-conn').textContent = t('approveConn', { name: a.plan.profileName, database: a.plan.database })
    $('ask-statement').textContent = a.plan.statement
    $('ask-note').hidden = !a.plan.autoCommits
    $('ask').hidden = false
    // On Cancel: a held or doubled Enter must not run a write the moment its plan arrives
    $('ask-cancel').focus()
  }
  async function approve() {
    const p = pendingPlan
    pendingPlan = null
    $('ask').hidden = true
    if (p === null) return
    await act(p)
  }
  /** Runs an approved plan, the person's or an agent's: its job, the open transaction's bar, how it ended. */
  async function act(p) {
    const a = await call({ type: 'write.act', view: viewId, planId: p.id })
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    // An agent's statement is not the person's: it stays out of their history
    if (p.agentRequest === undefined) void remember(p.statement)
    statementJob = a.jobId
    showStatus(t('running'))
    track(a.jobId, {
      kind: 'transaction',
      open(m) {
        statementJob = null
        showStatus('')
        const openedAt = Date.now()
        tx = { id: a.jobId, openedAt, timer: null }
        $('tx-affected').textContent = typeof m.affectedRows === 'number' ? t('affected', { n: m.affectedRows }) : ''
        const tick = () => {
          const left = Math.max(0, TX_MAX_S - Math.floor((Date.now() - openedAt) / 1000))
          $('tx-left').textContent = t('txLeft', { s: left })
        }
        tick()
        tx.timer = setInterval(tick, 1000)
        $('tx').hidden = false
        if (typeof m.resultId === 'string')
          void showResult({ resultId: m.resultId, columns: Array.isArray(m.columns) ? m.columns : [], rowCount: typeof m.rowCount === 'number' ? m.rowCount : 0, cut: m.cut === true, truncatedBytes: m.truncatedBytes === true }, false)
        $('tx-rollback').focus()
      },
      end(m) {
        statementJob = null
        // Only its own transaction's bar
        if (tx !== null && tx.id === a.jobId) closeTx()
        showStatus('')
        if (m.failure !== undefined) showAlert(problem(m))
        else if (m.autoCommitted) showStatus(`${t('autoCommitted')} ${typeof m.affectedRows === 'number' ? t('affected', { n: m.affectedRows }) : ''}`.trim())
        else if (m.committed) showStatus(t('committed'))
        // MySQL leaves a non-transactional table's change in place and warns: said, never "rolled back" alone
        else if (m.rolledBack && m.partial) showAlert(t('rolledBackPartial'))
        else if (m.rolledBack) showStatus(m.detail === 'time' ? t('rolledBackTime') : t('rolledBack'))
        // The agent's call is recorded once the plugin answered it
        if (p.agentRequest !== undefined) setTimeout(() => void loadActivity(), 1500)
      }
    })
  }
  function closeTx() {
    if (tx !== null && tx.timer !== null) clearInterval(tx.timer)
    tx = null
    $('tx').hidden = true
  }
  async function endTx(how) {
    if (tx === null) return
    const a = await call({ type: how === 'commit' ? 'tx.commit' : 'tx.rollback', txId: tx.id })
    if (!a.ok) showAlert(problem(a))
  }

  // ---- Agents: a write an agent asked for, on a card in this project (Decline or Run), and what agents asked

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
    // From the sidebar's view the write is run in its own tab, where its transaction is committed or rolled back
    const review = place.view === 'side'
    const by = r.agent === null ? t('agentOwnTerminal') : `${r.agent.name} · ${vendorName(r.agent.vendor)}`
    const decline = el('button', { type: 'button', text: t('agentDecline') })
    const runButton = el('button', { type: 'button', className: 'primary', text: t(review ? 'agentReview' : 'agentRun') })
    decline.addEventListener('click', () => void declineRequest(r.id))
    runButton.addEventListener('click', () => void (review ? openTab({ kind: 'agent', profileId: r.profileId, request: r.id }, t('agentTab'), r.profileName) : runRequest(r)))
    const card = el('section', { className: 'card agent', ariaLabel: t('agentWriteTitle') }, [
      el('div', { className: 'card-title' }, [el('span', { className: 'agent-pill', text: t('agentPill') }), el('span', { text: t('agentWriteTitle') })]),
      el('dl', { className: 'meta' }, [
        el('dt', { text: t('agentBy') }),
        el('dd', { text: by }),
        el('dt', { text: t('agentConn') }),
        el('dd', { text: r.database === '' ? r.profileName : `${r.profileName} · ${r.database}` })
      ]),
      el('pre', { text: r.sql }),
      // A statement MySQL commits at once runs in no transaction: its own note, never the transaction's
      el('p', { className: r.autoCommits ? 'note warn small' : 'note small', text: r.autoCommits ? t('autoCommitNote') : t('agentNote') }),
      el('p', { className: 'note faint small', text: t('agentDeadline', { time: whenOf(r.expiresAt) }) }),
      el('div', { className: 'actions' }, [decline, runButton])
    ])
    return { card, decline }
  }
  async function loadAgentRequests() {
    const inTab = place.view === 'tab'
    if (inTab && place.what.kind !== 'agent') return
    const a = await call({ type: 'agent.pending', project: projectKeyNow })
    if (!a.ok) return
    const waiting = Array.isArray(a.requests) ? a.requests : []
    // A request's own tab shows that one
    const requests = inTab ? waiting.filter((r) => r.id === place.what.request) : waiting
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
    if (inTab) $('agent-gone').hidden = requests.length > 0 || requestTaken || a.more > 0
    const elsewhere = typeof a.elsewhere === 'number' && !inTab ? a.elsewhere : 0
    $('agent-elsewhere').hidden = elsewhere === 0
    $('agent-elsewhere-text').textContent = t(elsewhere === 1 ? 'agentElsewhereOne' : 'agentElsewhere', { n: elsewhere })
    const more = typeof a.more === 'number' && !inTab ? a.more : 0
    $('agent-more').hidden = more === 0
    $('agent-more-text').textContent = t('agentMore', { n: more })
    // A new card takes the focus on Decline only in a panel where nothing has it (one just opened): a held Enter then
    // declines, never runs a write, and nothing the person is doing moves under the pointer
    const idle = document.activeElement === null || document.activeElement === document.body
    if (fresh.length > 0 && idle) fresh[0].decline.focus()
  }
  async function declineRequest(id) {
    await call({ type: 'agent.decline', id })
    void loadAgentRequests()
  }
  async function runRequest(r) {
    // As a write typed here: one transaction at a time, and none while a statement of this view runs
    if (tx !== null || statementJob !== null) {
      showAlert(tx !== null ? t('txFirst') : t('problem.busy'))
      return
    }
    clearAlert()
    const a = await call({ type: 'write.plan', agentRequest: r.id })
    requestTaken = a.ok === true
    void loadAgentRequests()
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    await act(a.plan)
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

  // ---- Export: a database's (a PostgreSQL schema's) structure as a .sql file, built by the Host code as a job this view
  //      holds, the file read in pieces for the preview, Copy and Save (schema export and import design, "Export")

  const EXPORT_MAX = 11 * 1024 * 1024
  async function openExport(ctx) {
    if (current === null || current.kind === 'redis') return
    clearAlert()
    const database = ctx?.database ?? schemaState.database ?? (current.kind === 'mysql' ? String(current.database) : 'public')
    if (database === '') {
      showAlert(t('exportPickFirst'))
      return
    }
    if (place.view === 'side') {
      void openTab({ kind: 'export', profileId: current.id, database, ...(ctx?.table ? { table: ctx.table } : {}) }, t('exportTab', { database }), current.name)
      return
    }
    closeExport()
    const s = { database, chosen: new Set(ctx?.table ? [ctx.table] : []), tables: [], exportId: null, text: null, line: '' }
    exportState = s
    $('export-scope-all').checked = !ctx?.table
    $('export-scope-tables').checked = Boolean(ctx?.table)
    $('export-scope-all-label').textContent = t(current.kind === 'postgres' ? 'exportScopeSchema' : 'exportScopeDatabase', { name: database })
    $('export-preview').textContent = ''
    $('export').hidden = false
    renderExportTables()
    const r = await schemaLevel('tables', database)
    if (exportState !== s) return
    s.tables = r === null ? [] : r.rows.filter(([, type]) => /BASE TABLE/i.test(String(type))).map(([name]) => String(name))
    renderExportTables()
    void buildExport()
  }
  function closeExport() {
    clearTimeout(exportTimer)
    if (exportJob !== null) {
      jobs.delete(exportJob)
      void call({ type: 'cancel', jobId: exportJob })
      exportJob = null
    }
    exportState = null
    exportHandle = null
    exportPending = null
    $('export').hidden = true
  }
  function renderExportTables() {
    if (exportState === null) return
    $('export-tables').disabled = !$('export-scope-tables').checked
    $('export-tables-value').textContent = t('exportTablesPicked', { n: exportState.chosen.size })
  }
  function buildTablesMenu() {
    const s = exportState
    const item = (name) => {
      const b = el('button', { type: 'button', role: 'menuitemcheckbox', ariaChecked: String(s.chosen.has(name)) })
      const draw = () => {
        const on = s.chosen.has(name)
        b.setAttribute('aria-checked', String(on))
        b.replaceChildren(on ? icon('check', 'pick') : el('span', { className: 'sp' }), el('span', { className: 'name', text: name }))
      }
      b.addEventListener('click', () => {
        if (s.chosen.has(name)) s.chosen.delete(name)
        else s.chosen.add(name)
        draw()
        renderExportTables()
        scheduleExport()
      })
      draw()
      return el('li', { role: 'none' }, [b])
    }
    $('export-tables-menu').replaceChildren(...(s === null ? [] : s.tables.map(item)))
  }
  function scheduleExport() {
    clearTimeout(exportTimer)
    exportTimer = setTimeout(() => void buildExport(), 300)
  }
  async function buildExport() {
    const s = exportState
    if (s === null || current === null) return
    if (exportJob !== null) {
      jobs.delete(exportJob)
      void call({ type: 'cancel', jobId: exportJob })
      exportJob = null
    }
    s.exportId = null
    s.text = null
    exportHandle = null
    exportPending = null
    resetExportCopy()
    $('export-copy').disabled = true
    $('export-save').disabled = true
    $('export-notes').hidden = true
    const picking = $('export-scope-tables').checked
    if (picking && s.chosen.size === 0) {
      $('export-preview').textContent = ''
      $('export-line').textContent = t('exportNoTables')
      return
    }
    $('export-line').textContent = t('exportBuilding')
    const include = { views: $('export-views').checked, routines: $('export-routines').checked, triggers: $('export-triggers').checked }
    const a = await call({ type: 'export.start', view: viewId, profile: current, scope: { database: s.database, ...(picking ? { tables: [...s.chosen] } : {}) }, include })
    if (exportState !== s) return
    if (!a.ok) {
      $('export-line').textContent = problem(a)
      return
    }
    exportJob = a.jobId
    track(a.jobId, { kind: 'export', end: (m) => void exportEnded(s, a.jobId, m) })
  }
  async function exportEnded(s, jobId, m) {
    if (exportJob === jobId) exportJob = null
    if (exportState !== s) return
    if (m.failure !== undefined) {
      $('export-line').textContent = problem(m)
      return
    }
    const first = await call({ type: 'export.piece', exportId: m.exportId, offset: 0 })
    if (exportState !== s) return
    if (!first.ok) {
      $('export-line').textContent = problem(first)
      return
    }
    s.exportId = m.exportId
    $('export-preview').textContent = first.text
    s.line = schemaFile.countsLine(t, m.counts, m.bytes)
    $('export-line').textContent = s.line
    const notes = []
    if (first.text.length < first.total) notes.push(t('exportPreviewCut'))
    if (m.leftOut.length > 0) notes.push(t('exportLeftOut', { list: m.leftOut.map((x) => `${t(`leftOut.${x.what}`)} (${x.names.join(', ')}${x.count > x.names.length ? ', …' : ''})`).join('; ') }))
    if (m.references.length > 0) notes.push(t('exportReferences', { list: m.references.join(', ') }))
    $('export-notes-text').textContent = notes.join(' ')
    $('export-notes').hidden = notes.length === 0
    $('export-copy').disabled = false
    $('export-save').disabled = false
  }
  /** The whole file, read once in pieces paced under Astera's call limit. */
  async function exportText(s) {
    if (s.text !== null) return s.text
    const id = s.exportId
    const whole = await grid.loadWhole(
      async (offset) => {
        const a = await call({ type: 'export.piece', exportId: id, offset })
        if (!a.ok) throw Object.assign(new Error(String(a.problem)), { answer: a })
        return a
      },
      { max: EXPORT_MAX, sleep, progress: (done, total) => done < total && ($('export-line').textContent = t('exportLoading', { percent: Math.floor((done / total) * 100) })) }
    )
    $('export-line').textContent = s.line
    if (exportState === s && s.exportId === id) s.text = whole
    return whole
  }
  function resetExportCopy() {
    $('export-copy-icon').setAttribute('href', '#i-copy')
    $('export-copy-label').textContent = t('exportCopy')
  }
  async function copyExport() {
    const s = exportState
    if (s === null || s.exportId === null || exportBusy) return
    clearAlert()
    if (exportPending !== null && exportPending.id === s.exportId) {
      const body = exportPending.text
      exportPending = null
      return writeExportCopy(s, body)
    }
    const startedAt = Date.now()
    exportBusy = true
    try {
      const body = await exportText(s)
      if (copy.callSize(body) > copy.CLIPBOARD_MAX) {
        showAlert(t('problem.too-large'))
        return
      }
      // The click this copy came from is gone once loading outlasted it: one more press writes it
      if (copy.pressAgain(startedAt, Date.now())) {
        exportPending = { id: s.exportId, text: body }
        $('export-copy-label').textContent = t('copyPressAgain')
        return
      }
      await writeExportCopy(s, body)
    } catch (err) {
      showAlert(err && err.answer ? problem(err.answer) : String(err))
    } finally {
      exportBusy = false
    }
  }
  async function writeExportCopy(s, body) {
    try {
      await bridge.clipboard.writeText(body)
      $('export-copy-icon').setAttribute('href', '#i-check')
      $('export-copy-label').textContent = t('exportCopied')
      setTimeout(resetExportCopy, 1600)
    } catch (err) {
      if (text.codeOf(err) === 'NO_GESTURE') {
        exportPending = { id: s.exportId, text: body }
        $('export-copy-label').textContent = t('copyPressAgain')
      } else showAlert(t('copyFailed', { detail: bridgeError(err) }))
    }
  }
  async function saveExport() {
    const s = exportState
    if (s === null || s.exportId === null || exportBusy) return
    clearAlert()
    exportBusy = true
    try {
      // The file is picked first, inside the click; the text is read after
      if (exportHandle === null) {
        const f = await bridge.files.create({ suggestedName: schemaFile.suggestedName(`${current.name}-${s.database}`, new Date()), extensions: ['sql'] })
        if (f === null) return
        exportHandle = f
      }
      const body = await exportText(s)
      await bridge.files.save(exportHandle.handle, body, { revision: null })
      showStatus(t('saved', { name: exportHandle.name }))
      exportHandle = null
    } catch (err) {
      if (text.codeOf(err) === 'NO_GESTURE' && exportHandle !== null) showStatus(t('clickAgain'))
      else {
        exportHandle = null
        showAlert(err && err.answer ? problem(err.answer) : bridgeError(err))
      }
    } finally {
      exportBusy = false
    }
  }

  // ---- Import: a .sql file of schema statements sent in pieces, a plan the person approves once (focus on Cancel),
  //      the import run as a job its view does not hold, and its end or record (schema export and import design, "Import")

  const IMPORT_MAX_CHARS = 5 * 1024 * 1024
  const STATEMENTS_SHOWN = 1024 * 1024
  const SYSTEM_DATABASES = ['information_schema', 'mysql', 'performance_schema', 'sys']
  async function openImport() {
    if (current === null || current.kind === 'redis') return
    if (place.view === 'side') {
      void openTab({ kind: 'import', profileId: current.id, ...(schemaState.database ? { database: schemaState.database } : {}) }, t('importTab'), current.name)
      return
    }
    if (place.view === 'tab' && current.production) showAlert(t('problem.production'))
    if (current.production || mode !== 'write') return
    clearAlert()
    let f
    let body
    try {
      f = await bridge.files.pick({ extensions: ['sql'] })
      if (f === null) return
      ;({ text: body } = await bridge.files.read(f.handle))
    } catch (err) {
      showAlert(text.codeOf(err) === 'TOO_LARGE' ? t('importTooLarge') : t('importReadFailed', { detail: bridgeError(err) }))
      return
    }
    if (body.length > IMPORT_MAX_CHARS) {
      showAlert(t('importTooLarge'))
      return
    }
    closeImportCard()
    const pieces = schemaFile.chunks(body)
    let uploadId
    let offset = 0
    for (let i = 0; i < pieces.length; i++) {
      if (i > 0) await sleep(grid.PIECE_GAP_MS)
      if (pieces.length > 1) showStatus(t('uploading', { percent: Math.floor((i / pieces.length) * 100) }))
      const a = await call({ type: 'import.upload', ...(uploadId !== undefined ? { uploadId } : {}), offset, text: pieces[i] })
      if (!a.ok) {
        showStatus('')
        showAlert(problem(a))
        return
      }
      uploadId = a.uploadId
      offset += pieces[i].length
    }
    showStatus('')
    const list = await schemaLevel('databases')
    const targets = list === null ? [] : list.rows.map(([n]) => String(n))
    const fallback = current.kind === 'mysql' ? String(current.database) || targets.find((n) => !SYSTEM_DATABASES.includes(n)) || '' : targets.includes('public') ? 'public' : (targets[0] ?? 'public')
    const target = (place.view === 'tab' ? place.what.database : schemaState.database) ?? fallback
    importState = { uploadId, fileName: f.name, target, targets: targets.includes(target) || target === '' ? targets : [target, ...targets], plan: null }
    await planImport()
  }
  async function planImport() {
    const s = importState
    if (s === null || current === null) return
    // The plan shown is of the target before: Run waits for the new one (and stays off if planning fails)
    s.plan = null
    $('import-run').disabled = true
    showStatus(t('importChecking'))
    const a = await call({ type: 'import.plan', uploadId: s.uploadId, profile: current, fileName: s.fileName, target: current.kind === 'mysql' ? { database: s.target } : { schema: s.target } })
    showStatus('')
    if (importState !== s) return
    if (!a.ok) {
      showAlert(problem(a))
      if (a.problem === 'no-upload') closeImportCard()
      return
    }
    s.plan = a.plan
    renderImportCard()
  }
  function renderImportCard() {
    const s = importState
    const plan = s.plan
    const v = schemaFile.planView(t, plan, lang)
    $('import-title').textContent = v.title
    $('import-target-label').textContent = t(plan.kind === 'mysql' ? 'importInto' : 'importIntoSchema')
    $('import-target-value').textContent = s.target
    targetBox?.refresh()
    $('import-drops').hidden = v.drops.length === 0
    $('import-drop-list').replaceChildren(...v.drops.map((d) => el('li', { text: d })))
    $('import-lines').replaceChildren(...[v.counts, v.skipped, v.definers, v.others, v.tooMany].filter((x) => x !== null).map((x) => el('span', { text: x })))
    $('import-refused').hidden = v.refused.length === 0
    $('import-refused-list').replaceChildren(
      ...v.refused.map((r) => el('li', {}, [el('code', {}, [el('span', { className: 'ln', text: r.line }), document.createTextNode(r.head)]), el('span', { className: 'why', text: r.why })])),
      ...(v.refusedMore !== null ? [el('li', { className: 'more', text: v.refusedMore })] : [])
    )
    $('import-note-text').textContent = v.note
    $('import-note').classList.toggle('warn', plan.kind === 'mysql')
    $('import-statements').hidden = true
    $('import-statements').textContent = ''
    setStatementsShown(false)
    const run = $('import-run')
    run.disabled = false
    run.hidden = !plan.runnable
    run.textContent = schemaFile.runLabel(t, plan)
    run.className = plan.dropTables > 0 ? 'danger-run' : 'primary'
    $('import-pick').hidden = plan.runnable
    $('import-card').hidden = false
    renderImportStart()
    // On Cancel: a held or doubled Enter must not run the file the moment its plan arrives
    $('import-cancel').focus()
  }
  function closeImportCard() {
    importState = null
    $('import-card').hidden = true
    renderImportStart()
  }
  /** An import's tab starts here, and comes back here: picking a file, unless one waits for approval or runs. */
  function renderImportStart() {
    const offered = place.view === 'tab' && place.what.kind === 'import' && current !== null
    $('import-start').hidden = !offered || importState !== null || (importShown !== null && importShown.state === 'running')
    $('import-start-text').textContent = offered ? t('importStart', { name: current.name }) : ''
  }
  function setStatementsShown(open) {
    $('import-show').setAttribute('aria-expanded', String(open))
    $('import-show-label').textContent = t(open ? 'importHide' : 'importShow')
  }
  async function toggleStatements() {
    const pre = $('import-statements')
    if (!pre.hidden) {
      pre.hidden = true
      setStatementsShown(false)
      return
    }
    const s = importState
    if (s === null || s.plan === null) return
    try {
      let total = 0
      const whole = await grid.loadWhole(
        async (offset) => {
          const a = await call({ type: 'import.statements', planId: s.plan.id, offset })
          if (!a.ok) throw Object.assign(new Error(String(a.problem)), { answer: a })
          total = a.total
          return a
        },
        { max: STATEMENTS_SHOWN, sleep }
      )
      if (importState !== s) return
      pre.textContent = whole
      pre.hidden = false
      setStatementsShown(true)
      if (whole.length < total) showStatus(t('importStatementsCut'))
    } catch (err) {
      showAlert(err && err.answer ? problem(err.answer) : String(err))
    }
  }
  async function runImport() {
    const s = importState
    if (s === null || s.plan === null || !s.plan.runnable) return
    const plan = s.plan
    const a = await call({ type: 'import.act', view: viewId, planId: plan.id })
    if (!a.ok) {
      showAlert(problem(a))
      if (a.problem === 'no-plan') closeImportCard()
      return
    }
    closeImportCard()
    followImport({ jobId: a.jobId, kind: plan.kind, fileName: plan.fileName, total: plan.total, state: 'running', done: 0, running: null })
  }
  /** Shows an import's record and, while it runs, follows its progress and its end. */
  function followImport(record) {
    importShown = { ...record }
    renderImportEnd()
    if (record.state !== 'running' || jobs.has(record.jobId)) return
    const mine = () => importShown !== null && importShown.jobId === record.jobId
    track(record.jobId, {
      kind: 'import',
      progress(m) {
        if (!mine()) return
        importShown.done = m.done
        importShown.total = m.total
        renderImportEnd()
      },
      end(m) {
        if (!mine()) return
        if (m.state === undefined) {
          void refreshImportStatus()
          return
        }
        importShown = { ...importShown, state: m.state, done: m.done, total: m.total, failed: m.failed ?? null, running: null }
        renderImportEnd()
      },
      lost: () => void refreshImportStatus()
    })
  }
  async function refreshImportStatus() {
    if (current === null || current.kind === 'redis') return
    const for_ = current.id
    const a = await call({ type: 'import.status', profileId: for_ })
    if (current === null || current.id !== for_ || !a.ok) return
    if (a.record === null) {
      importShown = null
      renderImportEnd()
    } else followImport(a.record)
  }
  function renderImportEnd() {
    const r = importShown
    renderImportStart()
    $('import-record').hidden = r === null || place.view !== 'side'
    if (r === null) {
      $('import-end').hidden = true
      return
    }
    const v = schemaFile.endView(t, r)
    const running = r.state === 'running'
    $('import-end-title').textContent = running ? t('importRunning', { file: r.fileName }) : r.fileName
    $('import-end').className = `tx ${v.tone}`
    $('import-end-dot').className = v.tone === 'ok' ? 'dot' : v.tone === 'err' ? 'dot err' : 'dot warn'
    // The sidebar's view says there is one; its tab shows how it goes, or how it ended
    $('import-record-dot').className = $('import-end-dot').className
    $('import-record-text').textContent = running ? t('importRunning', { file: r.fileName }) : t('importRecord', { file: r.fileName })
    $('import-progress').hidden = !running
    $('import-progress-bar').style.width = `${r.total > 0 ? Math.round(((r.done ?? 0) / r.total) * 100) : 0}%`
    $('import-end-lines').replaceChildren(...v.lines.map((x) => el('span', { text: x })))
    $('import-failed-text').hidden = v.failed === null || v.failed.text === ''
    $('import-failed-text').textContent = v.failed !== null ? v.failed.text : ''
    $('import-failed-message').hidden = v.failed === null
    $('import-failed-message').textContent = v.failed !== null ? `${v.failed.head} ${v.failed.message}` : ''
    const notes = running ? [t('importGoesOn'), ...(r.kind === 'mysql' ? [t('importCancelMysqlNote')] : [])] : v.restFrom !== null ? [t('importRestFrom', { number: v.restFrom })] : []
    $('import-end-note').textContent = notes.join(' ')
    $('import-end-note').hidden = notes.length === 0
    $('import-stop').hidden = !running
    $('rest-copy').hidden = !v.rest
    $('rest-save').hidden = !v.rest
    $('import-refresh').hidden = r.state !== 'done'
    $('import-dismiss').hidden = running
    $('import-end').hidden = false
  }
  /** What a failed or stopped MySQL import did not run, as a file mysql runs, read once in pieces. */
  async function restText() {
    const whole = await grid.loadWhole(
      async (offset) => {
        const a = await call({ type: 'import.rest', profileId: current.id, offset })
        if (!a.ok) throw Object.assign(new Error(String(a.problem)), { answer: a })
        return a
      },
      { max: IMPORT_MAX_CHARS * 2, sleep }
    )
    return whole
  }
  async function copyRest() {
    if (current === null || importShown === null || restBusy) return
    clearAlert()
    const key = importShown.jobId
    const write = async (body) => {
      try {
        await bridge.clipboard.writeText(body)
        $('rest-copy-icon').setAttribute('href', '#i-check')
        $('rest-copy-label').textContent = t('restCopied')
        setTimeout(() => {
          $('rest-copy-icon').setAttribute('href', '#i-copy')
          $('rest-copy-label').textContent = t('copyRest')
        }, 1600)
      } catch (err) {
        if (text.codeOf(err) === 'NO_GESTURE') {
          restPending = { key, text: body }
          $('rest-copy-label').textContent = t('copyPressAgain')
        } else showAlert(t('copyFailed', { detail: bridgeError(err) }))
      }
    }
    if (restPending !== null && restPending.key === key) {
      const body = restPending.text
      restPending = null
      return write(body)
    }
    const startedAt = Date.now()
    restBusy = true
    try {
      const body = await restText()
      if (copy.pressAgain(startedAt, Date.now())) {
        restPending = { key, text: body }
        $('rest-copy-label').textContent = t('copyPressAgain')
        return
      }
      await write(body)
    } catch (err) {
      showAlert(err && err.answer ? problem(err.answer) : String(err))
    } finally {
      restBusy = false
    }
  }
  async function saveRest() {
    if (current === null || importShown === null || restBusy) return
    clearAlert()
    restBusy = true
    try {
      if (restHandle === null) {
        const base = importShown.fileName.replace(/\.sql$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-') || 'import'
        const f = await bridge.files.create({ suggestedName: `${base}-not-run.sql`, extensions: ['sql'] })
        if (f === null) return
        restHandle = f
      }
      const body = await restText()
      await bridge.files.save(restHandle.handle, body, { revision: null })
      showStatus(t('saved', { name: restHandle.name }))
      restHandle = null
    } catch (err) {
      if (text.codeOf(err) === 'NO_GESTURE' && restHandle !== null) showStatus(t('clickAgain'))
      else {
        restHandle = null
        showAlert(err && err.answer ? problem(err.answer) : bridgeError(err))
      }
    } finally {
      restBusy = false
    }
  }
  async function dismissImport() {
    if (current === null || importShown === null) return
    const a = await call({ type: 'import.dismiss', profileId: current.id })
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    importShown = null
    restPending = null
    renderImportEnd()
  }

  // ---- Redis

  /** One scan answer: from SCAN's `cursor`, past the first `skip` keys of that step (an answer holds what fits one message,
   *  and the next goes on inside the same step). */
  async function scanKeys(cursor, skip = 0) {
    clearAlert()
    const a = await call({ type: 'redis.scan', profile: current, cursor, skip, pattern: $('r-pattern').value || '*', count: Number($('r-count').value) || 100 })
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    const ul = $('r-keys')
    if (cursor === '0' && skip === 0) ul.replaceChildren()
    for (const k of a.keys) {
      const ttl = grid.ttlText(t, k.ttlMs)
      ul.append(el('li', {}, [el('button', { type: 'button', className: 'name', text: k.key, title: k.key, onclick: () => void openKey(k.key) }), el('span', { className: 'kind', text: k.type }), el('span', { className: 'faint small', text: ttl })]))
    }
    redisCursor = a.cursor
    redisSkip = typeof a.skip === 'number' ? a.skip : 0
    $('r-next').hidden = redisCursor === '0' && redisSkip === 0
    $('r-none').hidden = ul.children.length > 0
  }
  async function openKey(key) {
    const a = await call({ type: 'redis.value', view: viewId, profile: current, key })
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    await showResult({ resultId: a.result.id, columns: a.result.columns, rowCount: a.result.rowCount, cut: false, truncatedBytes: a.result.truncatedBytes }, false)
    if (a.result.cut) $('result-note').textContent = t('keyCut')
  }

  // ---- Save for agent

  function agentText() {
    const o = { profile: { name: current.name, kind: current.kind, database: current.database } }
    if ($('inc-schema').checked && schemaState.table !== null && schemaState.columns !== null)
      o.schema = {
        tables: [
          {
            name: schemaState.table,
            columns: schemaState.columns.map((c) => ({ name: c[0], type: c[1], nullable: c[2] })),
            indexes: schemaState.indexes.map((i) => i.filter((x) => x !== '').join(' '))
          }
        ]
      }
    if ($('inc-plan').checked && lastPlan !== '') o.plan = lastPlan
    if ($('inc-rows').checked && result !== null && result.columns.length > 0) o.rows = { columns: result.columns, rows: context.cellValues(result.rows, grid.formatBytes), total: result.rowCount }
    return o.schema || o.plan || o.rows ? context.contextMarkdown(o) : null
  }
  /** A table's tab reads its columns and indexes only when a file needs them. */
  async function readTableShape() {
    if (schemaState.table === null || schemaState.columns !== null) return
    const { database, table } = schemaState
    const cols = await schemaLevel('columns', database, table)
    const idx = await schemaLevel('indexes', database, table)
    if (cols !== null && idx !== null && schemaState.table === table) schemaState = { database, table, columns: cols.rows, indexes: idx.rows }
  }
  async function previewAgent() {
    await readTableShape()
    const md = agentText()
    $('agent-text').textContent = md ?? t('nothingToSave')
    return md
  }
  async function saveAgent() {
    const md = await previewAgent()
    if (md === null) return
    try {
      if (agentHandle === null) {
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13)
        const slug = current.name.replace(/[^A-Za-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '') || 'db'
        const f = await bridge.files.create({ suggestedName: `db-${slug}-${stamp}.md`, extensions: ['md'] })
        if (f === null) return
        agentHandle = f
      }
      await bridge.files.save(agentHandle.handle, md, { revision: null })
      showStatus(t('saved', { name: agentHandle.name }))
      agentHandle = null
    } catch (err) {
      // A dialog that outlasted the click window: one more click writes it
      if (text.codeOf(err) === 'NO_GESTURE' && agentHandle !== null) showStatus(t('clickAgain'))
      else {
        agentHandle = null
        showAlert(bridgeError(err))
      }
    }
  }

  // ---- Start

  function start() {
    pickerBox = listbox.attach($('conn-picker'), $('conn-list'), {
      options: () => [
        ...list.map((p) => ({
          label: p.name,
          extra: [...(p.production ? [{ text: t('productionBadge'), className: 'badge-prod' }] : []), { text: t(`kind.${p.kind}`), className: 'kind' }]
        })),
        { label: t('newProfile') }
      ],
      selected: () => (current === null ? -1 : list.findIndex((p) => p.id === current.id)),
      onPick: (i) => {
        // As a native select, picking the connection already picked changes nothing
        if (i < list.length) {
          if (current === null || list[i].id !== current.id) void pick(list[i])
        }
        else openForm(profiles.newProfile('mysql', () => profiles.newId(random)))
      }
    })
    kindBox = listbox.attach($('f-kind'), $('f-kind-list'), {
      options: () => KINDS.map((k) => ({ label: t(`kind.${k}`) })),
      selected: () => KINDS.indexOf(formKind),
      onPick: (i) => {
        formKind = KINDS[i]
        $('f-port').value = String(profiles.defaultPort(formKind))
        $('f-database').value = formKind === 'redis' ? '0' : ''
        renderFormChoices()
        renderFormNotes()
      }
    })
    tlsBox = listbox.attach($('f-tls'), $('f-tls-list'), {
      options: () => TLS.map((x) => ({ label: t(`tls.${x}`) })),
      selected: () => TLS.indexOf(formTls),
      onPick: (i) => {
        tlsTouched = true
        formTls = TLS[i]
        renderFormChoices()
        renderFormNotes()
      }
    })
    label()
    $('new-profile').addEventListener('click', () => openForm(profiles.newProfile('mysql', () => profiles.newId(random))))
    $('edit-profile').addEventListener('click', () => current !== null && openForm(current))
    $('delete-profile').addEventListener('click', () => current !== null && askDelete(current))
    $('f-production').addEventListener('change', renderAgentsBox)
    $('f-host').addEventListener('input', () => {
      if (!tlsTouched) formTls = profiles.defaultTls($('f-host').value.trim())
      renderFormChoices()
      renderFormNotes()
    })
    $('f-save').addEventListener('click', () => void saveForm())
    $('f-cancel').addEventListener('click', () => ($('form').hidden = true))
    $('f-pick-ca').addEventListener('click', () => void pickCa())
    $('f-clear-ca').addEventListener('click', () => {
      delete editing.ca
      renderFormNotes()
    })
    $('forget-password').addEventListener('click', () => void forgetPassword())
    $('confirm-yes').addEventListener('click', () => {
      const act = confirmAction
      confirmAction = null
      $('confirm').hidden = true
      void act?.()
    })
    $('confirm-no').addEventListener('click', () => {
      confirmAction = null
      $('confirm').hidden = true
    })
    $('connect').addEventListener('click', () => void connect())
    $('disconnect').addEventListener('click', () => void disconnect())
    $('mode-read').addEventListener('click', () => setMode('read'))
    $('mode-write').addEventListener('click', () => setMode('write'))
    listbox.rove($('mode-seg'), '[role=radio]', { vertical: false, onMove: (b) => setMode(b.id === 'mode-write' ? 'write' : 'read') })
    $('schema-load').addEventListener('click', () => void loadSchema())
    $('schema-structure').addEventListener('click', () => openStructure(schemaState))
    $('schema-fold').addEventListener('click', () => {
      const open = $('schema-body').hidden
      $('schema-body').hidden = !open
      $('schema-fold').setAttribute('aria-expanded', String(open))
    })
    $('new-query').addEventListener('click', openFromSide)
    popover($('history-btn'), $('history'), buildHistory)
    $('run').addEventListener('click', () => void run(undefined))
    $('explain').addEventListener('click', () => void run('plan'))
    $('explain-analyze').addEventListener('click', () => void run('analyze'))
    $('sql-text').addEventListener('input', keepTab)
    $('sql-text').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        void run(undefined)
      }
    })
    $('cancel-run').addEventListener('click', () => {
      if (statementJob !== null) void call({ type: 'cancel', jobId: statementJob })
    })
    $('agent-toggle').addEventListener('click', () => {
      const open = $('agent').hidden
      $('agent').hidden = !open
      $('agent-toggle').setAttribute('aria-expanded', String(open))
    })
    $('ask-run').addEventListener('click', () => void approve())
    $('ask-cancel').addEventListener('click', () => {
      pendingPlan = null
      $('ask').hidden = true
    })
    $('ask').addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        pendingPlan = null
        $('ask').hidden = true
      }
    })
    $('tx-commit').addEventListener('click', () => void endTx('commit'))
    $('tx-rollback').addEventListener('click', () => void endTx('rollback'))
    $('prev').addEventListener('click', () => {
      if (result === null) return
      result.starts.pop()
      void loadPage(result.starts.at(-1) ?? 0)
    })
    $('next').addEventListener('click', () => {
      if (result === null || result.next === null) return
      result.starts.push(result.next)
      void loadPage(result.next)
    })
    $('row-copy').addEventListener('click', () => void copyRows())
    popover($('row-copy-more'), $('copy-menu'), buildCopyMenu)
    // In the result (its bar and its grid), Ctrl+A picks this page's rows and Ctrl+C copies the picked ones; text the
    // person selected copies as text, and the whole-value card keeps the browser's own keys
    $('result').addEventListener('keydown', (e) => {
      if (e.target instanceof Element && e.target.closest('#cell') !== null) return
      if (!(e.ctrlKey || e.metaKey) || result === null || !pickable()) return
      const key = e.key.toLowerCase()
      if (key === 'a') {
        e.preventDefault()
        picked = result.rows.map((_, i) => i)
        drawPicks()
      } else if (key === 'c' && String(window.getSelection() ?? '') === '' && picked.length > 0) {
        e.preventDefault()
        void copyRows()
      }
    })
    $('cell-close').addEventListener('click', () => ($('cell').hidden = true))
    $('r-scan').addEventListener('click', () => void scanKeys('0'))
    $('r-next').addEventListener('click', () => void scanKeys(redisCursor, redisSkip))
    $('agent-preview').addEventListener('click', () => void previewAgent())
    $('agent-save').addEventListener('click', () => void saveAgent())
    // Export and import (schema export and import design)
    $('schema-export').addEventListener('click', () => void openExport(undefined))
    $('schema-import').addEventListener('click', () => void openImport())
    listbox.rove($('tree-menu'), 'button', { vertical: true })
    $('tree-menu').addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || e.key === 'Tab') closeTreeMenu()
    })
    document.addEventListener('mousedown', (e) => {
      if (!$('tree-menu').hidden && !$('tree-menu').contains(e.target)) closeTreeMenu()
    })
    $('export-close').addEventListener('click', () => closeExport())
    for (const id of ['export-scope-all', 'export-scope-tables'])
      $(id).addEventListener('change', () => {
        renderExportTables()
        scheduleExport()
      })
    for (const id of ['export-views', 'export-routines', 'export-triggers']) $(id).addEventListener('change', scheduleExport)
    popover($('export-tables'), $('export-tables-menu'), buildTablesMenu)
    $('export-copy').addEventListener('click', () => void copyExport())
    $('export-save').addEventListener('click', () => void saveExport())
    targetBox = listbox.attach($('import-target'), $('import-target-list'), {
      options: () => (importState === null ? [] : importState.targets.map((n) => ({ label: n }))),
      selected: () => (importState === null ? -1 : importState.targets.indexOf(importState.target)),
      onPick: (i) => {
        if (importState === null || importState.targets[i] === importState.target) return
        importState.target = importState.targets[i]
        void planImport()
      }
    })
    $('import-show').addEventListener('click', () => void toggleStatements())
    $('import-run').addEventListener('click', () => void runImport())
    $('import-pick').addEventListener('click', () => void openImport())
    $('import-pick-file').addEventListener('click', () => void openImport())
    $('import-record').addEventListener('click', () => void openImport())
    $('import-cancel').addEventListener('click', () => closeImportCard())
    $('import-card').addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) closeImportCard()
    })
    $('import-stop').addEventListener('click', () => {
      if (importShown !== null && importShown.state === 'running') void call({ type: 'cancel', jobId: importShown.jobId })
    })
    $('rest-copy').addEventListener('click', () => void copyRest())
    $('rest-save').addEventListener('click', () => void saveRest())
    $('import-refresh').addEventListener('click', () => {
      // The list is the sidebar's: an import's tab asks it to read again
      if (place.view === 'tab') bus.postMessage({ type: 'schema', profileId: current?.id })
      else void loadSchema()
    })
    $('import-dismiss').addEventListener('click', () => void dismissImport())
    $('activity-load').addEventListener('click', () => void loadActivity())
    $('activity-fold').addEventListener('click', () => {
      const open = $('activity-body').hidden
      $('activity-body').hidden = !open
      $('activity-fold').setAttribute('aria-expanded', String(open))
    })
    // Agents read at any time: the list is read again while the panel is in view
    setInterval(() => {
      if (document.visibilityState === 'visible') void loadActivity()
    }, ACTIVITY_MS)
    bridge.host.onMessage(onMessage)
    // The sidebar and a tab may both change the project's connections: a view reads them again when it gets the focus
    window.addEventListener('focus', () => {
      void loadProfiles()
      void loadActivity()
      void readHistory()
    })
    bus.onmessage = ({ data }) => {
      if (data.type === 'profiles') void loadProfiles()
      else if (data.type === 'schema' && place.view !== 'tab' && current !== null && current.id === data.profileId) {
        if (data.database !== undefined) void refreshTables(data.database)
        else void loadSchema()
      }
    }
    setInterval(renew, RENEW_MS)
    document.addEventListener('visibilitychange', () => {
      // Hidden, this view's timers may soon wake once a minute: the Host code keeps its jobs longer for that
      renew()
    })
    // A statement ends with the page and an open transaction is rolled back (the lease does it too, should these not arrive)
    window.addEventListener('pagehide', () => {
      if (statementJob !== null) void call({ type: 'cancel', jobId: statementJob })
      if (tx !== null) void call({ type: 'tx.rollback', txId: tx.id })
    })
    window.astera.context().then(
      async (ctx) => {
        lang = text.langOf(ctx && ctx.lang)
        t = text.translator(lang)
        projectKeyNow = profiles.projectKey(ctx && ctx.project ? ctx.project.root : null)
        K = profiles.keys(projectKeyNow)
        place = tabs.placeOf(ctx)
        label()
        await begin()
      },
      () => void begin()
    )
  }
  /** Draws the page for where it is, then reads what it shows. */
  async function begin() {
    document.body.classList.add(`view-${place.view}`)
    // With one column for everything the schema starts folded, so the statement is in view
    if (place.view === 'both' && window.matchMedia('(max-width: 719px)').matches) {
      $('schema-body').hidden = true
      $('schema-fold').setAttribute('aria-expanded', 'false')
    }
    // The sidebar's view has no work beside it: what it must say goes under the connection
    if (place.view === 'side') $('side-slot').append($('alert'), $('agent-elsewhere'), $('agent-requests'), $('agent-more'), $('status'))
    if (place.view === 'tab') {
      if (place.what.kind === 'table' || place.what.kind === 'query') $('sql').querySelector('.toolbar').prepend($('tab-conn'))
      else if (tabs.parts(place, 'mysql').structure) editor.slot().prepend($('tab-conn'))
      bridge.panels.onOpen(openedAgain)
    }
    $('layout').hidden = false
    await loadProfiles()
    if (place.view === 'tab') return startTab()
    void loadAgentRequests()
    void loadActivity()
  }

  start()
})()
