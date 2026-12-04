// The HTTP API client's panel (PE-02). It runs in the panel's sandboxed guest: no Node, no network of its own (the page
// has connect-src 'none'), and one bridge, window.astera, through which every request goes to the broker, which asks the
// person about each new origin and fills a {{secret:name}} in only for the origins it is bound to. The rules live in the
// DOM-free modules beside it (lib/, tested in Node); this file wires them to the page and is checked in the app on the
// hidden desktop. Text goes in with textContent.
'use strict'
;(() => {
  const { text, request, store, response, snapshot } = globalThis.httpClient
  const $ = (id) => document.getElementById(id)
  const bridge = window.astera

  let lang = 'en'
  let t = text.translator(lang)
  let K = store.keys('none')
  let draft = request.emptyDraft()
  /** The project's environments, the one chosen (its id, or ''), and a copy being edited. */
  let envs = []
  let envId = ''
  let editing = null
  let history = []
  let collections = []
  /** The open collection, as kept (its drafts masked). */
  let collection = null
  let secrets = []
  /** The request on its way, by the id net.cancel takes. */
  let inflight = null
  let counter = 0
  /** The last request sent, composed (variables filled in, secret references as written), and its answer or null. */
  let last = null
  /** Origins the person said not to ask about again, for this panel session only. */
  const trusted = new Set()
  /** Files Export and Save as snapshot named, kept when their write needs one more click after a slow dialog. */
  let exportHandle = null
  let snapshotHandle = null

  const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const clone = (v) => JSON.parse(JSON.stringify(v))
  const el = (tag, props = {}, children = []) => {
    const e = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') e.textContent = v
      else if (k.startsWith('aria') || k === 'title' || k === 'placeholder') e.setAttribute(k === 'ariaLabel' ? 'aria-label' : k, v)
      else e[k] = v
    }
    e.append(...children)
    return e
  }

  // ---- Text and messages

  function label() {
    document.documentElement.lang = lang
    for (const e of document.querySelectorAll('[data-text]')) e.textContent = t(e.dataset.text)
    for (const e of document.querySelectorAll('[data-label]')) e.setAttribute('aria-label', t(e.dataset.label))
    for (const e of document.querySelectorAll('[data-placeholder]')) e.setAttribute('placeholder', t(e.dataset.placeholder))
  }

  const showStatus = (message) => {
    $('status').textContent = message
  }

  function showAlert(message, action) {
    $('alert-text').textContent = message
    const b = $('alert-action')
    b.hidden = action === undefined
    b.onclick = null
    if (action !== undefined) {
      b.textContent = action.text
      b.onclick = () => {
        clearAlert()
        void action.run()
      }
    }
    $('alert').hidden = false
  }

  function clearAlert() {
    $('alert').hidden = true
    $('alert-text').textContent = ''
  }

  /** Asks in the bar (a panel opens no dialog), with a text box (`input`, its first value) or the "don't ask again" box
   *  (`remember`). The answer: true, false, or null when a newer question took its place. Focus goes to the bar and
   *  back. */
  let answerPending = null
  function ask(message, yes, no, opts = {}) {
    if (answerPending !== null) answerPending(null)
    const before = document.activeElement
    $('ask-text').textContent = message
    $('ask-yes').textContent = yes
    $('ask-no').textContent = no
    const input = $('ask-input')
    input.hidden = opts.input === undefined
    input.value = opts.input ?? ''
    $('ask-remember-label').hidden = !opts.remember
    $('ask-remember').checked = false
    $('ask').hidden = false
    ;(opts.input !== undefined ? input : $('ask-yes')).focus()
    return new Promise((resolve) => {
      answerPending = (answer) => {
        answerPending = null
        $('ask').hidden = true
        if (answer !== null && before instanceof HTMLElement && document.contains(before)) before.focus()
        resolve({ answer, value: input.value, remember: $('ask-remember').checked })
      }
    })
  }

  /** What Astera refused, in the person's words. `ctx.origin` names the request's origin; `ctx.action` the button to
   *  click again after a slow file dialog. */
  function refusal(e, ctx = {}) {
    const code = text.codeOf(e)
    const message = e !== null && typeof e === 'object' && typeof e.message === 'string' ? e.message : String(e)
    const reason = message.replace(/^[A-Z][A-Z0-9_]+:\s*/, '')
    const origin = ctx.origin ?? ''
    if (code === 'SECRET_UNKNOWN' || code === 'SECRET_NOT_BOUND') {
      const name = /secret ([A-Za-z0-9_.-]+)/.exec(reason)?.[1] ?? ''
      const action = name !== '' && origin !== '' ? { text: t('setSecret', { name, origin }), run: () => setSecret(name, origin) } : undefined
      showAlert(t(`err.${code}`, { name, origin }), action)
    } else if (code === 'NO_GESTURE' && ctx.action !== undefined) showAlert(t('clickAgain', { action: t(ctx.action) }))
    else if (`err.${code}` in text.STRINGS.en) showAlert(t(`err.${code}`, { origin, reason }))
    else showAlert(t('failed', { code, reason }))
  }

  // ---- The request being composed

  function renderRows(box, rows) {
    box.replaceChildren(
      ...rows.map((r, i) => {
        const on = el('input', { type: 'checkbox', checked: r.on, ariaLabel: t('rowOn') })
        const name = el('input', { type: 'text', value: r.name, placeholder: t('rowName'), ariaLabel: t('rowName'), spellcheck: false })
        const value = el('input', { type: 'text', value: r.value, placeholder: t('rowValue'), ariaLabel: t('rowValue'), spellcheck: false })
        const del = el('button', { type: 'button', text: '×', ariaLabel: t('remove'), title: t('remove') })
        on.addEventListener('change', () => (rows[i].on = on.checked))
        name.addEventListener('input', () => (rows[i].name = name.value))
        value.addEventListener('input', () => (rows[i].value = value.value))
        del.addEventListener('click', () => {
          rows.splice(i, 1)
          renderRows(box, rows)
        })
        return el('div', { className: 'row' }, [on, name, value, del])
      })
    )
  }

  function fillSelects() {
    const method = $('method')
    method.replaceChildren(...request.METHODS.map((m) => el('option', { value: m, text: m })))
    $('body-kind').replaceChildren(
      el('option', { value: 'none', text: t('bodyNone') }),
      el('option', { value: 'json', text: t('bodyJson') }),
      el('option', { value: 'text', text: t('bodyText') })
    )
  }

  /** The page from the draft. */
  function showDraft() {
    $('method').value = draft.method
    $('url').value = draft.url
    renderRows($('params'), draft.params)
    renderRows($('headers'), draft.headers)
    $('body-kind').value = draft.bodyKind
    $('body').value = draft.body
    $('timeout').value = String(draft.timeoutS)
    bodyNote()
  }

  function bodyNote() {
    const takes = request.takesBody(draft.method)
    $('body-note').hidden = takes
    $('body-note').textContent = takes ? '' : t('bodyNotForMethod', { method: draft.method })
    $('body').disabled = !takes || draft.bodyKind === 'none'
    $('body-kind').disabled = !takes
  }

  function buttons() {
    $('send').disabled = inflight !== null
    $('cancel').hidden = inflight === null
    $('snapshot').disabled = last === null
  }

  const varsOf = () => {
    const env = envs.find((e) => e.id === envId)
    return env === undefined ? {} : Object.fromEntries(env.vars.map((v) => [v.name, v.value]))
  }

  /** The request as it went, as a draft: what the snapshot writes, masked there. */
  const sentDraft = (req) => ({
    method: req.method,
    url: req.url,
    params: [],
    headers: Object.entries(req.headers).map(([name, value]) => ({ name, value, on: true })),
    bodyKind: req.body === undefined ? 'none' : draft.bodyKind,
    body: req.body ?? '',
    timeoutS: draft.timeoutS
  })

  // ---- Sending

  function clearResponse() {
    $('res-empty').hidden = false
    $('res-line').textContent = ''
    $('res-note').hidden = true
    $('res-headers-box').hidden = true
    $('res-body').hidden = true
  }

  function showResponse(res) {
    const v = response.viewOf(res)
    $('res-empty').hidden = true
    $('res-line').textContent = t('resLine', { status: res.status, time: response.formatMs(res.ms), size: response.formatBytes(v.bytes) })
    const notes = [v.truncated ? t('truncated') : '', v.redirectedTo !== null ? t('redirectStopped', { origin: v.redirectedTo }) : ''].filter((s) => s !== '')
    $('res-note').textContent = notes.join(' ')
    $('res-note').hidden = notes.length === 0
    const rows = Object.entries(res.headers ?? {}).map(([name, value]) => el('tr', {}, [el('td', { text: name }), el('td', { text: String(value) })]))
    $('res-headers').replaceChildren(...rows)
    $('res-headers-box').hidden = rows.length === 0
    const body = $('res-body')
    body.textContent = v.kind === 'binary' ? t('binaryBody', { size: response.formatBytes(v.bytes) }) : v.text === '' ? t('emptyBody') : v.text
    body.hidden = false
  }

  async function send() {
    if (inflight !== null) return
    clearAlert()
    const id = `r${++counter}`
    const c = request.compose(draft, varsOf(), id)
    if (!c.ok) {
      showAlert(t(`compose.${c.reason}`, { names: (c.names ?? []).join(', ') }))
      return
    }
    if (request.asksFirst(draft.method) && !trusted.has(c.origin)) {
      const a = await ask(t('askSend', { method: draft.method, origin: c.origin }), t('send'), t('cancel'), { remember: true })
      if (a.answer !== true) return
      if (a.remember) trusted.add(c.origin)
    }
    const composed = sentDraft(c.req)
    const kept = clone(draft)
    inflight = { id }
    buttons()
    clearResponse()
    showStatus(t('sending'))
    let res = null
    try {
      res = await window.astera.net.request(c.req)
      showStatus('')
      showResponse(res)
    } catch (e) {
      showStatus('')
      refusal(e, { origin: c.origin })
    } finally {
      inflight = null
    }
    last = { draft: composed, res }
    buttons()
    await keepHistory(kept, res)
  }

  async function cancel() {
    if (inflight === null) return
    await bridge.net.cancel(inflight.id).catch(() => undefined)
  }

  async function setSecret(name, origin) {
    try {
      const r = await bridge.secrets.request(name, `${name} for ${origin}`.slice(0, 120), { origins: [origin] })
      secrets = r.secrets
      renderSecrets()
      showStatus(t('secretSaved'))
    } catch (e) {
      refusal(e, { origin })
    }
  }

  // ---- History

  const isHistoryItem = (x) => x !== null && typeof x === 'object' && typeof x.id === 'string' && typeof x.method === 'string' && typeof x.url === 'string'

  async function keepHistory(d, res) {
    const id = newId()
    const e = store.historyEntry({ id, at: Date.now(), draft: d, response: res === null ? null : { status: res.status, ms: res.ms, size: response.viewOf(res).bytes, headers: res.headers } })
    try {
      await bridge.storage.set(K.entry(id), e.value)
      // Read again first: the sidebar view and a tab of this panel both write the list
      const next = store.historyAfterAdd(store.readList(await bridge.storage.get(K.history), isHistoryItem), e.item)
      await bridge.storage.set(K.history, next.list)
      for (const old of next.drop) await bridge.storage.delete(K.entry(old)).catch(() => undefined)
      history = next.list
      renderHistory()
      if (e.bodyDropped) showStatus(t('historyBodyDropped'))
    } catch (err) {
      refusal(err)
    }
  }

  function renderHistory() {
    $('history-empty').hidden = history.length > 0
    $('history-clear').hidden = history.length === 0
    $('history').replaceChildren(
      ...history.map((h) => {
        const line = `${h.method} ${h.url}${h.status === null ? '' : ` · ${h.status}`}`
        const b = el('button', { type: 'button', text: line, title: line })
        b.addEventListener('click', () => void openHistory(h.id))
        return el('li', {}, [b])
      })
    )
  }

  async function openHistory(id) {
    try {
      const v = await bridge.storage.get(K.entry(id))
      const d = store.readDraft(v !== null && typeof v === 'object' ? v.draft : null)
      if (d === null) return
      draft = d
      showDraft()
      showStatus(v.bodyDropped === true ? t('bodyNotKept') : '')
    } catch (e) {
      refusal(e)
    }
  }

  async function clearHistory() {
    const a = await ask(t('askClearHistory'), t('clear'), t('cancel'))
    if (a.answer !== true) return
    try {
      for (const h of history) await bridge.storage.delete(K.entry(h.id)).catch(() => undefined)
      await bridge.storage.set(K.history, [])
      history = []
      renderHistory()
    } catch (e) {
      refusal(e)
    }
  }

  // ---- Collections

  const isNamed = (x) => x !== null && typeof x === 'object' && typeof x.id === 'string' && typeof x.name === 'string'

  function renderCollections() {
    $('col').replaceChildren(el('option', { value: '', text: t('noCollection') }), ...collections.map((c) => el('option', { value: c.id, text: c.name })))
    $('col').value = collection?.id ?? ''
    $('col-box').hidden = collection === null
    if (collection === null) return
    $('col-empty').hidden = collection.requests.length > 0
    $('col-requests').replaceChildren(
      ...collection.requests.map((r, i) => {
        const open = el('button', { type: 'button', text: r.name, title: `${r.draft.method} ${r.draft.url}` })
        open.addEventListener('click', () => {
          draft = clone(r.draft)
          showDraft()
        })
        const up = el('button', { type: 'button', className: 'small', text: '↑', ariaLabel: t('moveUp'), title: t('moveUp'), disabled: i === 0 })
        const down = el('button', { type: 'button', className: 'small', text: '↓', ariaLabel: t('moveDown'), title: t('moveDown'), disabled: i === collection.requests.length - 1 })
        const del = el('button', { type: 'button', className: 'small', text: '×', ariaLabel: t('remove'), title: t('remove') })
        up.addEventListener('click', () => void changeRequests((list) => list.splice(i - 1, 2, list[i], list[i - 1])))
        down.addEventListener('click', () => void changeRequests((list) => list.splice(i, 2, list[i + 1], list[i])))
        del.addEventListener('click', () => void changeRequests((list) => list.splice(i, 1)))
        return el('li', {}, [open, up, down, del])
      })
    )
  }

  /** Keeps a collection; false (and says why) when it is too large for one storage write. */
  async function keepCollection(c) {
    const v = store.collectionValue(c)
    if (!v.ok) {
      showAlert(t('collectionTooLarge'))
      return false
    }
    try {
      await bridge.storage.set(K.collection(c.id), v.value)
      return true
    } catch (e) {
      refusal(e)
      return false
    }
  }

  async function keepIndex() {
    try {
      await bridge.storage.set(K.collections, collections)
    } catch (e) {
      refusal(e)
    }
  }

  async function changeRequests(change) {
    if (collection === null) return
    const next = clone(collection)
    change(next.requests)
    if (await keepCollection(next)) collection = next
    renderCollections()
  }

  async function openCollection(id) {
    if (id === '') {
      collection = null
      renderCollections()
      return
    }
    try {
      const v = await bridge.storage.get(K.collection(id))
      const requests = v !== null && typeof v === 'object' && Array.isArray(v.requests) ? v.requests : []
      collection = {
        id,
        name: collections.find((c) => c.id === id)?.name ?? (typeof v?.name === 'string' ? v.name : id),
        requests: requests
          .filter(isNamed)
          .map((r) => ({ id: r.id, name: r.name, draft: store.readDraft(r.draft) }))
          .filter((r) => r.draft !== null)
      }
    } catch (e) {
      collection = null
      refusal(e)
    }
    renderCollections()
  }

  async function newCollection() {
    const a = await ask(t('nameCollection'), t('ok'), t('cancel'), { input: '' })
    const name = a.value.trim()
    if (a.answer !== true || name === '') return
    const c = { id: newId(), name, requests: [] }
    if (!(await keepCollection(c))) return
    collections = [...collections, { id: c.id, name }]
    await keepIndex()
    collection = c
    renderCollections()
  }

  async function addCurrent() {
    if (collection === null) return
    const a = await ask(t('nameRequest', { collection: collection.name }), t('ok'), t('cancel'), { input: `${draft.method} ${draft.url}`.trim() })
    const name = a.value.trim()
    if (a.answer !== true || name === '') return
    await changeRequests((list) => list.push({ id: newId(), name, draft: clone(draft) }))
  }

  async function renameCollection() {
    if (collection === null) return
    const a = await ask(t('renameCollection', { name: collection.name }), t('ok'), t('cancel'), { input: collection.name })
    const name = a.value.trim()
    if (a.answer !== true || name === '') return
    const next = { ...collection, name }
    if (!(await keepCollection(next))) return
    collection = next
    collections = collections.map((c) => (c.id === next.id ? { id: c.id, name } : c))
    await keepIndex()
    renderCollections()
  }

  async function deleteCollection() {
    if (collection === null) return
    const gone = collection
    const a = await ask(t('askDeleteCollection', { name: gone.name }), t('delete'), t('cancel'))
    if (a.answer !== true) return
    await bridge.storage.delete(K.collection(gone.id)).catch(() => undefined)
    collections = collections.filter((c) => c.id !== gone.id)
    await keepIndex()
    collection = null
    renderCollections()
  }

  const fileName = (name) => name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'collection'

  async function exportCollection() {
    if (collection === null) return
    try {
      if (exportHandle === null) {
        const chosen = await bridge.files.create({ suggestedName: `${fileName(collection.name)}.json`, extensions: ['json'] })
        if (chosen === null) return
        exportHandle = chosen
      }
      await bridge.files.save(exportHandle.handle, store.exportCollection(collection), { revision: null })
      clearAlert()
      showStatus(t('exported', { name: exportHandle.name }))
      exportHandle = null
    } catch (e) {
      if (text.codeOf(e) !== 'NO_GESTURE') exportHandle = null
      refusal(e, { action: 'export' })
    }
  }

  async function importCollection() {
    try {
      const file = await bridge.files.pick({ extensions: ['json'] })
      if (file === null) return
      const read = await bridge.files.read(file.handle)
      const r = store.importCollection(read.text, newId)
      if (!r.ok) {
        showAlert(t(`import.${r.reason}`))
        return
      }
      if (!(await keepCollection(r.collection))) return
      collections = [...collections, { id: r.collection.id, name: r.collection.name }]
      await keepIndex()
      collection = r.collection
      renderCollections()
      showStatus(t('imported', { name: r.collection.name }))
    } catch (e) {
      refusal(e)
    }
  }

  // ---- Environments

  const isEnv = (x) => isNamed(x) && Array.isArray(x.vars)

  function renderEnvs() {
    $('env').replaceChildren(el('option', { value: '', text: t('noEnv') }), ...envs.map((e) => el('option', { value: e.id, text: e.name })))
    $('env').value = envId
    $('env-edit').disabled = envId === ''
    $('env-editor').hidden = editing === null
    if (editing === null) return
    $('env-name').value = editing.name
    $('env-delete').hidden = !envs.some((e) => e.id === editing.id)
    $('env-rows').replaceChildren(
      ...editing.vars.map((v, i) => {
        const name = el('input', { type: 'text', value: v.name, placeholder: t('varName'), ariaLabel: t('varName'), spellcheck: false })
        const value = el('input', { type: 'text', value: v.value, placeholder: t('varValue'), ariaLabel: t('varValue'), spellcheck: false })
        const del = el('button', { type: 'button', text: '×', ariaLabel: t('remove'), title: t('remove') })
        name.addEventListener('input', () => (editing.vars[i].name = name.value))
        value.addEventListener('input', () => (editing.vars[i].value = value.value))
        del.addEventListener('click', () => {
          editing.vars.splice(i, 1)
          renderEnvs()
        })
        return el('div', { className: 'row' }, [el('span'), name, value, del])
      })
    )
  }

  async function saveEnv() {
    if (editing === null) return
    editing.name = $('env-name').value.trim() || t('newEnv')
    editing.vars = editing.vars.filter((v) => v.name.trim() !== '').map((v) => ({ name: v.name.trim(), value: v.value }))
    const check = store.checkEnvironment(editing)
    if (!check.ok) {
      const names = check.names.join(', ')
      showAlert(check.reason === 'secret-name' ? t('envSecretName', { names, example: `{{secret:${check.names[0]}}}` }) : t('envBadName', { names }))
      return
    }
    const list = envs.some((e) => e.id === editing.id) ? envs.map((e) => (e.id === editing.id ? editing : e)) : [...envs, editing]
    const v = store.environmentsValue(list)
    if (!v.ok) {
      showAlert(t('envTooLarge'))
      return
    }
    try {
      await bridge.storage.set(K.environments, v.value)
      envs = clone(list)
      envId = editing.id
      editing = null
      clearAlert()
      showStatus(t('envSaved'))
      renderEnvs()
    } catch (e) {
      refusal(e)
    }
  }

  async function deleteEnv() {
    if (editing === null) return
    const gone = editing
    const a = await ask(t('askDeleteEnv', { name: gone.name }), t('delete'), t('cancel'))
    if (a.answer !== true) return
    const list = envs.filter((e) => e.id !== gone.id)
    try {
      await bridge.storage.set(K.environments, list)
      envs = list
      if (envId === gone.id) envId = ''
      editing = null
      renderEnvs()
    } catch (e) {
      refusal(e)
    }
  }

  // ---- Secrets

  function renderSecrets() {
    $('secrets-empty').hidden = secrets.length > 0
    $('secrets').replaceChildren(
      ...secrets.map((s) => {
        const del = el('button', { type: 'button', className: 'small', text: t('delete') })
        del.addEventListener('click', () => void deleteSecret(s.name))
        return el('li', {}, [el('span', { text: `${s.name} · ${s.origins.join(', ')}`, title: s.origins.join('\n') }), del])
      })
    )
  }

  async function loadSecrets() {
    try {
      secrets = (await bridge.secrets.list()).secrets
    } catch {
      secrets = []
    }
    renderSecrets()
  }

  async function deleteSecret(name) {
    const a = await ask(t('askDeleteSecret', { name }), t('delete'), t('cancel'))
    if (a.answer !== true) return
    try {
      secrets = (await bridge.secrets.delete(name)).secrets
      renderSecrets()
    } catch (e) {
      refusal(e)
    }
  }

  // ---- Snapshot

  async function saveSnapshot() {
    if (last === null) return
    try {
      if (snapshotHandle === null) {
        const chosen = await bridge.files.create({ suggestedName: snapshot.snapshotName(last.draft, Date.now()), extensions: ['md'] })
        if (chosen === null) return
        snapshotHandle = chosen
      }
      await bridge.files.save(snapshotHandle.handle, snapshot.snapshotMarkdown({ draft: last.draft, response: last.res, at: Date.now() }), { revision: null })
      clearAlert()
      showStatus(t('snapshotSaved', { name: snapshotHandle.name }))
      snapshotHandle = null
    } catch (e) {
      if (text.codeOf(e) !== 'NO_GESTURE') snapshotHandle = null
      refusal(e, { action: 'snapshot' })
    }
  }

  // ---- Start

  function showTab(name) {
    for (const tab of document.querySelectorAll('[data-tab]')) tab.setAttribute('aria-selected', String(tab.dataset.tab === name))
    for (const pane of ['params', 'headers', 'body', 'settings']) $(`pane-${pane}`).hidden = pane !== name
  }

  function wire() {
    $('method').addEventListener('change', () => {
      draft.method = $('method').value
      bodyNote()
    })
    $('url').addEventListener('input', () => (draft.url = $('url').value))
    // A pasted URL's query becomes rows, so it can be read and switched off row by row
    $('url').addEventListener('change', () => {
      if (!draft.url.includes('?')) return
      const split = request.splitUrl(draft.url)
      draft.url = split.base
      draft.params.push(...split.params)
      showDraft()
    })
    $('body-kind').addEventListener('change', () => {
      draft.bodyKind = $('body-kind').value
      bodyNote()
    })
    $('body').addEventListener('input', () => (draft.body = $('body').value))
    $('timeout').addEventListener('input', () => (draft.timeoutS = Number($('timeout').value)))
    const sendKey = (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        void send()
      }
    }
    $('url').addEventListener('keydown', sendKey)
    $('body').addEventListener('keydown', sendKey)
    $('send').addEventListener('click', () => void send())
    $('cancel').addEventListener('click', () => void cancel())
    $('params-add').addEventListener('click', () => {
      draft.params.push({ name: '', value: '', on: true })
      renderRows($('params'), draft.params)
    })
    $('headers-add').addEventListener('click', () => {
      draft.headers.push({ name: '', value: '', on: true })
      renderRows($('headers'), draft.headers)
    })
    for (const tab of document.querySelectorAll('[data-tab]')) tab.addEventListener('click', () => showTab(tab.dataset.tab))
    $('ask-yes').addEventListener('click', () => answerPending !== null && answerPending(true))
    $('ask-no').addEventListener('click', () => answerPending !== null && answerPending(false))
    $('ask-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && answerPending !== null) answerPending(true)
    })
    $('history-clear').addEventListener('click', () => void clearHistory())
    $('col').addEventListener('change', () => void openCollection($('col').value))
    $('col-new').addEventListener('click', () => void newCollection())
    $('col-import').addEventListener('click', () => void importCollection())
    $('col-add').addEventListener('click', () => void addCurrent())
    $('col-rename').addEventListener('click', () => void renameCollection())
    $('col-export').addEventListener('click', () => void exportCollection())
    $('col-delete').addEventListener('click', () => void deleteCollection())
    $('env').addEventListener('change', () => {
      envId = $('env').value
      editing = null
      renderEnvs()
    })
    $('env-edit').addEventListener('click', () => {
      const env = envs.find((e) => e.id === envId)
      if (env === undefined) return
      editing = clone(env)
      renderEnvs()
    })
    $('env-new').addEventListener('click', () => {
      editing = { id: newId(), name: t('newEnv'), vars: [{ name: '', value: '' }] }
      renderEnvs()
    })
    $('env-add').addEventListener('click', () => {
      if (editing === null) return
      editing.vars.push({ name: '', value: '' })
      renderEnvs()
    })
    $('env-save').addEventListener('click', () => void saveEnv())
    $('env-delete').addEventListener('click', () => void deleteEnv())
    $('env-close').addEventListener('click', () => {
      editing = null
      renderEnvs()
    })
    $('snapshot').addEventListener('click', () => void saveSnapshot())
  }

  function renderAll() {
    showDraft()
    buttons()
    renderEnvs()
    renderHistory()
    renderCollections()
    renderSecrets()
  }

  /** The project's environments, history and collections: one storage read each. */
  async function loadProject() {
    const read = async (key, isItem) => {
      try {
        return store.readList(await bridge.storage.get(key), isItem)
      } catch {
        return []
      }
    }
    envs = (await read(K.environments, isEnv)).map((e) => ({ id: e.id, name: e.name, vars: e.vars.filter((v) => v !== null && typeof v === 'object' && typeof v.name === 'string' && typeof v.value === 'string') }))
    history = await read(K.history, isHistoryItem)
    collections = (await read(K.collections, isNamed)).map((c) => ({ id: c.id, name: c.name }))
  }

  /** Works in English at once; the app's language and the project arrive with context(), and the project's data then. */
  async function start() {
    label()
    fillSelects()
    wire()
    renderAll()
    let ctx = null
    try {
      ctx = await window.astera.context()
    } catch {
      ctx = null
    }
    lang = text.langOf(ctx?.lang)
    t = text.translator(lang)
    const project = store.projectKey(ctx?.project?.root ?? null)
    K = store.keys(project)
    $('no-project').hidden = project !== 'none'
    label()
    fillSelects()
    await loadProject()
    await loadSecrets()
    renderAll()
  }

  void start()
})()
