// Jira Integration's panel models (batch D design §7): what a watch row says and which filters it has, which other
// projects have proposals, a refusal in words, how long a card has left, how a report card is drawn and the comment the
// panel prefills from its evidence in the person's language. A classic script with no DOM: tested in Node (test/view.test.ts).
'use strict'
;(() => {
  const ERROR_KEYS = {
    auth: 'errAuth',
    forbidden: 'errForbidden',
    'not-found': 'errNotFound',
    rate: 'errRate',
    recheck: 'errRecheck',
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

  const ASSIGNEE_KEYS = { me: 'assigneeMe', unassigned: 'assigneeUnassigned' }

  /** A watch's filters in one line: its labels (or any), its assignee, its types and status categories. */
  function filterLine(w, t) {
    const parts = [Array.isArray(w.labels) && w.labels.length > 0 ? w.labels.join(', ') : t('anyLabel')]
    if (ASSIGNEE_KEYS[w.assignee]) parts.push(t(ASSIGNEE_KEYS[w.assignee]))
    if (Array.isArray(w.types) && w.types.length > 0) parts.push(w.types.join(', '))
    if (Array.isArray(w.statusCategories) && w.statusCategories.length > 0) parts.push(w.statusCategories.join(', '))
    return parts.join(' · ')
  }

  /** The other projects with proposals, by folder name and count, for the panel of a project with none. */
  function elsewhereLine(list, t) {
    if (!Array.isArray(list) || list.length === 0) return null
    const name = (root) => String(root).split(/[\\/]/).filter((x) => x !== '').pop() ?? String(root)
    return t('elsewhere', { list: list.map((x) => `${name(x.projectRoot)} ${x.count}`).join(', ') })
  }

  /** The Host's plain codes, beside its `p…` problems, which are text keys already. */
  const CODE_KEYS = { gone: 'pGone', 'read-only': 'pReadOnly', failed: 'pFailed' }
  const PROBLEMS = [
    'pNotHttps', 'pCredentials', 'pQueryOrHash', 'pNotAUrl', 'pBadEmail', 'pBadLabel', 'pBadSecret', 'pTooMany', 'pNoConnection', 'pNoCloudId', 'pNotCloud',
    'pCustomDomain', 'pAuth', 'pUnexpected', 'pUnreachable', 'pNoProject', 'pBadProject', 'pBadFilter', 'pBadInterval', 'pExists', 'pNotGranted', 'pReadOnly',
    'pGone', 'pEmpty', 'pTooLong', 'pFailed', 'pAgentsNeedSending', 'pNotChecked', 'pEmailTooLong'
  ]

  /** A refusal's code in the panel's words, or the code as it came when the panel has none for it. */
  const problemText = (code, t) => {
    const key = CODE_KEYS[code] ?? (PROBLEMS.includes(code) ? code : null)
    return key ? t(key) : String(code)
  }

  /** Astera's refusals of the token window (`BUSY: …` reads BUSY), in the panel's words; null for any other error. */
  const BRIDGE_KEYS = { BUSY: 'pBusy', NOT_ANSWERED: 'pNotAnswered', REFUSED: 'pRefused' }
  const bridgeProblem = (e, t) => {
    const message = e !== null && typeof e === 'object' && typeof e.message === 'string' ? e.message : ''
    const code = /^([A-Z][A-Z0-9_]+):/.exec(message)?.[1]
    return code !== undefined && BRIDGE_KEYS[code] ? t(BRIDGE_KEYS[code]) : null
  }

  /** Whole minutes a card has left, at least 0. */
  const minutesLeft = (expiresAt, now) => Math.max(0, Math.ceil((expiresAt - now) / 60_000))

  /** How a report card is drawn: green for a Run that completed, red for one that failed. */
  const outcomeTone = (outcome) => (outcome === 'completed' ? 'ok' : 'err')

  const TASK_KEYS = {
    completed: 'tsCompleted',
    failed: 'tsFailed',
    blocked: 'tsBlocked',
    pending: 'tsWaiting',
    ready: 'tsWaiting',
    dispatched: 'tsWorking',
    validating: 'tsWorking',
    reviewing: 'tsWorking'
  }

  /** The comment a report card starts with: the Job, its Run's outcome, each Task, the commit and the pull request. */
  function reportComment(e, t) {
    const lines = [t('rcHead', { title: e.jobTitle, n: e.ordinal, outcome: t(e.outcome === 'completed' ? 'rcCompleted' : 'rcFailed') })]
    for (const task of Array.isArray(e.tasks) ? e.tasks : []) lines.push(`- ${task.title}: ${t(TASK_KEYS[task.status] ?? 'tsWorking')}`)
    if (typeof e.head === 'string' && e.head !== '') lines.push(t('rcCommit', { sha: e.head.slice(0, 7) }))
    if (typeof e.prUrl === 'string' && e.prUrl !== '') lines.push(t('rcPr', { url: e.prUrl }))
    return lines.join('\n')
  }

  ;(globalThis.jira ??= {}).view = { watchStatus, filterLine, elsewhereLine, problemText, bridgeProblem, minutesLeft, outcomeTone, reportComment }
})()
