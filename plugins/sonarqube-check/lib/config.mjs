// @ts-check
// The SonarQube check's rules: which server URL it takes, the project key a sonar-project.properties names, and how long
// it waits between asks while SonarQube has no analysis of the Task's commit yet.

/** The first wait, in seconds; each later one is twice the one before. */
export const WAIT_FIRST_S = 15
/** The longest wait, in seconds. */
export const WAIT_MAX_S = 120
/** How long Astera keeps asking in one round, in seconds: a wait that would end past it is never asked for. */
export const ROUND_S = 1800

/** http is taken only for a server on this computer: a token sent over plain http anywhere else can be read on the way. */
const isLoopback = (/** @type {string} */ host) => host === 'localhost' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)

/**
 * The server's base URL, ending with `/` so API paths resolve under a context path (`https://ci.example/sonar/`), or why
 * the setting cannot be used.
 * @param {unknown} url
 * @returns {{ ok: true, base: URL } | { ok: false, reason: string }}
 */
export function serverBase(url) {
  if (typeof url !== 'string' || url.trim() === '') return { ok: false, reason: "Set the SonarQube server URL in the plugin's settings" }
  /** @type {URL} */
  let u
  try {
    u = new URL(url.trim())
  } catch {
    return { ok: false, reason: 'The server URL setting is not a URL' }
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(u.hostname))) {
    return { ok: false, reason: 'The server URL must use https (http only for a server on this computer)' }
  }
  if (u.username !== '' || u.password !== '') return { ok: false, reason: 'The server URL must not hold a user name or password: put the token in the Token setting' }
  if (u.search !== '' || u.hash !== '') return { ok: false, reason: 'The server URL must not hold a query or a fragment' }
  if (!u.pathname.endsWith('/')) u.pathname = `${u.pathname}/`
  return { ok: true, base: u }
}

/**
 * The `sonar.projectKey` a sonar-project.properties names, read as a Java properties file is: comment lines start with
 * `#` or `!`, the key ends at the first `=`, `:` or white space, and a later line wins. null when it names none.
 * @param {string} properties
 * @returns {string | null}
 */
export function projectKeyOf(properties) {
  /** @type {string | null} */
  let key = null
  for (const raw of properties.replace(/^﻿/, '').split(/\r\n|\r|\n/)) {
    const line = raw.replace(/^[ \t\f]+/, '')
    if (line === '' || line.startsWith('#') || line.startsWith('!')) continue
    const m = /^([^=:\s]+)[ \t\f]*[=:]?[ \t\f]*(.*)$/.exec(line)
    if (m === null || m[1] !== 'sonar.projectKey') continue
    const value = m[2].trim()
    key = value === '' ? null : value
  }
  return key
}

/**
 * How long to wait before the next ask, from how many asks of this round have been pending and when the round started,
 * or that the next wait would end past the round's 30 minutes. Without a previous answer, or with a `since` it cannot
 * read, no time counts as gone: a Host that restarted starts the waiting over.
 * @param {{ pending: number, since: string } | undefined} previous
 * @param {number} nowMs
 * @returns {{ wait: number } | { giveUp: true }}
 */
export function pendingWait(previous, nowMs) {
  const pending = previous !== undefined && Number.isInteger(previous.pending) && previous.pending > 0 ? previous.pending : 0
  const wait = Math.min(WAIT_FIRST_S * 2 ** Math.min(pending, 10), WAIT_MAX_S)
  const since = previous === undefined ? Number.NaN : Date.parse(previous.since)
  const elapsed = Number.isFinite(since) ? Math.max(0, (nowMs - since) / 1000) : 0
  return elapsed + wait >= ROUND_S ? { giveUp: true } : { wait }
}
