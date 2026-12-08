// GitLab Integration's panel (batch C design §7). It runs in the panel's sandboxed guest: no Node, no network of its own,
// and one bridge, window.astera. It asks the plugin's Host code for everything GitLab (window.astera.host.send), which
// reaches GitLab through Astera's broker with the token Astera fills in. Adding a connection is the one place the page
// itself calls the broker: once without a token so Astera asks the person about the address, then to ask for the token
// bound to it. The rules live in the DOM-free modules beside it (lib/, tested in Node); this file wires them to the page.
// Text goes in with textContent.
'use strict'
;(() => {
  const { api, text, view } = globalThis.gitlab
  const bridge = window.astera
  const app = document.getElementById('app')

  let lang = 'en'
  let t = text.translator(lang)
  /** The panel's project, or null. */
  let project = null
  let tab = 'watch'
  let state = { connections: [], watches: [], proposals: [], elsewhere: [], mapping: null }
  /** Each connection's version and scopes, by id. */
  const checks = {}
  let mr = null
  let cards = []
  let calls = []
  /** A connection being added: its address, name and step. */
  let adding = null
  let watchForm = null
  let mapForm = null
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
    const text = typeof e === 'string' ? view.problemText(e, t) : view.bridgeProblem(e, t)
    problem = text !== null && text !== e ? text : t('problem', { detail: e && typeof e === 'object' && 'message' in e ? String(e.message) : String(e) })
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

  async function refresh(quiet = false) {
    const r = await send('state')
    if (r && r.ok) state = r
    if (quiet) renderQuietly()
    else render()
  }
  async function refreshMr() {
    if (!project) return
    const r = await send('mr.view')
    mr = r && r.ok ? r : { error: r?.detail ?? '' }
    render()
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
    if (r && r.ok) checks[id] = r
    render()
  }

  // ---- Watches and proposals
  function renderWatch() {
    if (!project) return [el('p', { class: 'empty', text: t('noProject') })]
    const rows = state.watches.map((w) => {
      const s = view.watchStatus(w, t, when)
      return el('div', { class: 'rowx' }, [
        el('div', { class: 'stack' }, [el('span', { class: 'mono', text: w.projectPath }), el('span', { class: 'faint small', text: state.connections.find((c) => c.id === w.connectionId)?.label ?? '' })]),
        el('span', { 'data-col': t('colLabel') }, [el('span', { class: 'tag', text: w.label })]),
        el('span', { 'data-col': t('colEvery'), text: t('everyMinutes', { n: w.intervalMinutes }) }),
        el('span', { class: `state${s.tone === 'err' ? ' err-text' : ''}` }, [el('span', { class: `dot ${s.tone}` }), el('span', { text: s.paused ? `${s.text} ${t('paused')}` : s.text })]),
        el('span', { class: 'actions' }, [
          button(t('pollNow'), () => void send('watch.poll', { id: w.id }).then(refresh), 'small'),
          button(t('removeWatch'), () => void send('watch.remove', { id: w.id }).then(refresh), 'small ghost')
        ])
      ])
    })
    const watches = el('section', { class: 'block' }, [
      el('div', { class: 'block-head' }, [el('h2', { text: t('watchesTitle') }), el('p', { class: 'hint', text: t('watchesHint') })]),
      state.watches.length === 0
        ? el('p', { class: 'empty', text: t('watchesEmpty') })
        : el('div', { class: 'box' }, [el('div', { class: 'rowx head' }, ['colProject', 'colLabel', 'colEvery', 'colLast', ''].map((k) => el('span', { text: k ? t(k) : '' }))), ...rows]),
      watchForm ? renderWatchForm() : el('div', {}, [button(`+ ${t('addWatch')}`, () => ((watchForm = { connectionId: state.connections[0]?.id ?? '', projectPath: '', label: 'astera', every: '5' }), render()), 'small')])
    ])
    const list = state.proposals.map((p) =>
      el('div', { class: 'card proposal' }, [
        el('div', { class: 'stack' }, [
          el('span', { class: 'title' }, [el('span', { class: 'mono faint', text: `#${p.iid} ` }), document.createTextNode(p.title)]),
          el('span', { class: 'faint small', text: when(p.createdAt) })
        ]),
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
          button(t('hide'), () => void send('proposal.hide', { id: p.id }).then(refresh), 'ghost')
        ])
      ])
    )
    const other = view.elsewhereLine(state.elsewhere, t)
    const proposals = el('section', { class: 'block' }, [
      el('div', { class: 'block-head' }, [el('h2', { text: t('proposalsTitle', { n: state.proposals.length }) }), el('p', { class: 'hint', text: t('proposalsHint') })]),
      ...(list.length === 0 ? [el('p', { class: 'empty', text: t('proposalsEmpty') })] : list),
      other ? el('p', { class: 'note', text: other }) : null
    ])
    return [watches, proposals]
  }

  function connectionChoice(current, onPick) {
    if (state.connections.length === 0) return el('p', { class: 'note', text: t('selectConnection') })
    return el(
      'div',
      { class: 'choice', role: 'group' },
      state.connections.map((c) => el('button', { type: 'button', class: 'small', ariaPressed: String(c.id === current), text: c.label, onclick: () => onPick(c.id) }))
    )
  }

  function renderWatchForm() {
    const f = watchForm
    const field = (label, key, mono = false) =>
      el('label', { class: 'field' }, [el('span', { class: 'label', text: label }), el('input', { value: f[key], class: mono ? 'mono' : '', oninput: (e) => (f[key] = e.target.value) })])
    return el('div', { class: 'form' }, [
      el('div', { class: 'field' }, [el('span', { class: 'label', text: t('watchConnection') }), connectionChoice(f.connectionId, (id) => ((f.connectionId = id), render()))]),
      el('div', { class: 'form-row' }, [field(t('watchPath'), 'projectPath', true), field(t('watchLabel'), 'label'), field(t('watchEvery'), 'every')]),
      el('div', { class: 'actions' }, [
        button(t('add'), async () => {
          const r = await send('watch.add', { connectionId: f.connectionId, projectPath: f.projectPath, label: f.label, intervalMinutes: Number(f.every) })
          if (r && r.ok) {
            watchForm = null
            await refresh()
          } else say(r?.problem ?? 'failed')
        }, 'primary'),
        button(t('cancel'), () => ((watchForm = null), render()), 'ghost')
      ])
    ])
  }

  // ---- Merge requests and pipelines
  function renderMr() {
    if (!project) return [el('p', { class: 'empty', text: t('noProject') })]
    if (mr === null) return [el('p', { class: 'empty', text: '…' })]
    if (mr.error !== undefined) return [el('p', { class: 'empty err-text', text: t('problem', { detail: mr.error }) }), button(t('reload'), refreshMr, 'small')]
    if (mr.match === null) {
      const f = mapForm ?? (mapForm = { connectionId: state.connections[0]?.id ?? '', projectPath: '' })
      return [
        el('p', { class: 'empty', text: mr.remote ? t('noMatch', { remote: mr.remote }) : t('noRemote') }),
        el('section', { class: 'form' }, [
          el('h2', { text: t('mapTitle') }),
          connectionChoice(f.connectionId, (id) => ((f.connectionId = id), render())),
          el('input', { class: 'mono', placeholder: t('watchPath'), value: f.projectPath, oninput: (e) => (f.projectPath = e.target.value) }),
          el('div', { class: 'actions' }, [button(t('mapSave'), async () => {
            const r = await send('map.set', f)
            if (r && r.ok) await refreshMr()
            else say(r?.detail ?? 'failed')
          }, 'primary')])
        ])
      ]
    }
    const head = el('div', { class: 'link-line' }, [
      el('span', { class: 'dim', text: t('mrBranch') }),
      el('span', { class: 'tag', text: mr.branch ?? '' }),
      el('span', { class: 'dim', text: 'HEAD' }),
      el('span', { class: 'mono', text: (mr.head ?? '').slice(0, 7) }),
      el('span', { class: 'grow' }),
      state.mapping ? button(t('mapClear'), () => void send('map.clear').then(refresh).then(refreshMr), 'small ghost') : null,
      button(t('reload'), refreshMr, 'small')
    ])
    const m = mr.mr
    const mrBox = m
      ? el('section', { class: 'card' }, [
          el('div', { class: 'block-head' }, [el('h2', { text: t('mrTitle') }), el('span', { class: 'mono', text: `!${m.iid}` }), el('span', { text: m.title }), el('span', { class: 'faint small', text: `${m.source} → ${m.target}` })]),
          el('div', { class: 'facts' }, [
            el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('mrHead') }), el('span', { class: 'mono', text: `${String(m.head).slice(0, 7)} ${m.head === mr.head ? t('mrIsHead') : t('mrNotHead')}` })]),
            el('div', { class: 'stack' }, [
              el('span', { class: 'k', text: t('mrPipeline') }),
              m.pipeline ? el('span', { class: 'state' }, [el('span', { class: `dot ${view.pipelineTone(m.pipeline.status)}` }), el('span', { text: `#${m.pipeline.id} ${m.pipeline.status}` })]) : el('span', { text: t('unknown') })
            ]),
            el('div', { class: 'stack' }, [copyable(m.url)])
          ]),
          mr.failedJobs.length > 0
            ? el('div', { class: 'box' }, [
                el('div', { class: 'rowx head jobs' }, [el('span', { text: t('failedJobs', { n: mr.failedJobs.length }) })]),
                ...mr.failedJobs.map((j) => el('div', { class: 'rowx jobs' }, [el('span', { class: 'mono', text: j.name }), el('span', { class: 'dim', text: j.stage }), el('span', { class: 'err-text', text: j.seconds ? `${Math.round(j.seconds)}s` : '' }), copyable(j.url)]))
              ])
            : null
        ])
      : el('p', { class: 'empty', text: t('mrNone', { branch: mr.branch ?? 'HEAD' }) })
    const pipes = el('section', { class: 'block' }, [
      el('div', { class: 'block-head' }, [el('h2', { text: t('pipelinesTitle') })]),
      mr.pipelines.length === 0
        ? el('p', { class: 'empty', text: t('pipelinesEmpty') })
        : el('div', { class: 'box' }, [
            el('div', { class: 'rowx head pipes' }, ['colId', 'colCommit', 'colStatus', 'colRef', 'colWhen'].map((k) => el('span', { text: t(k) }))),
            ...mr.pipelines.map((p) =>
              el('div', { class: 'rowx pipes' }, [
                el('span', { class: 'mono', text: `#${p.id}` }),
                el('span', { class: 'mono', text: String(p.sha).slice(0, 7) }),
                el('span', { class: 'state' }, [el('span', { class: `dot ${view.pipelineTone(p.status)}` }), el('span', { text: p.status })]),
                el('span', { class: 'mono', text: p.ref }),
                el('span', { class: 'faint', text: when(p.createdAt) })
              ])
            )
          ]),
      el('p', { class: 'note', text: t('checkNote') })
    ])
    return [head, state.mapping ? el('p', { class: 'note', text: t('mapped', { path: state.mapping.projectPath, connection: state.connections.find((c) => c.id === state.mapping.connectionId)?.label ?? '' }) }) : null, mrBox, pipes]
  }

  // ---- Connections
  function renderConn() {
    const list = state.connections.map((c) => {
      const ch = checks[c.id]
      const sc = view.scopeLine(ch ? ch.scopes : null, t)
      return el('section', { class: 'card' }, [
        el('div', { class: 'link-line' }, [
          el('span', { class: `dot ${ch ? (ch.tokenRefused ? 'err' : 'ok') : 'idle'}` }),
          el('strong', { text: c.label }),
          el('span', { class: 'mono dim', text: `${c.origin}${c.basePath}` }),
          el('span', { class: 'grow' }),
          button(t('recheck'), () => void checkConnection(c.id), 'small'),
          button(t('changeToken'), async () => {
            try {
              await bridge.secrets.request(c.tokenSecret, t('tokenLabel', { origin: c.origin }), { origins: [c.origin] })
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
        ch && ch.tokenRefused ? el('p', { class: 'err-text', text: t('errAuth') }) : null,
        c.access !== 'send'
          ? el('div', { class: 'link-line' }, [
              el('span', { class: 'note', text: t('readOnlyHint') }),
              button(t('allowSend'), async () => {
                try {
                  // No token: this only makes Astera ask whether the plugin may send to the address
                  await bridge.net.request({ method: 'POST', url: api.apiUrl(c, '/markdown'), headers: { 'Content-Type': 'application/json' }, body: '{"text":""}' })
                } catch (e) {
                  say(e)
                }
                await refresh()
              }, 'small')
            ])
          : null,
        el('div', { class: 'facts' }, [
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('version') }), el('span', { text: ch?.version ?? t('unknown') })]),
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('scopes') }), el('span', { class: 'mono', text: sc.scopes })]),
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('can') }), el('span', { text: sc.can })])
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
    const a = adding ?? (adding = { url: '', label: '', step: 1, origin: '', basePath: '' })
    return el('section', { class: 'form' }, [
      el('h2', { text: t('addConnTitle') }),
      el('div', { class: 'form-row' }, [
        el('label', { class: 'field' }, [el('span', { class: 'label', text: t('connUrl') }), el('input', { class: 'mono', value: a.url, disabled: a.step === 2, placeholder: 'https://gitlab.com', oninput: (e) => (a.url = e.target.value) })]),
        el('label', { class: 'field' }, [el('span', { class: 'label', text: t('connLabel') }), el('input', { value: a.label, oninput: (e) => (a.label = e.target.value) })])
      ]),
      el('ol', { class: 'steps' }, [el('li', { text: t('step1') }), el('li', { text: t('step2') }), el('li', { text: t('step3') })]),
      a.step === 2 ? el('p', { class: 'note', text: t('addressOk', { origin: a.origin }) }) : null,
      el('div', { class: 'actions' }, [
        a.step === 1
          ? button(t('checkAddress'), async () => {
              const base = api.normalizeBase(a.url)
              if (!base.ok) return say(base.problem)
              try {
                // No token yet: an answer of any status means Astera let the plugin reach the address
                await bridge.net.request({ method: 'GET', url: api.apiUrl(base, '/version') })
                Object.assign(a, { step: 2, origin: base.origin, basePath: base.basePath })
                problem = ''
                render()
              } catch (e) {
                say(e)
              }
            }, 'primary')
          : button(t('enterToken'), async () => {
              const secret = `gitlab.${Math.random().toString(16).slice(2, 10)}`
              try {
                await bridge.secrets.request(secret, t('tokenLabel', { origin: a.origin }), { origins: [a.origin] })
                const r = await send('connection.add', { url: a.url, label: a.label || a.origin.replace(/^https?:\/\//, ''), tokenSecret: secret })
                if (!r || !r.ok) return say(r?.problem ?? 'failed')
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
        el('div', { class: 'link-line' }, [el('span', { class: 'agent-pill', text: c.tool === 'create_merge_request' ? t('cardCreate') : t('cardComment') }), el('span', { class: 'grow' }), el('span', { class: 'dim', text: t('timeLeft', { n: view.minutesLeft(c.expiresAt, now) }) })]),
        el('div', { class: 'facts' }, [
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('cardAsked') }), el('span', { text: c.agent ? `${c.agent.name} (${c.agent.vendor})` : t('askedTerminal') })]),
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('cardConnection') }), el('span', { text: c.connection })]),
          el('div', { class: 'stack' }, [el('span', { class: 'k', text: t('cardProject') }), el('span', { class: 'mono', text: c.project })])
        ]),
        el('pre', { class: 'agent-request', text: `${c.method} ${c.url}\n\n${c.body}` }),
        el('div', { class: 'actions' }, [
          button(t('send'), async () => {
            const r = await send('agent.send', { id: c.id })
            if (!r || !r.ok) say(r?.detail ?? 'failed')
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
      ['mr', t('tabMr'), 0],
      ['conn', t('tabConn'), 0],
      ['agents', t('tabAgents'), cards.length]
    ]
    const bar = el('header', { class: 'top' }, [
      el('span', { class: 'name', text: 'GitLab' }),
      project ? el('span', { class: 'where', text: project.name }) : null,
      el(
        'nav',
        { class: 'tabs', role: 'tablist' },
        tabs.map(([id, label, n]) =>
          el('button', { type: 'button', role: 'tab', ariaSelected: String(tab === id), onclick: () => {
            tab = id
            problem = ''
            if (id === 'mr') void refreshMr()
            if (id === 'agents') void refreshAgents()
            render()
          } }, [document.createTextNode(label), n > 0 ? el('span', { class: 'count', text: String(n) }) : null])
        )
      )
    ])
    const body = tab === 'watch' ? renderWatch() : tab === 'mr' ? renderMr() : tab === 'conn' ? renderConn() : renderAgents()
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
      if (m && m.t === 'proposals') void refresh(true)
      if (m && (m.type === 'agent.request' || m.type === 'agent.request-end')) void refreshAgents(true)
    })
    await refresh()
    await refreshAgents()
    for (const c of state.connections) void checkConnection(c.id)
    // Back to this panel: what changed meanwhile (a job made from a proposal, a poll) shows
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void refresh(true)
    })
    // A card's minutes left
    setInterval(() => tab === 'agents' && render(), 30_000)
  }

  render()
  void start()
})()
