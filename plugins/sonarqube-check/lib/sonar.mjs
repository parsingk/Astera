// @ts-check
// A small client for the parts of SonarQube's Web API the check reads: the server's version and edition, a project's
// analyses, whether a project exists, and the quality gate of one analysis. Every call is a GET (the check is read-only)
// with its own time limit, and every way a call fails becomes a SonarError whose sentence this module writes: the token is
// never in it, even when the server echoes it back, and the server's own words are kept only as data, cut short.

/** How long one call may take, in milliseconds, unless the caller says otherwise. */
export const CALL_TIMEOUT_MS = 20_000
/** How many analyses one search reads: the newest ones, enough to find the Task's commit among recent pushes. */
const ANALYSES_READ = 20
/** How much of the server's own explanation a sentence keeps. */
const SERVER_TEXT_MAX = 300
/** How much of one value from a successful answer (a version, a metric, a status) a sentence keeps. */
const SERVER_FIELD_MAX = 100
/** What stands in for the token wherever the server's words held it. */
const MASK = '••••'

/** @typedef {'unreachable' | 'timeout' | 'auth' | 'forbidden' | 'missing' | 'busy' | 'bad-answer' | 'http'} SonarErrorKind */
/** @typedef {{ key: string, date: string, revision?: string }} Analysis */
/** @typedef {{ status: string, metricKey: string, comparator: string, errorThreshold?: string, actualValue?: string }} GateCondition */
/** @typedef {{ status: string, conditions: GateCondition[] }} Gate */

/** A call to SonarQube that failed, said in a sentence without the token. */
export class SonarError extends Error {
  /**
   * @param {SonarErrorKind} kind
   * @param {string} message
   * @param {{ status?: number, retryAfterSeconds?: number }} [extra]
   */
  constructor(kind, message, extra = {}) {
    super(message)
    this.name = 'SonarError'
    /** @type {SonarErrorKind} */
    this.kind = kind
    /** @type {number | undefined} */
    this.status = extra.status
    /** @type {number | undefined} */
    this.retryAfterSeconds = extra.retryAfterSeconds
  }
}

const escapeRegExp = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * What replaces the token in the server's words: the token as written, as a URL would carry it (in either case of its
 * percent escapes), and as the Basic authorization header carries it.
 * @param {string} token
 * @returns {(text: string) => string}
 */
function masker(token) {
  if (token === '') return (text) => text
  const forms = [token, encodeURIComponent(token), Buffer.from(`${token}:`).toString('base64')]
  const pattern = new RegExp(forms.map(escapeRegExp).join('|'), 'gi')
  return (text) => text.replace(pattern, MASK)
}

/**
 * `Retry-After` in seconds, given as seconds or as an HTTP date; undefined when it is absent or unreadable.
 * @param {string | null} value
 * @param {number} nowMs
 */
function retryAfterOf(value, nowMs) {
  if (value === null) return undefined
  const v = value.trim()
  if (/^\d+$/.test(v)) return Number(v)
  const at = Date.parse(v)
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - nowMs) / 1000)) : undefined
}

const isObject = (/** @type {unknown} */ v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? v : undefined)

/**
 * @param {{ base: URL, token: string, fetch?: typeof fetch, signal?: AbortSignal, timeoutMs?: number }} o
 */
export function createSonar(o) {
  const doFetch = o.fetch ?? fetch
  const timeoutMs = o.timeoutMs ?? CALL_TIMEOUT_MS
  const mask = masker(o.token)
  /** @type {Record<string, string>} */
  const headers = { accept: 'application/json' }
  if (o.token !== '') headers.authorization = `Basic ${Buffer.from(`${o.token}:`).toString('base64')}`

  /**
   * A string from an answer SonarQube gave with 2xx (a version, a gate's status and conditions, a revision), as it may go
   * into a sentence or a finding: the token masked, on one line, cut short. A broken or hostile server's words never
   * carry the token or forge extra lines in the worker's repair request.
   * @param {string} text
   */
  function serverText(text) {
    const one = mask(text).replace(/\s+/g, ' ').trim()
    return one.length > SERVER_FIELD_MAX ? `${one.slice(0, SERVER_FIELD_MAX - 1)}…` : one
  }

  /**
   * The server's explanation in a JSON error body (`{ errors: [{ msg }] }`), the token masked, on one line, cut short;
   * '' when the body holds none. Any other body (an HTML page, a proxy's text) is never put in a sentence.
   * @param {string} body
   */
  function serverWords(body) {
    /** @type {unknown} */
    let data
    try {
      data = JSON.parse(body)
    } catch {
      return ''
    }
    if (!isObject(data) || !Array.isArray(/** @type {any} */ (data).errors)) return ''
    const msgs = /** @type {unknown[]} */ (/** @type {any} */ (data).errors).map((e) => (isObject(e) ? str(/** @type {any} */ (e).msg) : undefined)).filter((m) => m !== undefined)
    const text = mask(msgs.join('; ')).replace(/\s+/g, ' ').trim()
    return text.length > SERVER_TEXT_MAX ? `${text.slice(0, SERVER_TEXT_MAX - 1)}…` : text
  }

  /**
   * One GET under the server's base URL; the body as text when SonarQube answered 2xx, else a SonarError.
   * @param {string} path an API path without a leading slash, so it stays under a context path
   * @param {Record<string, string | undefined>} [params]
   * @returns {Promise<string>}
   */
  async function get(path, params = {}) {
    const url = new URL(path, o.base)
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v)
    const timer = AbortSignal.timeout(timeoutMs)
    /** @type {Response} */
    let res
    /** @type {string} */
    let body
    try {
      // A redirect is never followed: it would carry the request, token and all, wherever the server points
      res = await doFetch(url, { method: 'GET', headers, redirect: 'manual', signal: o.signal === undefined ? timer : AbortSignal.any([o.signal, timer]) })
      body = await res.text()
    } catch (e) {
      if (o.signal?.aborted === true) throw e
      if (timer.aborted) throw new SonarError('timeout', `SonarQube did not answer ${path} within ${timeoutMs / 1000} s`)
      const cause = /** @type {any} */ (e)?.cause
      const code = typeof cause?.code === 'string' ? cause.code : 'no connection'
      throw new SonarError('unreachable', `SonarQube at ${o.base.href} could not be reached (${code})`)
    }
    const status = res.status
    if (status >= 200 && status < 300) return body
    const words = serverWords(body)
    const more = words === '' ? '' : `: ${words}`
    if (status >= 300 && status < 400) {
      throw new SonarError('http', `SonarQube answered ${status} for ${path}, a redirect: check that the server URL setting names the server and its context path`, { status })
    }
    if (status === 401) {
      const what = o.token === '' ? 'SonarQube asks for a token' : 'SonarQube refused the token'
      throw new SonarError('auth', `${what} (401 on ${path}): check the Token setting${more}`, { status })
    }
    if (status === 403) throw new SonarError('forbidden', `SonarQube refused ${path} (403): the token may not browse this project${more}`, { status })
    if (status === 404) throw new SonarError('missing', `SonarQube answered 404 for ${path}${more}`, { status })
    if (status === 429 || status === 503) {
      throw new SonarError('busy', `SonarQube is busy (${status} on ${path})${more}`, { status, retryAfterSeconds: retryAfterOf(res.headers.get('retry-after'), Date.now()) })
    }
    throw new SonarError('http', `SonarQube answered ${status} for ${path}${more}`, { status })
  }

  /**
   * @param {string} path
   * @param {Record<string, string | undefined>} [params]
   * @returns {Promise<Record<string, unknown>>}
   */
  async function getJson(path, params) {
    const body = await get(path, params)
    try {
      const data = JSON.parse(body)
      if (isObject(data)) return data
    } catch {
      // said below
    }
    throw new SonarError('bad-answer', `SonarQube's answer to ${path} is not one the check can read`)
  }

  const badAnswer = (/** @type {string} */ path) => new SonarError('bad-answer', `SonarQube's answer to ${path} is not one the check can read`)

  return {
    /** The server's version, as `api/server/version` writes it. */
    async version() {
      /** @type {string} */
      let body
      try {
        body = await get('api/server/version')
      } catch (e) {
        // Every SonarQube answers this path, so a 404 means the URL names something else: most often a context path
        if (e instanceof SonarError && e.kind === 'missing') {
          throw new SonarError('http', 'SonarQube answered 404 for api/server/version: check that the server URL setting names the server and its context path', { status: 404 })
        }
        throw e
      }
      const v = serverText(body)
      if (v === '') throw badAnswer('api/server/version')
      return v
    },

    /** The server's edition, lowercased (`community`, `developer`, …); `community` when the server names none. */
    async edition() {
      const data = await getJson('api/navigation/global')
      const edition = str(data.edition)
      return edition === undefined || edition === '' ? 'community' : edition.toLowerCase()
    },

    /**
     * The project's newest analyses, newest first: on the branch when one is given, else on the main branch.
     * @param {string} project
     * @param {string} [branch]
     * @returns {Promise<Analysis[]>}
     */
    async analyses(project, branch) {
      const path = 'api/project_analyses/search'
      const data = await getJson(path, { project, ps: String(ANALYSES_READ), branch })
      if (!Array.isArray(data.analyses)) throw badAnswer(path)
      return data.analyses.map((a) => {
        if (!isObject(a) || str(a.key) === undefined || str(a.date) === undefined) throw badAnswer(path)
        /** @type {Analysis} */
        const analysis = { key: a.key, date: a.date }
        if (typeof a.revision === 'string' && a.revision !== '') analysis.revision = serverText(a.revision)
        return analysis
      })
    },

    /**
     * The name of the project's main branch, as the server keeps it; null when it names none.
     * @param {string} project
     * @returns {Promise<string | null>}
     */
    async mainBranch(project) {
      const path = 'api/project_branches/list'
      const data = await getJson(path, { project })
      if (!Array.isArray(data.branches)) throw badAnswer(path)
      const main = data.branches.find((b) => isObject(b) && b.isMain === true && typeof b.name === 'string' && b.name !== '')
      return main === undefined ? null : serverText(main.name)
    },

    /**
     * Whether SonarQube has the project (one the token may see).
     * @param {string} project
     */
    async projectExists(project) {
      try {
        await getJson('api/components/show', { component: project })
        return true
      } catch (e) {
        if (e instanceof SonarError && e.kind === 'missing') return false
        throw e
      }
    },

    /**
     * The quality gate of one analysis.
     * @param {string} analysisId
     * @returns {Promise<Gate>}
     */
    async gate(analysisId) {
      const path = 'api/qualitygates/project_status'
      const data = await getJson(path, { analysisId })
      const ps = data.projectStatus
      if (!isObject(ps) || str(/** @type {any} */ (ps).status) === undefined) throw badAnswer(path)
      const raw = /** @type {any} */ (ps).conditions
      if (raw !== undefined && !Array.isArray(raw)) throw badAnswer(path)
      /** @type {GateCondition[]} */
      const conditions = (raw ?? []).filter(isObject).map((/** @type {any} */ c) => {
        /** @type {GateCondition} */
        const condition = { status: serverText(str(c.status) ?? ''), metricKey: serverText(str(c.metricKey) ?? ''), comparator: serverText(str(c.comparator) ?? '') }
        if (str(c.errorThreshold) !== undefined) condition.errorThreshold = serverText(c.errorThreshold)
        if (str(c.actualValue) !== undefined) condition.actualValue = serverText(c.actualValue)
        return condition
      })
      return { status: serverText(/** @type {any} */ (ps).status), conditions }
    }
  }
}
