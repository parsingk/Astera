// An app-style listbox (plugin panel theme design) in place of a native <select>, whose list the OS draws in its own
// style, not the theme's. keyStep is the keyboard and holds no DOM; attach wires it to a trigger button and a list
// element on the page. Text goes in with textContent, never as HTML.
;(() => {
  /**
   * The next option that can be picked from `from` in `step` (1 or -1), or -1 when there is none.
   * @param {Array<string | null>} labels a disabled option is null
   * @param {number} from
   * @param {number} step
   */
  function enabledFrom(labels, from, step) {
    for (let i = from; i >= 0 && i < labels.length; i += step) if (labels[i] !== null) return i
    return -1
  }

  /**
   * What a key does to the box: `active` is the option the keyboard is on; `pick` says to take it; `close` says to shut
   * the list. `typed` is what the person typed in the last moment (the caller keeps it), for type-to-jump.
   * @param {{ open: boolean, active: number, count: number }} state
   * @param {string} key
   * @param {Array<string | null>} [labels]
   * @param {string} [typed]
   * @returns {{ open: boolean, active: number, pick: boolean, close: boolean }}
   */
  function keyStep(state, key, labels, typed) {
    const names = labels ?? Array.from({ length: state.count }, () => '')
    const first = enabledFrom(names, 0, 1)
    const last = enabledFrom(names, names.length - 1, -1)
    const same = { open: state.open, active: state.active, pick: false, close: false }
    const usable = state.active >= 0 && state.active < names.length && names[state.active] !== null
    if (!state.open) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') return { open: true, active: usable ? state.active : first, pick: false, close: false }
      if (typeof typed === 'string' && typed !== '' && key.length === 1) {
        const hit = jump(names, state.active, typed)
        return hit < 0 ? same : { open: false, active: hit, pick: true, close: false }
      }
      return same
    }
    switch (key) {
      case 'ArrowDown': {
        const next = enabledFrom(names, state.active + 1, 1)
        return { ...same, active: next < 0 ? state.active : next }
      }
      case 'ArrowUp': {
        const prev = enabledFrom(names, state.active - 1, -1)
        return { ...same, active: prev < 0 ? state.active : prev }
      }
      case 'Home':
        return { ...same, active: first }
      case 'End':
        return { ...same, active: last }
      case 'Enter':
        return { open: false, active: state.active, pick: usable, close: true }
      case 'Escape':
      case 'Tab':
        return { open: false, active: state.active, pick: false, close: true }
      default:
        if (typeof typed === 'string' && typed !== '' && key.length === 1) {
          const hit = jump(names, state.active, typed)
          return hit < 0 ? same : { ...same, active: hit }
        }
        return same
    }
  }

  /**
   * The option whose label starts with `typed` (case aside): from the one after `active` for one letter, so pressing it
   * again goes on to the next, and from `active` itself for more; around the end once; -1 when none does.
   * @param {Array<string | null>} names
   * @param {number} active
   * @param {string} typed
   */
  function jump(names, active, typed) {
    const want = typed.toLowerCase()
    const start = typed.length === 1 ? active + 1 : Math.max(active, 0)
    for (let k = 0; k < names.length; k++) {
      const i = (((start + k) % names.length) + names.length) % names.length
      const name = names[i]
      if (name !== null && name.toLowerCase().startsWith(want)) return i
    }
    return -1
  }

  let lists = 0

  /**
   * Wires a trigger button and a list element: the list opens below the trigger, the keyboard moves through it, a click
   * or Enter picks, Escape or a click outside closes it, and the focus goes back to the trigger.
   * @param {HTMLElement} trigger
   * @param {HTMLElement} list
   * @param {{ options: () => Array<{ label: string, extra?: Array<{ text: string, className: string }>, disabled?: boolean }>, selected: () => number, onPick: (i: number) => void }} o
   */
  function attach(trigger, list, o) {
    if (!list.id) list.id = `listbox-${++lists}`
    trigger.setAttribute('aria-haspopup', 'listbox')
    trigger.setAttribute('aria-expanded', 'false')
    trigger.setAttribute('aria-controls', list.id)
    list.setAttribute('role', 'listbox')
    list.hidden = true
    let state = { open: false, active: -1, count: 0 }
    let typed = ''
    let typedAt = 0
    const labels = () => o.options().map((x) => (x.disabled ? null : x.label))
    const draw = () => {
      const opts = o.options()
      state.count = opts.length
      list.replaceChildren(
        ...opts.map((x, i) => {
          const li = document.createElement('li')
          li.id = `${list.id}-${i}`
          li.className = 'opt' + (i === state.active ? ' active' : '')
          li.setAttribute('role', 'option')
          li.setAttribute('aria-selected', String(i === o.selected()))
          if (x.disabled) li.setAttribute('aria-disabled', 'true')
          const name = document.createElement('span')
          name.className = 'name'
          name.textContent = x.label
          li.append(name)
          for (const e of x.extra ?? []) {
            const span = document.createElement('span')
            span.className = e.className
            span.textContent = e.text
            li.append(span)
          }
          li.addEventListener('mousedown', (ev) => ev.preventDefault())
          li.addEventListener('click', () => {
            if (x.disabled) return
            close()
            o.onPick(i)
          })
          return li
        })
      )
      list.hidden = !state.open
      trigger.setAttribute('aria-expanded', String(state.open))
      if (state.open && state.active >= 0) {
        trigger.setAttribute('aria-activedescendant', `${list.id}-${state.active}`)
        list.children[state.active]?.scrollIntoView?.({ block: 'nearest' })
      } else trigger.removeAttribute('aria-activedescendant')
    }
    const open = () => {
      state = keyStep({ open: false, active: o.selected(), count: o.options().length }, 'ArrowDown', labels())
      draw()
    }
    const close = () => {
      if (!state.open) return
      state = { ...state, open: false }
      draw()
      trigger.focus()
    }
    trigger.addEventListener('click', () => (state.open ? close() : open()))
    trigger.addEventListener('keydown', (ev) => {
      const now = Date.now()
      if (ev.key.length === 1 && ev.key !== ' ') {
        typed = now - typedAt < 700 ? typed + ev.key : ev.key
        typedAt = now
      }
      const step = keyStep({ ...state, active: state.open ? state.active : o.selected(), count: o.options().length }, ev.key, labels(), ev.key.length === 1 && ev.key !== ' ' ? typed : undefined)
      if (step.open === state.open && step.active === state.active && !step.pick && !step.close && ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return
      if (ev.key !== 'Tab') ev.preventDefault()
      state = { open: step.open, active: step.active, count: o.options().length }
      draw()
      if (step.close) trigger.focus()
      if (step.pick) o.onPick(step.active)
    })
    document.addEventListener('mousedown', (ev) => {
      if (state.open && !trigger.contains(/** @type {Node} */ (ev.target)) && !list.contains(/** @type {Node} */ (ev.target))) close()
    })
    draw()
    return { refresh: draw, close }
  }

  ;(globalThis.databaseExplorer ??= {}).listbox = { keyStep, attach }
})()
