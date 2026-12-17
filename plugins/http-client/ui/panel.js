// The HTTP API client's panel (PE-02). It runs in the panel's sandboxed guest: no Node, no network of its own (the page
// has connect-src 'none'), and one bridge, window.astera, through which every request goes to the broker, which asks the
// person about each new origin and fills a {{secret:name}} in only for the origins it is bound to. The rules live in the
// DOM-free modules beside it (lib/, tested in Node); this file wires them to the page and is checked in the app on the
// hidden desktop. Text goes in with textContent. Where the page is (plugin results in tabs, lib/tabs.js): the sidebar's
// view has the lists and what agents ask, and a request picked there opens in a workbench tab of this same page; the
// panel's own tab draws both side by side.
'use strict'
;(() => {
  const { text, request, mask, store, response, snapshot, listbox, tabs } = globalThis.httpClient
  const $ = (id) => document.getElementById(id)
  const bridge = window.astera

  let lang = 'en'
  let t = text.translator(lang)
  let K = store.keys('none')
  /** Where this page is drawn and, in a tab, the request it is for. */
  let place = { view: 'both', what: null }
  /** The plugin's other open pages: each reads again what one of them changed. */
  const bus = new BroadcastChannel('http-client')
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
  /** The most one clipboard call takes, as JSON (the bridge's 10 MiB), and the timer that puts Copy's words back. */
  const CLIPBOARD_MAX = 10 * 1024 * 1024
  let copyFlash = null
  /** The body kinds the body's listbox offers, and the listboxes of the page. */
  const BODY_KINDS = ['none', 'json', 'text']
  const BODY_LABELS = { none: 'bodyNone', json: 'bodyJson', text: 'bodyText' }
  let methodBox = null
  let bodyBox = null
  let colBox = null
  let envBox = null
  let addBox = null
  /** Origins the person said not to ask about again, for this panel session only. */
  const trusted = new Set()
  /** Files Export and Save as snapshot named, kept when their write needs one more click after a slow dialog. */
  let exportHandle = null
  let snapshotHandle = null

  const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const clone = (v) => JSON.parse(JSON.stringify(v))
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  /** A bridge call, tried again when the bridge refused it for coming too fast (store.paced). */
  const paced = (call) => store.paced(call, pause)
  /** A project list as stored now, not as this view last read it: a tab of this panel and its sidebar view both write it. */
  const readNow = async (key, isItem) => store.readList(await paced(() => bridge.storage.get(key)), isItem)
  const el = (tag, props = {}, children = []) => {
    const e = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') e.textContent = v
      else if (k.startsWith('aria') || k === 'title' || k === 'placeholder') e.setAttribute(k.replace(/^aria([A-Z])/, (_, c) => `aria-${c.toLowerCase()}`), v)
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
  /** A method as the lists show it, coloured by its kind. */
  const methodTag = (m) => el('span', { className: `method m-${m.toLowerCase()}`, text: m })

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

  /** The secret a SECRET_UNKNOWN or SECRET_NOT_BOUND is about: the first of the request's own references that is not
   *  set (or not bound to this origin); Astera's sentence, whose wording may change, only when none fits. */
  function secretOf(code, refs, origin, reason) {
    const known = (name) => secrets.find((s) => s.name.toLowerCase() === name.toLowerCase())
    for (const name of refs ?? []) {
      const s = known(name)
      if (code === 'SECRET_UNKNOWN' ? s === undefined : s !== undefined && !s.origins.includes(origin)) return name
    }
    return /secret ([A-Za-z0-9_.-]+)/.exec(reason)?.[1] ?? ''
  }

  /** What Astera refused, in the person's words, and the button that helps, if one does. `ctx.origin` names the
   *  request's origin and `ctx.refs` its secret references; `ctx.action` the button to click again after a slow file
   *  dialog. */
  function alertOf(e, ctx = {}) {
    const code = text.codeOf(e)
    const message = e !== null && typeof e === 'object' && typeof e.message === 'string' ? e.message : String(e)
    const reason = message.replace(/^[A-Z][A-Z0-9_]+:\s*/, '')
    const origin = ctx.origin ?? ''
    if (code === 'SECRET_UNKNOWN' || code === 'SECRET_NOT_BOUND') {
      const name = secretOf(code, ctx.refs, origin, reason)
      const action = name !== '' && origin !== '' ? { text: t('setSecret', { name, origin }), run: () => setSecret(name, origin) } : undefined
      return { message: t(`err.${code}`, { name, origin }), action }
    }
    if (code === 'NO_GESTURE' && ctx.action !== undefined) return { message: t('clickAgain', { action: t(ctx.action) }) }
    if (`err.${code}` in text.STRINGS.en) return { message: t(`err.${code}`, { origin, reason }) }
    return { message: t('failed', { code, reason }) }
  }

  function refusal(e, ctx = {}) {
    const a = alertOf(e, ctx)
    showAlert(a.message, a.action)
  }

  // ---- A request's own tab

  const changed = () => bus.postMessage({ type: 'changed' })

  /** A request in a tab of its own, under its name. */
  async function openTab(what, title) {
    clearAlert()
    try {
      await bridge.panels.open({ key: tabs.keyOf(what), title: title.trim() || t('newRequest'), hint: 'HTTP', data: what })
    } catch (e) {
      refusal(e)
    }
  }
  /** The tab's request as it started (masked), what Astera keeps of it now, and the wait before it is told again. */
  let firstDraft = ''
  let keptTab = ''
  let keepTimer = null
  function keepTab() {
    if (place.view !== 'tab') return
    clearTimeout(keepTimer)
    keepTimer = setTimeout(() => {
      const d = mask.maskDraft(draft)
      place.what = tabs.kept(place.what, d, JSON.stringify(d) !== firstDraft)
      const title = place.what.kind === 'saved' ? {} : { title: tabs.titleOf(d) || t('newRequest') }
      const next = JSON.stringify({ ...title, data: place.what })
      if (next === keptTab) return
      keptTab = next
      bridge.panels.update({ ...title, data: place.what }).catch(() => (keptTab = ''))
    }, 400)
  }
  /** A tab's start: the request it keeps, or the one it was opened for. Nothing is sent until the person presses Send. */
  async function startTab() {
    const what = place.what
    const kept = store.readDraft(what.draft)
    if (kept !== null) openDraft(kept, what.bodyDropped === true)
    else if (what.kind === 'history') await openHistory(what.id)
    else if (what.kind === 'saved') {
      try {
        const d = (await readCollection(what.collection))?.requests.find((r) => r.id === what.request)?.draft
        if (d === undefined) showAlert(t('tabGone'))
        else openDraft(d, false)
      } catch (e) {
        refusal(e)
      }
    }
    firstDraft = JSON.stringify(mask.maskDraft(draft))
    keepTab()
    if (what.kind === 'new' && draft.url === '') $('url').focus()
  }
  /** Puts the tab's request in a collection, under a name the person gives; `id` '' makes the collection first. */
  async function addTo(id) {
    const target = id === '' ? await newCollection() : collections.find((c) => c.id === id)
    if (target === undefined) return
    if (!(await addRequest(target))) return
    showStatus(t('addedTo', { collection: target.name }))
    bus.postMessage({ type: 'added', collection: target.id })
  }
  /** What another view of this panel changed is read again; a request put in a collection from its tab shows there. */
  async function onBus(m) {
    await refresh()
    if (place.view === 'side' && m?.type === 'added' && collections.some((c) => c.id === m.collection)) await openCollection(m.collection)
  }

  // ---- The request being composed

  function renderRows(box, rows) {
    const count = $(`count-${box.id}`)
    if (count !== null) count.textContent = rows.length > 0 ? String(rows.length) : ''
    box.replaceChildren(
      ...rows.map((r, i) => {
        const on = el('input', { type: 'checkbox', checked: r.on, ariaLabel: t('rowOn') })
        const name = el('input', { type: 'text', value: r.name, placeholder: t('rowName'), ariaLabel: t('rowName'), spellcheck: false })
        const value = el('input', { type: 'text', value: r.value, placeholder: t('rowValue'), ariaLabel: t('rowValue'), spellcheck: false })
        const del = el('button', { type: 'button', className: 'icon-btn danger', ariaLabel: t('remove'), title: t('remove') }, [icon('trash')])
        on.addEventListener('change', () => (rows[i].on = on.checked))
        name.addEventListener('input', () => (rows[i].name = name.value))
        value.addEventListener('input', () => (rows[i].value = value.value))
        del.addEventListener('click', () => {
          rows.splice(i, 1)
          renderRows(box, rows)
        })
        return el('div', { className: 'kv' }, [on, name, value, del])
      })
    )
  }

  /** The method's listbox face, coloured by the method. */
  function showMethod() {
    $('method-value').textContent = draft.method
    $('method').className = `select mono m-${draft.method.toLowerCase()}`
    methodBox?.refresh()
  }

  /** The page from the draft. */
  function showDraft() {
    showMethod()
    $('url').value = draft.url
    renderRows($('params'), draft.params)
    renderRows($('headers'), draft.headers)
    $('body-kind-value').textContent = t(BODY_LABELS[draft.bodyKind] ?? 'bodyNone')
    bodyBox?.refresh()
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
    $('res-copy').disabled = !copyable()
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
    $('res-status').hidden = true
    $('res-note').hidden = true
    $('res-headers-box').hidden = true
    $('res-body').hidden = true
  }

  function showResponse(res) {
    const v = response.viewOf(res)
    $('res-empty').hidden = true
    $('res-status').textContent = String(res.status)
    $('res-status').className = `pill s${Math.floor(res.status / 100)}`
    $('res-status').hidden = false
    $('res-line').textContent = t('resLine', { time: response.formatMs(res.ms), size: response.formatBytes(v.bytes) })
    const notes = [v.truncated ? t('truncated') : '', v.redirectedTo !== null ? t('redirectStopped', { origin: v.redirectedTo }) : ''].filter((s) => s !== '')
    $('res-note').textContent = notes.join(' ')
    $('res-note').hidden = notes.length === 0
    const rows = Object.entries(res.headers ?? {}).map(([name, value]) => el('tr', {}, [el('td', { text: name }), el('td', { text: String(value) })]))
    $('res-headers').replaceChildren(...rows)
    $('res-headers-box').hidden = rows.length === 0
    $('res-headers-count').textContent = String(rows.length)
    const body = $('res-body')
    // A JSON body coloured through text nodes, one a token, up to COLOUR_MAX characters (a longer one would be hundreds
    // of thousands of spans); no HTML is made from what a server sent
    if (v.kind === 'json' && v.text.length <= response.COLOUR_MAX) {
      const fragment = document.createDocumentFragment()
      for (const tok of response.jsonTokens(v.text)) fragment.append(el('span', { className: tok.kind, text: tok.text }))
      body.replaceChildren(fragment)
    } else body.textContent = v.kind === 'binary' ? t('binaryBody', { size: response.formatBytes(v.bytes) }) : v.text === '' ? t('emptyBody') : v.text
    body.hidden = false
  }

  async function send() {
    if (inflight !== null) return
    clearAlert()
    const id = `r${++counter}`
    const c = request.compose(draft, varsOf(), id)
    if (!c.ok) {
      showAlert(t(`compose.${c.reason}`, { names: (c.names ?? []).join(', '), example: '{{base_url}}, {{secret:token}}' }))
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
      refusal(e, { origin: c.origin, refs: request.secretRefs(c.req) })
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
    // Astera replaces a secret's origins with the ones given: the ones it is bound to already stay
    const bound = secrets.find((s) => s.name.toLowerCase() === name.toLowerCase())?.origins ?? []
    try {
      const r = await bridge.secrets.request(name, t('secretLabel', { name, origin }).slice(0, 120), { origins: [...new Set([...bound, origin])] })
      secrets = r.secrets
      renderSecrets()
      changed()
      clearAlert()
      showStatus(t('secretSaved'))
    } catch (e) {
      refusal(e, { origin })
    }
  }

  // ---- History

  const isHistoryItem = (x) => x !== null && typeof x === 'object' && typeof x.id === 'string' && typeof x.method === 'string' && typeof x.url === 'string'

  /** Writes a history entry. When the plugin's storage is full, this project's oldest entries go, as many as the new
   *  one needs (the list shown with them); none go when all of them together would not make room, since other
   *  projects then hold the space, and the refusal is thrown. */
  async function writeEntry(id, value) {
    try {
      return await paced(() => bridge.storage.set(K.entry(id), value))
    } catch (e) {
      if (text.codeOf(e) !== 'STORAGE_FULL') throw e
      const need = JSON.stringify(value).length
      const list = await readNow(K.history, isHistoryItem)
      const sizes = []
      for (const h of list) sizes.push(JSON.stringify((await paced(() => bridge.storage.get(K.entry(h.id)))) ?? null).length)
      if (sizes.reduce((a, b) => a + b, 0) < need) throw e
      let n = list.length
      for (let freed = 0; freed < need; ) freed += sizes[--n]
      history = list.slice(0, n)
      await paced(() => bridge.storage.set(K.history, history))
      renderHistory()
      for (const old of list.slice(n)) await paced(() => bridge.storage.delete(K.entry(old.id))).catch(() => undefined)
      return await paced(() => bridge.storage.set(K.entry(id), value))
    }
  }

  async function keepHistory(d, res) {
    const id = newId()
    const e = store.historyEntry({ id, at: Date.now(), draft: d, response: res === null ? null : { status: res.status, ms: res.ms, size: response.viewOf(res).bytes, headers: res.headers } })
    try {
      await writeEntry(id, e.value)
      // Read again first: the sidebar view and a tab of this panel both write the list
      const next = store.historyAfterAdd(await readNow(K.history, isHistoryItem), e.item)
      await paced(() => bridge.storage.set(K.history, next.list))
      for (const old of next.drop) await paced(() => bridge.storage.delete(K.entry(old))).catch(() => undefined)
      history = next.list
      renderHistory()
      changed()
      if (e.bodyDropped) showStatus(t('historyBodyDropped'))
    } catch (err) {
      // In the status line: the send's own answer or refusal (and its Set button) stays in front
      showStatus(t('historyNotKept', { reason: alertOf(err).message }))
    }
  }

  function renderHistory() {
    $('history-empty').hidden = history.length > 0
    $('history-clear').hidden = history.length === 0
    $('history').replaceChildren(
      ...history.map((h) => {
        const line = `${h.method} ${h.url}${h.status === null ? '' : ` · ${h.status}`}`
        const parts = [methodTag(h.method), el('span', { className: 'path', text: h.url })]
        if (h.status !== null) parts.push(el('span', { className: `code s${Math.floor(h.status / 100)}`, text: String(h.status) }))
        const b = el('button', { type: 'button', className: 'name', title: line }, parts)
        b.addEventListener('click', () => void (place.view === 'side' ? openTab({ kind: 'history', id: h.id }, tabs.titleOf(h)) : openHistory(h.id)))
        return el('li', { className: 'row' }, [b])
      })
    )
  }

  /** Puts a kept request in the editor, saying what of it was not kept. */
  function openDraft(d, bodyDropped) {
    draft = d
    showDraft()
    showStatus([bodyDropped ? t('bodyNotKept') : '', mask.holdsMask(d) ? t('compose.masked') : ''].filter((s) => s !== '').join(' '))
  }

  async function openHistory(id) {
    try {
      const v = await paced(() => bridge.storage.get(K.entry(id)))
      const d = store.readDraft(v !== null && typeof v === 'object' ? v.draft : null)
      if (d === null) {
        showAlert(t('tabGone'))
        return
      }
      openDraft(d, v.bodyDropped === true)
    } catch (e) {
      refusal(e)
    }
  }

  async function clearHistory() {
    const a = await ask(t('askClearHistory'), t('clear'), t('cancel'))
    if (a.answer !== true) return
    try {
      // The list first, so it never names an entry already gone; then every entry of this project, listed or not, so
      // none the other view or a failed trim left behind stays
      await paced(() => bridge.storage.set(K.history, []))
      history = []
      renderHistory()
      changed()
      const prefix = K.entry('')
      for (const key of (await paced(() => bridge.storage.keys())).filter((k) => k.startsWith(prefix))) await paced(() => bridge.storage.delete(key)).catch(() => undefined)
    } catch (e) {
      refusal(e)
    }
  }

  // ---- Collections

  const isNamed = (x) => x !== null && typeof x === 'object' && typeof x.id === 'string' && typeof x.name === 'string'

  function renderCollections() {
    $('col-value').textContent = collection === null ? t('noCollection') : collection.name
    $('col-count').textContent = collection === null ? '' : String(collection.requests.length)
    colBox?.refresh()
    $('col-box').hidden = collection === null
    for (const id of ['col-rename', 'col-delete', 'col-add', 'col-export']) $(id).disabled = collection === null
    if (collection === null) return
    $('col-empty').hidden = collection.requests.length > 0
    $('col-requests').replaceChildren(
      ...collection.requests.map((r, i) => {
        const open = el('button', { type: 'button', className: 'name', title: `${r.draft.method} ${r.draft.url}` }, [methodTag(r.draft.method), el('span', { className: 'label', text: r.name })])
        open.addEventListener('click', () => void (place.view === 'side' ? openTab({ kind: 'saved', collection: collection.id, request: r.id }, r.name) : openDraft(clone(r.draft), false)))
        const up = el('button', { type: 'button', className: 'icon-btn', ariaLabel: t('moveUp'), title: t('moveUp'), disabled: i === 0 }, [icon('up')])
        const down = el('button', { type: 'button', className: 'icon-btn', ariaLabel: t('moveDown'), title: t('moveDown'), disabled: i === collection.requests.length - 1 }, [icon('down')])
        const del = el('button', { type: 'button', className: 'icon-btn danger', ariaLabel: t('remove'), title: t('remove') }, [icon('trash')])
        const id = collection.id
        up.addEventListener('click', () => void changeRequests(id, (list) => store.movedRequest(list, r.id, -1)))
        down.addEventListener('click', () => void changeRequests(id, (list) => store.movedRequest(list, r.id, 1)))
        del.addEventListener('click', () => void changeRequests(id, (list) => list.filter((x) => x.id !== r.id)))
        return el('li', { className: 'row' }, [open, el('span', { className: 'acts' }, [up, down, del])])
      })
    )
  }

  /** Keeps a collection; false (and says why, with `tooLarge`'s sentence) when it is too large for one storage write. */
  async function keepCollection(c, tooLarge = 'collectionTooLarge') {
    const v = store.collectionValue(c)
    if (!v.ok) {
      showAlert(t(tooLarge))
      return false
    }
    try {
      await paced(() => bridge.storage.set(K.collection(c.id), v.value))
      changed()
      return true
    } catch (e) {
      refusal(e)
      return false
    }
  }

  const readCollections = async () => (await readNow(K.collections, isNamed)).map((c) => ({ id: c.id, name: c.name }))

  /** Changes the list of collections as stored now, not as this view last read it. */
  async function keepIndex(change) {
    try {
      collections = change(await readCollections())
      await paced(() => bridge.storage.set(K.collections, collections))
      changed()
    } catch (e) {
      refusal(e)
    }
  }

  /** A collection as stored now, or null when there is none. Its own name first: a rename writes it before the list. */
  async function readCollection(id) {
    const v = await paced(() => bridge.storage.get(K.collection(id)))
    if (v === null || typeof v !== 'object' || !Array.isArray(v.requests)) return null
    return {
      id,
      name: typeof v.name === 'string' && v.name !== '' ? v.name : (collections.find((c) => c.id === id)?.name ?? id),
      requests: v.requests
        .filter(isNamed)
        .map((r) => ({ id: r.id, name: r.name, draft: store.readDraft(r.draft) }))
        .filter((r) => r.draft !== null)
    }
  }

  /** A collection as stored now; null, and closed if it is the open one, when the other view deleted it meanwhile. */
  async function readNowOrClose(id) {
    try {
      const now = await readCollection(id)
      if (now !== null) return now
      if (collection?.id === id) collection = null
      collections = await readCollections()
    } catch (e) {
      refusal(e)
    }
    renderCollections()
    return null
  }

  /** `change` takes the collection's requests as stored now and answers the new list. The collection is named by id:
   *  the person may open another while the ask bar waits. Whether it was kept. */
  async function changeRequests(id, change) {
    const now = await readNowOrClose(id)
    if (now === null) return false
    const next = { ...now, requests: change(now.requests) }
    const kept = await keepCollection(next)
    if (kept && collection?.id === id) collection = next
    renderCollections()
    return kept
  }

  async function openCollection(id) {
    if (id === '') {
      collection = null
      renderCollections()
      return
    }
    try {
      collection = (await readCollection(id)) ?? { id, name: collections.find((c) => c.id === id)?.name ?? id, requests: [] }
    } catch (e) {
      collection = null
      refusal(e)
    }
    renderCollections()
  }

  /** Makes a collection and opens it; undefined when the person gave no name or it was not kept. */
  async function newCollection() {
    const a = await ask(t('nameCollection'), t('ok'), t('cancel'), { input: '' })
    const name = a.value.trim()
    if (a.answer !== true || name === '') return undefined
    const c = { id: newId(), name, requests: [] }
    if (!(await keepCollection(c))) return undefined
    await keepIndex((list) => [...list, { id: c.id, name }])
    collection = c
    renderCollections()
    return c
  }

  /** Adds the request being composed to a collection, under a name the person gives; whether it was added. */
  async function addRequest(target) {
    const a = await ask(t('nameRequest', { collection: target.name }), t('ok'), t('cancel'), { input: `${draft.method} ${draft.url}`.trim() })
    const name = a.value.trim()
    if (a.answer !== true || name === '') return false
    return changeRequests(target.id, (list) => [...list, { id: newId(), name, draft: clone(draft) }])
  }

  async function renameCollection() {
    if (collection === null) return
    const target = collection
    const a = await ask(t('renameCollection', { name: target.name }), t('ok'), t('cancel'), { input: target.name })
    const name = a.value.trim()
    if (a.answer !== true || name === '') return
    const now = await readNowOrClose(target.id)
    if (now === null) return
    const next = { ...now, name }
    if (!(await keepCollection(next))) return
    if (collection?.id === next.id) collection = next
    await keepIndex((list) => list.map((c) => (c.id === next.id ? { id: c.id, name } : c)))
    renderCollections()
  }

  async function deleteCollection() {
    if (collection === null) return
    const gone = collection
    const a = await ask(t('askDeleteCollection', { name: gone.name }), t('delete'), t('cancel'))
    if (a.answer !== true) return
    await paced(() => bridge.storage.delete(K.collection(gone.id))).catch(() => undefined)
    await keepIndex((list) => list.filter((c) => c.id !== gone.id))
    if (collection?.id === gone.id) collection = null
    renderCollections()
  }

  const fileName = (name) => name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'collection'

  async function exportCollection() {
    if (collection === null) return
    // A file named for another collection (kept after a slow dialog) is not this one's
    if (exportHandle !== null && exportHandle.for !== collection.id) exportHandle = null
    try {
      if (exportHandle === null) {
        const chosen = await bridge.files.create({ suggestedName: `${fileName(collection.name)}.json`, extensions: ['json'] })
        if (chosen === null) return
        exportHandle = { ...chosen, for: collection.id }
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
      if (!(await keepCollection(r.collection, 'importTooLarge'))) return
      await keepIndex((list) => [...list, { id: r.collection.id, name: r.collection.name }])
      collection = r.collection
      renderCollections()
      clearAlert()
      showStatus(t('imported', { name: r.collection.name }))
    } catch (e) {
      refusal(e)
    }
  }

  // ---- Environments

  const isEnv = (x) => isNamed(x) && Array.isArray(x.vars)
  const envOf = (e) => ({ id: e.id, name: e.name, vars: e.vars.filter((v) => v !== null && typeof v === 'object' && typeof v.name === 'string' && typeof v.value === 'string') })
  const readEnvs = async () => (await readNow(K.environments, isEnv)).map(envOf)

  function renderEnvs() {
    const chosen = envs.find((e) => e.id === envId)?.name ?? t('noEnv')
    $('env-value').textContent = chosen
    // A tab has no environment list: it says which one the sidebar chose, which fills its {{names}} in
    $('tab-env').textContent = t('sendsWith', { name: chosen })
    envBox?.refresh()
    $('env-edit').disabled = envId === ''
    $('env-editor').hidden = editing === null
    if (editing === null) return
    $('env-name').value = editing.name
    $('env-delete').hidden = !envs.some((e) => e.id === editing.id)
    $('env-rows').replaceChildren(
      ...editing.vars.map((v, i) => {
        const name = el('input', { type: 'text', value: v.name, placeholder: t('varName'), ariaLabel: t('varName'), spellcheck: false })
        const value = el('input', { type: 'text', value: v.value, placeholder: t('varValue'), ariaLabel: t('varValue'), spellcheck: false })
        const del = el('button', { type: 'button', className: 'icon-btn danger', ariaLabel: t('remove'), title: t('remove') }, [icon('trash')])
        name.addEventListener('input', () => (editing.vars[i].name = name.value))
        value.addEventListener('input', () => (editing.vars[i].value = value.value))
        del.addEventListener('click', () => {
          editing.vars.splice(i, 1)
          renderEnvs()
        })
        return el('div', { className: 'kv env' }, [name, value, del])
      })
    )
  }

  /** Chooses the environment, for every page of this project: a request's tab sends with the one chosen in the sidebar. */
  async function chooseEnv(id) {
    envId = id
    renderEnvs()
    try {
      await paced(() => bridge.storage.set(K.environment, id))
      changed()
    } catch (e) {
      refusal(e)
    }
  }

  async function saveEnv() {
    if (editing === null) return
    // The rows being edited stay as they are until the save goes through: a refused save leaves each row its own
    const saved = {
      id: editing.id,
      name: $('env-name').value.trim() || t('newEnv'),
      vars: editing.vars.filter((v) => v.name.trim() !== '').map((v) => ({ name: v.name.trim(), value: v.value }))
    }
    const check = store.checkEnvironment(saved)
    if (!check.ok) {
      const names = check.names.join(', ')
      showAlert(check.reason === 'secret-name' ? t('envSecretName', { names, example: `{{secret:${check.names[0]}}}` }) : t('envBadName', { names }))
      return
    }
    try {
      // As stored now: the other view of this project may have saved an environment meanwhile
      const now = await readEnvs()
      const list = now.some((e) => e.id === saved.id) ? now.map((e) => (e.id === saved.id ? saved : e)) : [...now, saved]
      const v = store.environmentsValue(list)
      if (!v.ok) {
        showAlert(t('envTooLarge'))
        return
      }
      await paced(() => bridge.storage.set(K.environments, v.value))
      envs = clone(list)
      editing = null
      clearAlert()
      showStatus(t('envSaved'))
      await chooseEnv(saved.id)
    } catch (e) {
      refusal(e)
    }
  }

  async function deleteEnv() {
    if (editing === null) return
    const gone = editing
    const a = await ask(t('askDeleteEnv', { name: gone.name }), t('delete'), t('cancel'))
    if (a.answer !== true) return
    try {
      const list = (await readEnvs()).filter((e) => e.id !== gone.id)
      await paced(() => bridge.storage.set(K.environments, list))
      envs = list
      editing = null
      await chooseEnv(envId === gone.id ? '' : envId)
    } catch (e) {
      refusal(e)
    }
  }

  // ---- Secrets

  function renderSecrets() {
    $('secrets-empty').hidden = secrets.length > 0
    $('secrets').replaceChildren(
      ...secrets.map((s) => {
        const del = el('button', { type: 'button', className: 'icon-btn danger', ariaLabel: t('delete'), title: t('delete') }, [icon('trash')])
        del.addEventListener('click', () => void deleteSecret(s.name))
        return el('li', { className: 'row', title: s.origins.join('\n') }, [icon('lock'), el('span', { className: 'label mono', text: s.name }), el('span', { className: 'sub', text: s.origins.join(', ') }), el('span', { className: 'acts' }, [del])])
      })
    )
    // The AI agents rows name each address's secrets
    renderAgentOrigins()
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
      changed()
    } catch (e) {
      refusal(e)
    }
  }

  // ---- Agents (HTTP Client agent tools design §3, §5, §6): the addresses agents may reach, their requests waiting for
  // Send, and what they asked in this project. Everything comes from this plugin's Host code, which holds the requests and
  // sends them, or from Astera's own record of agent calls.

  /** The plugin's Host code: its answer, or a refusal as one (the plugin stopped, an older copy without Host code). */
  async function hostCall(message) {
    try {
      const answer = await bridge.host.send({ v: 1, ...message })
      return answer !== null && typeof answer === 'object' ? answer : { ok: false, problem: 'failed', detail: 'no answer' }
    } catch (e) {
      return { ok: false, problem: 'failed', detail: String(e && e.message ? e.message : e) }
    }
  }
  const vendorName = (v) => ({ claude: 'Claude', codex: 'Codex' })[v] ?? String(v ?? '')
  /** A time today as hours and minutes, another day with its date. */
  function whenOf(ms) {
    const d = new Date(ms)
    if (d.toDateString() === new Date().toDateString()) return d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })
    return d.toLocaleString(lang, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }

  /** The origins the plugin holds, with their allow switches. */
  let agentOrigins = []
  async function loadAgentOrigins() {
    const a = await hostCall({ type: 'agents.origins' })
    $('agents').hidden = !a.ok
    if (!a.ok) return
    agentOrigins = Array.isArray(a.origins) ? a.origins : []
    renderAgentOrigins()
  }
  /** `focusOrigin`: the row whose switch was just turned keeps the focus. */
  function renderAgentOrigins(focusOrigin) {
    $('agents-empty').hidden = agentOrigins.length > 0
    $('agents-list').replaceChildren(
      ...agentOrigins.map((o) => {
        const box = el('input', { type: 'checkbox', checked: o.allowed === true })
        box.addEventListener('change', () => void setAgentOrigin(o.origin, box.checked, box))
        const meta = [t(`agentsAccess.${o.access === 'send' ? 'send' : 'read'}`)]
        const names = secrets.filter((s) => s.origins.includes(o.origin)).map((s) => s.name)
        if (names.length > 0) meta.push(t('agentsSecrets', { names: names.join(', ') }))
        if (o.origin === focusOrigin) setTimeout(() => box.focus(), 0)
        return el('li', { className: 'agent-origin' }, [
          el('div', { className: 'agent-origin-head' }, [el('span', { className: 'mono origin', text: o.origin }), el('label', { className: 'check' }, [box, el('span', { text: t('agentsAllow') })])]),
          el('span', { className: 'sub', text: meta.join(' · ') }),
          ...(o.local ? [el('p', { className: 'note warn small', text: t('agentsLocal') })] : []),
          ...(o.dropped ? [el('p', { className: 'note warn small', text: t('agentsDropped') })] : [])
        ])
      })
    )
  }
  async function setAgentOrigin(origin, on, box) {
    box.disabled = true
    const a = await hostCall({ type: 'agents.allow', origin, on })
    box.disabled = false
    if (!a.ok) {
      showAlert(a.problem === 'not-held' ? t('agentsNotHeld') : String(a.detail ?? ''))
      void loadAgentOrigins()
      return
    }
    agentOrigins = Array.isArray(a.origins) ? a.origins : agentOrigins
    renderAgentOrigins(origin)
  }

  /** The cards shown, by request id. A card the person sent or that ended stays, with how it went, until they close it. */
  const requestCards = new Map()
  function requestCard(r) {
    const by = r.agent === null ? t('agentOwnTerminal') : `${r.agent.name} · ${vendorName(r.agent.vendor)}`
    const decline = el('button', { type: 'button', text: t('agentDecline') })
    const send = el('button', { type: 'button', className: 'primary', text: t('agentSend') })
    const outcome = el('p', { className: 'agent-outcome small', hidden: true })
    const actions = el('div', { className: 'actions' }, [decline, send])
    const lines = [`${r.method} ${r.url}`, ...Object.entries(r.headers ?? {}).map(([n, v]) => `${n}: ${v}`)]
    if (typeof r.body === 'string') lines.push('', r.body)
    // A character that reads as nothing or turns text around is shown by its code
    const meta = [el('dt', { text: t('agentBy') }), el('dd', { text: by })]
    if (r.projectName) meta.push(el('dt', { text: t('agentProject') }), el('dd', { text: r.projectName }))
    if (r.saved) meta.push(el('dt', { text: t('agentSaved') }), el('dd', { text: r.saved }))
    if (r.environment) meta.push(el('dt', { text: t('agentEnvironment') }), el('dd', { text: r.environment }))
    const card = el('section', { className: 'card agent', ariaLabel: t('agentCardTitle') }, [
      el('div', { className: 'card-title' }, [el('span', { className: 'agent-pill', text: t('agentPill') }), el('span', { text: t('agentCardTitle') })]),
      el('dl', { className: 'meta' }, meta),
      el('pre', { className: 'agent-request', text: response.visibleText(lines.join('\n')) }),
      el('p', { className: 'note faint small', text: t('agentDeadline', { time: whenOf(r.expiresAt) }) }),
      outcome,
      actions
    ])
    const c = { id: r.id, card, decline, send, outcome, actions, sending: false, done: false, timer: null }
    decline.addEventListener('click', () => void declineAgentRequest(c))
    send.addEventListener('click', () => void sendAgentRequest(c))
    return c
  }
  async function loadAgentRequests() {
    const a = await hostCall({ type: 'agent.pending' })
    if (!a.ok) return
    const list = Array.isArray(a.requests) ? a.requests : []
    const box = $('agent-requests')
    for (const [id, c] of requestCards)
      if (!c.sending && !c.done && !list.some((r) => r.id === id)) {
        c.card.remove()
        requestCards.delete(id)
      }
    const fresh = []
    for (const r of list)
      if (!requestCards.has(r.id)) {
        const c = requestCard(r)
        requestCards.set(r.id, c)
        // Newest first: a waiting card is never under the ones that ended
        box.prepend(c.card)
        fresh.push(c)
      }
    box.hidden = requestCards.size === 0
    const more = Number(a.more) || 0
    $('agent-more').hidden = more === 0
    $('agent-more').textContent = more === 0 ? '' : t('agentMore', { count: more })
    // A new card takes the focus on Decline only in a panel where nothing has it: a held Enter then declines, never sends
    const idle = document.activeElement === null || document.activeElement === document.body
    if (fresh.length > 0 && idle) fresh[0].decline.focus()
  }
  function showOutcome(c, line, kind) {
    c.outcome.hidden = false
    c.outcome.textContent = line
    c.outcome.className = `agent-outcome small ${kind}`
  }
  /** A card that has ended: its buttons give way to Close. */
  function endCard(c) {
    c.done = true
    c.sending = false
    if (c.timer !== null) clearTimeout(c.timer)
    c.card.classList.add('done')
    const hadFocus = c.card.contains(document.activeElement)
    const close = el('button', { type: 'button', text: t('agentDismiss') })
    close.addEventListener('click', () => {
      c.card.remove()
      requestCards.delete(c.id)
      $('agent-requests').hidden = requestCards.size === 0
    })
    c.actions.replaceChildren(close)
    // The focus was on Send or Decline, which are gone: it moves to Close
    if (hadFocus) close.focus()
    setTimeout(() => void loadActivity(), 1000)
  }
  async function declineAgentRequest(c) {
    c.decline.disabled = true
    c.send.disabled = true
    const a = await hostCall({ type: 'agent.decline', id: c.id })
    showOutcome(c, a.ok && a.declined === true ? t('agentDeclined') : t('agentGone'), 'warn')
    endCard(c)
  }
  async function sendAgentRequest(c) {
    c.sending = true
    c.decline.disabled = true
    c.send.disabled = true
    showOutcome(c, t('agentSending'), '')
    const a = await hostCall({ type: 'agent.send', id: c.id })
    if (!a.ok) {
      showOutcome(c, a.problem === 'gone' ? t('agentGone') : String(a.detail ?? ''), 'warn')
      endCard(c)
      return
    }
    // A send ends within the broker's 120 seconds; a card that hears nothing by then says so and can be closed
    c.timer = setTimeout(() => {
      if (c.done) return
      showOutcome(c, t('agentNoWord'), 'warn')
      endCard(c)
    }, 130_000)
  }
  /** How a request this panel sent ended, from the Host code. */
  function agentOutcome(m) {
    const c = requestCards.get(m.id)
    if (c === undefined || c.done) return
    if (m.state === 'done') showOutcome(c, t('agentSent', { status: m.status, ms: m.ms }), 'ok')
    else if (m.state === 'not-allowed') showOutcome(c, t('agentNotAllowed'), 'warn')
    else if (m.state === 'failed') showOutcome(c, t('agentFailed', { detail: String(m.detail ?? '') }), 'err')
    else showOutcome(c, t('agentNotRun', { detail: String(m.detail ?? '') }), 'warn')
    endCard(c)
  }
  function onHostMessage(m) {
    if (m === null || typeof m !== 'object' || m.v !== 1) return
    if (m.type === 'agent.request' || m.type === 'agent.request-end') void loadAgentRequests()
    else if (m.type === 'agent.request-outcome') agentOutcome(m)
  }

  /** What agents asked of the plugin in this project, newest first, as Astera recorded each call. */
  async function loadActivity() {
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

  /** The agents' parts of the panel, read again. */
  function loadAgents() {
    // Agents ask and are answered beside the lists, not in a request's tab
    if (place.view === 'tab') return
    void loadAgentOrigins()
    void loadAgentRequests()
    void loadActivity()
  }

  // ---- Snapshot

  async function saveSnapshot() {
    if (last === null) return
    // A file named for an earlier answer (kept after a slow dialog) is not this one's
    if (snapshotHandle !== null && snapshotHandle.for !== last) snapshotHandle = null
    try {
      if (snapshotHandle === null) {
        const chosen = await bridge.files.create({ suggestedName: snapshot.snapshotName(last.draft, Date.now()), extensions: ['md'] })
        if (chosen === null) return
        snapshotHandle = { ...chosen, for: last }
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

  // ---- Copying the response body: as it came, right after the click, never a body Astera cut

  /** Whether Copy is offered: a body there is to copy; one cut or too large is offered and says why on a click. */
  /** Copy is offered for any answer with a body: one that is not copied (binary, cut, too large) says why on a click. */
  function copyable() {
    return response.copyTextOf(last === null ? null : last.res, CLIPBOARD_MAX).why !== 'none'
  }
  function setCopyButton(iconName, words) {
    if (copyFlash !== null) clearTimeout(copyFlash)
    copyFlash = null
    $('res-copy-icon').setAttribute('href', `#i-${iconName}`)
    $('res-copy-label').textContent = words
  }
  async function copyResponse() {
    const c = response.copyTextOf(last === null ? null : last.res, CLIPBOARD_MAX)
    if (!c.ok) {
      if (c.why !== 'none') showAlert(t(c.why === 'binary' ? 'copyBinary' : c.why === 'truncated' ? 'copyTruncated' : 'copyTooLarge'))
      return
    }
    try {
      await bridge.clipboard.writeText(c.text)
      setCopyButton('check', t('copied'))
      copyFlash = setTimeout(() => setCopyButton('copy', t('copy')), 1600)
    } catch (err) {
      setCopyButton('copy', t('copy'))
      showAlert(t('copyFailed', { detail: alertOf(err).message }))
    }
  }

  // ---- Start

  function showTab(name) {
    for (const tab of document.querySelectorAll('[data-tab]')) {
      tab.setAttribute('aria-selected', String(tab.dataset.tab === name))
      // One Tab stop, on the tab picked; the arrows reach the others
      tab.tabIndex = tab.dataset.tab === name ? 0 : -1
    }
    for (const pane of ['params', 'headers', 'body', 'settings']) $(`pane-${pane}`).hidden = pane !== name
  }

  function wire() {
    methodBox = listbox.attach($('method'), $('method-list'), {
      options: () => request.METHODS.map((m) => ({ label: m })),
      selected: () => request.METHODS.indexOf(draft.method),
      onPick: (i) => {
        draft.method = request.METHODS[i]
        showMethod()
        bodyNote()
      }
    })
    bodyBox = listbox.attach($('body-kind'), $('body-kind-list'), {
      options: () => BODY_KINDS.map((k) => ({ label: t(BODY_LABELS[k]) })),
      selected: () => BODY_KINDS.indexOf(draft.bodyKind),
      onPick: (i) => {
        draft.bodyKind = BODY_KINDS[i]
        $('body-kind-value').textContent = t(BODY_LABELS[draft.bodyKind])
        bodyNote()
      }
    })
    colBox = listbox.attach($('col'), $('col-list'), {
      options: () => [{ label: t('noCollection') }, ...collections.map((c) => ({ label: c.name }))],
      selected: () => (collection === null ? 0 : collections.findIndex((c) => c.id === collection.id) + 1),
      onPick: (i) => void openCollection(i === 0 ? '' : collections[i - 1].id)
    })
    envBox = listbox.attach($('env'), $('env-list'), {
      options: () => [{ label: t('noEnv') }, ...envs.map((e) => ({ label: e.name }))],
      selected: () => (envId === '' ? 0 : envs.findIndex((e) => e.id === envId) + 1),
      onPick: (i) => {
        editing = null
        void chooseEnv(i === 0 ? '' : envs[i - 1].id)
      }
    })
    addBox = listbox.attach($('add-to'), $('add-to-list'), {
      options: () => [...collections.map((c) => ({ label: c.name })), { label: t('addToNew') }],
      selected: () => -1,
      onPick: (i) => void addTo(collections[i]?.id ?? '')
    })
    $('new-request').addEventListener('click', () => void openTab({ kind: 'new', id: newId() }, ''))
    // Whatever changed the request, a tab keeps it for the next start
    for (const type of ['input', 'change', 'click', 'keyup']) document.querySelector('.main').addEventListener(type, keepTab)
    $('res-copy').addEventListener('click', () => void copyResponse())
    $('url').addEventListener('input', () => (draft.url = $('url').value))
    // A pasted URL's query becomes the rows, in place of the ones before, so it can be read and switched off row by row
    $('url').addEventListener('change', () => {
      if (!draft.url.includes('?')) return
      const split = request.splitUrl(draft.url)
      draft.url = split.base
      draft.params = split.params
      showDraft()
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
    listbox.rove($('req-tabs'), '[role=tab]', { vertical: false, onMove: (b) => showTab(b.dataset.tab) })
    $('ask-yes').addEventListener('click', () => answerPending !== null && answerPending(true))
    $('ask-no').addEventListener('click', () => answerPending !== null && answerPending(false))
    $('ask-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && answerPending !== null) answerPending(true)
    })
    $('history-clear').addEventListener('click', () => void clearHistory())
    $('col-new').addEventListener('click', () => void newCollection())
    $('col-import').addEventListener('click', () => void importCollection())
    $('col-add').addEventListener('click', () => collection !== null && void addRequest(collection))
    $('col-rename').addEventListener('click', () => void renameCollection())
    $('col-export').addEventListener('click', () => void exportCollection())
    $('col-delete').addEventListener('click', () => void deleteCollection())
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
    // Kept as typed, so adding or removing a row (which draws the editor again) does not put the old name back
    $('env-name').addEventListener('input', () => {
      if (editing !== null) editing.name = $('env-name').value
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
    $('activity-refresh').addEventListener('click', () => void loadActivity())
  }

  function renderAll() {
    showDraft()
    buttons()
    renderEnvs()
    renderHistory()
    renderCollections()
    renderSecrets()
  }

  /** The project's environments, history and collections: one storage read each. A list whose read fails stays as it
   *  was (empty at the start), so a Host hiccup on coming back does not empty the view. */
  async function loadProject() {
    const read = async (key, isItem) => {
      try {
        return await readNow(key, isItem)
      } catch {
        return null
      }
    }
    envs = (await read(K.environments, isEnv))?.map(envOf) ?? envs
    history = (await read(K.history, isHistoryItem)) ?? history
    collections = (await read(K.collections, isNamed))?.map((c) => ({ id: c.id, name: c.name })) ?? collections
    addBox?.refresh()
    const chosen = await paced(() => bridge.storage.get(K.environment)).catch(() => envId)
    envId = envs.some((e) => e.id === chosen) ? chosen : ''
  }

  /** The project's lists and the panel's secrets read again when this view comes back, for what the other view
   *  changed meanwhile. Drawn again only when something did change, so the click that brought the person back still
   *  lands on the button it was meant for; an environment being edited keeps what was typed. */
  async function refresh() {
    loadAgents()
    const before = JSON.stringify({ envs, envId, history, collections, collection, secrets })
    await loadProject()
    if (collection !== null) {
      const id = collection.id
      collection = collections.some((c) => c.id === id) ? ((await readCollection(id).catch(() => null)) ?? collection) : null
    }
    secrets = (await bridge.secrets.list().catch(() => null))?.secrets ?? secrets
    if (JSON.stringify({ envs, envId, history, collections, collection, secrets }) === before) return
    if (editing === null) renderEnvs()
    renderHistory()
    renderCollections()
    renderSecrets()
  }

  /** Works in English at once; the app's language and the project arrive with context(), and the project's data then. */
  async function start() {
    label()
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
    place = tabs.placeOf(ctx)
    document.body.classList.add(`view-${place.view}`)
    // The sidebar's view has no request beside it: what it asks and says goes under its button
    if (place.view === 'side') $('side-slot').append($('agent-requests'), $('agent-more'), $('ask'), $('alert'), $('status'))
    $('layout').hidden = false
    const project = store.projectKey(ctx?.project?.root ?? null)
    K = store.keys(project)
    $('no-project').hidden = project !== 'none'
    label()
    await loadProject()
    await loadSecrets()
    renderAll()
    if (place.view === 'tab') {
      await startTab()
      // The tab now wears the title the sidebar gave it: the one of the request as it is here is said again
      bridge.panels.onOpen(() => {
        keptTab = ''
        keepTab()
      })
    }
    // The plugin's Host code tells the panels when an agent's request comes, leaves or ends
    if (place.view !== 'tab') bridge.host.onMessage(onHostMessage)
    loadAgents()
    bus.onmessage = (e) => void onBus(e.data)
    // A tab of this panel and its sidebar view can both be open on one project
    window.addEventListener('focus', () => void refresh())
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void refresh()
    })
  }

  void start()
})()
