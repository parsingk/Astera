// Jira Integration's panel (batch D design §7). It runs in the panel's sandboxed guest: no Node, no network of its own,
// and one bridge, window.astera. It asks the plugin's Host code for everything Jira (window.astera.host.send), which
// reaches Jira through Astera's broker with the token Astera turns into Basic auth. Adding a connection is the one place
// the page itself calls the broker: once without a token so Astera asks the person about the site, then to ask for the
// token bound to where requests go. The rules live in the DOM-free modules beside it (lib/, tested in Node); this file
// wires them to the page. Text goes in with textContent.
'use strict'
;(() => {
  const { text, view } = globalThis.jira
  const jira = globalThis.jira
  const bridge = window.astera
  const app = document.getElementById('app')
  const ATLASSIAN_API = 'https://api.atlassian.com'

  let lang = 'en'
  let t = text.translator(lang)
  /** The panel's project, or null. */
  let project = null
  let tab = 'watch'
  let state = { connections: [], watches: [], proposals: [], elsewhere: [], reports: [] }
  /** Each connection's last check, by id. */
  const checks = {}
  let cards = []
  let calls = []
  /** A connection being added: its site, email, name, kind and step. */
  let adding = null
  let watchForm = null
  /** What the person typed in a report card's comment, by card id; the transitions read for it and the one picked. */
  const edits = {}
  const transitions = {}
  /** Why a card's transitions could not be read, by card. */
  const transitionErrors = {}
  /** The cards whose Send was pressed and has not answered yet. */
  const pressing = new Set()
  const picked = {}
  let pickerOpen = null
  /** The last problem said, shown once at the top of the page. */
  let problem = ''

  const el = (tag, props = {}, children = []) => {
    const e = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null) continue
      if (k === 'text') e.textContent = v
      else if (k === 'class') e.className = v
      else if (k.startsWith('aria') || k.startsWith('data-') || k === 'title' || k === 'placeholder' || k === 'role' || k === 'type') e.setAttribute(k.replace(/^aria([A-Z])/, (_, c) => `aria-${c.toLowerCase()}`), String(v))
      else e[k] = v
    }
    e.append(...children.filter((c) => c !== null && c !== undefined && c !== false))
    return e
  }
  const button = (label, onclick, cls = '') => el('button', { type: 'button', class: cls, text: label, onclick })
  /** A problem said at the top: a refusal code in the panel's words, anything else as it came. The page goes back to its
   *  top, since the button pressed may be far down it (scrolling the line into view would leave it under the sticky
   *  header). */
  const say = (e) => {
    const said = typeof e === 'string' ? view.problemText(e, t) : view.bridgeProblem(e, t)
    problem = said !== null && said !== e ? said : t('problem', { detail: e && typeof e === 'object' && 'message' in e ? String(e.message) : String(e) })
    render()
    document.scrollingElement?.scrollTo({ top: 0 })
  }
  /** Something the person types into: a background refresh waits until they leave it, so their caret stays. */
  const typing = () => {
    const a = document.activeElement
    return a !== null && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')
  }
  let renderHeld = false
  const renderQuietly = () => {
    if (typing()) renderHeld = true
    else render()
  }
  document.addEventListener('focusout', () => {
    if (!renderHeld) return
    renderHeld = false
    setTimeout(() => !typing() && render(), 0)
  })
  /** A connection whose Remove was pressed once, waiting for the second press. */
  let confirming = null
  const send = async (type, body = {}) => bridge.host.send({ v: 1, type, projectRoot: project?.root ?? '', ...body })
  const when = (iso) => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    const time = d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })
    return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(lang)} ${time}`
  }
  const copyable = (url) =>
    el('span', { class: 'link-line' }, [
      el('span', { class: 'mono', text: url }),
      button(t('copy'), async (ev) => {
        try {
          await bridge.clipboard.writeText(url)
          ev.target.textContent = t('copied')
        } catch (e) {
          say(e)
        }
      }, 'small ghost')
    ])
  /** Comma separated text as a list of its parts. */
  const parts = (s) => String(s).split(',').map((x) => x.trim()).filter((x) => x !== '')

  async function refresh(quiet = false) {
    let r
    try {
      r = await send('state')
    } catch (e) {
      // A state the Host could not answer (too large, the Host gone) is said, not left as an empty page
      return say(e)
    }
    if (r && r.ok) state = r
    if (quiet) renderQuietly()
    else render()
  }
  async function refreshAgents(quiet = false) {
    const r = await send('agent.pending')
    cards = r && r.ok ? r.requests : []
    try {
      calls = (await bridge.agentCalls()).calls
    } catch {
      calls = []
    }
    if (quiet) renderQuietly()
    else render()
  }
  async function checkConnection(id) {
    const r = await send('connection.check', { id })
    if (r && r.ok) checks[id] = r.check
    render()
  }

  function connectionChoice(current, onPick) {
    if (state.connections.length === 0) return el('p', { class: 'note', text: t('selectConnection') })
    return el(
      'div',
      { class: 'choice', role: 'group' },
      state.connections.map((c) => el('button', { type: 'button', class: 'small', ariaPressed: String(c.id === current), text: c.label, onclick: () => onPick(c.id) }))
    )
  }
  /** A row of toggle buttons, one value or several. */
  function toggles(options, isOn, onToggle) {
    return el('div', { class: 'choice', role: 'group' }, options.map(([value, label]) => el('button', { type: 'button', class: 'small', ariaPressed: String(isOn(value)), text: label, onclick: () => onToggle(value) })))
  }

  // ---- Watches and proposals
  function renderWatch() {
    if (!project) return [el('p', { class: 'empty', text: t('noProject') })]
    const rows = state.watches.map((w) => {
      const s = view.watchStatus(w, t, when)
      return el('div', { class: 'rowx' }, [
        el('div', { class: 'stack' }, [el('span', { class: 'mono', text: w.jiraProject }), el('span', { class: 'faint small', text: state.connections.find((c) => c.id === w.connectionId)?.label ?? '' })]),
        el('span', { class: 'filters', 'data-col': t('colFilter'), text: view.filterLine(w, t) }),
        el('span', { 'data-col': t('colEvery'), text: t('everyMinutes', { n: w.intervalMinutes }) }),
        el('span', { class: `state${s.tone === 'err' ? ' err-text' : ''}` }, [el('span', { class: `dot ${s.tone}` }), el('span', { text: s.paused ? `${s.text} ${t('paused')}` : s.text })]),
        el('span', { class: 'actions' }, [
          button(t('pollNow'), () => void send('watch.poll', { id: w.id }).then(() => refresh()), 'small'),
          button(t('removeWatch'), () => void send('watch.remove', { id: w.id }).then(() => refresh()), 'small ghost')
        ])
      ])
    })
    const watches = el('section', { class: 'block' }, [
      el('div', { class: 'block-head' }, [el('h2', { text: t('watchesTitle') }), el('p', { class: 'hint', text: t('watchesHint') })]),
      state.watches.length === 0
        ? el('p', { class: 'empty', text: t('watchesEmpty') })
        : el('div', { class: 'box' }, [el('div', { class: 'rowx head' }, ['colProject', 'colFilter', 'colEvery', 'colLast', ''].map((k) => el('span', { text: k ? t(k) : '' }))), ...rows]),
      watchForm
        ? renderWatchForm()
        : el('div', {}, [
            button(`+ ${t('addWatch')}`, () => ((watchForm = { connectionId: state.connections[0]?.id ?? '', jiraProject: '', labels: 'astera', assignee: 'anyone', types: '', categories: [], every: '5' }), render()), 'small')
          ])
    ])
    const list = state.proposals.map((p) =>
      el('div', { class: 'card proposal' }, [
        el('div', { class: 'stack' }, [el('span', { class: 'title' }, [el('span', { class: 'mono faint', text: `${p.key} ` }), document.createTextNode(p.title)]), el('span', { class: 'faint small', text: when(p.createdAt) })]),
        el('span', { class: 'actions' }, [
          button(t('makeJob'), async () => {
            try {
              await bridge.jobs.fromSource(p.id)
              // Made or not, the window is the person's: the list is read again once they are likely done
              setTimeout(() => void refresh(true), 4000)
            } catch (e) {
              say(e)
            }
          }, 'primary'),
          button(t('hide'), () => void send('proposal.hide', { id: p.id }).then(() => refresh()), 'ghost')
        ])
      ])
    )
    const other = view.elsewhereLine(state.elsewhere, t)
    const proposals = el('section', { class: 'block' }, [
      el('div', { class: 'block-head' }, [el('h2', { text: t('proposalsTitle', { n: state.proposals.length }) }), el('p', { class: 'hint', text: t('proposalsHint') })]),
      ...(list.length === 0 ? [el('p', { class: 'empty', text: t('proposalsEmpty') })] : list),
      state.moreProposals ? el('p', { class: 'note', text: t('moreProposals', { n: state.moreProposals }) }) : null,
      other ? el('p', { class: 'note', text: other }) : null
    ])
    return [watches, proposals]
  }

  function renderWatchForm() {
    const f = watchForm
    const field = (label, key, mono = false, placeholder = undefined) =>
      el('label', { class: 'field' }, [el('span', { class: 'label', text: label }), el('input', { value: f[key], class: mono ? 'mono' : '', placeholder, oninput: (e) => (f[key] = e.target.value) })])
    return el('div', { class: 'form' }, [
      el('div', { class: 'field' }, [el('span', { class: 'label', text: t('watchConnection') }), connectionChoice(f.connectionId, (id) => ((f.connectionId = id), render()))]),
      el('div', { class: 'form-row' }, [field(t('watchProject'), 'jiraProject', true, 'ENG'), field(t('watchLabels'), 'labels', false, 'astera'), field(t('watchEvery'), 'every')]),
      el('div', { class: 'form-row' }, [
        el('div', { class: 'field' }, [
          el('span', { class: 'label', text: t('watchAssignee') }),
          toggles([['anyone', t('assigneeAnyone')], ['me', t('assigneeMe')], ['unassigned', t('assigneeUnassigned')]], (v) => f.assignee === v, (v) => ((f.assignee = v), render()))
        ]),
        el('div', { class: 'field' }, [
          el('span', { class: 'label', text: t('watchStatus') }),
          toggles([['To Do', 'To Do'], ['In Progress', 'In Progress']], (v) => f.categories.includes(v), (v) => ((f.categories = f.categories.includes(v) ? f.categories.filter((x) => x !== v) : [...f.categories, v]), render()))
        ]),
        field(t('watchTypes'), 'types', false, 'Bug, Task')
      ]),
      el('p', { class: 'hint', text: t('watchFormHint') }),
      el('div', { class: 'actions' }, [
        button(t('add'), async () => {
          const r = await send('watch.add', {
            connectionId: f.connectionId,
            jiraProject: f.jiraProject.trim().toUpperCase(),
            labels: parts(f.labels),
            assignee: f.assignee,
            types: parts(f.types),
            statusCategories: f.categories,
            intervalMinutes: Number(f.every)
          })
          if (r && r.ok) {
            watchForm = null
            await refresh()
          } else say(r?.problem ?? 'failed')
        }, 'primary'),
        button(t('cancel'), () => ((watchForm = null), render()), 'ghost')
      ])
    ])
  }

  // ---- Reports
  /** A card's transitions, read when its list is first opened; a failure is said in the list, and opening it again reads
   *  them again. */
  async function loadTransitions(id) {
    if (transitions[id]) return
    delete transitionErrors[id]
    let r
    try {
      r = await send('report.transitions', { id })
    } catch (e) {
      r = { ok: false, detail: e instanceof Error ? e.message : String(e) }
    }
    if (r && r.ok) transitions[id] = r.transitions
    else {
      transitions[id] = null
      transitionErrors[id] = String(r?.detail ?? r?.problem ?? 'failed')
    }
    render()
  }

  function picker(c) {
    const list = transitions[c.id]
    const chosen = list?.find((x) => x.id === picked[c.id])
    const face = chosen ? jira.transitionLabel(chosen) : t('noTransition')
    const open = pickerOpen === c.id
    return el('div', { class: 'picker' }, [
      el('button', {
        type: 'button',
        class: 'select',
        ariaHaspopup: 'listbox',
        ariaExpanded: String(open),
        onclick: () => {
          pickerOpen = open ? null : c.id
          if (!open) void loadTransitions(c.id)
          render()
        }
      }, [el('span', { class: 'v', text: face }), el('span', { class: 'chev', text: '▾', ariaHidden: 'true' })]),
      open
        ? el('div', { class: 'menu', role: 'listbox' }, [
            el('button', { type: 'button', role: 'option', ariaSelected: String(!chosen), text: t('noTransition'), onclick: () => ((picked[c.id] = undefined), (pickerOpen = null), render()) }),
            ...(list === undefined
              ? [el('span', { class: 'faint small', text: '…' })]
              : list === null
                ? [el('span', { class: 'err-text small', text: t('transitionsFailed', { detail: transitionErrors[c.id] ?? '' }) })]
                : list.map((x) =>
                  el('button', { type: 'button', role: 'option', ariaSelected: String(picked[c.id] === x.id), text: jira.transitionLabel(x), onclick: () => ((picked[c.id] = x.id), (pickerOpen = null), render()) })
                ))
          ])
        : null
    ])
  }

  function renderReports() {
    if (!project) return [el('p', { class: 'empty', text: t('noProject') })]
    const list = state.reports.map((c) => {
      const tone = view.outcomeTone(c.outcome)
      const comment = edits[c.id] ?? view.reportComment(c.evidence, t)
      return el('section', { class: `card report ${tone}` }, [
        el('div', { class: 'link-line' }, [
          el('span', { class: `pill ${tone}`, text: t(c.outcome === 'completed' ? 'rcCompleted' : 'rcFailed') }),
          el('span', { class: 'mono', text: c.key }),
          el('strong', { text: c.evidence.jobTitle }),
          el('span', { class: 'grow' }),
          el('span', { class: 'dim', text: t('runN', { n: c.evidence.ordinal }) })
        ]),
        el('label', { class: 'field' }, [
          el('span', { class: 'label', text: t('commentLabel') }),
          el('textarea', { class: 'mono', rows: 7, value: comment, oninput: (e) => (edits[c.id] = e.target.value) })
        ]),
        el('div', { class: 'link-line' }, [el('span', { class: 'label', text: t('transitionLabel') }), picker(c)]),
        c.state === 'failed' ? el('p', { class: 'err-text', text: t('sendFailed', { detail: c.error === 'interrupted' ? t('interrupted') : view.problemText(String(c.error ?? ''), t) }) }) : null,
        c.commentSent ? el('p', { class: 'note', text: t('commentAlreadySent') }) : null,
        el('div', { class: 'actions' }, [
          el('button', {
            type: 'button',
            class: `confirm ${tone}`,
            text: c.state === 'failed' ? t('sendAgain') : t('send'),
            // Pressed once, or being sent by the Host: a second press would post the comment twice
            disabled: c.state === 'sending' || pressing.has(c.id),
            onclick: async () => {
              if (pressing.has(c.id)) return
              pressing.add(c.id)
              render()
              try {
                const r = await send('report.send', { id: c.id, comment: edits[c.id] ?? comment, ...(picked[c.id] ? { transitionId: picked[c.id] } : {}) })
                if (r && r.ok) {
                  delete edits[c.id]
                  delete picked[c.id]
                } else say(r?.problem ?? 'failed')
              } catch (e) {
                say(e)
              } finally {
                pressing.delete(c.id)
                await refresh()
              }
            }
          }),
          c.state === 'sending' ? null : button(t('dismiss'), () => void send('report.dismiss', { id: c.id }).then(() => refresh()), 'ghost')
        ])
      ])
    })
    return [
      el('section', { class: 'block' }, [
        el('div', { class: 'block-head' }, [el('h2', { text: t('reportsTitle') }), el('p', { class: 'hint', text: t('reportsHint') })]),
        ...(list.length === 0 ? [el('p', { class: 'empty', text: t('reportsEmpty') })] : list),
        state.moreReports ? el('p', { class: 'note', text: t('moreReports', { n: state.moreReports }) }) : null
      ])
    ]
  }

  // ---- Connections
  function renderConn() {
    const list = state.connections.map((c) => {
      const ch = checks[c.id]
      const where = c.scoped ? ATLASSIAN_API : c.site
      return el('section', { class: 'card' }, [
        el('div', { class: 'link-line' }, [
          el('span', { class: `dot ${ch ? (ch.ok ? 'ok' : 'err') : 'idle'}` }),
          el('strong', { text: c.label }),
          el('span', { class: 'mono dim', text: `${c.email} · ${c.site}` }),
          c.scoped ? el('span', { class: 'tag', text: t('scopedTag') }) : null,
          el('span', { class: 'grow' }),
          button(t('recheck'), () => void checkConnection(c.id), 'small'),
          button(t('changeToken'), async () => {
            try {
              await bridge.secrets.request(c.tokenSecret, t('tokenLabel', { email: c.email }), { origins: [where] })
              await send('connection.tokenChanged', { id: c.id })
              await checkConnection(c.id)
            } catch (e) {
              say(e)
            }
          }, 'small'),
          button(confirming === c.id ? t('confirmRemove') : t('removeConn'), async () => {
            if (confirming !== c.id) {
              confirming = c.id
              render()
              setTimeout(() => {
                if (confirming === c.id) {
                  confirming = null
                  render()
                }
              }, 5000)
              return
            }
            confirming = null
            try {
              await bridge.secrets.delete(c.tokenSecret).catch(() => {})
              await send('connection.remove', { id: c.id })
              await refresh()
            } catch (e) {
              say(e)
            }
          }, 'small danger')
        ]),
        ch && !ch.ok ? el('p', { class: 'err-text', text: `${view.problemText(ch.problem, t)}${ch.detail ? ` (${ch.detail})` : ''}` }) : null,
        c.access !== 'send'
          ? el('div', { class: 'link-line' }, [
              el('span', { class: 'note', text: t('readOnlyHint') }),
              button(t('allowSend'), async () => {
                try {
                  // No token: this only makes Astera ask whether the plugin may send to the address
                  await bridge.net.request({ method: 'POST', url: `${where}/rest/api/3/mypermissions`, headers: { 'Content-Type': 'application/json' }, body: '{}' })
                } catch (e) {
                  say(e)
                }
                await refresh()
              }, 'small')
            ])
          : null,
        c.scoped
          ? el('label', { class: 'switch-row' }, [
              el('input', {
                type: 'checkbox',
                checked: c.mayWrite,
                onchange: async (e) => {
                  const r = await send('connection.mayWrite', { id: c.id, on: e.target.checked })
                  if (!r || !r.ok) say(r?.problem ?? 'failed')
                  await refresh()
                }
              }),
              el('span', { class: 'stack' }, [el('strong', { text: t('mayWriteSwitch') }), el('span', { class: 'hint', text: t('mayWriteHint') })])
            ])
          : null,
        el('div', { class: 'facts' }, [
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('account') }), el('span', { text: ch && ch.ok ? ch.account.displayName : t('unknown') })]),
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('timeZone') }), el('span', { class: 'mono', text: ch && ch.ok ? ch.account.timeZone : t('unknown') })]),
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('can') }), el('span', { text: c.canSend ? t('canAll') : t('canRead') })])
        ]),
        el('label', { class: 'switch-row' }, [
          el('input', {
            type: 'checkbox',
            checked: c.agents.on,
            onchange: async (e) => {
              const r = await send('connection.agents', { id: c.id, on: e.target.checked })
              if (!r || !r.ok) say(r?.problem ?? 'failed')
              await refresh()
            }
          }),
          el('span', { class: 'stack' }, [el('strong', { text: t('agentsSwitch') }), el('span', { class: 'hint', text: c.agentsDropped ? t('agentsDropped') : c.agents.on ? t('agentsOnHint') : t('agentsOffHint') })])
        ])
      ])
    })
    return [
      el('section', { class: 'block' }, [el('div', { class: 'block-head' }, [el('h2', { text: t('connTitle') }), el('p', { class: 'hint', text: t('connHint') })]), ...(list.length === 0 ? [el('p', { class: 'empty', text: t('connEmpty') })] : list)]),
      renderAdd()
    ]
  }

  function renderAdd() {
    const a = adding ?? (adding = { site: '', email: '', label: '', scoped: false, step: 1, origin: '' })
    return el('section', { class: 'form' }, [
      el('h2', { text: t('addConnTitle') }),
      el('div', { class: 'form-row' }, [
        el('label', { class: 'field' }, [el('span', { class: 'label', text: t('connSite') }), el('input', { class: 'mono', value: a.site, disabled: a.step === 2, placeholder: 'https://acme.atlassian.net', oninput: (e) => (a.site = e.target.value) })]),
        el('label', { class: 'field' }, [el('span', { class: 'label', text: t('connEmail') }), el('input', { class: 'mono', value: a.email, placeholder: 'you@company.com', oninput: (e) => (a.email = e.target.value) })]),
        el('label', { class: 'field' }, [el('span', { class: 'label', text: t('connLabel') }), el('input', { value: a.label, oninput: (e) => (a.label = e.target.value) })])
      ]),
      el('label', { class: 'switch-row' }, [
        el('input', { type: 'checkbox', checked: a.scoped, disabled: a.step === 2, onchange: (e) => ((a.scoped = e.target.checked), render()) }),
        el('span', { class: 'stack' }, [el('strong', { text: t('scopedSwitch') }), el('span', { class: 'hint', text: t('scopedHint') })])
      ]),
      el('ol', { class: 'steps' }, [el('li', { text: t('step1') }), el('li', { text: t('step2') }), el('li', { text: t('step3') })]),
      a.step === 2 ? el('p', { class: 'note', text: t('addressOk', { origin: a.origin }) }) : null,
      el('div', { class: 'actions' }, [
        a.step === 1
          ? button(t('checkAddress'), async () => {
              const site = jira.normalizeSite(a.site)
              if (!site.ok) return say(site.problem)
              try {
                // No token yet: an answer of any status means Astera let the plugin reach the site
                await bridge.net.request({ method: 'GET', url: `${site.site}/rest/api/3/serverInfo` })
                Object.assign(a, { step: 2, origin: site.site, site: site.site })
                problem = ''
                render()
              } catch (e) {
                say(e)
              }
            }, 'primary')
          : button(t('enterToken'), async () => {
              const secret = `jira.${Math.random().toString(16).slice(2, 10)}`
              const where = a.scoped ? ATLASSIAN_API : a.origin
              try {
                await bridge.secrets.request(secret, t('tokenLabel', { email: a.email.trim() }), { origins: [where] })
                const r = await send('connection.add', { site: a.origin, email: a.email, label: a.label, scoped: a.scoped, tokenSecret: secret })
                if (!r || !r.ok) {
                  await bridge.secrets.delete(secret).catch(() => {})
                  return say(r?.problem ?? 'failed')
                }
                adding = null
                await refresh()
                await checkConnection(r.connection.id)
              } catch (e) {
                say(e)
              }
            }, 'primary'),
        a.step === 2 ? button(t('cancel'), () => ((adding = null), render()), 'ghost') : null
      ])
    ])
  }

  // ---- AI agents
  function renderAgents() {
    const now = Date.now()
    const cardEls = cards.map((c) =>
      el('section', { class: 'card agent' }, [
        el('div', { class: 'link-line' }, [el('span', { class: 'agent-pill', text: c.tool === 'transition_issue' ? t('cardTransition') : t('cardComment') }), el('span', { class: 'grow' }), el('span', { class: 'dim', text: t('timeLeft', { n: view.minutesLeft(c.expiresAt, now) }) })]),
        el('div', { class: 'facts' }, [
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('cardAsked') }), el('span', { text: c.agent ? `${c.agent.name} (${c.agent.vendor})` : t('askedTerminal') })]),
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('cardConnection') }), el('span', { text: c.connection })]),
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('cardIssue') }), el('span', { class: 'mono', text: c.issue })])
        ]),
        el('pre', { class: 'agent-request', text: `${c.method} ${c.url}\n\n${c.body}` }),
        el('div', { class: 'actions' }, [
          button(t('send'), async () => {
            const r = await send('agent.send', { id: c.id })
            if (!r || !r.ok) say(r?.problem ?? 'failed')
            await refreshAgents()
          }, 'confirm'),
          button(t('decline'), async () => {
            await send('agent.decline', { id: c.id })
            await refreshAgents()
          }, 'ghost')
        ])
      ])
    )
    const outcome = { done: 'outcomeDone', refused: 'outcomeRefused', failed: 'outcomeFailed', 'not-approved': 'outcomeNotApproved' }
    const callRows = calls.map((x) =>
      el('div', { class: 'rowx calls' }, [
        el('span', { class: 'faint', text: when(new Date(x.at).toISOString()) }),
        el('span', { class: 'tool', text: x.tool, title: x.tool }),
        el('span', { text: x.agent ?? t('askedTerminal') }),
        el('span', { class: x.outcome === 'done' ? '' : 'err-text', text: `${t(outcome[x.outcome] ?? 'outcomeFailed')}: ${x.summary}` })
      ])
    )
    return [
      el('section', { class: 'block' }, [el('div', { class: 'block-head' }, [el('h2', { text: t('cardsTitle') }), el('p', { class: 'hint', text: t('cardsHint') })]), ...(cardEls.length === 0 ? [el('p', { class: 'empty', text: t('cardsEmpty') })] : cardEls)]),
      el('section', { class: 'block' }, [
        el('div', { class: 'block-head' }, [el('h2', { text: t('activityTitle') }), el('p', { class: 'hint', text: t('activityHint') })]),
        callRows.length === 0 ? el('p', { class: 'empty', text: t('activityEmpty') }) : el('div', { class: 'box' }, callRows)
      ])
    ]
  }

  function render() {
    const tabs = [
      ['watch', t('tabWatch'), state.proposals.length],
      ['reports', t('tabReports'), state.reports.length],
      ['conn', t('tabConn'), 0],
      ['agents', t('tabAgents'), cards.length]
    ]
    const bar = el('header', { class: 'top' }, [
      el('span', { class: 'name', text: 'Jira' }),
      project ? el('span', { class: 'where', text: project.name }) : null,
      el(
        'nav',
        { class: 'tabs', role: 'tablist' },
        tabs.map(([id, label, n]) =>
          el('button', { type: 'button', role: 'tab', ariaSelected: String(tab === id), onclick: () => {
            tab = id
            problem = ''
            if (id === 'reports') void send('report.refresh').then(() => refresh())
            if (id === 'agents') void refreshAgents()
            render()
          } }, [document.createTextNode(label), n > 0 ? el('span', { class: 'count', text: String(n) }) : null])
        )
      )
    ])
    const body = tab === 'watch' ? renderWatch() : tab === 'reports' ? renderReports() : tab === 'conn' ? renderConn() : renderAgents()
    app.replaceChildren(bar, el('main', { class: 'page' }, [problem ? el('p', { class: 'err-text', role: 'alert', text: problem }) : null, ...body]))
  }

  async function start() {
    try {
      const ctx = await bridge.context()
      lang = text.langOf(ctx.lang)
      t = text.translator(lang)
      document.documentElement.lang = lang
      project = ctx.project ?? null
    } catch {
      project = null
    }
    bridge.host.onMessage((m) => {
      if (m && (m.t === 'proposals' || m.t === 'reports')) void refresh(true)
      if (m && (m.type === 'agent.request' || m.type === 'agent.request-end')) void refreshAgents(true)
    })
    await send('report.refresh').catch(() => {})
    await refresh()
    await refreshAgents()
    for (const c of state.connections) void checkConnection(c.id)
    // Back to this panel: what changed meanwhile (a job made from a proposal, a Run ending) shows
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void send('report.refresh').then(() => refresh(true))
    })
    // A card's minutes left
    setInterval(() => tab === 'agents' && render(), 30_000)
  }

  render()
  void start()
})()
