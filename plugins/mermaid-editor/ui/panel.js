// The Mermaid editor's panel (PE-01). It runs in the panel's sandboxed guest: no Node, no network, no inline script, and
// one bridge, window.astera, through which it picks, reads and saves project files and keeps drafts in the panel's
// storage. The rules it follows live in the DOM-free modules beside it (lib/, tested in Node); this file wires them to
// the page and is checked in the app on the hidden desktop. Text goes in with textContent, and Mermaid's SVG is parsed
// and cleaned before it is put into the page, never inserted as markup. In the sidebar (plugin results in tabs) the page is
// its Open button alone, and the file picked there opens in a workbench tab of this same page, one tab a file.
'use strict'
;(() => {
  const { text, preview, svg, session, draft, listbox } = globalThis.mermaidEditor
  /** A theme variable Astera set on the page (plugin panel theme design), '' when there is none. */
  const themeValue = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  let blockBox = null
  const $ = (id) => document.getElementById(id)
  const bridge = window.astera
  const EXTENSIONS = ['mmd', 'mermaid', 'md']

  let lang = 'en'
  let t = text.translator(lang)
  /** The open file's session (lib/session.js), or null before a file is opened. */
  let state = null
  /** Where this page is drawn: `side`, the sidebar's view; `file`, a tab opened for one file; or `own`, the panel's own tab
   *  and an Astera older than 1.5.12, whose context says no view. */
  let place = 'own'
  let zoom = 1
  let renderTimer = 0
  let draftTimer = 0
  const latest = preview.createLatest()
  /** The file Export named, kept when its write needs one more click (the dialog outlasted the 5-second window). */
  let exportHandle = null
  /** The key of a draft restored from an older revision, removed once the edit is kept under its own key or saved. */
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
   *  question or a change of file or block took its place, which decides nothing (a draft offered is kept, a diagram is
   *  not left). The bar takes the focus, so a keyboard or a screen reader meets it, and gives it back after. */
  let answerPending = null
  function ask(message, yes, no) {
    cancelAsk()
    const before = document.activeElement
    $('ask-text').textContent = message
    $('ask-yes').textContent = yes
    $('ask-no').textContent = no
    $('ask').hidden = false
    $('ask-yes').focus()
    return new Promise((resolve) => {
      answerPending = (answer) => {
        answerPending = null
        $('ask').hidden = true
        if (answer !== null && before instanceof HTMLElement && document.contains(before)) before.focus()
        resolve(answer)
      }
    })
  }

  function cancelAsk() {
    if (answerPending !== null) answerPending(null)
  }

  /** What Astera refused, said in the person's words; `action` names the button to click again for NO_GESTURE. */
  function refusal(e, action) {
    const code = text.codeOf(e)
    const message = e !== null && typeof e === 'object' && typeof e.message === 'string' ? e.message : String(e)
    const reason = message.replace(/^[A-Z][A-Z0-9_]+:\s*/, '')
    const plain = {
      NOT_UTF8: 'notUtf8',
      NO_PROJECT: 'noProject',
      WRONG_TYPE: 'wrongType',
      OUTSIDE_PROJECT: 'outsideProject',
      NOT_FOUND: 'notFound',
      STORAGE_FULL: 'storageFull',
      EXISTS: 'exists',
      BUSY: 'busy'
    }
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
    const many = has && state.kind === 'markdown' && state.diagrams.length > 0
    $('block').hidden = !many
    if (many) {
      const current = state.diagrams.find((d) => d.index === state.index)
      $('block-value').textContent = current === undefined ? '' : t('blockOption', { n: current.index + 1, line: current.line })
      blockBox?.refresh()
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
    // The dot says there are changes to save
    $('save-dot').hidden = $('save').disabled
    $('undo').hidden = !(state !== null && state.undo !== null)
    // Export writes what is drawn, and a dimmed drawing is not the source any more
    $('export').disabled = $('diagram').querySelector('svg') === null || $('diagram').classList.contains('stale')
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

  /** Another diagram is on screen: what an earlier render would still draw is dropped, and so is the old drawing. */
  function clearPreview() {
    latest.next()
    $('diagram').replaceChildren()
    clearError()
    note('')
  }

  // ---- Rendering

  function scheduleRender(delay = preview.RENDER_DELAY_MS) {
    clearTimeout(renderTimer)
    renderTimer = setTimeout(() => void render(), delay)
  }

  /** Mermaid itself, 5.5 MB, read once and where a diagram is drawn: the sidebar's view, one button, never waits for it. */
  let reading = null
  let read = false
  function library() {
    reading ??= new Promise((resolve, reject) => {
      const tag = document.createElement('script')
      tag.src = 'vendor/mermaid.min.js'
      tag.addEventListener('load', () => {
        read = true
        themed()
        resolve()
      })
      tag.addEventListener('error', () => {
        reading = null
        tag.remove()
        reject(new Error('vendor/mermaid.min.js'))
      })
      document.head.append(tag)
    })
    return reading
  }
  const themed = () => mermaid.initialize(preview.themeConfig(themeValue))

  async function render() {
    if (state === null || state.index < 0) {
      latest.next()
      $('diagram').replaceChildren()
      clearError()
      buttons()
      return
    }
    const source = state.source
    const diagram = state.diagrams[state.index]
    const check = preview.checkSource(source)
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
    try {
      if (!read) note(t('drawing'))
      await library()
      const out = await mermaid.render(id, source)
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
      else if (err.line === null) showError(t('parseError'), err.message)
      else showError(t('parseErrorAt', { line: diagram.line + preview.fileLineOf(source, err.line) - 1 }), err.message)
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

  /** The drafts' index as storage holds it now: read each time, since the sidebar view and a tab of this panel each
   *  write it. */
  async function loadIndex() {
    try {
      return draft.readIndex(await bridge.storage.get(draft.INDEX_KEY))
    } catch {
      return []
    }
  }

  function scheduleDraft() {
    clearTimeout(draftTimer)
    draftTimer = setTimeout(() => void queue(writeDraft), 1000)
  }

  /** Writes the pending draft now, before a Reload; answers whether the edit is kept. */
  function flushDraft() {
    clearTimeout(draftTimer)
    return queue(writeDraft)
  }

  /** Keeps the current edit as a draft; answers whether it is kept (or there is nothing to keep). */
  async function writeDraft() {
    if (state === null || state.index < 0) return true
    const key = draft.draftKey(state.revision, state.index)
    if (!session.isDirty(state)) {
      await forgetDraft(key)
      return true
    }
    const d = draft.makeDraft({ name: state.name, revision: state.revision, index: state.index, line: state.diagrams[state.index].line, source: state.source, now: Date.now() })
    if (!d.ok) {
      // An older, smaller draft of this diagram would later be offered as the unsaved change: it goes
      await forgetDraft(key)
      await forgetRestored()
      showStatus(t('draftTooLarge'))
      return false
    }
    try {
      await bridge.storage.set(d.key, d.value)
      const next = draft.indexAfterWrite(await loadIndex(), d.entry)
      await bridge.storage.set(draft.INDEX_KEY, next.index)
      for (const k of next.drop) await bridge.storage.delete(k).catch(() => {})
      // A draft restored from an older revision now lives under this revision's key
      if (restoredKey !== d.key) await forgetRestored()
      return true
    } catch (e) {
      if (text.codeOf(e) === 'STORAGE_FULL') showStatus(t('storageFull'))
      else refusal(e)
      return false
    }
  }

  async function forgetDraft(key) {
    try {
      const index = await loadIndex()
      if (!index.some((e) => e.key === key)) return
      await bridge.storage.delete(key)
      await bridge.storage.set(draft.INDEX_KEY, draft.indexAfterRemove(index, key))
    } catch {
      // A draft that could not be removed is offered again, and can be discarded then
    }
  }

  async function forgetRestored() {
    if (restoredKey === null) return
    const old = restoredKey
    restoredKey = null
    await forgetDraft(old)
  }

  /** The edit being dropped (Discard, or a save): its draft goes, and a restored older one with it. */
  function dropDrafts(of) {
    clearTimeout(draftTimer)
    if (of === null || of.index < 0) return Promise.resolve()
    const key = draft.draftKey(of.revision, of.index)
    return queue(async () => {
      await forgetDraft(key)
      await forgetRestored()
    })
  }

  /** Offers a kept draft for the file just opened (or, with `index`, for that block only): one of this revision first,
   *  else one of an earlier version of a file of the same name. An offer applies only to the file, revision and block
   *  it was made for: one left from another block or file does nothing. */
  async function offerDraft(index) {
    if (state === null || state.index < 0) return
    let asked = state
    const found = draft.draftsFor(await loadIndex(), { name: asked.name, revision: asked.revision })
    if (!session.sameTarget(asked, state)) return
    const entry = index === undefined ? (found.exact[0] ?? found.older[0]) : found.exact.find((e) => e.index === index)
    if (entry === undefined) return
    let value
    try {
      value = await bridge.storage.get(entry.key)
    } catch {
      return
    }
    if (!session.sameTarget(asked, state)) return
    if (value === null || typeof value !== 'object' || typeof value.source !== 'string') {
      await queue(() => forgetDraft(entry.key))
      return
    }
    const exact = entry.revision === state.revision
    if (entry.index !== state.index && entry.index < state.diagrams.length) {
      state = session.selectDiagram(state, entry.index)
      clearPreview()
      show()
      scheduleRender(0)
    }
    asked = state
    const when = formatTime(entry.savedAt)
    const restore = await ask(exact ? t('draftFound', { time: when }) : t('draftOlder', { name: state.name, time: when }), t('restore'), t('discard'))
    if (!session.sameTarget(asked, state)) return
    if (restore === true) {
      state = session.editSource(state, value.source)
      if (!exact) restoredKey = entry.key
      show()
      scheduleRender(0)
      scheduleDraft()
    } else if (restore === false) await queue(() => forgetDraft(entry.key))
  }

  // ---- Files

  /** Whether the open diagram may be left: true when it has no unsaved change, or the person discards it. Asked only
   *  once the file or block to go to is known and readable. */
  async function leaveOk() {
    if (state === null || state.index < 0 || !session.isDirty(state)) return true
    const leaving = state
    const discard = (await ask(t('askDiscard'), t('discard'), t('cancel'))) === true
    if (discard) await dropDrafts(leaving)
    return discard
  }

  async function openHandle(file) {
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
    if (!(await leaveOk())) return
    cancelAsk()
    state = opened
    exportHandle = null
    restoredKey = null
    clearAlert()
    showStatus('')
    clearPreview()
    show()
    scheduleRender(0)
    await offerDraft()
  }

  async function pick() {
    let file
    try {
      file = await bridge.files.pick({ extensions: EXTENSIONS })
    } catch (e) {
      refusal(e, 'open')
      return
    }
    if (file === null) return
    // A file's tab stays that file's: another one opens beside it
    if (place === 'own') {
      await openHandle(file)
      return
    }
    clearAlert()
    try {
      await bridge.panels.open({ file: file.handle })
    } catch (e) {
      refusal(e, 'open')
    }
  }

  async function chooseBlock(index) {
    if (state === null || index === state.index) return
    // Unsaved changes kept: the listbox goes on showing the diagram open now
    if (!(await leaveOk())) return
    cancelAsk()
    state = session.selectDiagram(state, index)
    clearPreview()
    show()
    scheduleRender(0)
    await offerDraft(index)
  }

  /** The state after an answer about `before` came back: the answer's state, with what was typed meanwhile on top as an
   *  unsaved edit; untouched when another file or block is open by then. */
  function landed(before, answered) {
    if (state === null || state.handle !== before.handle || state.index !== before.index) return state
    return state.source === before.source ? answered : session.editSource(answered, state.source)
  }

  async function save() {
    if (state === null || state.index < 0 || !session.isDirty(state)) return
    const out = session.textToSave(state)
    if (!out.ok) {
      showAlert(t(out.reason === 'outdented' ? 'outdented' : 'closesFence'))
      return
    }
    const before = state
    try {
      const { revision } = await bridge.files.save(before.handle, out.text, { revision: before.revision })
      state = landed(before, session.afterSave(before, out.text, revision))
    } catch (e) {
      refusal(e, 'save')
      return
    }
    clearAlert()
    void dropDrafts(before)
    showStatus(t('saved'))
    show()
  }

  async function undoSave() {
    if (state === null || state.undo === null) return
    const before = state
    try {
      const { revision } = await bridge.files.save(before.handle, before.undo.text, { revision: before.revision })
      state = landed(before, session.afterUndo(before, revision))
    } catch (e) {
      refusal(e, 'undoSave')
      return
    }
    clearAlert()
    showStatus(t('undone'))
    show()
    scheduleRender(0)
  }

  /** Reads the file again after a refused save. The edit is kept as a draft first and offered back; when it could not
   *  be kept (too large, or storage refused it), it is offered back from here, so Reload never drops it unasked. */
  async function reload() {
    if (state === null) return
    const memo = state.index >= 0 && session.isDirty(state) ? { source: state.source, index: state.index } : null
    const kept = await flushDraft()
    let read
    try {
      read = await bridge.files.read(state.handle)
    } catch (e) {
      refusal(e)
      return
    }
    cancelAsk()
    state = session.afterReload(state, read)
    restoredKey = null
    clearAlert()
    clearPreview()
    show()
    scheduleRender(0)
    if (memo === null || kept) {
      await offerDraft()
      return
    }
    if (memo.index !== state.index && memo.index < state.diagrams.length) {
      state = session.selectDiagram(state, memo.index)
      show()
      scheduleRender(0)
    }
    const asked = state
    const back = await ask(t('notKept'), t('restore'), t('discard'))
    if (back === true && session.sameTarget(asked, state)) {
      state = session.editSource(state, memo.source)
      show()
      scheduleRender(0)
      scheduleDraft()
    }
  }

  async function exportSvg() {
    const node = $('diagram').querySelector('svg')
    if (state === null || node === null || $('diagram').classList.contains('stale')) return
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

  /** The page is wired at once and drawn when context() answers with the app's language and where it is; with no answer it
   *  is the whole panel, in English. */
  async function start() {
    label()
    // The person picked another theme: the diagram is drawn again in its colours
    window.addEventListener('astera:themechange', () => {
      if (read) themed()
      void render()
    })
    blockBox = listbox.attach($('block'), $('block-list'), {
      options: () => (state === null ? [] : state.diagrams.map((d) => ({ label: t('blockOption', { n: d.index + 1, line: d.line }) }))),
      selected: () => (state === null ? -1 : state.diagrams.findIndex((d) => d.index === state.index)),
      onPick: (i) => {
        if (state !== null && state.diagrams[i] !== undefined) void chooseBlock(state.diagrams[i].index)
      }
    })
    $('open').addEventListener('click', () => void pick())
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
      showStatus('')
      state = session.editSource(state, $('source').value)
      buttons()
      scheduleRender()
      scheduleDraft()
    })
    show()
    applyZoom()
    window.astera.files.onOpen((file) => void openHandle(file))
    try {
      const ctx = await window.astera.context()
      lang = text.langOf(ctx.lang)
      place = ctx.view === 'sidebar' ? 'side' : ctx.view === 'tab' && ctx.tab ? 'file' : 'own'
    } catch {
      lang = 'en'
    }
    document.body.className = `in-${place}`
    t = text.translator(lang)
    label()
    show()
    applyZoom()
    // Read ahead of the first file; one that failed is read again, and said, when a diagram is drawn
    if (place !== 'side') void library().catch(() => undefined)
  }

  void start()
})()
