// @ts-check
// The SonarQube check: it waits for SonarQube's analysis of the Task's commit and answers that analysis's quality gate.
// It never scans and never changes anything in SonarQube: the project's CI (or the person) analyses the pushed commit,
// and this only reads. Each answer that judges the code names the commit it judged (`revision`), so Astera's own rule
// applies: a result for other code never lets a Task pass.

import path from 'node:path'
import { pendingWait, projectKeyOf, serverBase } from './config.mjs'
import { SonarError, createSonar } from './sonar.mjs'

/** @typedef {import('@astera-app/plugin-sdk').CompletionCheckInput} CompletionCheckInput */
/** @typedef {import('@astera-app/plugin-sdk').CompletionCheckResult} CompletionCheckResult */
/** @typedef {import('@astera-app/plugin-sdk').CompletionCheckDiagnostic} CompletionCheckDiagnostic */
/** @typedef {import('./sonar.mjs').Gate} Gate */
/** @typedef {import('./sonar.mjs').GateCondition} GateCondition */

/** Astera keeps the first 20 findings of an answer; the rest are counted in `diagnosticsTotal`. */
const FINDINGS_MAX = 20
/** The wait Astera keeps a `pending` answer's `retryAfterSeconds` within. */
const RETRY_MIN_S = 5
const RETRY_MAX_S = 120

const short = (/** @type {string} */ sha) => sha.slice(0, 7)
const count = (/** @type {number} */ n, /** @type {string} */ thing) => `${n} ${thing}${n === 1 ? '' : 's'}`

/** How a condition's comparator reads as what the gate needs (`GT` fails above the threshold). */
const NEEDS = /** @type {Record<string, string>} */ ({ GT: 'at most', LT: 'at least', EQ: 'other than', NE: 'equal to' })

/** A failing condition as a finding: the metric, its value and what the gate needs. */
function conditionFinding(/** @type {GateCondition} */ c) {
  const value = c.actualValue ?? 'not measured'
  const needs = c.errorThreshold === undefined ? '' : `; the gate needs it ${NEEDS[c.comparator] ?? c.comparator} ${c.errorThreshold}`
  return /** @type {CompletionCheckDiagnostic} */ ({ message: `${c.metricKey} is ${value}${needs}`, severity: 'error' })
}

/**
 * The answer for one analysis's quality gate.
 * @param {Gate} gate
 * @param {{ warnFails: boolean, revision: string, url: string, where: string, version: string }} o
 * @returns {CompletionCheckResult}
 */
export function gateAnswer(gate, o) {
  const judged = { revision: o.revision, externalUrl: o.url }
  const at = `${short(o.revision)} on ${o.where}`
  const server = `SonarQube ${o.version}`
  switch (gate.status) {
    case 'OK':
      return { status: 'passed', summary: `${server}: the quality gate passed for ${at}`, ...judged }
    case 'ERROR': {
      const findings = gate.conditions.filter((c) => c.status === 'ERROR').map(conditionFinding)
      const notMet = findings.length === 0 ? '' : `, ${count(findings.length, 'condition')} not met`
      return {
        status: 'failed',
        summary: `${server}: the quality gate failed for ${at}${notMet}`,
        diagnostics: findings.slice(0, FINDINGS_MAX),
        ...(findings.length > FINDINGS_MAX ? { diagnosticsTotal: findings.length } : {}),
        ...judged
      }
    }
    case 'WARN': {
      if (!o.warnFails) return { status: 'passed', summary: `${server}: the quality gate passed for ${at} (passed with a warning: WARN)`, ...judged }
      const findings = gate.conditions
        .filter((c) => c.status === 'WARN')
        .map((c) => /** @type {CompletionCheckDiagnostic} */ ({ message: `${c.metricKey} is ${c.actualValue ?? 'not measured'}, which the gate warns about`, severity: 'warning' }))
      return {
        status: 'failed',
        summary: `${server}: the quality gate answered WARN for ${at}, and the Fail on WARN setting is on`,
        diagnostics: findings.slice(0, FINDINGS_MAX),
        ...(findings.length > FINDINGS_MAX ? { diagnosticsTotal: findings.length } : {}),
        ...judged
      }
    }
    case 'NONE':
      return { status: 'unknown', summary: `${server}: the project has no quality gate, so ${at} cannot be judged`, ...judged }
    default:
      return { status: 'unknown', summary: `${server} answered quality gate status ${gate.status.slice(0, 40)} for ${at}`, ...judged }
  }
}

/**
 * On Community edition, which analyses the main branch only: why an analysis of a folder on another branch may never
 * come, said from the first wait. The note names the main branch as the server keeps it, and is left out when the folder
 * is on it. A server that cannot name its main branch (an older one) gets the note only when the check gives up, as the
 * folder may well be on that branch.
 * @param {ReturnType<typeof createSonar>} sonar
 * @param {string} key
 * @param {string | null} folderBranch
 * @param {boolean} givingUp
 * @returns {Promise<string>}
 */
async function communityNote(sonar, key, folderBranch, givingUp) {
  if (folderBranch === null) return ''
  /** @type {string | null} */
  let main
  try {
    main = await sonar.mainBranch(key)
  } catch (e) {
    if (!(e instanceof SonarError)) throw e
    main = null
  }
  if (main === folderBranch) return ''
  if (main !== null) return `Community edition analyses only the main branch, ${main}, and this folder is on ${folderBranch}`
  return givingUp ? `Community edition analyses only the main branch, and this folder is on ${folderBranch}` : ''
}

/**
 * One ask of the check.
 * @param {CompletionCheckInput} input
 * @param {{ settings: Readonly<Record<string, string | number | boolean>>, fetch?: typeof fetch, readFile: (p: string) => Promise<string>, branchOf: (root: string) => Promise<string | null>, now: () => number, signal?: AbortSignal, timeoutMs?: number }} deps
 * @returns {Promise<CompletionCheckResult>}
 */
export async function runSonarCheck(input, deps) {
  const s = deps.settings
  const server = serverBase(s.serverUrl)
  if (!server.ok) return { status: 'error', summary: server.reason }
  const head = input.workspace.head
  if (typeof head !== 'string' || head === '') return { status: 'unknown', summary: 'Astera could not read the commit of this folder, so there is no analysis to look for' }
  const root = input.workspace.root

  // The project's own file names its SonarQube project; the setting is for a project whose file names none
  const properties = await deps.readFile(path.join(root, 'sonar-project.properties')).catch(() => '')
  const setting = typeof s.projectKey === 'string' ? s.projectKey.trim() : ''
  const key = projectKeyOf(properties) ?? (setting === '' ? null : setting)
  if (key === null) return { status: 'error', summary: "No project key: set sonar.projectKey in sonar-project.properties or the plugin's projectKey setting" }

  // A pasted token often carries a space or a line end, which SonarQube would refuse
  const token = typeof s.token === 'string' ? s.token.trim() : ''
  const sonar = createSonar({ base: server.base, token, fetch: deps.fetch, signal: deps.signal, timeoutMs: deps.timeoutMs })
  const notFound = `Project ${key} was not found on SonarQube, or the token may not see it: check sonar.projectKey or the projectKey setting`
  try {
    const version = await sonar.version()
    const edition = await sonar.edition()
    const community = edition === 'community'
    // Community edition analyses the main branch only and takes no branch to search
    const branch = community ? null : input.workspace.branch || (await deps.branchOf(root))
    const where = branch === null ? 'the main branch' : `branch ${branch}`

    /** @type {import('./sonar.mjs').Analysis[]} */
    let analyses
    try {
      analyses = await sonar.analyses(key, branch ?? undefined)
    } catch (e) {
      if (!(e instanceof SonarError) || e.kind !== 'missing') throw e
      // A branch SonarQube has never analysed answers 404 as a missing project does
      if (branch === null || !(await sonar.projectExists(key))) return { status: 'error', summary: notFound }
      analyses = []
    }
    if (analyses.length > 0 && analyses.every((a) => a.revision === undefined)) {
      return { status: 'unknown', summary: `SonarQube's analyses of ${key} name no commit: run the scanner in the git checkout so it records one` }
    }

    // The analysis of the Task's commit, not the newest: a later push may have been analysed since
    const mine = analyses.find((a) => a.revision !== undefined && a.revision.toLowerCase() === head.toLowerCase())
    if (mine === undefined) {
      const wait = pendingWait(input.previous, deps.now())
      const giveUp = 'giveUp' in wait
      const note = community ? await communityNote(sonar, key, await deps.branchOf(root), giveUp) : ''
      if (giveUp) return { status: 'unknown', summary: `No analysis of ${short(head)} on ${where} after 30 minutes${note === '' ? '' : ` (${note})`}` }
      const latest = analyses.find((a) => a.revision !== undefined)?.revision
      const known = latest === undefined ? 'there is no analysis yet' : `its latest analysis is of ${short(latest)}`
      return { status: 'pending', retryAfterSeconds: wait.wait, summary: `Waiting for SonarQube to analyse ${short(head)} on ${where} (${known}${note === '' ? '' : `; ${note}`})` }
    }

    const gate = await sonar.gate(mine.key)
    const dashboard = new URL('dashboard', server.base)
    dashboard.searchParams.set('id', key)
    if (branch !== null) dashboard.searchParams.set('branch', branch)
    return gateAnswer(gate, { warnFails: s.warnFails === true, revision: head, url: dashboard.href, where, version })
  } catch (e) {
    // An abort from Astera, or anything this module did not say, goes up as it is
    if (!(e instanceof SonarError)) throw e
    if (e.kind !== 'busy') return { status: 'error', summary: e.message }
    const wait = pendingWait(input.previous, deps.now())
    if ('giveUp' in wait) return { status: 'unknown', summary: `${e.message}, and asking again would pass the 30 minutes` }
    return { status: 'pending', summary: e.message, retryAfterSeconds: Math.min(RETRY_MAX_S, Math.max(RETRY_MIN_S, e.retryAfterSeconds ?? wait.wait)) }
  }
}
