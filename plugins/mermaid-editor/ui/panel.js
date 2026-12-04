// The Mermaid editor's panel (PE-01). It runs in the panel's sandboxed guest: no Node, no network, no inline script, and
// one bridge, window.astera, through which it picks, reads and saves project files and keeps drafts in the panel's
// storage. The rules it follows live in the DOM-free modules beside it (lib/, tested in Node); this file wires them to
// the page and is checked in the app on the hidden desktop. Text goes in with textContent, and Mermaid's SVG is parsed
// and cleaned before it is put into the page, never inserted as markup.
'use strict'
;(() => {
  const { text, preview, svg, session, draft } = globalThis.mermaidEditor
  const $ = (id) => document.getElementById(id)
  const bridge = window.astera
  const EXTENSIONS = ['mmd', 'mermaid', 'md']

  let lang = 'en'
  let t = text.translator(lang)
  /** The open file's session (lib/session.js), or null before a file is opened. */
  let state = null
  let zoom = 1
  let renderTimer = 0
  let draftTimer = 0
  const latest = preview.createLatest()
  /** The file Export named, kept when its write needs one more click (the dialog outlasted the 5-second window). */
  let exportHandle = null
  /** The drafts' index as last read or written (lib/draft.js), and the key of a draft restored from an older revision. */
  let draftIndex = []
  let restoredKey = null
  /** Storage calls for drafts, one after another, so a late write cannot bring back a draft a save just removed. */
  let draftWork = Promise.resolve()
  const queue = (fn) => (draftWork = draftWork.then(fn, fn))

  // ---- Text and messages

  function label() {
    document.documentElement.lang = lang
    for (const el of document.querySelectorAll('[data-text]')) el.textContent = t(el.dataset.text)
    for (const el of document.querySelectorAll('[data-title]')) {
      el.title = t(el.dataset.title)
      el.setAttribute('aria-label', t(el.dataset.title))
    }
    for (const el of document.querySelectorAll('[data-label]')) el.setAttribute('aria-label', t(el.dataset.label))
  }

  const formatTime = (ms) => new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' })

  function showStatus(message) {
    $('status').textContent = message
  }

  /** A sentence in the alert region, with one action button when `action` is given. */
  function showAlert(message, action) {
    $('alert-text').textContent = message
    const button = $('alert-action')
    button.hidden = action === undefined
    button.onclick = null
    if (action !== undefined) {
      button.textContent = action.text
      button.onclick = () => {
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

  /** Asks in the bar above the editor (a panel opens no dialog): true for `yes`, false for `no`, and null when a newer
   *  question took its place, which decides nothing (a draft offered is kept, a diagram is not left). */
  let answerPending = null
  function ask(message, yes, no) {
    if (answerPending !== null) answerPending(null)
    $('ask-text').textContent = message
    $('ask-yes').textContent = yes
    $('ask-no').textContent = no
    $('ask').hidden = false
    return new Promise((resolve) => {
      answerPending = (answer) => {
        answerPending = null
        $('ask').hidden = true
        resolve(answer)
      }
    })
  }

  /** What Astera refused, said in the person's words; `action` names the button to click again for NO_GESTURE. */
  function refusal(e, action) {
    const code = text.codeOf(e)
    const message = e !== null && typeof e === 'object' && typeof e.message === 'string' ? e.message : String(e)
    const reason = message.replace(/^[A-Z][A-Z0-9_]+:\s*/, '')
    const plain = { NOT_UTF8: 'notUtf8', NO_PROJECT: 'noProject', WRONG_TYPE: 'wrongType', OUTSIDE_PROJECT: 'outsideProject', NOT_FOUND: 'notFound', STORAGE_FULL: 'storageFull' }
    if (code === 'CONFLICT') showAlert(t('conflict'), { text: t('reload'), run: reload })
    else if (code === 'UNSAVED_IN_EDITOR') showAlert(t('unsavedInEditor'), { text: t('reload'), run: reload })
    else if (code === 'NO_GESTURE') showAlert(t('clickAgain', { action: t(action ?? 'save') }))
    else if (code in plain) showAlert(t(plain[code]))
    else showAlert(t('failed', { code, reason }))
  }

  // ---- The page from the state

  function show() {
    const has = state !== null
    const editable = has && state.index >= 0
    $('start').hidden = has
    $('file').hidden = !has
    if (has) {
      $('file-name').textContent = state.name
      $('revision').textContent = t('revision', { revision: state.revision.slice(0, 8) })
    }
    const picker = $('block')
    const many = has && state.kind === 'markdown' && state.diagrams.length > 0
    picker.hidden = !many
    $('block-label').hidden = !many
    if (many) {
      const options = state.diagrams.map((d) => {
        const o = document.createElement('option')
        o.value = String(d.index)
        o.textContent = t('blockOption', { n: d.index + 1, line: d.line })
        return o
      })
      picker.replaceChildren(...options)
      picker.value = String(state.index)
    }
    const box = $('source')
    box.disabled = !editable
    const value = editable ? state.source : ''
    if (box.value !== value) box.value = value
    if (has && state.index < 0) note(t('noBlocks'))
    buttons()
  }

  function buttons() {
    $('save').disabled = !(state !== null && state.index >= 0 && session.isDirty(state))
    $('undo').hidden = !(state !== null && state.undo !== null)
    $('export').disabled = $('diagram').querySelector('svg') === null
  }

  function note(message) {
    $('note').textContent = message
    $('note').hidden = message === ''
  }

  function showError(message, detail) {
    $('error-text').textContent = message
    $('error-detail').textContent = detail ?? ''
    $('error-detail').hidden = !detail
    $('error').hidden = false
    $('diagram').classList.add('stale')
  }

  function clearError() {
    $('error').hidden = true
    $('diagram').classList.remove('stale')
  }

  // ---- Rendering

  function scheduleRender(delay = preview.RENDER_DELAY_MS) {
    clearTimeout(renderTimer)
    renderTimer = setTimeout(() => void render(), delay)
  }

  async function render() {
    if (state === null || state.index < 0) {
      latest.next()
      $('diagram').replaceChildren()
      clearError()
      buttons()
      return
    }
    const check = preview.checkSource(state.source)
    if (!check.ok) {
      latest.next()
      $('diagram').replaceChildren()
      clearError()
      note(check.reason === 'empty' ? t('empty') : t('tooLong'))
      buttons()
      return
    }
    const token = latest.next()
    const id = `mermaid-${token}`
    const diagram = state.diagrams[state.index]
    try {
      const out = await mermaid.render(id, state.source)
      if (!latest.isLatest(token)) return
      const parsed = new DOMParser().parseFromString(out.svg, 'image/svg+xml')
      const root = parsed.documentElement
      if (root.localName !== 'svg') throw new Error('Mermaid answered something that is not an SVG')
      svg.cleanSvg(root)
      $('diagram').replaceChildren(document.importNode(root, true))
      note('')
      clearError()
      applyZoom()
    } catch (e) {
      if (!latest.isLatest(token)) return
      const err = preview.errorOf(e)
      note('')
      if (err.reason === 'edges') showError(t('tooManyEdges'))
      else showError(err.line === null ? t('parseError') : t('parseErrorAt', { line: diagram.line + err.line - 1 }), err.message)
    } finally {
      // What Mermaid left in the page for this render (its scratch element), never the drawing just put in the preview
      for (const el of [$(`d${id}`), $(id)]) if (el !== null && !$('diagram').contains(el)) el.remove()
      buttons()
    }
  }

  /** The drawing's own size, from its viewBox. */
  function sizeOf(node) {
    const box = node.viewBox && node.viewBox.baseVal
    return box && box.width > 0 ? { width: box.width, height: box.height } : { width: 0, height: 0 }
  }

  function applyZoom() {
    $('zoom-level').textContent = t('zoomLevel', { percent: Math.round(zoom * 100) })
    const node = $('diagram').querySelector('svg')
    if (node === null) return
    const size = sizeOf(node)
    if (size.width === 0) return
    node.style.maxWidth = 'none'
    node.setAttribute('width', String(size.width * zoom))
    node.setAttribute('height', String(size.height * zoom))
  }

  function fit() {
    const node = $('diagram').querySelector('svg')
    if (node === null) return
    const box = $('preview')
    zoom = preview.fitScale(sizeOf(node), { width: box.clientWidth - 24, height: box.clientHeight - 24 })
    applyZoom()
  }

  // ---- Drafts

  function scheduleDraft() {
    clearTimeout(draftTimer)
    draftTimer = setTimeout(() => void queue(writeDraft), 1000)
  }

  /** Writes the pending draft now: before a Reload, so the edit is there to be offered back. */
  function flushDraft() {
    clearTimeout(draftTimer)
    return queue(writeDraft)
  }

  async function writeDraft() {
    if (state === null || state.index < 0) return
    const key = draft.draftKey(state.revision, state.index)
    if (!session.isDirty(state)) {
      await forgetDraft(key)
      return
    }
    const d = draft.makeDraft({ name: state.name, revision: state.revision, index: state.index, line: state.diagrams[state.index].line, source: state.source, now: Date.now() })
    if (!d.ok) {
      showStatus(t('draftTooLarge'))
      return
    }
    try {
      await bridge.storage.set(d.key, d.value)
      const next = draft.indexAfterWrite(draftIndex, d.entry)
      await bridge.storage.set(draft.INDEX_KEY, next.index)
      draftIndex = next.index
      for (const k of next.drop) await bridge.storage.delete(k).catch(() => {})
      // A draft restored from an older revision now lives under this revision's key
      if (restoredKey !== null && restoredKey !== d.key) {
        const old = restoredKey
        restoredKey = null
        await forgetDraft(old)
      }
    } catch (e) {
      if (text.codeOf(e) === 'STORAGE_FULL') showStatus(t('storageFull'))
      else refusal(e)
    }
  }

  async function forgetDraft(key) {
    if (!draftIndex.some((e) => e.key === key)) return
    draftIndex = draft.indexAfterRemove(draftIndex, key)
    try {
      await bridge.storage.delete(key)
      await bridge.storage.set(draft.INDEX_KEY, draftIndex)
    } catch {
      // A draft that could not be removed is offered again, and can be discarded then
    }
  }

  /** The edit being dropped (Discard, or a save): its draft goes, and a restored older one with it. */
  function dropDrafts() {
    clearTimeout(draftTimer)
    if (state === null || state.index < 0) return Promise.resolve()
    const key = draft.draftKey(state.revision, state.index)
    const old = restoredKey
    restoredKey = null
    return queue(async () => {
      await forgetDraft(key)
      if (old !== null) await forgetDraft(old)
    })
  }

  /** Offers a kept draft for the file just opened (or, with `index`, for that block only): one of this revision first,
   *  else one of an earlier version of a file of the same name. */
  async function offerDraft(index) {
    if (state === null || state.index < 0) return
    const found = draft.draftsFor(draftIndex, { name: state.name, revision: state.revision })
    const entry = index === undefined ? (found.exact[0] ?? found.older[0]) : found.exact.find((e) => e.index === index)
    if (entry === undefined) return
    let value
    try {
      value = await bridge.storage.get(entry.key)
    } catch {
      return
    }
    if (value === null || typeof value !== 'object' || typeof value.source !== 'string') {
      await queue(() => forgetDraft(entry.key))
      return
    }
    const exact = entry.revision === state.revision
    if (entry.index !== state.index && entry.index < state.diagrams.length) {
      state = session.selectDiagram(state, entry.index)
      show()
      scheduleRender(0)
    }
    const when = formatTime(entry.savedAt)
    const restore = await ask(exact ? t('draftFound', { time: when }) : t('draftOlder', { name: state.name, time: when }), t('restore'), t('discard'))
    if (restore === true) {
      state = session.editSource(state, value.source)
      if (!exact) restoredKey = entry.key
      show()
      scheduleRender(0)
      scheduleDraft()
    } else if (restore === false) await queue(() => forgetDraft(entry.key))
  }

  // ---- Files

  /** Whether the open diagram may be left: true when it has no unsaved change, or the person discards it. */
  async function leaveOk() {
    if (state === null || state.index < 0 || !session.isDirty(state)) return true
    const discard = (await ask(t('askDiscard'), t('discard'), t('cancel'))) === true
    if (discard) await dropDrafts()
    return discard
  }

  async function openHandle(file, asked) {
    if (!asked && !(await leaveOk())) return
    let read
    try {
      read = await bridge.files.read(file.handle)
    } catch (e) {
      refusal(e, 'open')
      return
    }
    const opened = session.openFile(file, read)
    if (opened.error !== undefined) {
      showAlert(t('unsupported'))
      return
    }
    state = opened
    exportHandle = null
    restoredKey = null
    clearAlert()
    showStatus('')
    $('diagram').replaceChildren()
    note('')
    show()
    scheduleRender(0)
    await offerDraft()
  }

  async function pick() {
    if (!(await leaveOk())) return
    let file
    try {
      file = await bridge.files.pick({ extensions: EXTENSIONS })
    } catch (e) {
      refusal(e, 'open')
      return
    }
    if (file !== null) await openHandle(file, true)
  }

  async function chooseBlock() {
    const index = Number($('block').value)
    if (state === null || index === state.index) return
    if (!(await leaveOk())) {
      $('block').value = String(state.index)
      return
    }
    state = session.selectDiagram(state, index)
    show()
    scheduleRender(0)
    await offerDraft(index)
  }

  async function save() {
    if (state === null || state.index < 0 || !session.isDirty(state)) return
    const out = session.textToSave(state)
    if (!out.ok) {
      showAlert(t('closesFence'))
      return
    }
    const before = state
    try {
      const { revision } = await bridge.files.save(state.handle, out.text, { revision: state.revision })
      state = session.afterSave(state, out.text, revision)
    } catch (e) {
      refusal(e, 'save')
      return
    }
    clearAlert()
    const key = draft.draftKey(before.revision, before.index)
    const old = restoredKey
    restoredKey = null
    clearTimeout(draftTimer)
    void queue(async () => {
      await forgetDraft(key)
      if (old !== null) await forgetDraft(old)
    })
    showStatus(t('saved'))
    show()
  }

  async function undoSave() {
    if (state === null || state.undo === null) return
    try {
      const { revision } = await bridge.files.save(state.handle, state.undo.text, { revision: state.revision })
      state = session.afterUndo(state, revision)
    } catch (e) {
      refusal(e, 'undoSave')
      return
    }
    clearAlert()
    showStatus(t('undone'))
    show()
    scheduleRender(0)
  }

  async function reload() {
    if (state === null) return
    await flushDraft()
    try {
      const read = await bridge.files.read(state.handle)
      state = session.afterReload(state, read)
    } catch (e) {
      refusal(e)
      return
    }
    restoredKey = null
    clearAlert()
    show()
    scheduleRender(0)
    await offerDraft()
  }

  async function exportSvg() {
    const node = $('diagram').querySelector('svg')
    if (state === null || node === null) return
    try {
      if (exportHandle === null) {
        const chosen = await bridge.files.create({ suggestedName: session.exportName(state), extensions: ['svg'] })
        if (chosen === null) return
        exportHandle = chosen
      }
      // The drawing as Mermaid drew it, at its own size and on the panel's background so its light lines stay legible
      const clone = node.cloneNode(true)
      svg.cleanSvg(clone)
      const size = sizeOf(node)
      clone.removeAttribute('style')
      clone.setAttribute('style', `background-color: ${getComputedStyle($('preview')).backgroundColor}`)
      if (size.width > 0) {
        clone.setAttribute('width', String(size.width))
        clone.setAttribute('height', String(size.height))
      }
      const body = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}\n`
      await bridge.files.save(exportHandle.handle, body, { revision: null })
      clearAlert()
      showStatus(t('exported', { name: exportHandle.name }))
      exportHandle = null
    } catch (e) {
      // After the dialog the write may need one more click: the file named is kept for it
      if (text.codeOf(e) !== 'NO_GESTURE') exportHandle = null
      refusal(e, 'export')
    }
  }

  // ---- Start

  async function start() {
    try {
      const ctx = await window.astera.context()
      lang = text.langOf(ctx.lang)
    } catch {
      lang = 'en'
    }
    t = text.translator(lang)
    label()
    mermaid.initialize({ ...preview.MERMAID_CONFIG })
    try {
      draftIndex = draft.readIndex(await bridge.storage.get(draft.INDEX_KEY))
    } catch {
      draftIndex = []
    }
    $('open').addEventListener('click', () => void pick())
    $('block').addEventListener('change', () => void chooseBlock())
    $('save').addEventListener('click', () => void save())
    $('undo').addEventListener('click', () => void undoSave())
    $('export').addEventListener('click', () => void exportSvg())
    $('zoom-in').addEventListener('click', () => {
      zoom = preview.zoomStep(zoom, 1)
      applyZoom()
    })
    $('zoom-out').addEventListener('click', () => {
      zoom = preview.zoomStep(zoom, -1)
      applyZoom()
    })
    $('fit').addEventListener('click', fit)
    $('ask-yes').addEventListener('click', () => answerPending !== null && answerPending(true))
    $('ask-no').addEventListener('click', () => answerPending !== null && answerPending(false))
    $('source').addEventListener('input', () => {
      if (state === null || state.index < 0) return
      state = session.editSource(state, $('source').value)
      buttons()
      scheduleRender()
      scheduleDraft()
    })
    show()
    applyZoom()
    window.astera.files.onOpen((file) => void openHandle(file, false))
  }

  void start()
})()
