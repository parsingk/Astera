// Database Explorer's panel (PE-05). It runs in the panel's sandboxed guest: no Node and no network. Connections are
// made by the plugin's own Host code, reached through window.astera.host.send (answers) and host.onMessage (a job's end,
// an open transaction); the broker is used only to pick a CA file, to write the file Save for agent makes, and to put
// copied rows on the clipboard. Profiles and the statement history are kept in the panel's storage, per project; a
// password goes once to the Host code, which keeps it in the plugin's secret store, and the field is emptied. The page
// draws from the theme Astera hands it (plugin panel theme design): the connection picker atop the left sidebar, the
// schema list under it, the statement and the result beside them. The rules live in the DOM-free modules beside it (lib/,
// tested in Node); this file wires them to the page and is checked in the app on the hidden desktop. Text goes in with
// textContent.
'use strict'
;(() => {
  const { text, profiles, grid, context, listbox, copy } = globalThis.databaseExplorer
  const $ = (id) => document.getElementById(id)
  const bridge = window.astera

  const RENEW_MS = 10_000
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
  let K = profiles.keys('none')
  let list = []
  /** The profile picked, whether it is connected, and the one in the form (a copy, saved on Save). */
  let current = null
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
        job.end({ v: 1, type: 'job.end', jobId: id, failure: 'cancelled' })
      }
    })
  }

  // ---- Profiles: the picker atop the sidebar, new, edit and delete on its title row

  async function loadProfiles() {
    list = profiles.readProfiles(await bridge.storage.get(K.profiles))
    if (current !== null) current = list.find((p) => p.id === current.id) ?? null
    renderPicker()
  }
  async function saveProfiles() {
    await bridge.storage.set(K.profiles, list)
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
    $('f-error').hidden = true
    $('password').value = ''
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
    return {
      ...editing,
      kind,
      name: $('f-name').value.trim(),
      host: $('f-host').value.trim(),
      port: Number.isInteger(port) ? port : NaN,
      database: kind === 'redis' ? (db.trim() === '' ? 0 : Number(db)) : db,
      user: $('f-user').value,
      tls: formTls,
      production: $('f-production').checked
    }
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
    if (current !== null && current.id === draft.id) await pick(draft)
  }
  async function refreshPasswordState() {
    if (editing === null) return
    const a = await call({ type: 'secret.has', profileId: editing.id })
    $('password-state').textContent = a.ok && a.has ? t('passwordSet') : t('passwordNone')
  }
  async function savePassword() {
    if (editing === null || $('password').value === '') return
    const a = await call({ type: 'secret.set', profileId: editing.id, password: $('password').value })
    // The password never stays in the page
    $('password').value = ''
    if (!a.ok) showAlert(problem(a))
    await refreshPasswordState()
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

  async function pick(p) {
    current = p
    connected = false
    clearAlert()
    renderPicker()
    renderCurrent()
    history = (await bridge.storage.get(K.history(p.id))) ?? []
    if (!Array.isArray(history)) history = []
    await connect()
  }
  function renderCurrent() {
    const p = current
    $('conn-state').hidden = p === null
    $('conn-server').textContent = p === null ? '' : t('notConnected')
    $('connect').hidden = p === null
    $('disconnect').hidden = true
    $('production-banner').hidden = p === null || !p.production
    $('sql').hidden = p === null || p.kind === 'redis'
    $('schema').hidden = p === null || p.kind === 'redis'
    $('redis').hidden = p === null || p.kind !== 'redis'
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
  }
  async function connect() {
    if (current === null) return
    showStatus(t('loading'))
    const a = await call({ type: 'connect', profile: current })
    showStatus('')
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    connected = true
    $('conn-server').textContent = t('connected', { server: a.server, tls: a.tls === 'verified' ? t('tlsVerified') : t('tlsOff') })
    $('connect').hidden = true
    $('disconnect').hidden = false
    renderPicker()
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
  /** A row of the list: a database (a button that says whether its tables are open under it) or a table. */
  function treeRow(kind, name, onclick, title) {
    const b = el('button', { type: 'button', title: title ?? name, onclick })
    if (kind === 'db') b.append(icon('down', 'chev'))
    b.append(icon(kind, 'ico'), el('span', { className: 'label', text: name }))
    if (kind === 'db') b.setAttribute('aria-expanded', 'false')
    return el('li', {}, [b])
  }
  async function loadSchema() {
    clearAlert()
    const r = await schemaLevel('databases')
    if (r === null) return
    // PostgreSQL's first level is the connected database's schemas (Task 5's ruling)
    $('schema-tree').setAttribute('aria-label', t(current.kind === 'postgres' ? 'schemas' : 'databases'))
    $('schema-tree').replaceChildren(...r.rows.map(([name]) => treeRow('db', name, () => void loadTables(name))))
    $('schema-cut').hidden = !r.cut
    $('schema-table').hidden = true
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
  async function loadTables(database) {
    const tree = $('schema-tree')
    const row = [...tree.children].find((li) => li.querySelector('.label')?.textContent === database)
    // A click on the open database closes it
    if (row && row.querySelector('ul') !== null) {
      row.querySelector('ul').remove()
      row.querySelector('button').setAttribute('aria-expanded', 'false')
      return
    }
    schemaState = { database, table: null, columns: null, indexes: null }
    const r = await schemaLevel('tables', database)
    if (r === null) return
    for (const li of tree.children) {
      li.querySelector('ul')?.remove()
      li.querySelector('button')?.setAttribute('aria-expanded', 'false')
    }
    markPicked(tree, database)
    if (!row) return
    row.querySelector('button').setAttribute('aria-expanded', 'true')
    const tables = el('ul', {}, r.rows.map(([name, type]) => treeRow('table', name, () => void loadTable(database, name), type)))
    if (r.cut) tables.append(el('li', { className: 'note small', text: t('schemaCut') }))
    row.append(tables)
    $('schema-table').hidden = true
  }
  async function loadTable(database, table) {
    const cols = await schemaLevel('columns', database, table)
    const idx = await schemaLevel('indexes', database, table)
    if (cols === null || idx === null) return
    const tables = [...$('schema-tree').children].find((li) => li.querySelector('.label')?.textContent === database)?.querySelector('ul')
    if (tables) markPicked(tables, table)
    schemaState = { database, table, columns: cols.rows, indexes: idx.rows }
    $('schema-table-name').textContent = `${database}.${table}`
    const lines = [...cols.rows.map((c) => c.slice(0, 3).join('  ')), '', ...idx.rows.map((i) => i.join('  '))]
    if (cols.cut || idx.cut) lines.push('', t('schemaCut'))
    $('schema-cols').textContent = lines.join('\n')
    $('schema-table').hidden = false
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
                  close()
                  $('sql-text').focus()
                }
              })
            ])
          ))
    )
  }
  async function remember(sql) {
    history = profiles.historyAfterAdd(history, sql)
    await bridge.storage.set(K.history(current.id), history).catch(() => {})
  }
  async function run(explain) {
    if (current === null || statementJob !== null) return
    clearAlert()
    const sql = $('sql-text').value
    const timeoutS = Number($('timeout').value) || 30
    // One transaction at a time: a second write would take over the open one's Commit and Roll back
    if (mode === 'write' && explain === undefined && tx !== null) {
      showAlert(t('txFirst'))
      return
    }
    if (mode === 'write' && explain === undefined) return planWrite(sql, timeoutS)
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
        void showResult(m, explain !== undefined)
      }
    })
  }

  async function showResult(m, isPlan) {
    result = { id: m.resultId, columns: m.columns, rows: [], rowCount: m.rowCount, ms: m.ms, offset: 0, starts: [0], next: null, cut: m.cut, truncatedBytes: m.truncatedBytes }
    const notes = []
    if (m.cut) notes.push(t('resultCut'))
    if (m.truncatedBytes) notes.push(t('resultBytes'))
    if (typeof m.affectedRows === 'number') notes.push(t('affected', { n: m.affectedRows }))
    if (m.rowCount === 0 && m.columns.length > 0) notes.push(t('noRows'))
    $('result-note').textContent = notes.join(' ')
    $('result-note').className = m.cut || m.truncatedBytes ? 'warn' : ''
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
    const a = await call({ type: 'write.act', view: viewId, planId: p.id })
    if (!a.ok) {
      showAlert(problem(a))
      return
    }
    void remember(p.statement)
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
    if ($('inc-schema').checked && schemaState.table !== null)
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
  function previewAgent() {
    const md = agentText()
    $('agent-text').textContent = md ?? t('nothingToSave')
    return md
  }
  async function saveAgent() {
    const md = previewAgent()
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
    $('save-password').addEventListener('click', () => void savePassword())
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
    $('schema-fold').addEventListener('click', () => {
      const open = $('schema-body').hidden
      $('schema-body').hidden = !open
      $('schema-fold').setAttribute('aria-expanded', String(open))
    })
    // The narrow sidebar view has one column: the schema starts folded so the statement is in view
    if (window.matchMedia('(max-width: 719px)').matches) {
      $('schema-body').hidden = true
      $('schema-fold').setAttribute('aria-expanded', 'false')
    }
    popover($('history-btn'), $('history'), buildHistory)
    $('run').addEventListener('click', () => void run(undefined))
    $('explain').addEventListener('click', () => void run('plan'))
    $('explain-analyze').addEventListener('click', () => void run('analyze'))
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
    bridge.host.onMessage(onMessage)
    // The sidebar and a tab may both change the project's connections: a view reads them again when it gets the focus
    window.addEventListener('focus', () => void loadProfiles())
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
        K = profiles.keys(profiles.projectKey(ctx && ctx.project ? ctx.project.root : null))
        label()
        await loadProfiles()
      },
      () => void loadProfiles()
    )
  }

  start()
})()
