// @ts-check
// The completion check (batch C design §6): `plugin:@astera-app/gitlab-integration` in a Task's checks. The Task's folder
// is matched to a GitLab project (its origin remote, or the mapping the person set for the project), and only the pipeline
// GitLab ran for exactly the folder's HEAD decides: looked up by that sha, so a pipeline of any other commit never answers
// for it. A pass or a failure names the revision; a commit not on GitLab, a pipeline that never came, or a canceled,
// skipped or manual one goes to a person as unknown. Merged results pipelines (GitLab Premium) run on a merge commit, not
// the branch head, so they are not found here and end as unknown.
import { loadUi } from './ui.mjs'
import { displayRemote, matchConnection, parseRemote } from './remote.mjs'

const NO_PIPELINE_WAIT_MS = 10 * 60_000
const DIAGNOSTICS_MAX = 20
const PENDING_STATES = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'scheduled'])
const PERSON_STATES = new Set(['canceled', 'skipped', 'manual'])

/** @typedef {{ id: string, origin: string, basePath: string }} Conn */
/** @typedef {{ status: number, headers: Record<string, string>, text: string, json?: unknown }} Answer */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
const short = (/** @type {string} */ sha) => sha.slice(0, 7)

class CheckError extends Error {}

/**
 * @param {{
 *   connections: { list(): Promise<Conn[]>, request(c: Conn, r: { method: string, path: string, query?: Record<string, unknown> }): Promise<Answer> },
 *   mapping: (projectRoot: string) => Promise<{ connectionId: string, projectPath: string } | null>,
 *   git: { remote(root: string): Promise<string | null>, branch(root: string): Promise<string | null>, mainRoot(root: string): Promise<string> },
 *   now: () => number
 * }} d
 */
export function createCheck(d) {
  const { api } = loadUi()

  /** @param {Conn} c @param {{ method: string, path: string, query?: Record<string, unknown> }} r @param {boolean} [missingOk] */
  async function ask(c, r, missingOk = false) {
    const a = await d.connections.request(c, r)
    const k = api.classify(a.status, a.headers, d.now())
    if (k.kind === 'ok') return a
    if (k.kind === 'not-found' && missingOk) return null
    if (k.kind === 'auth') throw new CheckError(`GitLab refused the token of ${c.id}: change it in GitLab Integration's panel`)
    if (k.kind === 'forbidden') throw new CheckError(`GitLab answered 403: the token cannot see this project (it needs read_api)`)
    if (k.kind === 'not-found') throw new CheckError(`GitLab answered 404 for ${r.path}: the project is not there, or the token cannot see it`)
    throw new CheckError(`GitLab answered ${a.status}`)
  }

  return {
    /**
     * @param {{ workspace: { root: string, head?: string }, previous?: { pending: number, since: string, state?: string } }} input
     * @returns {Promise<import('@astera-app/plugin-sdk').CompletionCheckResult>}
     */
    async runCheck(input) {
      const head = input.workspace.head
      if (!head) return { status: 'unknown', summary: 'Astera gave no commit for this folder, so there is no pipeline to look for' }
      try {
        const root = input.workspace.root
        const remoteUrl = await d.git.remote(root)
        const mainRoot = await d.git.mainRoot(root)
        const found = matchConnection(remoteUrl ? parseRemote(remoteUrl) : null, await d.connections.list(), await d.mapping(mainRoot))
        if (!found) {
          return {
            status: 'unknown',
            summary:
              remoteUrl === null
                ? 'the folder has no origin remote: map the project to a GitLab project in GitLab Integration\'s panel'
                : `no GitLab connection matches the origin remote ${displayRemote(remoteUrl)}: add the GitLab in GitLab Integration's panel, or map the project`
          }
        }
        const c = found.connection
        const p = await ask(c, { method: 'GET', path: `/projects/${api.projectId(found.projectPath)}` })
        const pid = p && isObject(p.json) && typeof p.json.id === 'number' ? p.json.id : null
        if (pid === null) throw new CheckError(`GitLab sent no project for ${found.projectPath}`)
        const commit = await ask(c, { method: 'GET', path: `/projects/${pid}/repository/commits/${head}` }, true)
        if (commit === null) return { status: 'unknown', summary: `commit ${short(head)} is not on GitLab (${found.projectPath}) yet: push the branch, then check again` }
        const list = await ask(c, { method: 'GET', path: `/projects/${pid}/pipelines`, query: { sha: head, order_by: 'id', sort: 'desc', per_page: 1 } })
        const pipeline = list && Array.isArray(list.json) ? list.json.find((x) => isObject(x) && x.sha === head) : undefined
        if (!isObject(pipeline)) {
          let since = d.now()
          try {
            const s = input.previous?.state ? JSON.parse(input.previous.state) : null
            if (isObject(s) && typeof s.noPipelineSince === 'string' && !Number.isNaN(Date.parse(s.noPipelineSince))) since = Date.parse(s.noPipelineSince)
          } catch {
            since = d.now()
          }
          if (d.now() - since > NO_PIPELINE_WAIT_MS)
            return { status: 'unknown', summary: `no pipeline ran for commit ${short(head)} on GitLab (${found.projectPath}) in 10 minutes: GitLab may have no CI for it` }
          return {
            status: 'pending',
            summary: `waiting for GitLab to start a pipeline for commit ${short(head)}`,
            retryAfterSeconds: 30,
            state: JSON.stringify({ noPipelineSince: new Date(since).toISOString() })
          }
        }
        const status = String(pipeline.status)
        const link = typeof pipeline.web_url === 'string' ? { externalUrl: pipeline.web_url } : {}
        if (PENDING_STATES.has(status)) return { status: 'pending', summary: `pipeline #${pipeline.id} is ${status.replace(/_/g, ' ')}`, retryAfterSeconds: 15, ...link }
        if (PERSON_STATES.has(status))
          return { status: 'unknown', summary: `pipeline #${pipeline.id} for commit ${short(head)} is ${status}: a person decides whether the work passes`, ...link }
        const branch = await d.git.branch(root)
        let mr = ''
        if (branch) {
          const m = await ask(c, { method: 'GET', path: `/projects/${pid}/merge_requests`, query: { state: 'opened', source_branch: branch, per_page: 1 } }, true)
          const first = m && Array.isArray(m.json) ? m.json[0] : undefined
          if (isObject(first) && typeof first.iid === 'number') mr = ` Merge request !${first.iid}: ${typeof first.web_url === 'string' ? first.web_url : ''}`.trimEnd()
        }
        if (status === 'success') return { status: 'passed', summary: `pipeline #${pipeline.id} passed for commit ${short(head)}.${mr}`, revision: head, ...link }
        if (status === 'failed') {
          /** @type {{ message: string, severity: 'error' }[]} */
          let diagnostics = []
          const jobs = await ask(c, { method: 'GET', path: `/projects/${pid}/pipelines/${pipeline.id}/jobs`, query: { scope: ['failed'], per_page: 100 } }, true)
          for (const j of jobs && Array.isArray(jobs.json) ? jobs.json : [])
            if (isObject(j) && j.status === 'failed' && j.allow_failure !== true)
              diagnostics.push({ message: `${String(j.name)} (${String(j.stage)}) failed: ${typeof j.web_url === 'string' ? j.web_url : ''}`.trim(), severity: 'error' })
          if (diagnostics.length === 0) {
            const st = await ask(c, { method: 'GET', path: `/projects/${pid}/repository/commits/${head}/statuses`, query: { all: true, per_page: 100 } }, true)
            for (const x of st && Array.isArray(st.json) ? st.json : [])
              if (isObject(x) && x.status === 'failed')
                diagnostics.push({ message: [`${String(x.name)} failed:`, typeof x.description === 'string' ? x.description : '', typeof x.target_url === 'string' ? x.target_url : ''].filter((s) => s !== '').join(' '), severity: 'error' })
          }
          const total = diagnostics.length
          diagnostics = diagnostics.slice(0, DIAGNOSTICS_MAX)
          return {
            status: 'failed',
            summary: `pipeline #${pipeline.id} failed for commit ${short(head)}${total > 0 ? `: ${total} failed` : ''}.${mr}`,
            revision: head,
            ...(diagnostics.length > 0 ? { diagnostics } : {}),
            ...(total > diagnostics.length ? { diagnosticsTotal: total } : {}),
            ...link
          }
        }
        return { status: 'unknown', summary: `pipeline #${pipeline.id} is ${status}, which GitLab Integration does not know`, ...link }
      } catch (e) {
        return { status: 'error', summary: e instanceof CheckError ? e.message : `GitLab could not be asked: ${e instanceof Error ? e.message : String(e)}` }
      }
    }
  }
}
