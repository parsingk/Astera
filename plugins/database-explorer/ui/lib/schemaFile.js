// Export and import in the panel (schema export and import design): the file sent to the Host code in pieces that fit
// a call, the export's counts and suggested file name, the approval card's lines (what the file drops first, then what
// runs, what is skipped, what is refused), and the words for each way an import ends. A classic script with no DOM:
// tested in Node (test/schemaFile.test.ts).
'use strict'
;(() => {
  /** The most a piece of an uploaded file takes as JSON, well under the bridge's 64 KiB for a call. */
  const UPLOAD_BYTES = 40_000

  /**
   * `text` in pieces whose JSON is at most `maxBytes` (UTF-8), never splitting a surrogate pair; joined they are `text`.
   * @param {string} text
   * @param {number} [maxBytes]
   */
  function chunks(text, maxBytes = UPLOAD_BYTES) {
    if (text === '') return ['']
    const out = []
    let start = 0
    let bytes = 2
    let i = 0
    while (i < text.length) {
      const c = text.charCodeAt(i)
      let width = 3
      let units = 1
      if (c === 0x22 || c === 0x5c) width = 2
      else if (c < 0x20) width = c === 8 || c === 9 || c === 10 || c === 12 || c === 13 ? 2 : 6
      else if (c < 0x80) width = 1
      else if (c < 0x800) width = 2
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
        width = 4
        units = 2
      } else if (c >= 0xd800 && c <= 0xdfff) width = 6
      if (bytes + width > maxBytes && i > start) {
        out.push(text.slice(start, i))
        start = i
        bytes = 2
      }
      bytes += width
      i += units
    }
    out.push(text.slice(start))
    return out
  }

  /** @param {number} bytes */
  function sizeText(bytes) {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  /** The name Save offers: the connection's (as Save for agent makes it), "structure", the time in UTC. @param {string} name @param {Date} at */
  function suggestedName(name, at) {
    const slug = name.replace(/[^A-Za-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '') || 'db'
    const iso = at.toISOString()
    return `${slug}-structure-${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 16).replace(':', '')}.sql`
  }

  /** @param {(key: string, params?: object) => string} t @param {{ tables: number, views: number, routines: number, triggers: number }} counts @param {number} bytes */
  function countsLine(t, counts, bytes) {
    return t('exportCounts', { ...counts, size: sizeText(bytes) })
  }

  /**
   * The approval card's lines for a plan (lib/importPlan.mjs `Plan`).
   * @param {(key: string, params?: object) => string} t
   * @param {any} plan
   * @param {string} [lang]
   */
  function planView(t, plan, lang = 'en') {
    const num = (/** @type {number} */ n) => Number(n).toLocaleString(lang)
    const mine = plan.kind === 'mysql' ? plan.target.database : plan.target.schema
    const drops = plan.drops.map((/** @type {any} */ d) =>
      [
        d.schema === mine ? d.table : `${d.schema}.${d.table}`,
        d.what === 'column' ? t('dropColumn', { column: d.column }) : d.what === 'partition' ? t('dropPartition', { partition: d.partition }) : null,
        d.rows === null ? t('dropRowsUnknown') : t('dropRows', { n: num(d.rows) }),
        d.cascade ? t('dropCascade') : null
      ]
        .filter((x) => x !== null)
        .join(' · ')
    )
    const more = plan.refusedCount - plan.refused.length
    return {
      title: t('importRunOn', { file: plan.fileName, name: plan.profileName }),
      drops,
      counts: t('importCounts', { n: plan.total, list: plan.counts.map((/** @type {[string, number]} */ [k, n]) => `${k} ${n}`).join(', ') }),
      skipped: plan.skipped.length > 0 ? t('importSkipped', { list: plan.skipped.map((/** @type {[string, number]} */ [w, n]) => `${t(`skip.${w}`)} ${n}`).join(', ') }) : null,
      definers: plan.definers > 0 ? t('importDefiners', { n: plan.definers }) : null,
      refused: plan.refused.map((/** @type {any} */ r) => ({ line: t('refusedLine', { line: r.line }), head: r.head, why: t(`refused.${r.why}`) })),
      refusedMore: more > 0 ? t('refusedMore', { n: more }) : null,
      others: plan.others.length > 0 ? t('importOthers', { list: plan.others.join(', ') }) : null,
      tooMany: plan.tooMany ? t('importTooMany') : null,
      note: t(plan.kind === 'mysql' ? 'importNoteMysql' : 'importNotePostgres')
    }
  }

  /** Run's label: what it drops, when it drops tables. @param {(key: string, params?: object) => string} t @param {{ dropTables: number }} plan */
  function runLabel(t, plan) {
    return plan.dropTables > 0 ? t('importRunDrop', { n: plan.dropTables }) : t('importRun')
  }

  /**
   * The words for an import as it stands (its record from import.status, or its job's end with the kind and file).
   * @param {(key: string, params?: object) => string} t
   * @param {{ state: string, kind: string, fileName: string, total: number, done: number | null, running: number | null, failed?: { number: number, line: number, text: string, message: string } | null }} e
   * @returns {{ lines: string[], failed: { head: string, text: string, message: string } | null, rest: boolean, restFrom: number | null, tone: 'run' | 'ok' | 'warn' | 'err' }}
   */
  function endView(t, e) {
    const v = words(t, e)
    // The statement the rest starts at: the one that failed, or the one after the last that ran (as import.rest cuts it)
    const f = e.failed ?? null
    return { ...v, restFrom: v.rest ? (f !== null && f.number > 0 ? f.number : /** @type {number} */ (e.done) + 1) : null }
  }
  /** @param {(key: string, params?: object) => string} t @param {Parameters<typeof endView>[1]} e */
  function words(t, e) {
    const mysql = e.kind === 'mysql'
    const done = e.done
    const left = done === null ? null : e.total - done
    const counts = { done, left }
    const restLeft = mysql && left !== null && left > 0
    if (e.state === 'running') return { lines: [t('importProgress', { done, total: e.total })], failed: null, rest: false, tone: 'run' }
    if (e.state === 'done') return { lines: [t('importDone', { file: e.fileName, total: e.total })], failed: null, rest: false, tone: 'ok' }
    if (e.state === 'failed') {
      const f = e.failed ?? null
      const failed = f === null ? null : { head: t('importServerSaid'), text: f.text, message: f.message }
      if (f === null || f.number === 0) return { lines: [t('importFailedStart')], failed, rest: false, tone: 'err' }
      if (mysql) return { lines: [t('importFailedMysql', { number: f.number, line: f.line, ...counts })], failed, rest: restLeft, tone: 'err' }
      return { lines: [t('importFailedPostgres', { number: f.number, line: f.line })], failed, rest: false, tone: 'err' }
    }
    if (e.state === 'cancelled') return { lines: [mysql ? t('importCancelledMysql', counts) : t('importCancelledPostgres')], failed: null, rest: restLeft, tone: 'warn' }
    if (e.state === 'time') return { lines: [mysql ? t('importTimeMysql', counts) : t('importTimePostgres')], failed: null, rest: restLeft, tone: 'warn' }
    // Stopped when the plugin stopped
    if (!mysql) return { lines: [t('importStoppedPostgres')], failed: null, rest: false, tone: 'warn' }
    if (done === null) return { lines: [t('importStoppedUnknown')], failed: null, rest: false, tone: 'warn' }
    const lines = [t('importStoppedMysql', counts), ...(e.running !== null ? [t('importStoppedRunning', { number: e.running })] : [])]
    return { lines, failed: null, rest: restLeft, tone: 'warn' }
  }

  ;(globalThis.databaseExplorer ??= {}).schemaFile = { UPLOAD_BYTES, chunks, sizeText, suggestedName, countsLine, planView, runLabel, endView }
})()
