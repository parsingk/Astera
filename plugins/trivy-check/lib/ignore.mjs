// @ts-check
// The ignore policy (batch D design §11): the person's, not the Task's. Only the `.trivyignore.yaml` committed in the
// Task's base counts; an entry counts only with a `statement` (why the risk is accepted) and an `expired_at` not passed;
// entries the Task added or changed in its folder are named and never honoured. The file is read as the subset Trivy
// documents for vulnerabilities (a list of maps with `id`, `paths`, `purls`, `statement` and `expired_at`); a file with
// anything else (other sections, anchors, flow maps, block strings, other keys) is not read at all, so no entry of it
// counts. What is honoured is written back for Trivy as a temporary file.

/** @typedef {{ id: string, paths?: string[], purls?: string[], statement?: string, expiredAt?: string }} IgnoreEntry */

const KEYS = ['id', 'paths', 'purls', 'statement', 'expired_at']
const DATE = /^\d{4}-\d{2}-\d{2}/

/** A scalar as written: double-quoted (JSON's escapes), single-quoted ('' for '), or plain; null when it is not one this
 *  reader takes (an anchor, an alias, a tag, a flow collection, a block string). @param {string} raw @returns {string | null} */
function scalar(raw) {
  const s = raw.trim()
  if (s.startsWith('"')) {
    const end = s.lastIndexOf('"')
    if (end <= 0 || withoutComment(s.slice(end + 1)) !== '') return null
    try {
      const v = JSON.parse(s.slice(0, end + 1))
      return typeof v === 'string' ? v : null
    } catch {
      return null
    }
  }
  if (s.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'\s*(?:#.*)?$/.exec(s)
    return m ? m[1].replaceAll("''", "'") : null
  }
  if (s === '' || /^[&*!|>{[%@`]/.test(s)) return null
  const plain = withoutComment(s)
  return plain === '' ? null : plain
}

/** Text without a trailing ` # comment`, trimmed; a scan for the first blank before `#`, linear in the line's length
 *  (a pattern like /\s+#.*$/ takes quadratic time on a long run of blanks). @param {string} s */
function withoutComment(s) {
  const at = s.search(/\s#/)
  return (at < 0 ? s : s.slice(0, at)).trim()
}

/** The top-level sections Trivy's ignore file may have beside vulnerabilities, which this reader leaves aside. */
const OTHER_SECTIONS = ['misconfigurations', 'secrets', 'licenses']

/**
 * The vulnerabilities entries of a `.trivyignore.yaml`, or `ok: false` for a file this reader does not take.
 * @param {string} text
 * @returns {{ ok: true, entries: IgnoreEntry[] } | { ok: false }}
 */
export function parseIgnoreYaml(text) {
  const all = String(text)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l !== '' && !/^\s*#/.test(l))
  // The file's top-level sections: the vulnerabilities' lines are read, the other known sections' left aside
  /** @type {string[] | null} */
  let lines = null
  let section = ''
  for (const l of all) {
    const top = /^([a-z_]+):(.*)$/.exec(l)
    if (top) {
      section = top[1]
      const value = top[2].trim()
      if (section === 'vulnerabilities') {
        if (lines !== null || (value !== '' && value !== '[]')) return { ok: false }
        lines = value === '[]' ? [] : ['vulnerabilities:']
      } else if (!OTHER_SECTIONS.includes(section)) return { ok: false }
      continue
    }
    if (section === '') return { ok: false }
    if (section !== 'vulnerabilities') continue
    if (lines === null || (lines.length === 0 && l.trim() !== '')) return { ok: false }
    lines.push(l)
  }
  if (lines === null || lines.length <= 1) return { ok: true, entries: [] }
  /** @type {IgnoreEntry[]} */
  const entries = []
  /** @type {Record<string, unknown> | null} */
  let item = null
  let itemIndent = -1
  /** @type {string[] | null} the list a key opened */
  let list = null
  let listKeyIndent = -1
  const close = () => {
    if (item === null) return true
    if (typeof item.id !== 'string') return false
    const e = /** @type {IgnoreEntry} */ ({ id: item.id })
    if (Array.isArray(item.paths)) e.paths = /** @type {string[]} */ (item.paths)
    if (Array.isArray(item.purls)) e.purls = /** @type {string[]} */ (item.purls)
    if (typeof item.statement === 'string') e.statement = item.statement
    if (typeof item.expired_at === 'string') e.expiredAt = item.expired_at
    entries.push(e)
    return true
  }
  /** @param {string} pair @returns {boolean} */
  const keyValue = (pair) => {
    const m = /^([a-z_]+):(?:\s+(.*))?$/.exec(pair)
    if (!m || !KEYS.includes(m[1]) || item === null || m[1] in item) return false
    const key = m[1]
    if (m[2] === undefined || m[2] === '') {
      if (key !== 'paths' && key !== 'purls') return false
      list = []
      item[key] = list
      return true
    }
    if (key === 'paths' || key === 'purls') {
      if (m[2].trim() !== '[]') return false
      item[key] = []
      return true
    }
    const v = scalar(m[2])
    if (v === null || (key === 'expired_at' && !DATE.test(v))) return false
    item[key] = v
    list = null
    return true
  }
  for (const line of lines.slice(1)) {
    const indent = line.length - line.trimStart().length
    const body = line.trimStart()
    if (indent === 0 && !body.startsWith('- ')) return { ok: false }
    if (body.startsWith('- ')) {
      if (itemIndent === -1) itemIndent = indent
      if (indent === itemIndent) {
        if (!close()) return { ok: false }
        item = {}
        list = null
        listKeyIndent = indent + 2
        if (!keyValue(body.slice(2).trim())) return { ok: false }
        continue
      }
      // A value of the list the key above opened
      if (list === null || indent < listKeyIndent) return { ok: false }
      const v = scalar(body.slice(2))
      if (v === null) return { ok: false }
      const values = /** @type {string[]} */ (list)
      values.push(v)
      continue
    }
    if (item === null || indent !== itemIndent + 2) return { ok: false }
    if (!keyValue(body)) return { ok: false }
  }
  if (!close()) return { ok: false }
  return { ok: true, entries }
}

/** @param {IgnoreEntry} e */
const shapeOf = (e) => JSON.stringify([e.id, e.paths ?? null, e.purls ?? null, e.statement ?? null, e.expiredAt ?? null])

/**
 * What of the base's entries is honoured today, and what is not and why; the entries of the folder that are not the
 * base's (added or changed by the Task) are named and never honoured.
 * @param {IgnoreEntry[]} base
 * @param {IgnoreEntry[]} head
 * @param {string} today `YYYY-MM-DD`
 */
export function judgeIgnores(base, head, today) {
  /** @type {IgnoreEntry[]} */
  const honoured = []
  /** @type {string[]} */
  const unjustified = []
  /** @type {string[]} */
  const expired = []
  for (const e of base) {
    if (!e.statement || !e.expiredAt) unjustified.push(e.id)
    // Trivy counts an expiry date as passed from its first moment (midnight UTC): not honoured on the day itself
    else if (e.expiredAt.slice(0, 10) <= today) expired.push(e.id)
    else honoured.push(e)
  }
  const kept = new Set(base.map(shapeOf))
  const addedByTask = [...new Set(head.filter((e) => !kept.has(shapeOf(e))).map((e) => e.id))]
  return { honoured, unjustified, expired, addedByTask }
}

/**
 * Entries as a `.trivyignore.yaml` Trivy reads: every text double-quoted, a date plain.
 * @param {IgnoreEntry[]} entries
 */
export function writeIgnoreYaml(entries) {
  if (entries.length === 0) return 'vulnerabilities: []\n'
  const q = (/** @type {string} */ s) => JSON.stringify(s)
  const out = ['vulnerabilities:']
  for (const e of entries) {
    out.push(`  - id: ${q(e.id)}`)
    for (const key of /** @type {const} */ (['paths', 'purls'])) {
      const values = e[key]
      if (!values) continue
      if (values.length === 0) out.push(`    ${key}: []`)
      else out.push(`    ${key}:`, ...values.map((v) => `      - ${q(v)}`))
    }
    if (e.statement !== undefined) out.push(`    statement: ${q(e.statement)}`)
    if (e.expiredAt !== undefined) out.push(`    expired_at: ${/^\d{4}-\d{2}-\d{2}$/.test(e.expiredAt) ? e.expiredAt : q(e.expiredAt)}`)
  }
  return `${out.join('\n')}\n`
}
