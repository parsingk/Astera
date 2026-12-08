// GitLab Integration's panel models (batch C design §7): what a watch row says, what a token's scopes allow, which other
// projects have proposals, how a pipeline status is drawn and how long a card has left. A classic script with no DOM:
// tested in Node (test/view.test.ts).
'use strict'
;(() => {
  const ERROR_KEYS = {
    auth: 'errAuth',
    forbidden: 'errForbidden',
    'not-found': 'errNotFound',
    rate: 'errRate',
    server: 'errServer',
    network: 'errNetwork',
    'no-connection': 'errNoConnection'
  }

  /** A watch row's last check: `tone` ok, err or idle, and its words. `when` formats an ISO time for the person. */
  function watchStatus(row, t, when) {
    if (row.error) return { tone: 'err', text: `${t(ERROR_KEYS[row.error.kind] ?? 'errOther')}${row.error.at ? ` (${when(row.error.at)})` : ''}`, paused: row.paused === true }
    if (row.lastPollAt) return { tone: 'ok', text: t('checkedAt', { time: when(row.lastPollAt) }), paused: false }
    return { tone: 'idle', text: t('neverChecked'), paused: false }
  }

  /** What a token's scopes allow: null when GitLab did not say (older than 16.0, or the call refused). */
  function scopeLine(scopes, t) {
    if (!Array.isArray(scopes)) return { scopes: t('unknown'), can: t('canUnknown') }
    const shown = scopes.length > 0 ? scopes.join(', ') : t('unknown')
    return { scopes: shown, can: scopes.includes('api') ? t('canAll') : t('canRead') }
  }

  /** The other projects with proposals, by folder name and count, for the panel of a project with none. */
  function elsewhereLine(list, t) {
    if (!Array.isArray(list) || list.length === 0) return null
    const name = (root) => String(root).split(/[\\/]/).filter((x) => x !== '').pop() ?? String(root)
    return t('elsewhere', { list: list.map((x) => `${name(x.projectRoot)} ${x.count}`).join(', ') })
  }

  /** How a pipeline status is drawn: ok, err, run or idle. */
  function pipelineTone(status) {
    if (status === 'success') return 'ok'
    if (status === 'failed') return 'err'
    if (['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'scheduled'].includes(status)) return 'run'
    return 'idle'
  }

  const PROBLEM_KEYS = {
    'not-https': 'pNotHttps',
    credentials: 'pCredentials',
    'query-or-hash': 'pQueryOrHash',
    'not-a-url': 'pNotAUrl',
    'bad-label': 'pBadLabel',
    'bad-secret': 'pBadSecret',
    'no-project': 'pNoProject',
    'no-connection': 'pNoConnection',
    'bad-project': 'pBadProject',
    'bad-interval': 'pBadInterval',
    'too-many': 'pTooMany',
    exists: 'pExists',
    'not-granted': 'pNotGranted',
    'read-only': 'pReadOnly',
    gone: 'pGone'
  }

  /** A refusal's code in the panel's words, or the code as it came when the panel has none for it. */
  const problemText = (code, t) => (PROBLEM_KEYS[code] ? t(PROBLEM_KEYS[code]) : String(code))

  /** Astera's refusals of the token window (`BUSY: …` reads BUSY), in the panel's words; null for any other error. */
  const BRIDGE_KEYS = { BUSY: 'pBusy', NOT_ANSWERED: 'pNotAnswered', REFUSED: 'pRefused' }
  const bridgeProblem = (e, t) => {
    const message = e !== null && typeof e === 'object' && typeof e.message === 'string' ? e.message : ''
    const code = /^([A-Z][A-Z0-9_]+):/.exec(message)?.[1]
    return code !== undefined && BRIDGE_KEYS[code] ? t(BRIDGE_KEYS[code]) : null
  }

  /** Whole minutes a card has left, at least 0. */
  const minutesLeft = (expiresAt, now) => Math.max(0, Math.ceil((expiresAt - now) / 60_000))

  ;(globalThis.gitlab ??= {}).view = { watchStatus, scopeLine, elsewhereLine, pipelineTone, minutesLeft, problemText, bridgeProblem }
})()
