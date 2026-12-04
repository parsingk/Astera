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
