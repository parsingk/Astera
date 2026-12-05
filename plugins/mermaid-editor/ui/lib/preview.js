// The Mermaid editor's preview rules (PE-01): Mermaid's strict settings, the size limit checked before Mermaid sees a
// source (Mermaid itself would draw an error diagram instead), a render's error read for its line, which render is the
// newest, and the zoom. A classic script with no DOM: tested in Node (test/preview.test.ts).
'use strict'
;(() => {
  const MAX_SOURCE = 50000

  /** What mermaid.initialize is given. Strict: labels are text, click actions and scripts are dropped. A render cannot
   *  be stopped once it starts, so the text and edge limits are the guard against a diagram that would hang the page.
   *  Not frozen: the panel hands Mermaid a copy, and Mermaid may write into what it is given. */
  const MERMAID_CONFIG = {
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    maxTextSize: MAX_SOURCE,
    maxEdges: 500,
    theme: 'dark',
    suppressErrorRendering: true
  }

  /** Umbra's values, for a page drawn where Astera hands it no theme (a browser, a test); the state colours are the same
   *  in every theme. */
  const FALLBACK = {
    '--astera-bg': '#0a0a0a',
    '--astera-panel': '#171717',
    '--astera-elevated': '#262626',
    '--astera-text': '#fafafa',
    '--astera-text-dim': '#a1a1a1',
    '--astera-text-faint': '#7c7c7c',
    '--astera-accent': '#4c7ef3',
    '--astera-info': '#5ac8e8',
    '--astera-ok': '#79c98f',
    '--astera-warn': '#d9a441',
    '--astera-danger': '#e5534b',
    '--astera-confirm': '#2f9e6e',
    '--astera-font-sans': 'system-ui, sans-serif'
  }

  const hex2 = (n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')

  /**
   * A colour as #rrggbb, which Mermaid's colour handling reads in every theme: a hex passes (short hex made long), an
   * rgba() is blended over `background` (Umbra's and Sirius's lines are rgba), and anything else reads as the background.
   * @param {string} value
   * @param {string} background #rrggbb
   */
  function solidColor(value, background) {
    const v = String(value).trim().toLowerCase()
    if (/^#[0-9a-f]{6}$/.test(v)) return v
    if (/^#[0-9a-f]{3}$/.test(v)) return '#' + v.slice(1).split('').map((c) => c + c).join('')
    const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(v)
    if (m === null) return background
    const a = m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4])))
    const bg = [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16))
    return '#' + [m[1], m[2], m[3]].map((c, i) => hex2(a * Number(c) + (1 - a) * bg[i])).join('')
  }

  /** `color` laid over `under` at `alpha` (both #rrggbb), as #rrggbb. */
  function mix(color, alpha, under) {
    const [a, b] = [color, under].map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)))
    return '#' + a.map((c, i) => hex2(alpha * c + (1 - alpha) * b[i])).join('')
  }

  /** Whether `color` (#rrggbb) is a dark ground: its relative luminance under a half. */
  function isDark(color) {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const s = parseInt(color.slice(i, i + 2), 16) / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5
  }

  /**
   * MERMAID_CONFIG with Mermaid's `base` theme coloured from the panel's theme variables (plugin panel theme design):
   * nodes on the raised surface with a faint border, text in the theme's text colour, lines in its dim text, the theme's
   * face. Mermaid derives the rest of a diagram's colours from a few, and on a dark ground that made ER rows, notes, pie
   * slices, git branches and timeline sections unreadable or invisible, so each is given: rows and labels on the panel and
   * the surface, notes in the warning colour laid low, and twelve series colours from the accent and the state colours
   * laid over the ground, strong enough to tell apart and light enough for the text on them. `read(name)` answers a
   * variable's value ('' when it has none).
   * @param {(name: string) => string} read
   */
  function themeConfig(read) {
    const get = (name) => {
      const v = String(read(name) ?? '').trim()
      return v === '' ? FALLBACK[name] : v
    }
    const bg = solidColor(get('--astera-bg'), FALLBACK['--astera-bg'])
    const solid = (name) => solidColor(get(name), bg)
    const dark = isDark(bg)
    const surface = solid('--astera-elevated')
    const panel = solid('--astera-panel')
    const text = solid('--astera-text')
    const faint = solid('--astera-text-faint')
    // Six colours of their own (a theme whose accent is a state colour has that one once), each laid over the ground at
    // two strengths: twelve series colours
    const bases = [...new Set(['--astera-accent', '--astera-info', '--astera-ok', '--astera-warn', '--astera-danger', '--astera-confirm', '--astera-text-dim'].map(solid))].slice(0, 6)
    const [strong, soft] = dark ? [0.55, 0.35] : [0.75, 0.5]
    const series = [strong, soft].flatMap((alpha) => bases.map((c) => mix(c, alpha, bg)))
    const each = (name, from, list) => Object.fromEntries(list.map((c, i) => [`${name}${i + from}`, c]))
    /** A theme colour laid low over the ground: a fill text stays readable on. */
    const tone = (name, alpha = soft) => mix(solid(name), alpha, bg)
    const dim = solid('--astera-text-dim')
    return {
      ...MERMAID_CONFIG,
      theme: 'base',
      themeVariables: {
        darkMode: dark,
        background: bg,
        primaryColor: surface,
        secondaryColor: panel,
        tertiaryColor: panel,
        primaryBorderColor: faint,
        secondaryBorderColor: faint,
        tertiaryBorderColor: faint,
        primaryTextColor: text,
        secondaryTextColor: text,
        tertiaryTextColor: text,
        textColor: text,
        lineColor: solid('--astera-text-dim'),
        fontFamily: get('--astera-font-sans'),
        // Labels on a line, and ER rows, on the panel and the surface
        labelBackground: panel,
        edgeLabelBackground: panel,
        relationLabelBackground: panel,
        rowOdd: panel,
        rowEven: surface,
        attributeBackgroundColorOdd: panel,
        attributeBackgroundColorEven: surface,
        noteBkgColor: mix(solid('--astera-warn'), 0.22, bg),
        noteBorderColor: mix(solid('--astera-warn'), 0.5, bg),
        noteTextColor: text,
        ...each('pie', 1, series),
        pieSectionTextColor: text,
        pieTitleTextColor: text,
        pieLegendTextColor: text,
        pieStrokeColor: bg,
        pieOuterStrokeColor: faint,
        pieOpacity: '1',
        ...each('cScale', 0, series),
        ...each('cScaleLabel', 0, series.map(() => text)),
        ...each('git', 0, series.slice(0, 8)),
        ...each('gitBranchLabel', 0, series.slice(0, 8).map(() => text)),
        xyChart: { plotColorPalette: series.join(',') },
        // Gantt: tasks on the surface, active, done and critical ones in the accent, the faint text and the danger
        // colour laid low; bands in the ground's own tones (Mermaid's own are white and light grey)
        taskBkgColor: surface,
        taskBorderColor: faint,
        taskTextColor: text,
        taskTextLightColor: text,
        taskTextDarkColor: text,
        taskTextOutsideColor: text,
        taskTextClickableColor: solid('--astera-accent'),
        activeTaskBkgColor: tone('--astera-accent'),
        activeTaskBorderColor: solid('--astera-accent'),
        doneTaskBkgColor: tone('--astera-text-faint'),
        doneTaskBorderColor: faint,
        critBkgColor: tone('--astera-danger'),
        critBorderColor: solid('--astera-danger'),
        sectionBkgColor: panel,
        altSectionBkgColor: bg,
        sectionBkgColor2: surface,
        excludeBkgColor: tone('--astera-text-faint', 0.15),
        gridColor: tone('--astera-text-faint', 0.5),
        todayLineColor: solid('--astera-danger'),
        vertLineColor: solid('--astera-info'),
        // Event modelling: each kind of frame its own colour laid low, its stroke at full strength
        emUiFill: surface,
        emUiStroke: faint,
        emProcessorFill: tone('--astera-accent'),
        emProcessorStroke: solid('--astera-accent'),
        emReadModelFill: tone('--astera-ok'),
        emReadModelStroke: solid('--astera-ok'),
        emCommandFill: tone('--astera-info'),
        emCommandStroke: solid('--astera-info'),
        emEventFill: tone('--astera-warn'),
        emEventStroke: solid('--astera-warn'),
        cynefin: {
          complexBg: tone('--astera-ok'),
          complicatedBg: tone('--astera-info'),
          chaoticBg: tone('--astera-danger'),
          clearBg: tone('--astera-warn'),
          confusionBg: tone('--astera-text-dim'),
          cliffColor: solid('--astera-danger')
        },
        archEdgeColor: dim,
        archEdgeArrowColor: dim,
        archGroupBorderColor: faint,
        radar: { graticuleColor: faint },
        wardley: { gridColor: tone('--astera-text-faint', 0.5), evolutionStroke: solid('--astera-danger') }
      }
    }
  }

  const ZOOM_STEPS = Object.freeze([0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3, 4])

  /** Whether a source may be drawn: not blank, and at most MAX_SOURCE characters. */
  function checkSource(source) {
    if (source.trim() === '') return { ok: false, reason: 'empty' }
    if (source.length > MAX_SOURCE) return { ok: false, reason: 'too-long' }
    return { ok: true }
  }

  /** What a failed render says: the edge limit, or a parse error with the line it names (null when none) and its first
   *  6 lines, at most 600 characters. */
  function errorOf(e) {
    // By its message, not instanceof: what a render throws need not be this page's Error
    const text = e !== null && typeof e === 'object' && typeof e.message === 'string' ? e.message : String(e)
    if (text.startsWith('Edge limit exceeded')) return { reason: 'edges' }
    const line = /\bline (\d+)/i.exec(text)
    return { reason: 'parse', line: line === null ? null : Number(line[1]), message: text.split('\n').slice(0, 6).join('\n').slice(0, 600) }
  }

  /** The source line (1-based) of the line Mermaid names in an error. Mermaid numbers the text it is left with after
   *  taking out front matter, `%%{…}%%` directives (each leaving one empty line), `%%` comment lines (with the blank
   *  lines right before them, as its pattern `^\s*%%(?!{)[^\n]+\n?` reads them) and the blank lines then at the top. A
   *  line past the last one (its report for a last line left open) is the last line that holds anything. */
  function fileLineOf(source, line) {
    const lines = source.replace(/\r\n?/g, '\n').split('\n')
    let i = 0
    if (/^-{3}\s*$/.test(lines[0])) {
      const end = lines.findIndex((l, k) => k > 0 && /^-{3}\s*$/.test(l))
      if (end > 0) i = end + 1
    }
    const kept = []
    for (; i < lines.length; i++) {
      if (/^\s*%%\{/.test(lines[i])) {
        let j = i
        while (j < lines.length - 1 && !lines[j].includes('}%%')) j++
        kept.push({ n: i + 1, blank: lines[j].slice(lines[j].indexOf('}%%') + 3).trim() === '' })
        i = j
      } else if (/^\s*%%(?!\{).+/.test(lines[i])) {
        while (kept.length > 0 && kept[kept.length - 1].blank) kept.pop()
      } else kept.push({ n: i + 1, blank: lines[i].trim() === '' })
    }
    while (kept.length > 0 && kept[0].blank) kept.shift()
    if (kept.length === 0) return 1
    let last = kept.length - 1
    while (last > 0 && kept[last].blank) last--
    const at = Math.max(1, line) - 1
    return kept[at > last ? last : at].n
  }

  /** Numbers each render; only the last one numbered is the latest, so a slow render that ends after a newer one is
   *  dropped rather than drawn over it. */
  function createLatest() {
    let last = 0
    return {
      next: () => ++last,
      isLatest: (n) => n === last
    }
  }

  /** The next zoom step above (1) or below (-1) `current`, staying at 50% and 400%. */
  function zoomStep(current, direction) {
    if (direction > 0) return ZOOM_STEPS.find((s) => s > current + 1e-9) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
    return [...ZOOM_STEPS].reverse().find((s) => s < current - 1e-9) ?? ZOOM_STEPS[0]
  }

  /** The scale that fits `content` in `box`, between 50% and 400%; 1 for a content with no size. */
  function fitScale(content, box) {
    if (!(content.width > 0) || !(content.height > 0)) return 1
    const scale = Math.min(box.width / content.width, box.height / content.height)
    return Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1], Math.max(ZOOM_STEPS[0], scale))
  }

  ;(globalThis.mermaidEditor ??= {}).preview = {
    MERMAID_CONFIG,
    solidColor,
    themeConfig,
    MAX_SOURCE,
    RENDER_DELAY_MS: 300,
    ZOOM_STEPS,
    checkSource,
    errorOf,
    fileLineOf,
    createLatest,
    zoomStep,
    fitScale
  }
})()
