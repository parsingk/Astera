// Trivy Security Scanner's panel (batch D design §12). It runs in the panel's sandboxed guest: no Node, no network of its
// own, and one bridge, window.astera. It asks the plugin's Host code for everything (window.astera.host.send): Trivy and
// its database's age, Update database (after saying its size and where it comes from), Scan now of the panel's project
// and its ignore entries. An update and a scan answer at once and post their end. The rules live in the DOM-free modules
// beside it (lib/, tested in Node); this file wires them to the page. Text goes in with textContent. Where the page is
// (plugin results in tabs, lib/view.js placeOf): the sidebar's view has the cards, the counts and the verdict, and its Show
// results opens the vulnerabilities and the ignore list in a workbench tab of this same page; the panel's own tab draws it all.
'use strict'
;(() => {
  const { text, view } = globalThis.trivy
  const bridge = window.astera
  const app = document.getElementById('app')
  const SEV_CLASS = { CRITICAL: 'crit', HIGH: 'high', MEDIUM: 'med', LOW: 'low', UNKNOWN: 'unk' }

  let lang = 'en'
  let t = text.translator(lang)
  /** The panel's project, or null. */
  let project = null
  /** The Host's last answer to `state`. */
  let state = null
  /** Update database was pressed once: its size and source show, waiting for Download now. */
  let confirmingUpdate = false
  /** Where this page is drawn: the sidebar, the results' tab, or the whole panel. */
  let place = 'both'
  /** The last problem said, shown once at the top of the page. */
  let problem = ''
  /** The plugin's other open pages: an update or a scan one of them started shows in the others at once. */
  const bus = new BroadcastChannel('trivy-check')

  const el = (tag, props = {}, children = []) => {
    const e = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null) continue
      if (k === 'text') e.textContent = v
      else if (k === 'class') e.className = v
      else if (k.startsWith('aria') || k.startsWith('data-') || k === 'title' || k === 'role' || k === 'type') e.setAttribute(k.replace(/^aria([A-Z])/, (_, c) => `aria-${c.toLowerCase()}`), String(v))
      else e[k] = v
    }
    e.append(...children.filter((c) => c !== null && c !== undefined && c !== false))
    return e
  }
  const button = (label, onclick, cls = '') => el('button', { type: 'button', class: cls, text: label, onclick })
  const send = async (type, body = {}) => bridge.host.send({ v: 1, type, projectRoot: project?.root ?? '', ...body })
  /** A problem said at the top: a refusal code in the panel's words, anything else as it came. The page goes back to its
   *  top, where the problem is. */
  const say = (e, params = {}) => {
    problem = typeof e === 'string' ? view.problemText(e, params, t) : t('problem', { detail: e && typeof e === 'object' && 'message' in e ? String(e.message) : String(e) })
    render()
    document.scrollingElement?.scrollTo({ top: 0 })
  }
  const when = (iso) => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    const time = d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })
    return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(lang)} ${time}`
  }

  async function refresh() {
    try {
      const r = await send('state')
      if (r && r.ok) state = r
      else if (r) problem = view.problemText(String(r.problem), {}, t)
    } catch (e) {
      return say(e)
    }
    render()
  }

  /** A press that starts something in the Host: refused with its reason, else the state read again. */
  async function press(type, body = {}) {
    try {
      const r = await send(type, body)
      if (!r || !r.ok) return say(r?.problem ?? 'failed', { version: state?.trivy?.version ?? '' })
      problem = ''
    } catch (e) {
      return say(e)
    }
    bus.postMessage({ type: 'changed' })
    await refresh()
  }

  async function openResults() {
    try {
      await bridge.panels.open({ key: 'results', title: t('resultsTab'), hint: 'Trivy' })
    } catch (e) {
      say(e)
    }
  }

  /** The sidebar's button to the results' tab; nothing where the results are. */
  const showResults = () => (place === 'side' ? button(t('showResults'), () => void openResults(), 'show-results') : null)

  function renderCards() {
    const tv = state.trivy
    const trivyCard = el('div', { class: `info-card${tv.problem ? ' warn' : ''}` }, [
      el('span', { class: 'k', text: t('trivyLabel') }),
      el('strong', { class: 'v', text: tv.found ? (tv.version ?? '?') : t('notFound') }),
      tv.path ? el('span', { class: 'mono faint small', text: tv.path }) : null,
      tv.problem ? el('p', { class: 'note warn-text', text: view.problemText(tv.problem, { version: tv.version ?? '' }, t) }) : null
    ])
    const age = view.dbAge(state.db, Date.now(), t)
    const u = state.update
    const canUpdate = tv.found && tv.problem === null
    const dbCard = el('div', { class: `info-card${age.tone === 'warn' ? ' warn' : ''}` }, [
      el('span', { class: 'k', text: t('dbLabel') }),
      el('strong', { class: 'v', text: age.text }),
      el('span', { class: 'faint small', text: t('dbStaleNote', { n: state.staleDays }) }),
      u.running
        ? el('div', { class: 'actions' }, [el('span', { class: 'dim', text: t('updating') }), button(t('cancel'), () => void press('cancel', { what: 'update' }), 'small ghost')])
        : confirmingUpdate
          ? el('div', { class: 'confirm-update' }, [
              el('p', { class: 'note', text: t('updateNote', { size: state.dbSizeMb, source: state.dbSource, fallback: state.dbFallback, disk: state.dbDiskGb }) }),
              el('div', { class: 'actions' }, [
                button(t('updateConfirm'), () => ((confirmingUpdate = false), void press('db.update')), 'primary small'),
                button(t('cancel'), () => ((confirmingUpdate = false), render()), 'small ghost')
              ])
            ])
          : canUpdate
            ? el('div', { class: 'actions' }, [button(t('update'), () => ((confirmingUpdate = true), render()), age.tone === 'warn' ? 'primary small' : 'small')])
            : null,
      !u.running && u.result === 'done' ? el('span', { class: 'ok-text small', text: t('updateDone') }) : null,
      !u.running && u.result === 'failed' ? el('span', { class: 'err-text small', text: t('updateFailed', { detail: u.detail ?? '' }) }) : null,
      !u.running && u.result === 'cancelled' ? el('span', { class: 'faint small', text: t('updateCancelled') }) : null
    ])
    return el('section', { class: 'info-cards' }, [trivyCard, dbCard])
  }

  function renderScan() {
    const s = state.scan
    const head = el('div', { class: 'block-head' }, [
      el('h2', { text: t('lastScan') }),
      s
        ? el('p', {
            class: 'hint',
            text: t('scanMeta', {
              time: when(s.at),
              where: s.head === null ? t('whereNoCommit') : s.dirty ? t('whereDirty', { commit: s.head.slice(0, 7) }) : t('whereCommit', { commit: s.head.slice(0, 7) }),
              threshold: s.threshold
            })
          })
        : null
    ])
    const body = []
    if (state.scanError) body.push(el('p', { class: 'err-text', text: t('scanFailed', { detail: state.scanError }) }))
    if (!s) body.push(el('p', { class: 'empty', text: t('noScan') }))
    else if (s.findings.length === 0) body.push(el('p', { class: 'empty', text: t('noFindings') }), showResults())
    else {
      body.push(el('div', { class: 'sev-pills' }, view.severityCounts(s.findings, s.counts).map(([sev, n]) => el('span', { class: `sev ${SEV_CLASS[sev]}`, text: `${sev} ${n}` }))))
      body.push(showResults())
      const compared = s.compared !== null
      const rows = s.findings.map((f) =>
        el('div', { class: `rowx findings${compared ? ' since' : ''}` }, [
          el('span', { class: `sev-word ${SEV_CLASS[f.severity]}`, text: f.severity }),
          el('span', { class: 'mono', 'data-col': t('colVuln'), text: f.id, title: f.title ?? f.id }),
          el('span', { class: 'mono', 'data-col': t('colPkg'), text: f.pkg, title: f.target }),
          el('span', { class: 'mono', 'data-col': t('colVersion'), text: `${f.installed} (${f.fixed ?? t('noFix')})` }),
          compared ? el('span', { class: f.isNew ? 'err-text' : 'dim', 'data-col': t('colSince'), text: f.isNew ? t('isNew') : t('isOld') }) : null
        ])
      )
      const cols = ['colSeverity', 'colVuln', 'colPkg', 'colVersion', ...(compared ? ['colSince'] : [])]
      if (place !== 'side') body.push(el('div', { class: 'box' }, [el('div', { class: `rowx head findings${compared ? ' since' : ''}` }, cols.map((k) => el('span', { text: t(k) }))), ...rows]))
      if (place !== 'side' && s.more > 0) body.push(el('p', { class: 'note', text: t('more', { n: s.more }) }))
      body.push(el('p', { class: 'note', text: view.verdict(s, t) }))
    }
    return el('section', { class: 'block' }, [head, ...body])
  }

  function renderIgnore() {
    const s = state.scan
    if (!s) return null
    const rows = s.ignore.map((e) =>
      el('div', { class: 'rowx ignore' }, [
        el('span', { class: 'mono', text: e.id }),
        el('span', { class: e.statement ? '' : 'faint', text: e.statement ?? t('noStatement') }),
        el('span', { class: 'dim', text: e.expiredAt ?? t('noExpiry') }),
        el('span', { class: e.status === 'honoured' ? 'ok-text' : e.status === 'added' ? 'err-text' : 'warn-text', text: view.ignoreReason(e.status, t) })
      ])
    )
    return el('section', { class: 'block' }, [
      el('div', { class: 'block-head' }, [el('h2', { text: t('ignoreTitle') }), el('p', { class: 'hint', text: t('ignoreHint') })]),
      rows.length === 0 ? el('p', { class: 'empty', text: t('ignoreEmpty') }) : el('div', { class: 'box' }, rows),
      s.moreIgnore > 0 ? el('p', { class: 'note', text: t('more', { n: s.moreIgnore }) }) : null
    ])
  }

  function render() {
    const scanning = state?.scanning === true
    const canScan = project !== null && state !== null && state.trivy.found && state.trivy.problem === null && state.db !== null && !state.db.stale
    const bar = el('header', { class: 'top' }, [
      el('span', { class: 'name', text: 'Trivy' }),
      project ? el('span', { class: 'where', text: project.name }) : null,
      el('span', { class: 'grow' }),
      scanning
        ? el('span', { class: 'actions' }, [el('span', { class: 'dim', text: t('scanning') }), button(t('cancel'), () => void press('cancel', { what: 'scan' }), 'small ghost')])
        : el('button', { type: 'button', class: 'primary', text: t('scanNow'), disabled: !canScan, onclick: () => void press('scan') })
    ])
    /** @type {any[]} */
    const body = []
    if (!project) body.push(el('p', { class: 'empty', text: t('noProject') }))
    else if (state) body.push(place === 'tab' ? null : renderCards(), renderScan(), place === 'side' ? null : renderIgnore(), el('p', { class: 'note faint', text: t('footer') }))
    app.replaceChildren(bar, el('main', { class: `page in-${place}` }, [problem ? el('p', { class: 'err-text', role: 'alert', text: problem }) : null, ...body]))
  }

  async function start() {
    try {
      const ctx = await bridge.context()
      lang = text.langOf(ctx.lang)
      t = text.translator(lang)
      document.documentElement.lang = lang
      project = ctx.project ?? null
      place = view.placeOf(ctx)
    } catch {
      project = null
    }
    bridge.host.onMessage((m) => {
      if (m && (m.t === 'db' || (m.t === 'scan' && m.projectRoot === project?.root))) void refresh()
    })
    bus.onmessage = () => void refresh()
    await refresh()
    // Back to this panel: an update or a scan that ended meanwhile shows
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void refresh()
    })
  }

  void start()
})()
