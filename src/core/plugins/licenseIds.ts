// The license a plugin's package.json names, read the way `astera plugins validate` warns about it (PE-B part 3, spec
// validate). Not an SPDX parser: a short list of the common open source ids kept here, an expression of them joined by
// OR, AND or WITH, and npm's own forms. What it does not know is a warning, never a refusal; the official registry's
// own check (registry-validate --official) asks only that a license is named.

/** The common open source licenses by their SPDX id. An id outside it is warned about, not refused. */
export const KNOWN_LICENSE_IDS: ReadonlySet<string> = new Set([
  '0BSD',
  'AGPL-3.0-only',
  'AGPL-3.0-or-later',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'BSL-1.0',
  'CC0-1.0',
  'EPL-2.0',
  'GPL-2.0-only',
  'GPL-2.0-or-later',
  'GPL-3.0-only',
  'GPL-3.0-or-later',
  'ISC',
  'LGPL-2.1-only',
  'LGPL-2.1-or-later',
  'LGPL-3.0-only',
  'LGPL-3.0-or-later',
  'MIT',
  'MIT-0',
  'MPL-2.0',
  'Unlicense',
  'Zlib'
])

const KNOWN_LOWER = new Set([...KNOWN_LICENSE_IDS].map((id) => id.toLowerCase()))

/** What is wrong with a package.json's `license`: none named, one this list does not know, or nothing (null). SPDX ids
 *  match without regard to case; the id after WITH is an exception, not a license, and is not judged. */
export function licenseProblem(license: unknown): 'missing' | 'unknown' | null {
  if (license === undefined || license === null || (typeof license === 'string' && license.trim() === '')) return 'missing'
  if (typeof license !== 'string') return 'unknown'
  const text = license.trim()
  if (text === 'UNLICENSED' || /^SEE LICEN[CS]E IN \S/.test(text)) return null
  const tokens = text.replace(/[()]/g, ' ').split(/\s+/).filter((t) => t !== '')
  let afterWith = false
  let ids = 0
  for (const t of tokens) {
    const op = t.toUpperCase()
    if (op === 'OR' || op === 'AND') continue
    if (op === 'WITH') {
      afterWith = true
      continue
    }
    if (afterWith) {
      afterWith = false
      continue
    }
    ids++
    if (!t.startsWith('LicenseRef-') && !KNOWN_LOWER.has(t.toLowerCase())) return 'unknown'
  }
  return ids === 0 ? 'unknown' : null
}

/** Whether a plugin name is one the official registry keeps for Astera's own plugins: the @astera-app/ scope and the
 *  astera. prefix (the spec's form for official ids). */
export const reservedName = (name: string): boolean => name.startsWith('@astera-app/') || name.startsWith('astera.')
