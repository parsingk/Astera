// Database Explorer's panel (PE-05). It runs in the panel's sandboxed guest: no Node and no network. Connections are
// made by the plugin's own Host code, reached through window.astera.host.send (answers) and host.onMessage (a job's end,
// an open transaction); the broker is used only to pick a CA file and to write the file Save for agent makes. Profiles
// and the statement history are kept in the panel's storage, per project; a password goes once to the Host code, which
// keeps it in the plugin's secret store, and the field is emptied. The rules live in the DOM-free modules beside it
// (lib/, tested in Node); this file wires them to the page and is checked in the app on the hidden desktop. Text goes
// in with textContent.
'use strict'
;(() => {
  const { text, profiles, grid, context } = globalThis.databaseExplorer
  const $ = (id) => document.getElementById(id)
  const bridge = window.astera

  const RENEW_MS = 10_000
  const TX_MAX_S = 120
  const CELL_MAX = 1024 * 1024
  const EARLY_KEPT = 50

  let lang = 'en'
  let t = text.translator(lang)
  const random = (n) => crypto.getRandomValues(new Uint8Array(n))
  const viewId = profiles.newId(random) + profiles.newId(random)
  let K = profiles.keys('none')
  let list = []
  /** The profile picked, and the one in the form (a copy, saved on Save). */
  let current = null
  let editing = null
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

  const el = (tag, props = {}, children = []) => {
    const e = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') e.textContent = v
      else if (k.startsWith('aria') || k === 'title') e.setAttribute(k === 'ariaLabel' ? 'aria-label' : k, v)
      else e[k] = v
    }
    e.append(...children)
    return e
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

  // ---- Profiles

  async function loadProfiles() {
    list = profiles.readProfiles(await bridge.storage.get(K.profiles))
    renderProfiles()
  }
  async function saveProfiles() {
    await bridge.storage.set(K.profiles, list)
  }
  function renderProfiles() {
    const ul = $('profiles')
    ul.replaceChildren()
    $('no-profiles').hidden = list.length > 0
    for (const p of list) {
      const li = el('li', { className: current !== null && current.id === p.id ? 'selected' : '' })
      li.append(el('button', { type: 'button', className: 'name', text: p.name, title: `${t(`kind.${p.kind}`)} · ${p.host}:${p.port}`, onclick: () => void pick(p) }))
      li.append(el('span', { className: 'badge', text: t(`kind.${p.kind}`) }))
      if (p.production) li.append(el('span', { className: 'badge production', text: t('productionBadge') }))
      li.append(el('button', { type: 'button', className: 'small', text: t('edit'), onclick: () => openForm(p) }))
      li.append(el('button', { type: 'button', className: 'small', text: t('delete'), onclick: () => askDelete(p) }))
      ul.append(li)
    }
  }

  function openForm(p) {
    editing = JSON.parse(JSON.stringify(p))
    tlsTouched = false
    $('f-kind').value = editing.kind
    $('f-name').value = editing.name
    $('f-host').value = editing.host
    $('f-port').value = String(editing.port)
    $('f-database').value = String(editing.database)
    $('f-user').value = editing.user
    $('f-tls').value = editing.tls
    $('f-production').checked = editing.production
    $('f-error').hidden = true
    $('password').value = ''
    renderFormNotes()
    $('form').hidden = false
    void refreshPasswordState()
    $('f-name').focus()
  }
  function readForm() {
    const kind = $('f-kind').value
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
      tls: $('f-tls').value,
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
    renderProfiles()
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
        renderCurrent()
      }
      if (editing !== null && editing.id === p.id) $('form').hidden = true
      renderProfiles()
    }
    $('confirm-text').textContent = t('askDelete', { name: p.name })
    $('confirm').hidden = false
    $('confirm-no').focus()
  }

  // ---- The connection picked

  async function pick(p) {
    current = p
    clearAlert()
    renderProfiles()
    renderCurrent()
    history = (await bridge.storage.get(K.history(p.id))) ?? []
    if (!Array.isArray(history)) history = []
    renderHistory()
    await connect()
  }
  function renderCurrent() {
    const p = current
    $('conn-name').textContent = p === null ? '' : p.name
    $('conn-state').textContent = p === null ? '' : t('notConnected')
    $('connect').hidden = p === null
    $('disconnect').hidden = true
    $('production-banner').hidden = p === null || !p.production
    $('sql').hidden = p === null || p.kind === 'redis'
    $('redis').hidden = p === null || p.kind !== 'redis'
    $('agent').hidden = p === null || p.kind === 'redis'
    $('result').hidden = true
    if (p !== null) {
      $('mode-write-wrap').hidden = current.production
      if (current.production) setMode('read')
      else setMode(mode)
    }
    schemaState = { database: null, table: null, columns: null, indexes: null }
    $('schema-dbs').replaceChildren()
    $('schema-tables').replaceChildren()
    $('schema-dbs-title').hidden = true
    $('schema-tables-title').hidden = true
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
    $('conn-state').textContent = t('connected', { server: a.server, tls: a.tls === 'verified' ? t('tlsVerified') : t('tlsOff') })
    $('connect').hidden = true
    $('disconnect').hidden = false
  }
  async function disconnect() {
    if (current === null) return
    await call({ type: 'disconnect', profileId: current.id })
    $('conn-state').textContent = t('notConnected')
    $('connect').hidden = false
    $('disconnect').hidden = true
  }
  function setMode(m) {
    mode = current !== null && current.production ? 'read' : m
    $('mode-read').checked = mode === 'read'
    $('mode-write').checked = mode === 'write'
    $('mode-note').textContent = t(mode === 'read' ? 'readNote' : 'writeNote')
    $('explain').disabled = mode === 'write'
    $('explain-analyze').disabled = mode === 'write'
  }

  // ---- Schema

  async function schemaLevel(level, database, table) {
    const a = await call({ type: 'schema', view: viewId, profile: current, level, ...(database ? { database } : {}), ...(table ? { table } : {}) })
    if (!a.ok) {
      showAlert(problem(a))
      return null
    }
    // As many rows as one answer holds; `cut` when there were more
    return { rows: a.rows, cut: a.cut === true }
  }
  const cutNote = () => el('li', { className: 'muted small', text: t('schemaCut') })
  async function loadSchema() {
    clearAlert()
    const r = await schemaLevel('databases')
    if (r === null) return
    $('schema-dbs-title').textContent = t(current.kind === 'postgres' ? 'schemas' : 'databases')
    $('schema-dbs-title').hidden = false
    const ul = $('schema-dbs')
    ul.replaceChildren()
    for (const [name] of r.rows) ul.append(el('li', {}, [el('button', { type: 'button', className: 'name', text: name, onclick: () => void loadTables(name) })]))
    if (r.cut) ul.append(cutNote())
  }
  /** Marks the item of `list` named `name` as the one picked (and only it). */
  function markPicked(list, name) {
    for (const li of list.children) {
      const button = li.querySelector('button')
      const picked = button !== null && button.textContent === name
      li.classList.toggle('selected', picked)
      if (picked) button.setAttribute('aria-current', 'true')
      else button?.removeAttribute('aria-current')
    }
  }
  async function loadTables(database) {
    schemaState = { database, table: null, columns: null, indexes: null }
    const r = await schemaLevel('tables', database)
    if (r === null) return
    markPicked($('schema-dbs'), database)
    $('schema-tables-title').textContent = t('tablesIn', { database })
    $('schema-tables-title').hidden = false
    const ul = $('schema-tables')
    ul.replaceChildren()
    for (const [name, type] of r.rows) ul.append(el('li', {}, [el('button', { type: 'button', className: 'name', text: name, title: type, onclick: () => void loadTable(database, name) })]))
    if (r.cut) ul.append(cutNote())
    $('schema-table').hidden = true
  }
  async function loadTable(database, table) {
    const cols = await schemaLevel('columns', database, table)
    const idx = await schemaLevel('indexes', database, table)
    if (cols === null || idx === null) return
    markPicked($('schema-tables'), table)
    schemaState = { database, table, columns: cols.rows, indexes: idx.rows }
    $('schema-table-name').textContent = `${database}.${table}`
    const lines = [...cols.rows.map((c) => c.slice(0, 3).join('  ')), '', ...idx.rows.map((i) => i.join('  '))]
    if (cols.cut || idx.cut) lines.push('', t('schemaCut'))
    $('schema-cols').textContent = lines.join('\n')
    $('schema-table').hidden = false
  }

  // ---- Statements

  function renderHistory() {
    const ul = $('history')
    ul.replaceChildren()
    for (const s of history) ul.append(el('li', {}, [el('button', { type: 'button', className: 'name', text: s, title: s, onclick: () => ($('sql-text').value = s) })]))
  }
  async function remember(sql) {
    history = profiles.historyAfterAdd(history, sql)
    renderHistory()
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
    $('result').hidden = false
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
    renderGrid()
  }
  function renderGrid() {
    const head = $('grid-head')
    const body = $('grid-body')
    head.replaceChildren(el('tr', {}, result.columns.map((c) => el('th', { text: c }))))
    body.replaceChildren()
    result.rows.forEach((row, r) => {
      body.append(
        el(
          'tr',
          {},
          row.map((c, col) => {
            const f = grid.formatCell(c)
            const td = el('td', { className: f.kind, text: f.text, title: f.kind === 'cut' ? t('cellTitle') : '' })
            if (f.kind === 'cut') td.onclick = () => void openCell(result.offset + r, col)
            return td
          })
        )
      )
    })
    $('prev').disabled = result.offset === 0
    $('next').disabled = result.next === null
    $('result-line').textContent = grid.resultLine(t, { rowCount: result.rowCount, offset: result.offset, shown: result.rows.length, ms: result.ms })
    $('cell').hidden = true
  }
  /** A whole cell, read in pieces paced under Astera's call limit, with how far it got. */
  async function openCell(row, col) {
    const piece = async (offset) => {
      const a = await call({ type: 'cell', resultId: result.id, row, col, offset })
      if (!a.ok) throw Object.assign(new Error(String(a.problem)), { answer: a })
      return a
    }
    const progress = (done, total) => {
      if (done < total) showStatus(t('loadingCell', { percent: Math.floor((done / total) * 100) }))
    }
    try {
      const whole = await grid.loadWhole(piece, { max: CELL_MAX, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), progress })
      showStatus('')
      $('cell-text').textContent = whole
      $('cell').hidden = false
    } catch (err) {
      showStatus('')
      showAlert(err && err.answer ? problem(err.answer) : String(err))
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
      ul.append(el('li', {}, [el('button', { type: 'button', className: 'name', text: k.key, title: k.key, onclick: () => void openKey(k.key) }), el('span', { className: 'badge', text: k.type }), el('span', { className: 'muted small', text: ttl })]))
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
    label()
    $('new-profile').addEventListener('click', () => openForm(profiles.newProfile('mysql', () => profiles.newId(random))))
    $('f-kind').addEventListener('change', () => {
      const kind = $('f-kind').value
      $('f-port').value = String(profiles.defaultPort(kind))
      $('f-database').value = kind === 'redis' ? '0' : ''
      renderFormNotes()
    })
    $('f-host').addEventListener('input', () => {
      if (!tlsTouched) $('f-tls').value = profiles.defaultTls($('f-host').value.trim())
      renderFormNotes()
    })
    $('f-tls').addEventListener('change', () => {
      tlsTouched = true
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
    $('mode-read').addEventListener('change', () => setMode('read'))
    $('mode-write').addEventListener('change', () => setMode('write'))
    $('schema-load').addEventListener('click', () => void loadSchema())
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
