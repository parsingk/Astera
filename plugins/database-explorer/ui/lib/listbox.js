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
      // A letter typed (a space too, inside a name being typed) jumps first
      if (typeof typed === 'string' && typed !== '' && key.length === 1) {
        const hit = jump(names, state.active, typed)
        return hit < 0 ? same : { open: false, active: hit, pick: true, close: false }
      }
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') return { open: true, active: usable ? state.active : first, pick: false, close: false }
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
      case ' ':
        // Inside a name being typed a space is one of its letters; otherwise it picks, as Enter does
        if (typeof typed === 'string' && typed !== '') {
          const hit = jump(names, state.active, typed)
          return hit < 0 ? same : { ...same, active: hit }
        }
        return { open: false, active: state.active, pick: usable, close: true }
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

  /**
   * Where a key moves the focus in a row of tabs (`vertical` false: Left and Right) or a menu (`vertical` true: Up and
   * Down): one item, around the ends; Home and End to the ends. -1 for any other key, or when no item has the focus.
   * @param {number} at the item with the focus, -1 for none
   * @param {number} count
   * @param {string} key
   * @param {boolean} vertical
   */
  function roveStep(at, count, key, vertical) {
    if (at < 0 || count === 0) return -1
    if (key === (vertical ? 'ArrowDown' : 'ArrowRight')) return (at + 1) % count
    if (key === (vertical ? 'ArrowUp' : 'ArrowLeft')) return (at - 1 + count) % count
    if (key === 'Home') return 0
    if (key === 'End') return count - 1
    return -1
  }

  /**
   * Wires roveStep to `container`: the arrows move the focus among its shown, enabled items matching `selector`, and
   * `onMove` hears the item reached (a tab is picked as it is reached, a radio checked).
   * @param {HTMLElement} container
   * @param {string} selector
   * @param {{ vertical: boolean, onMove?: (item: HTMLElement) => void }} o
   */
  function rove(container, selector, o) {
    container.addEventListener('keydown', (ev) => {
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return
      const items = [...container.querySelectorAll(selector)].filter((x) => !x.hidden && !x.disabled)
      const to = roveStep(items.indexOf(/** @type {HTMLElement} */ (document.activeElement)), items.length, ev.key, o.vertical)
      if (to < 0) return
      ev.preventDefault()
      items[to].focus()
      o.onMove?.(items[to])
    })
  }

  let lists = 0

  /**
   * Wires a trigger button and a list element: the list opens below the trigger, the keyboard moves through it, a click
   * or Enter picks, Escape or a click outside closes it, and the focus goes back to the trigger. `onOpen` hears each
   * drawing of the open list (to place it); `signal` lets go of the page when the trigger is thrown away.
   * @param {HTMLElement} trigger
   * @param {HTMLElement} list
   * @param {{ options: () => Array<{ label: string, extra?: Array<{ text: string, className: string }>, disabled?: boolean }>, selected: () => number, onPick: (i: number) => void, onOpen?: () => void, signal?: AbortSignal }} o
   */
  function attach(trigger, list, o) {
    if (!list.id) list.id = `listbox-${++lists}`
    // A select-only combobox: its name is its label, what it shows is its value, and it points at the option the
    // keyboard is on; the list carries the same name
    trigger.setAttribute('role', 'combobox')
    if (trigger.id) list.setAttribute('aria-labelledby', trigger.id)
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
      const opts = state.open ? o.options() : []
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
      if (state.open) o.onOpen?.()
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
      // Ctrl+C and the like are the page's shortcuts, not letters of a name
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return
      const now = Date.now()
      const recent = now - typedAt < 700
      const letter = ev.key.length === 1 && (ev.key !== ' ' || (recent && typed !== ''))
      if (letter) {
        typed = recent ? typed + ev.key : ev.key
        typedAt = now
      }
      const step = keyStep({ ...state, active: state.open ? state.active : o.selected(), count: o.options().length }, ev.key, labels(), letter ? typed : undefined)
      // The button's own click on Space would open or close the list again
      if (ev.key === ' ') ev.preventDefault()
      if (step.open === state.open && step.active === state.active && !step.pick && !step.close && ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return
      if (ev.key !== 'Tab') ev.preventDefault()
      state = { open: step.open, active: step.active, count: o.options().length }
      draw()
      if (step.close) trigger.focus()
      if (step.pick) o.onPick(step.active)
    })
    document.addEventListener('mousedown', (ev) => {
      if (state.open && !trigger.contains(/** @type {Node} */ (ev.target)) && !list.contains(/** @type {Node} */ (ev.target))) close()
    }, o.signal ? { signal: o.signal } : undefined)
    draw()
    return { refresh: draw, close }
  }

  ;(globalThis.databaseExplorer ??= {}).listbox = { keyStep, roveStep, rove, attach }
})()
