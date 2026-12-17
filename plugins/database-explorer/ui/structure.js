// The structure tab (structure editor design): a table's columns, indexes and foreign keys as rows to edit, a new table
// as the same rows, and a MySQL database's character set. The draft and its rules are lib/structure.js's; this file
// draws them and talks to the Host code through what the panel hands it (`create`). Nothing reaches the database before
// Apply: the Host code answers a plan made of the table as it reads it itself, its statements and warnings stand on a
// card, and the plan runs once as a job this tab follows, or finds again when it is opened later. A field being typed in
// is never drawn again under the person: rows are made when they come or go, and everything else is brought up to date
// in place (`sync`). Text goes in with textContent.
'use strict'
;(() => {
  const { listbox, structure: S } = globalThis.databaseExplorer
  const PANES = ['columns', 'indexes', 'foreign']
  const NO_CHOICES = { version: 0, charsets: [], collations: [], types: [], defaults: {} }

  /**
   * @param {{ root: HTMLElement, el: Function, icon: Function, t: (key: string, params?: object) => string, number: (n: number) => string,
   *   call: (m: object) => Promise<any>, problem: (a: object) => string, say: (text: string) => void, track: (id: string, handlers: object) => void,
   *   viewId: string, newPlace: (what: object, change?: { title: string, hint: string }) => void, keptDraft: (what: object, draft: object | null) => object,
   *   tell: (profileId: string, database: string) => void, restart: () => void }} o `newPlace` keeps what the tab is for, `tell` says a
   *   database's tables changed, `restart` connects again
   */
  function create(o) {
    const { root, el, icon, call } = o
    const t = (key, params) => o.t(`st.${key}`, params)
    let profile = null
    let what = null
    let table = null
    /** The draft; null before the first read, for a database's settings, and once the table is gone. */
    let d = null
    let choices = NO_CHOICES
    let pane = 'columns'
    let picked = { columns: null, indexes: null, foreign: null }
    /** The plan on the card; the job followed; how the last one failed; a kept draft that no longer fits the table. */
    let asked = null
    let job = null
    let failure = null
    let offer = null
    let gone = null
    let done = ''
    let lost = false
    let asking = false
    let showMissing = false
    let settings = null
    /** Counts the reads: an answer on its way is dropped when another was asked after it. */
    let reads = 0
    /** Counts the starts, each of another connection or place: what was asked before one is not for it. */
    let turn = 0
    let reading = false
    let keepTimer = null
    let clock = null
    /** The tables a foreign key can point at, and each one's columns, read once. */
    let tables = null
    let columnsOf = new Map()
    /** What keeps a drawn row, a detail and the lists of each up to date in place. */
    let rowSyncs = []
    let detailSyncs = []
    let headSyncs = []
    let life = { rows: new AbortController(), detail: new AbortController(), head: new AbortController() }
    let boxes = []
    /** The list open now and its field, to follow a scroll. */
    let opened = null
    /** A press is under way: what it lands on must not move before the click it becomes. */
    let pressing = false

    // ---- The parts of the page, made once

    const button = (key, iconName, className, onclick) => el('button', { type: 'button', className, onclick }, [...(iconName ? [icon(iconName)] : []), el('span', { text: t(key) })])
    const iconButton = (label, iconName, onclick, className = '') => el('button', { type: 'button', className: `icon-btn ${className}`.trim(), title: label, ariaLabel: label, onclick }, [icon(iconName)])
    const note = (text, className = '', iconName = 'info') => el('p', { className: `note ${className}`.trim() }, [icon(iconName), el('span', { text })])
    let ui = null
    /** The fixed parts, once the language is known. */
    function build() {
      const again = button('again', 'refresh', 'ghost', () => void reread())
      const drop = button('dropTable', 'trash', 'ghost', () => void askDrop())
      const bar = el('div', { className: 'toolbar' }, [el('span', { className: 'grow' }), again, drop])
      const tabs = el('div', { className: 'st-tabs', role: 'tablist' })
      ui = { again, drop, bar, head: el('div', { className: 'st-head' }), tabs, pane: el('div', { className: 'st-pane', role: 'tabpanel' }), detail: el('div', { className: 'st-detail' }), low: el('div', { className: 'st-low' }), foot: el('div', { className: 'st-foot' }) }
      ui.pane.addEventListener('scroll', () => {
        if (opened === null || opened.list.hidden) return
        const at = opened.at.getBoundingClientRect()
        const box = ui.pane.getBoundingClientRect()
        if (ui.pane.contains(opened.at) && (at.bottom < box.top || at.top > box.bottom)) boxes.forEach((b) => b.close())
        else place(opened.at, opened.list)
      })
      root.addEventListener('pointerdown', () => (pressing = true), true)
      window.addEventListener('pointerup', () => setTimeout(() => (pressing = false)), true)
      listbox.rove(tabs, '[role=tab]', { vertical: false, onMove: (b) => b.click() })
      for (const x of [drop, ui.head, tabs, ui.pane, ui.detail, ui.foot]) x.hidden = true
      root.replaceChildren(bar, ui.head, tabs, ui.pane, ui.detail, ui.low, ui.foot)
    }

    /** Puts a value in a field that is not being typed in. */
    const put = (input, value) => {
      if (document.activeElement !== input && input.value !== inLine(value)) input.value = inLine(value)
      // A cell may be narrower than what it holds
      input.title = value
    }
    /** A field of one line shows a line break by this sign: the browser drops the break itself, and typing there would then
     *  take it out of a comment, or join two words of an expression. */
    const BREAK = '\u23CE'
    const inLine = (text) => text.replace(/\r\n|\r|\n/g, BREAK)
    const typed = (input) => input.value.replaceAll(BREAK, '\n')
    /** Lays an open list over the page by its field: above it when there is more room there. */
    function place(at, list) {
      opened = { at, list }
      const box = at.getBoundingClientRect()
      list.style.minWidth = `${Math.max(box.width, 140)}px`
      list.style.maxHeight = ''
      const room = window.innerHeight - box.bottom - 10
      const up = room < Math.min(list.scrollHeight, 280) && box.top > room
      list.style.maxHeight = `${Math.max(90, Math.min(280, up ? box.top - 10 : room))}px`
      list.style.left = `${Math.max(4, Math.min(box.left, window.innerWidth - list.offsetWidth - 4))}px`
      list.style.top = up ? `${box.top - 2 - list.offsetHeight}px` : `${box.bottom + 2}px`
    }
    /** A button that picks one of a list. `options` are read each time it opens; `face` is what it shows. */
    function choice(part, c) {
      const face = el('span', { className: 'v' })
      const b = el('button', { type: 'button', className: c.className ?? 'cell', ariaLabel: c.label, title: c.label }, [face, icon('down', 'chev')])
      const list = el('ul', { className: 'menu st-list', ariaLabel: c.label })
      const box = listbox.attach(b, list, {
        options: () => c.options(),
        selected: () => c.options().findIndex((x) => x.value === c.value()),
        onPick: (i) => {
          const x = c.options()[i]
          if (x !== undefined && x.value !== c.value()) c.onPick(x.value)
        },
        onOpen: () => place(b, list),
        signal: life[part].signal
      })
      boxes.push(box)
      const show = () => {
        face.textContent = c.face ? c.face() : (c.options().find((x) => x.value === c.value())?.label ?? c.value() ?? '')
        b.disabled = d?.readOnly != null || c.closed?.() === true
      }
      show()
      return { node: el('span', { className: 'picker' }, [b, list]), show, button: b, box }
    }
    /** A field with a list of what can go in it; anything else can be typed too. */
    function suggest(input, options, take) {
      const list = el('ul', { className: 'menu st-list', role: 'listbox', ariaLabel: input.getAttribute('aria-label') ?? '', hidden: true })
      list.id = `st-suggest-${input.dataset.id}`
      input.setAttribute('role', 'combobox')
      input.setAttribute('aria-autocomplete', 'list')
      input.setAttribute('aria-controls', list.id)
      input.setAttribute('aria-expanded', 'false')
      let shown = []
      let active = -1
      const close = () => {
        if (list.hidden) return
        list.hidden = true
        list.replaceChildren()
        input.setAttribute('aria-expanded', 'false')
        input.removeAttribute('aria-activedescendant')
      }
      const mark = () => {
        ;[...list.children].forEach((li, i) => {
          li.classList.toggle('active', i === active)
          li.setAttribute('aria-selected', String(i === active))
        })
        if (active < 0) input.removeAttribute('aria-activedescendant')
        else {
          input.setAttribute('aria-activedescendant', `${list.id}-${active}`)
          list.children[active].scrollIntoView({ block: 'nearest' })
        }
      }
      const pick = (i) => {
        const text = shown[i]
        close()
        take(text)
      }
      const open = () => {
        if (input.readOnly) return
        shown = options()
        active = -1
        if (shown.length === 0) return close()
        list.replaceChildren(
          ...shown.map((text, i) => {
            const li = el('li', { className: 'opt', role: 'option', onmousedown: (e) => e.preventDefault(), onclick: () => pick(i) }, [el('span', { className: 'name', text })])
            li.id = `${list.id}-${i}`
            return li
          })
        )
        list.hidden = false
        input.setAttribute('aria-expanded', 'true')
        place(input, list)
      }
      input.addEventListener('click', open)
      input.addEventListener('input', open)
      input.addEventListener('blur', close)
      input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          if (list.hidden) open()
          active = Math.max(0, Math.min(shown.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)))
          if (!list.hidden) mark()
        } else if (e.key === 'Enter' && !list.hidden && active >= 0) {
          e.preventDefault()
          pick(active)
        } else if (e.key === 'Escape' && !list.hidden) {
          e.stopPropagation()
          close()
        }
      })
      boxes.push({ close })
      return el('span', { className: 'picker' }, [input, list])
    }

    // ---- What is drawn

    const closed = () => d === null || d.readOnly !== null
    const isPg = () => profile.kind === 'postgres'
    const dirty = () => d !== null && (d.create || S.changes(d) !== null)
    const list = (names) => names.join(', ')
    const charsetOptions = () => choices.charsets.map((x) => ({ label: x.name, value: x.name }))
    const collationsOf = (charset) => choices.collations.filter((x) => x.charset === null || x.charset === charset).map((x) => ({ label: x.name, value: x.name }))
    const defaultCollation = (charset) => choices.charsets.find((x) => x.name === charset)?.collation ?? null
    /** The name a collation starts with is its character set's. */
    const charsetOf = (collation) => choices.collations.find((x) => x.name === collation)?.charset ?? null
    const fresh = (part) => {
      life[part].abort()
      life[part] = new AbortController()
    }

    function draw() {
      boxes = []
      const isSettings = what.kind === 'database'
      const there = d !== null && gone === null
      ui.again.hidden = gone !== null || d?.create === true || settings !== null
      ui.drop.hidden = !there || d.create || d.readOnly !== null
      ui.head.hidden = isSettings ? settings === null : !there
      ui.tabs.hidden = ui.pane.hidden = ui.foot.hidden = !there
      drawHead()
      if (there) {
        drawTabs()
        drawPane()
      }
      drawDetail()
      drawLow()
      sync()
    }

    /** The row of the table itself: its name, comment and, on MySQL, its character set. */
    function drawHead() {
      fresh('head')
      headSyncs = []
      ui.head.replaceChildren()
      if (what.kind === 'database') return drawSettings()
      if (d === null) return
      const ro = d.readOnly !== null
      const name = el('input', { value: d.name, readOnly: ro, ariaLabel: t('name'), spellcheck: false })
      name.oninput = () => {
        S.renameTable(d, name.value)
        edited()
      }
      const comment = el('input', { className: isPg() ? '' : 'wide', value: inLine(d.comment), readOnly: ro, ariaLabel: t('comment') })
      comment.oninput = () => {
        d.comment = typed(comment)
        edited()
      }
      const grid = el('div', { className: 'st-table' }, [el('span', { className: 'label', text: t('name') }), name])
      if (!isPg()) {
        const charset = choice('head', {
          className: 'select',
          label: t('charset'),
          options: charsetOptions,
          value: () => d.charset,
          onPick: (v) => {
            S.setCharset(d, v, defaultCollation(v), S.converted(d) === true && d.charset !== (d.base?.charset ?? null))
            edited()
          }
        })
        const collation = choice('head', {
          className: 'select',
          label: t('collation'),
          options: () => collationsOf(d.charset),
          value: () => d.collation,
          onPick: (v) => {
            S.setCharset(d, d.charset, v, S.converted(d) === true && d.collation !== (d.base?.collation ?? null))
            edited()
          }
        })
        const along = el('input', { type: 'checkbox' })
        along.onchange = () => {
          S.convert(d, along.checked)
          edited()
        }
        const line = el('label', { className: 'check wide' }, [along, el('span', { text: t('convert') })])
        grid.append(el('span', { className: 'label', text: t('charset') }), el('div', { className: 'pair' }, [charset.node, collation.node]), el('span', { className: 'label', text: t('comment') }), comment, line)
        headSyncs.push(charset.show, collation.show, () => {
          const moved = !d.create && (d.charset !== (d.base.charset ?? null) || d.collation !== (d.base.collation ?? null))
          line.hidden = !moved || S.converted(d) === null
          along.checked = S.converted(d) === true
        })
      } else grid.append(el('span', { className: 'label', text: t('comment') }), comment)
      ui.head.append(grid)
      if (ro) ui.head.append(note(t(`ro.${d.readOnly}`), 'warn', 'info'))
    }

    /** A MySQL database's character set and collation. */
    function drawSettings() {
      if (settings === null) return
      const charset = choice('head', {
        className: 'select',
        label: t('charset'),
        options: charsetOptions,
        value: () => settings.charset,
        closed: () => profile.production,
        onPick: (v) => {
          settings = { charset: v, collation: defaultCollation(v) }
          edited()
        }
      })
      const collation = choice('head', {
        className: 'select',
        label: t('collation'),
        options: () => collationsOf(settings.charset),
        value: () => settings.collation,
        closed: () => profile.production,
        onPick: (v) => {
          settings = { ...settings, collation: v }
          edited()
        }
      })
      const apply = button('apply', null, 'primary', () => void ask())
      ui.head.append(
        el('div', { className: 'card plain st-settings' }, [
          el('div', { className: 'card-title' }, [icon('db'), el('span', { text: t('settingsTitle', { database: what.database }) })]),
          el('div', { className: 'form-grid' }, [el('span', { className: 'label', text: t('charset') }), charset.node, el('span', { className: 'label', text: t('collation') }), collation.node]),
          note(t('settingsNote'), 'small'),
          ...(profile.production ? [note(t('ro.production'), 'warn small')] : []),
          el('div', { className: 'actions' }, [apply])
        ])
      )
      headSyncs.push(charset.show, collation.show, () => {
        apply.disabled = profile.production || (what.kind === 'database' && asked !== null) || (settings.charset === choices.defaults.charset && settings.collation === choices.defaults.collation)
      })
    }

    const tabCounts = new Map()
    function drawTabs() {
      tabCounts.clear()
      const facts = d.create
        ? t('newTable')
        : [isPg() ? table.server : table.engine, table.encoding ? `${table.encoding} ${table.collation ?? ''}`.trim() : null, table.rows === null ? null : t('rowsAbout', { n: o.number(table.rows) })].filter((x) => x).join(' · ')
      ui.tabs.replaceChildren(
        ...PANES.map((p) => {
          const n = el('span', { className: 'n' })
          tabCounts.set(p, n)
          const b = el('button', { type: 'button', role: 'tab', ariaSelected: String(p === pane), tabIndex: p === pane ? 0 : -1 }, [el('span', { text: t(`part.${p}`) }), n])
          b.onclick = () => {
            if (pane === p) return
            pane = p
            draw()
            ui.tabs.querySelector('[aria-selected=true]')?.focus()
          }
          return b
        }),
        el('span', { className: 'grow' }),
        el('span', { className: 'st-facts', text: facts, title: facts })
      )
    }

    const th = (text, props = {}) => el('th', { ...props, text })
    function drawPane() {
      fresh('rows')
      rowSyncs = []
      if (pane === 'foreign') void readTables()
      const grid = pane === 'columns' ? columnGrid() : pane === 'indexes' ? indexGrid() : foreignGrid()
      const add = closed() ? [] : [el('div', { className: 'st-add' }, [button(`add.${pane}`, 'plus', 'ghost', () => addRow())])]
      ui.pane.setAttribute('aria-label', t(`part.${pane}`))
      ui.pane.replaceChildren(grid, ...add)
    }
    /** A row with its mark; `sync` brings it up to date. Clicked or reached by the keyboard, it is the one picked. */
    function rowOf(part, row, cells, sync) {
      const mark = el('span', {})
      const tr = el('tr', {}, [el('td', { className: 'mark' }, [mark]), ...cells])
      const pick = () => {
        if (picked[part] === row.id) return
        picked[part] = row.id
        // The rows' fields are left alone: the box this click turns is not told of yet
        ui.pane.querySelector('tr[aria-selected=true]')?.setAttribute('aria-selected', 'false')
        tr.setAttribute('aria-selected', 'true')
        drawDetail()
        // The settings below take room from the rows
        tr.scrollIntoView({ block: 'nearest' })
      }
      tr.addEventListener('focusin', () => {
        if (!pressing) pick()
      })
      tr.addEventListener('click', pick, true)
      rowSyncs.push(() => {
        // All of a new table is new
        const state = d.create ? '' : S.state(d, row)
        tr.className = state
        tr.setAttribute('aria-selected', String(picked[part] === row.id))
        if (state === '') for (const a of ['role', 'aria-label', 'title']) mark.removeAttribute(a)
        else {
          mark.setAttribute('role', 'img')
          mark.setAttribute('aria-label', t(`state.${state}`))
          mark.setAttribute('title', t(`state.${state}`))
        }
        sync()
      })
      return tr
    }
    const actions = (nodes) => el('td', { className: 'act' }, closed() ? [] : nodes)
    /** Takes a row out, or brings it back. */
    function removal(part, row, label) {
      const b = iconButton('', 'trash', () => {
        if (row.drop) S.restore(d, row)
        else {
          const at = d[part].indexOf(row)
          S.remove(d, part, row)
          if (picked[part] === row.id && row.was === null) picked[part] = (d[part][at] ?? d[part][at - 1])?.id ?? null
        }
        edited(true)
      })
      rowSyncs.push(() => {
        const back = row.drop
        // One that went with a column comes back with it
        b.hidden = !back && S.state(d, row) === 'dropped'
        b.className = `icon-btn${back ? '' : ' danger'}`
        b.replaceChildren(icon(back ? 'undo' : 'trash'))
        const text = `${t(back ? 'restore' : 'remove')}: ${label()}`
        b.title = text
        b.setAttribute('aria-label', text)
      })
      return b
    }
    const field = (value, label, props = {}) => el('input', { className: 'cell', value, ariaLabel: label, spellcheck: false, autocomplete: 'off', ...props })

    function columnGrid() {
      const flags = S.FLAGS[d.kind]
      const head = el('tr', {}, [th('', { className: 'mark' }), th(t('name'), { className: 'w-name' }), th(t('type'), { className: 'w-type' }), ...flags.map((f) => th(f, { className: 'flag', title: t(`flag.${f}`) })), th(t('default')), th('')])
      return el('table', { className: `st-grid ${d.kind}` }, [el('thead', {}, [head]), el('tbody', {}, d.columns.map((c) => columnRow(c, flags)))])
    }
    function columnRow(c, flags) {
      const name = field(c.name, t('name'), { placeholder: t('name') })
      name.dataset.focus = `name-${c.id}`
      name.oninput = () => {
        S.rename(d, c, name.value)
        edited()
      }
      const type = field(c.type, t('type'), { placeholder: t('type') })
      type.dataset.id = String(c.id)
      const setType = (text) => {
        S.setType(d, c, text)
        type.value = c.type
        drawDetail()
        edited()
      }
      type.oninput = () => {
        c.type = type.value
        edited()
      }
      type.onchange = () => setType(type.value)
      const typeCell = c.locked || c.typeLocked || closed() ? type : suggest(type, () => S.typesFor(d.kind, type.value, choices.types), setType)
      const value = field('', t('default'))
      const shown = () => (c.generated === null ? c.default : c.generated.expression)
      value.value = inLine(shown())
      value.oninput = () => {
        if (c.generated === null) c.default = typed(value)
        else c.generated = { ...c.generated, expression: typed(value) }
        edited()
      }
      value.onchange = () => {
        S.setDefault(d, c, typed(value))
        value.value = inLine(shown())
        edited()
      }
      const boxes = flags.map((f) => {
        const box = el('input', { type: 'checkbox', title: t(`flag.${f}`) })
        box.onchange = () => {
          S.setFlag(d, c, f, box.checked, choices)
          drawDetail()
          edited()
        }
        return [f, box]
      })
      const movable = c.was === null && (d.create || d.kind === 'mysql')
      const step = (by, key, iconName) => {
        const b = iconButton(t(key), iconName, () => {
          S.move(d, c, by)
          edited()
          drawPane()
          syncRows()
          ui.pane.querySelector(`[data-focus="name-${c.id}"]`)?.focus()
        })
        rowSyncs.push(() => (b.disabled = !S.canMove(d, c, by)))
        return b
      }
      const row = rowOf(
        'columns',
        c,
        [el('td', {}, [name]), el('td', {}, [typeCell]), ...boxes.map(([, box]) => el('td', { className: 'flag' }, [box])), el('td', {}, [value]), actions([...(movable ? [step(-1, 'up', 'up'), step(1, 'down', 'down')] : []), removal('columns', c, () => c.name)])],
        () => {
          const shut = closed() || c.drop
          put(name, c.name)
          name.readOnly = shut
          put(type, c.type)
          type.readOnly = shut || c.locked || c.typeLocked
          if (c.locked || c.typeLocked) type.title = t(c.locked ? 'lockedColumn' : 'lockedType')
          put(value, shown())
          // The server fills these in
          const given = c.locked || c.auto === true || (c.identity ?? null) !== null
          value.readOnly = shut || given
          value.placeholder = c.generated !== null ? t('expression') : given || S.flag(d, c, 'NN').on ? '' : 'NULL'
          for (const [f, box] of boxes) {
            const x = S.flag(d, c, f)
            box.checked = x.on
            box.disabled = x.off
            box.setAttribute('aria-label', `${t(`flag.${f}`)}: ${c.name}`)
          }
        }
      )
      return row
    }

    const nameOf = (id) => S.columnOf(d, id)?.name ?? ''
    const columnOptions = (but) => d.columns.filter((c) => !c.drop && c.name !== '' && !but.includes(c.id)).map((c) => ({ label: c.name, value: c.id }))
    const partText = (p) => `${nameOf(p.col)}${p.length === null ? '' : `(${p.length})`}${p.desc ? ' DESC' : ''}`
    const INDEX_KINDS = { mysql: ['index', 'unique', 'fulltext', 'spatial'], postgres: ['index', 'unique', 'constraint'] }
    /** Only these indexes keep an order, and only MySQL's a first length. */
    const ordered = (i) => i.kind !== 'fulltext' && i.kind !== 'spatial' && i.kind !== 'constraint' && (i.method === undefined || /^btree$/i.test(i.method))
    const measured = (i) => d.kind === 'mysql' && i.kind !== 'fulltext' && i.kind !== 'spatial'

    function indexGrid() {
      const head = el('tr', {}, [th('', { className: 'mark' }), th(t('name'), { className: 'w-index' }), th(t('kind'), { className: 'w-kind' }), th(t('part.columns')), th('')])
      const body = []
      if (d.primary.length > 0 || (d.base?.primary ?? null) !== null) {
        const chips = el('div', { className: 'st-chips' })
        body.push(el('tr', {}, [el('td', { className: 'mark' }), el('td', {}, [el('span', { className: 'st-fixed mono', text: d.base?.primary?.name ?? (d.kind === 'mysql' ? 'PRIMARY' : t('primary')) })]), el('td', {}, [el('span', { className: 'st-fixed dim', text: t('primary') })]), el('td', {}, [chips]), el('td', {})]))
        rowSyncs.push(() => chips.replaceChildren(...d.primary.filter((id) => S.columnOf(d, id)?.drop === false).map((id) => el('span', { className: 'chip', text: nameOf(id) }))))
      }
      for (const i of d.indexes) body.push(i.locked ? lockedRow('indexes', i, 1) : indexRow(i))
      return el('table', { className: 'st-grid indexes' }, [el('thead', {}, [head]), el('tbody', {}, body)])
    }
    /** What the editor does not read whole: the server's own text, which can only be dropped. */
    function lockedRow(part, row, more) {
      return rowOf(
        part,
        row,
        [el('td', {}, [el('span', { className: 'st-fixed mono cell', text: row.name })]), el('td', { colSpan: 1 + more }, [el('span', { className: 'st-fixed mono faint cell', text: row.text, title: t('lockedItem') })]), actions([removal(part, row, () => row.name)])],
        () => {}
      )
    }
    function indexRow(i) {
      const name = field(i.name, t('name'), { placeholder: t('name') })
      name.oninput = () => {
        i.name = name.value
        if (i.was === null) i.auto = null
        edited()
      }
      const kind = choice('rows', {
        label: t('kind'),
        options: () => INDEX_KINDS[d.kind].map((k) => ({ label: t(`index.${k}`), value: k })),
        value: () => i.kind,
        closed: () => S.state(d, i) === 'dropped',
        onPick: (k) => {
          i.kind = k
          i.columns = i.columns.map((p) => ({ col: p.col, length: measured(i) ? p.length : null, desc: ordered(i) && p.desc }))
          S.nameIndex(d, i)
          drawDetail()
          edited()
        }
      })
      const chips = el('div', { className: 'st-chips' })
      const names = el('span', { className: 'chips' })
      const more = adder(i)
      chips.append(names, ...(closed() ? [] : [more.node]))
      return rowOf('indexes', i, [el('td', {}, [name]), el('td', {}, [kind.node]), el('td', {}, [chips]), actions([removal('indexes', i, () => i.name)])], () => {
        put(name, i.name)
        name.readOnly = closed() || S.state(d, i) === 'dropped'
        kind.show()
        more.show()
        names.replaceChildren(...i.columns.map((p) => el('span', { className: 'chip', text: partText(p) })))
      })
    }
    /** The + at the end of an index's columns. */
    function adder(i) {
      const c = choice('rows', {
        className: 'icon-btn',
        label: t('addColumnTo'),
        options: () => columnOptions(i.columns.map((p) => p.col)),
        value: () => undefined,
        face: () => '',
        closed: () => S.state(d, i) === 'dropped' || columnOptions(i.columns.map((p) => p.col)).length === 0,
        onPick: (id) => {
          S.setParts(d, i, [...i.columns, { col: id, length: null, desc: false }])
          picked.indexes = i.id
          drawDetail()
          edited()
        }
      })
      c.button.replaceChildren(icon('plus'))
      return { node: c.node, show: () => (c.button.disabled = closed() || S.state(d, i) === 'dropped' || columnOptions(i.columns.map((p) => p.col)).length === 0) }
    }

    function foreignGrid() {
      const head = el('tr', {}, [th('', { className: 'mark' }), th(t('name'), { className: 'w-foreign' }), th(t('column')), th(t('target'), { colSpan: 2 }), th(t('onDelete')), th(t('onUpdate')), th('')])
      return el('table', { className: 'st-grid foreign' }, [el('thead', {}, [head]), el('tbody', {}, d.foreign.map((f) => (f.locked ? lockedRow('foreign', f, 4) : foreignRow(f))))])
    }
    const ACTIONS = { mysql: ['NO ACTION', 'RESTRICT', 'CASCADE', 'SET NULL'], postgres: ['NO ACTION', 'RESTRICT', 'CASCADE', 'SET NULL', 'SET DEFAULT'] }
    function foreignRow(f) {
      const dropped = () => S.state(d, f) === 'dropped'
      const name = field(f.name, t('name'), { placeholder: t('name') })
      name.oninput = () => {
        f.name = name.value
        f.auto = false
        edited()
      }
      const one = pairChoices('rows', f, 0, () => dropped() || f.columns.length > 1)
      const target = choice('rows', {
        label: t('targetTable'),
        // A new table may point at itself before it is there
        options: () => [...(d.create && d.name !== '' ? [d.name] : []), ...(tables ?? (f.self || f.table === '' ? [] : [f.table]))].map((x) => ({ label: x, value: x })),
        value: () => (f.database === null ? S.targetTable(d, f) : null),
        face: () => (S.targetTable(d, f) === '' ? t('targetTable') : f.database === null ? S.targetTable(d, f) : `${f.database}.${f.table}`),
        closed: dropped,
        onPick: (v) => void pointAt(f, v)
      })
      const act = (key) =>
        choice('rows', {
          label: t(key),
          options: () => ACTIONS[d.kind].map((a) => ({ label: a, value: a })),
          value: () => f[key],
          closed: dropped,
          onPick: (v) => {
            f[key] = v
            edited()
          }
        })
      const onDelete = act('onDelete')
      const onUpdate = act('onUpdate')
      return rowOf('foreign', f, [el('td', {}, [name]), el('td', {}, [one.from.node]), el('td', {}, [target.node]), el('td', {}, [one.to.node]), el('td', {}, [onDelete.node]), el('td', {}, [onUpdate.node]), actions([removal('foreign', f, () => f.name)])], () => {
        put(name, f.name)
        name.readOnly = closed() || dropped()
        for (const c of [one.from, one.to, target, onDelete, onUpdate]) c.show()
      })
    }
    /** The two sides of a foreign key's pair: a column here and the one it points at. */
    function pairChoices(part, f, i, shut) {
      const many = () => part === 'rows' && f.columns.length > 1
      const from = choice(part, {
        label: t('column'),
        options: () => columnOptions(f.columns.filter((_, k) => k !== i)),
        value: () => f.columns[i],
        face: () => (many() ? f.columns.map(nameOf).join(', ') : nameOf(f.columns[i]) || t('column')),
        closed: shut,
        onPick: (id) => {
          f.columns = f.columns.length > i ? f.columns.map((x, k) => (k === i ? id : x)) : [...f.columns, id]
          guess(f)
          S.nameForeign(d, f)
          drawDetail()
          edited()
        }
      })
      const to = choice(part, {
        label: t('targetColumn'),
        options: () => targetColumns(f),
        value: () => f.references[i],
        face: () => (many() ? S.refNames(d, f).join(', ') : S.refNames(d, f)[i] || t('targetColumn')),
        closed: () => shut() || S.targetTable(d, f) === '',
        onPick: (v) => {
          const refs = [...f.references]
          while (refs.length < Math.max(f.columns.length, i + 1)) refs.push('')
          refs[i] = v
          f.references = refs
          edited()
        }
      })
      return { from, to }
    }
    /** The columns of the table a key points at, as a list offers them; its own are told by id. */
    const targetColumns = (f) => (f.self ? columnOptions([]) : (columnsOf.get(JSON.stringify([f.database, f.table])) ?? f.references.filter((x) => x !== '')).map((x) => ({ label: x, value: x })))
    async function pointAt(f, name) {
      S.pointAt(d, f, name)
      edited()
      await readColumns(f)
      guess(f)
      edited()
    }
    /** Fills in the columns pointed at that are plain: the one of the same name, else `id`. */
    function guess(f) {
      const there = (name) => targetColumns(f).find((x) => x.label === name)?.value
      const alike = (id) => (f.self || nameOf(id) === 'id' ? undefined : there(nameOf(id)))
      f.references = f.columns.map((id, i) => f.references[i] || (alike(id) ?? (f.columns.length === 1 ? there('id') : undefined) ?? ''))
    }
    async function readTables() {
      for (const f of d.foreign) if (!f.locked && !f.self && f.table !== '') void readColumns(f)
      if (tables !== null) return
      tables = []
      const a = await call({ type: 'schema', view: o.viewId, profile, level: 'tables', database: what.database })
      if (!a.ok) {
        tables = null
        return
      }
      tables = a.rows.filter((r) => /BASE TABLE/i.test(String(r[1]))).map((r) => String(r[0]))
    }
    async function readColumns(f) {
      const key = JSON.stringify([f.database, f.table])
      if (columnsOf.has(key) || f.self) return
      const a = await call({ type: 'schema', view: o.viewId, profile, level: 'columns', database: f.database ?? what.database, table: f.table })
      if (a.ok) columnsOf.set(key, a.rows.map((r) => String(r[0])))
    }

    function addRow() {
      if (pane === 'columns') {
        const c = S.addColumn(d, picked.columns)
        picked.columns = c.id
        edited(true)
        ui.pane.querySelector(`[data-focus="name-${c.id}"]`)?.focus()
        return
      }
      const row = pane === 'indexes' ? S.addIndex(d) : S.addForeign(d)
      picked[pane] = row.id
      edited(true)
      const last = ui.pane.querySelector('tr[aria-selected=true]')
      last?.scrollIntoView({ block: 'nearest' })
      last?.querySelector(pane === 'indexes' ? '.st-chips button' : 'td:nth-child(3) button')?.focus()
    }

    // ---- The picked row's other settings

    function drawDetail() {
      fresh('detail')
      detailSyncs = []
      ui.detail.replaceChildren()
      const row = d === null || gone !== null ? undefined : d[pane].find((x) => x.id === picked[pane])
      ui.detail.hidden = row === undefined || S.state(d, row) === 'dropped'
      if (ui.detail.hidden) return
      const title = el('h3', {})
      detailSyncs.push(() => {
        title.textContent = row.name === '' ? t(`new.${pane}`) : row.name
        title.className = row.name === '' ? '' : 'mono'
      })
      ui.detail.className = `st-detail ${pane}`
      ui.detail.append(title)
      if (row.locked) ui.detail.append(note(t(pane === 'columns' ? 'lockedColumn' : 'lockedItem'), 'small wide'), el('pre', { className: 'wide', text: row.text }))
      else if (pane === 'columns') columnDetail(row)
      else if (pane === 'indexes') indexDetail(row)
      else foreignDetail(row)
      syncDetail()
    }
    const line = (label, node) => ui.detail.append(el('span', { className: node.classList.contains('wide') ? 'label first' : 'label', text: label }), node)
    function columnDetail(c) {
      const kind = S.family(d.kind, c.type)
      if (c.typeLocked) ui.detail.append(note(t('lockedType'), 'small wide'))
      if (d.kind === 'mysql' && kind === 'text') {
        const byTable = c.was === null ? [{ label: t('asTable', { name: d.charset ?? '' }), value: null }] : []
        const charset = choice('detail', {
          className: 'select',
          label: t('charset'),
          options: () => [...byTable, ...charsetOptions()],
          value: () => c.charset,
          onPick: (v) => {
            Object.assign(c, { charset: v, collation: v === null ? null : defaultCollation(v) })
            edited()
          }
        })
        const collation = choice('detail', {
          className: 'select',
          label: t('collation'),
          options: () => [...(c.was === null ? [{ label: t('asTable', { name: d.collation ?? '' }), value: null }] : []), ...collationsOf(c.charset ?? d.charset)],
          value: () => c.collation,
          onPick: (v) => {
            Object.assign(c, v === null ? { charset: null, collation: null } : { charset: charsetOf(v) ?? c.charset, collation: v })
            edited()
          }
        })
        line(t('charset'), charset.node)
        line(t('collation'), collation.node)
        detailSyncs.push(charset.show, collation.show)
      }
      if (d.kind === 'postgres' && (kind === 'text' || c.collation !== null) && !c.typeLocked) {
        const collation = choice('detail', {
          className: 'select',
          label: t('collation'),
          options: () => [{ label: t('asDatabase'), value: null }, ...choices.collations.map((x) => ({ label: x.name, value: x.name }))],
          value: () => c.collation,
          onPick: (v) => {
            c.collation = v
            edited()
          }
        })
        line(t('collation'), collation.node)
        detailSyncs.push(collation.show)
      }
      if (c.identity != null) {
        const identity = choice('detail', {
          className: 'select',
          label: t('flag.ID'),
          options: () => ['always', 'default'].map((x) => ({ label: t(`identity.${x}`), value: x })),
          value: () => c.identity,
          onPick: (v) => {
            c.identity = v
            edited()
          }
        })
        line(t('flag.ID'), identity.node)
        detailSyncs.push(identity.show)
      }
      if (c.generated !== null) {
        const stored = choice('detail', {
          className: 'select',
          label: t('kept'),
          options: () => [false, true].map((x) => ({ label: t(x ? 'stored' : 'virtual'), value: x })),
          value: () => c.generated.stored,
          // One that is there stays of its kind; PostgreSQL has only stored ones before 18
          closed: () => c.was !== null || (d.kind === 'postgres' && d.version < 1800),
          onPick: (v) => {
            c.generated = { ...c.generated, stored: v }
            edited()
          }
        })
        line(t('kept'), stored.node)
        detailSyncs.push(stored.show)
      }
      if (d.kind === 'mysql' && /^\s*(datetime|timestamp)\b/i.test(c.type)) {
        const box = el('input', { type: 'checkbox', checked: c.onUpdate !== null, disabled: closed() })
        box.onchange = () => {
          const digits = /\((\d)\)/.exec(c.type)?.[0] ?? ''
          c.onUpdate = box.checked ? `CURRENT_TIMESTAMP${digits}` : null
          edited()
        }
        line(t('onWrite'), el('label', { className: 'check wide' }, [box, el('span', { text: t('onWriteNow') })]))
      }
      const comment = el('input', { className: 'wide', value: inLine(c.comment), readOnly: closed(), ariaLabel: t('comment') })
      comment.oninput = () => {
        c.comment = typed(comment)
        edited()
      }
      line(t('comment'), comment)
      detailSyncs.push(() => put(comment, c.comment))
    }
    function indexDetail(i) {
      if (i.columns.length === 0) {
        ui.detail.append(note(t('indexEmpty'), 'small wide'))
        return
      }
      const rows = i.columns.map((p, k) => {
        const set = (x) => S.setParts(d, i, i.columns.map((y, at) => (at === k ? { ...y, ...x } : y)))
        const column = choice('detail', {
          label: t('column'),
          options: () => columnOptions(i.columns.filter((_, at) => at !== k).map((y) => y.col)),
          value: () => i.columns[k]?.col,
          onPick: (id) => {
            set({ col: id, length: null })
            edited()
          }
        })
        const order = choice('detail', {
          label: t('order'),
          options: () => ['ASC', 'DESC'].map((x) => ({ label: x, value: x })),
          value: () => (i.columns[k]?.desc ? 'DESC' : 'ASC'),
          closed: () => !ordered(i),
          onPick: (v) => {
            set({ desc: v === 'DESC' })
            edited()
          }
        })
        const length = field(p.length === null ? '' : String(p.length), t('prefix'), { placeholder: t('whole'), inputMode: 'numeric', readOnly: closed() || !measured(i) })
        length.oninput = () => {
          const text = length.value.trim()
          // What is no number is kept as typed, and said when it is applied
          set({ length: text === '' ? null : /^[1-9]\d*$/.test(text) ? Number(text) : text })
          edited()
        }
        detailSyncs.push(column.show, order.show)
        const out = iconButton(`${t('remove')}: ${nameOf(p.col)}`, 'trash', () => {
          S.setParts(d, i, i.columns.filter((_, at) => at !== k))
          drawDetail()
          edited()
        }, 'danger')
        return el('tr', {}, [el('td', {}, [column.node]), el('td', {}, [order.node]), ...(d.kind === 'mysql' ? [el('td', {}, [length])] : []), actions([out])])
      })
      ui.detail.append(el('table', { className: 'st-grid wide' }, [el('thead', {}, [el('tr', {}, [th(t('column')), th(t('order')), ...(d.kind === 'mysql' ? [th(t('prefix'))] : []), th('')])]), el('tbody', {}, rows)]))
    }
    function foreignDetail(f) {
      const count = Math.max(1, f.columns.length)
      const rows = Array.from({ length: count }, (_, i) => {
        const pair = pairChoices('detail', f, i, () => false)
        detailSyncs.push(pair.from.show, pair.to.show)
        const out = iconButton(`${t('remove')}: ${nameOf(f.columns[i])}`, 'trash', () => {
          f.columns = f.columns.filter((_, k) => k !== i)
          f.references = f.references.filter((_, k) => k !== i)
          S.nameForeign(d, f)
          drawDetail()
          edited()
        }, 'danger')
        return el('tr', {}, [el('td', {}, [pair.from.node]), el('td', {}, [pair.to.node]), actions(count > 1 ? [out] : [])])
      })
      const there = th('')
      detailSyncs.push(() => (there.textContent = S.targetTable(d, f) === '' ? t('targetColumn') : t('targetOf', { table: S.targetTable(d, f) })))
      ui.detail.append(el('table', { className: 'st-grid wide' }, [el('thead', {}, [el('tr', {}, [th(t('column')), there, th('')])]), el('tbody', {}, rows)]))
      if (closed()) return
      const more = button('addPair', 'plus', 'ghost', () => {
        const free = columnOptions(f.columns)[0]
        if (free === undefined) return
        f.columns = [...f.columns, free.value]
        f.references = [...f.references, '']
        guess(f)
        S.nameForeign(d, f)
        drawDetail()
        edited()
      })
      detailSyncs.push(() => (more.disabled = f.columns.length === 0 || columnOptions(f.columns).length === 0))
      ui.detail.append(el('div', { className: 'wide' }, [more]))
    }

    // ---- Under the rows: what was asked, what runs, how it went

    function drawLow() {
      const parts = []
      if (d !== null && pane === 'indexes' && gone === null) parts.push(note(t('elsewhere'), 'faint small'))
      if (reading && d === null) parts.push(note(t('reading'), '', 'refresh'))
      if (gone !== null) parts.push(note(gone, '', 'check'))
      if (lost) parts.push(note(t('draftLost'), 'warn small', 'alert'))
      if (what.long === true && job === null) parts.push(note(t('draftLong'), 'warn small', 'alert'))
      if (done !== '') parts.push(note(done, 'ok', 'check'))
      if (failure !== null) parts.push(failed(failure))
      if (offer !== null) parts.push(offered())
      if (asked !== null) parts.push(card(asked))
      if (job !== null) parts.push(running())
      ui.low.replaceChildren(...parts)
      root.classList.toggle('asked', asked !== null)
    }
    function failed(f) {
      return el('div', { className: 'card err', role: 'alert' }, [el('div', { className: 'card-title' }, [icon('alert'), el('span', { text: f.title })]), ...(f.detail ? [el('pre', { text: f.detail })] : []), ...(f.note ? [note(f.note, 'small')] : [])])
    }
    function offered() {
      return el('div', { className: 'card warn', role: 'group' }, [
        el('div', { className: 'card-title' }, [icon('alert'), el('span', { text: t('changedTitle') })]),
        note(t('changedNote'), 'small'),
        el('div', { className: 'actions' }, [
          button('putBack', 'undo', 'primary', () => {
            const r = S.put(table, d.revision, offer)
            offer = null
            d = held(r.draft)
            done = r.lost > 0 ? t('putLost', { n: r.lost }) : ''
            keep()
            draw()
          }),
          button('discard', null, '', () => {
            offer = null
            keep()
            draw()
          })
        ])
      ])
    }
    const warningText = {
      'drop-column': (w) => [t('w.drop-column', { column: w.column }), ...['indexes', 'foreign', 'checks'].filter((k) => w[k]?.length > 0).map((k) => t(`w.with-${k}`, { names: list(w[k]) }))].join(' '),
      primary: (w) => t('w.primary', { from: list(w.from) || t('none'), to: list(w.to) || t('none') }),
      unique: (w) => t('w.unique', { name: w.name, columns: list(w.columns) }),
      readers: (w) => t('w.readers', { names: list([...w.views, ...w.triggers]) })
    }
    /** The approval: every warning and every statement, the focus on Cancel. */
    function card(p) {
      const drop = p.what === 'drop'
      const lines = p.warnings.map((w) => (warningText[w.code] ?? ((x) => t(`w.${x.code}`, x)))(w))
      if (p.what === 'change' || drop) lines.push(p.rows === null ? t('rowsUnknown') : p.rows === 0 ? t('rowsNone') : t('rowsHere', { n: o.number(p.rows) }))
      const title = drop ? t('askDrop', { table: p.table }) : p.what === 'create' ? t('askCreate', { table: p.name }) : p.what === 'database' ? t('askDatabase', { database: p.database }) : t('askChange', { table: p.table })
      const no = el('button', { type: 'button', text: o.t('cancel'), onclick: () => unask(true) })
      const go = el('button', { type: 'button', className: drop ? 'danger' : 'primary', text: drop ? t('runDrop', { table: p.table }) : p.what === 'create' ? t('runCreate') : t('run'), onclick: () => void run() })
      const box = el('div', { className: `card ${drop ? 'err' : 'warn'} st-ask`, role: 'group', ariaLabel: title }, [
        el('div', { className: 'card-title' }, [icon('alert'), el('span', { text: title })]),
        ...(lines.length > 0 ? [el('ul', {}, lines.map((text) => el('li', {}, [icon('alert'), el('span', { text })])))] : []),
        el('pre', { text: p.statements.map((s) => `${s};`).join('\n') }),
        el('div', { className: 'actions' }, [go, no])
      ])
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') unask(true)
      })
      p.focus = () => no.focus()
      return box
    }
    function unask(redraw) {
      if (asked === null) return
      asked = null
      if (redraw) {
        drawLow()
        ui.foot.querySelector('.primary')?.focus()
      }
    }
    const jobText = () => t(`running.${job.what}`, { done: job.done, total: job.total, s: Math.round((Date.now() - job.since) / 1000) })
    function running() {
      const text = el('strong', { text: jobText() })
      const fill = el('span', {})
      fill.style.width = `${job.total === 0 ? 0 : Math.round((job.done / job.total) * 100)}%`
      job.show = () => {
        text.textContent = jobText()
        fill.style.width = `${job.total === 0 ? 0 : Math.round((job.done / job.total) * 100)}%`
      }
      const id = job.jobId
      return el('div', { className: 'tx', role: 'status' }, [
        el('div', { className: 'tx-head' }, [el('span', { className: 'dot warn' }), el('div', {}, [text])]),
        ...(job.total > 1 ? [el('div', { className: 'progress' }, [fill])] : []),
        note(t('runningNote'), 'small'),
        el('div', { className: 'actions' }, [button('stop', null, '', () => void call({ type: 'cancel', jobId: id }))])
      ])
    }

    // ---- In step with the draft

    const syncRows = () => rowSyncs.forEach((f) => f())
    const syncDetail = () => detailSyncs.forEach((f) => f())
    function sync() {
      headSyncs.forEach((f) => f())
      if (d !== null && gone === null) {
        syncRows()
        syncDetail()
        for (const [p, n] of tabCounts) n.textContent = String(d[p].filter((x) => S.state(d, x) !== 'dropped').length + (p === 'indexes' && d.primary.some((id) => S.columnOf(d, id)?.drop === false) ? 1 : 0))
        drawFoot()
      }
      // Nothing is edited under a change that runs, or before a kept draft is put back or let go
      for (const x of [ui.head, ui.pane, ui.detail, ui.foot]) x.inert = job !== null || offer !== null || asking
      ui.again.disabled = ui.drop.disabled = job !== null || asking || reading
    }
    function drawFoot() {
      ui.foot.hidden = d.readOnly !== null
      if (ui.foot.hidden) return
      const c = S.counts(d)
      const named = ['table', ...PANES].filter((p) => c[p] > 0).map((p) => (p === 'table' ? t('part.table') : t('partCount', { part: t(`part.${p}`), n: c[p] })))
      const missing = showMissing ? S.missing(d) : null
      const text = missing !== null ? t(`missing.${missing.code}`, { part: t(`part.${missing.part}`), name: missing.name ?? '' }) : d.create ? named.join(', ') : c.total === 0 ? t('noChange') : t('changed', { n: c.total, list: named.join(', ') })
      if (ui.foot.childElementCount === 0) {
        const back = el('button', { type: 'button', onclick: () => revert() })
        const go = el('button', { type: 'button', className: 'primary', onclick: () => void ask() })
        ui.foot.append(el('span', { className: 'st-count', role: 'status' }), el('span', { className: 'grow' }), back, go)
      }
      const [say, , back, go] = ui.foot.children
      say.textContent = text
      say.className = `st-count${missing !== null ? ' missing' : ''}`
      back.textContent = t(d.create ? 'clear' : 'revert')
      go.textContent = t(d.create ? 'create' : 'apply')
      back.disabled = !dirty()
      go.disabled = !dirty() || asked !== null
    }
    /** Something of the draft changed: a card about what it was goes, and the tab keeps what it is. `rows` when some came or
     *  went: those drawn are of a draft that is no more. */
    function edited(rows = false) {
      unask(false)
      done = ''
      failure = null
      lost = false
      if (rows) draw()
      else {
        drawLow()
        sync()
      }
      keep()
    }
    function revert() {
      d = d.create ? newTable(null) : held(S.open(table, d.revision))
      picked = { columns: null, indexes: null, foreign: null }
      showMissing = false
      edited(true)
    }
    const newTable = (kept) => {
      const at = { database: what.database, server: choices.server ?? '', defaults: choices.defaults }
      return kept === null ? S.blank(profile.kind, at) : S.putNew(profile.kind, at, kept)
    }
    /** A draft of a production connection, or of a table that is only looked at, opens closed. */
    const held = (draft) => {
      if (profile.production && draft.readOnly === null) draft.readOnly = 'production'
      return draft
    }

    /** Keeps the draft with the tab, so the next start of Astera brings it back. */
    function keep() {
      clearTimeout(keepTimer)
      keepTimer = setTimeout(() => keepNow(), 400)
    }
    function keepNow(change) {
      clearTimeout(keepTimer)
      const long = what.long
      // A draft waiting to be put back or let go stays as it is, of no revision there is
      const changes = offer ?? (d === null ? null : S.changes(d))
      what = o.keptDraft(what, changes === null ? null : { revision: offer === null ? d.revision : '', changes })
      o.newPlace(what, change)
      if (what.long !== long) drawLow()
    }

    // ---- Reading

    /** An answer longer than one message, put together from its pieces. */
    async function whole(message) {
      const a = await call(message)
      if (!a.ok) return a
      let text = a.text
      while (text.length < a.total) {
        const next = await call({ type: 'structure.piece', piece: a.piece, offset: text.length })
        if (!next.ok) return next
        text += next.text
      }
      return { ok: true, value: JSON.parse(text) }
    }
    /** Reads the table and puts `kept` back on it: whole when the table is as it was, else offered; after a change that
     *  stopped part-way it is `left`, what that has still to make. */
    async function load(kept, left = null) {
      const n = ++reads
      reading = true
      draw()
      const a = await whole({ type: 'structure.read', profile, database: what.database, table: what.table })
      if (n !== reads) return false
      reading = false
      if (!a.ok) {
        failure = { title: o.problem(a) }
        draw()
        return false
      }
      const before = d
      const names = Object.fromEntries(PANES.map((p) => [p, before?.[p].find((x) => x.id === picked[p])?.name]))
      table = a.value.table
      d = held(S.open(table, a.value.revision))
      offer = null
      if (d.readOnly === null) {
        if (kept !== null && kept.revision === a.value.revision) d = S.put(table, a.value.revision, kept.changes).draft
        else if (left !== null) {
          const still = S.leftover(left, table)
          if (still !== null) d = S.put(table, a.value.revision, still).draft
        } else if (kept !== null) offer = kept.changes
      }
      for (const p of PANES) picked[p] = d[p].find((x) => x.name === names[p])?.id ?? null
      columnsOf = new Map()
      tables = null
      draw()
      return true
    }
    const draftNow = () => {
      const changes = d === null || d.create ? null : S.changes(d)
      return changes === null ? null : { revision: d.revision, changes }
    }
    async function reread() {
      if (what === null) return o.restart()
      if (what.kind !== 'structure') return start(profile, what)
      failure = null
      done = ''
      unask(false)
      // A draft is put back only by the person once the table is another
      await load(offer !== null ? { revision: '', changes: offer } : d === null ? (what.draft ?? null) : draftNow())
    }
    async function readChoices() {
      const a = await whole({ type: 'structure.choices', profile, database: what.database })
      if (a.ok) choices = a.value
      return a
    }

    // ---- Applying

    async function ask() {
      if (asking || job !== null) return
      let body
      if (what.kind === 'database') body = { what: 'database', settings }
      else {
        const missing = S.missing(d)
        showMissing = missing !== null
        if (missing !== null) {
          if (missing.part !== 'table' && missing.part !== pane) {
            pane = missing.part
            draw()
          } else sync()
          return
        }
        const changes = S.changes(d)
        if (changes === null) return
        body = d.create ? { what: 'create', changes } : { what: 'change', table: d.base.name, revision: d.revision, changes }
      }
      await plan(body)
    }
    async function askDrop() {
      if (asking || job !== null || d === null || d.create || d.readOnly !== null) return
      await plan({ what: 'drop', table: d.base.name, revision: d.revision })
    }
    async function plan(body) {
      asking = true
      failure = null
      done = ''
      unask(false)
      o.say(t('asking'))
      drawLow()
      sync()
      const n = turn
      const a = await whole({ type: 'structure.plan', profile, database: what.database, ...body })
      // The tab was started again meanwhile: marked production, or of another table
      if (n !== turn) return
      asking = false
      o.say('')
      if (!a.ok) {
        if (a.problem === 'changed') {
          await load(draftNow())
          if (offer === null) failure = { title: t('changedTitle') }
          keep()
        } else failure = { title: o.problem(a) }
        drawLow()
        sync()
        return
      }
      asked = a.value
      drawLow()
      sync()
      ui.low.lastElementChild?.scrollIntoView({ block: 'nearest' })
      asked.focus()
    }
    async function run() {
      const p = asked
      if (p === null) return
      asked = null
      const a = await call({ type: 'structure.act', view: o.viewId, planId: p.id })
      if (!a.ok) {
        failure = { title: o.problem(a) }
        drawLow()
        sync()
        return
      }
      follow({ jobId: a.jobId, what: p.what, total: p.statements.length, done: 0 })
    }
    function follow(j) {
      job = { ...j, since: Date.now() }
      clearInterval(clock)
      clock = setInterval(() => job?.show?.(), 1000)
      // The tab opened again after a restart of the page finds it by this
      what = { ...what, job: j.jobId }
      o.newPlace(what)
      draw()
      o.track(j.jobId, {
        kind: 'structure',
        progress: (m) => {
          if (job === null) return
          job.done = m.done
          job.show?.()
        },
        end: (m) => void ended(m),
        // Its end was posted while this page did not hear it: the Host code remembers the last ones
        lost: () => void status().then((s) => ended(s?.last?.jobId === j.jobId ? s.last : { state: 'failed', what: j.what, done: 0, total: j.total, unsure: true, table: what.table ?? null }))
      })
    }
    const status = async () => {
      const a = await call({ type: 'structure.status', profileId: profile.id, database: what.database, table: what.kind === 'database' ? null : (what.table ?? what.draft?.changes?.table?.name ?? null) })
      return a.ok ? a : null
    }
    async function ended(m) {
      clearInterval(clock)
      job = null
      const good = m.state === 'done'
      const { job: _job, draft, ...rest } = what
      what = good || draft === undefined ? rest : { ...rest, draft }
      if (good) {
        failure = null
        showMissing = false
        done = t(`done.${m.what}`, { n: m.total })
      } else failure = endOf(m)
      if (what.kind === 'database') {
        await readChoices()
        settings = { charset: choices.defaults.charset, collation: choices.defaults.collation }
        o.newPlace(what)
        draw()
        return
      }
      o.tell(profile.id, what.database)
      if (good && m.what === 'drop') {
        gone = t('done.drop', { table: what.table })
        done = ''
        d = null
        keepNow()
        draw()
        return
      }
      if (good && m.what === 'create') {
        const { id: _id, ...place } = what
        what = { ...place, kind: 'structure', table: m.table }
      } else if (m.what === 'create') {
        // Nothing was made: the draft stands as it was
        o.newPlace(what)
        draw()
        return
      } else if (typeof m.table === 'string') what = { ...what, table: m.table }
      const named = { title: t('tabTitle', { table: what.table }), hint: what.database }
      if (await load(good ? null : (draftNow() ?? what.draft ?? null), good ? null : (m.left ?? null))) keepNow(named)
      else {
        // What is drawn is no longer what is there
        if (good) d = null
        o.newPlace(what, named)
        draw()
      }
    }
    /** How a change that did not finish is told: how far it got, and the server's own words. */
    function endOf(m) {
      const some = m.done > 0
      const far = m.unsure === true ? t('end.unsure') : some ? t('end.some', { done: m.done, total: m.total }) : t('end.nothing')
      if (m.problem) return { title: o.problem({ problem: m.problem, detail: m.message ?? '' }), note: far }
      if (m.state === 'cancelled' || m.state === 'time') return { title: t(`end.${m.state}`), note: far }
      const f = m.failed
      return { title: f && f.number > 0 && m.total > 1 ? t('end.failedAt', { number: f.number }) : t('end.failed'), detail: f ? [f.text ? `${f.text};` : '', f.message].filter((x) => x).join('\n\n') : '', note: far }
    }

    // ---- The tab's start

    /** Starts on a connection that answers: what runs on it already, else what the tab is for, with the draft kept. */
    async function start(p, place) {
      if (ui === null) build()
      const { drop, long, ...rest } = place
      profile = p
      what = rest
      const kept = what.draft ?? null
      const n = ++turn
      if (asking) o.say('')
      asking = false
      d = gone = failure = asked = offer = settings = null
      picked = { columns: null, indexes: null, foreign: null }
      done = ''
      // A draft too long to keep is gone with the last start: said once
      lost = long === true
      reading = true
      draw()
      if (drop === true || lost) o.newPlace(what)
      const found = await status()
      if (n !== turn) return
      const running = found?.running ?? null
      const ending = what.job !== undefined && found?.last?.jobId === what.job ? found.last : null
      if (what.kind === 'structure' && running === null && ending === null) {
        const [read] = await Promise.all([load(kept), readChoices()])
        if (n !== turn) return
        // The lists came after the rows were drawn
        sync()
        if (read && drop === true) await askDrop()
        return
      }
      const a = await readChoices()
      if (n !== turn) return
      reading = false
      if (what.kind === 'database') settings = a.ok ? { charset: choices.defaults.charset, collation: choices.defaults.collation } : null
      else if (what.kind === 'newtable' && a.ok) d = held(newTable(kept?.changes ?? null))
      if (running !== null) return follow(running)
      if (ending !== null) return ended(ending)
      if (!a.ok) failure = { title: o.problem(a) }
      draw()
      if (d !== null && kept === null) ui.head.querySelector('input')?.focus()
    }

    return {
      /** Where the tab's connection stands: the first thing of its toolbar. */
      slot: () => {
        if (ui === null) build()
        return ui.bar
      },
      start,
      /** The connection as it is kept now: marked production meanwhile, the structure is only looked at from here on. */
      connection(p) {
        if (profile === null || what === null) return
        const other = profile.production !== p.production
        profile = p
        if (other) void start(p, what)
      },
      /** Asked for again in the sidebar: the drop's card comes up, and a tab whose table has another name now goes to the
       *  one asked for, unless something is being changed here. */
      async again(next) {
        if (job !== null || what === null || what.kind !== 'structure') return
        if (next.table === what.table && gone === null && d !== null) {
          if (next.drop === true) await askDrop()
          return
        }
        if (d !== null && S.changes(d) !== null) return
        o.newPlace(next, { title: t('tabTitle', { table: next.table }), hint: next.database })
        await start(profile, next)
      }
    }
  }

  globalThis.databaseExplorer.structureTab = { create }
})()
