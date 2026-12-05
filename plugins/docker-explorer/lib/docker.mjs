// @ts-check
// Reading Docker (PE-04 stage 1) through the CLI's own JSON output: the context and its endpoint, containers, images,
// Compose projects, inspect (masked) and stats. Every read is made inside a panel call, which Astera gives 15 seconds, so
// each has READ_TIMEOUT_MS; each failure is told apart so the panel can say what to do about it.
import { isLocalEndpoint } from './endpoint.mjs'
import { maskCommandLine, maskInspect } from './mask.mjs'

export const READ_TIMEOUT_MS = 12_000
/** How much of inspect's text the panel is sent, measured as JSON writes it into the answer. */
export const INSPECT_TEXT_MAX = 50_000
const DETAIL_MAX = 500

/** @typedef {import('./process.mjs').RunResult} RunResult */
/** @typedef {Pick<import('./process.mjs').Runner, 'run'>} Reader */
/** @typedef {'not-found' | 'daemon' | 'permission' | 'timeout' | 'failed'} Problem */
/** @typedef {{ ok: false, problem: Problem, detail: string }} Failure */
/** @typedef {{ name: string, endpoint: string, local: boolean }} Ctx */
/**
 * @typedef {{ ok: true, client: string, server: string | null, context: Ctx, contexts: Array<Ctx & { current: boolean, error: string }>,
 *   overriddenBy: Array<'DOCKER_HOST' | 'DOCKER_CONTEXT'>, problem?: { problem: Problem, detail: string } } | Failure} Status
 */
/**
 * @typedef {{ id: string, name: string, image: string, command: string, state: string, status: string, ports: string, created: string,
 *   project: string | null, workingDir: string | null }} Container
 */
/** @typedef {{ id: string, repository: string, tag: string, size: string, created: string }} Image */
/** @typedef {import('./compose.mjs').Project} Project */
/** @typedef {{ id: string, name: string, cpu: string, memUsage: string, memPerc: string, netIO: string, blockIO: string, pids: string }} Stat */

/** @param {string} s */
const cut = (s) => (s.length > DETAIL_MAX ? `${s.slice(0, DETAIL_MAX - 1)}…` : s)
/** A listed field cut so one item always fits a page (an inline script as a command, a long port list). */
const FIELD_MAX = 2000
/** @param {string} s */
const clip = (s) => (s.length > FIELD_MAX ? `${s.slice(0, FIELD_MAX - 1)}…` : s)
/** @param {string} text */
const lastLine = (text) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .at(-1) ?? ''

/**
 * What went wrong with a call, or null when it did not.
 * @param {RunResult} r
 * @returns {{ problem: Problem, detail: string } | null}
 */
export function problemOf(r) {
  if (r.failure === 'not-found') return { problem: 'not-found', detail: 'the docker command was not found on PATH' }
  if (r.failure === 'timeout') return { problem: 'timeout', detail: 'Docker did not answer in time' }
  if (r.failure !== undefined) return { problem: 'failed', detail: cut(r.detail ?? r.failure) }
  if (r.code === 0) return null
  const text = r.stderr ?? ''
  // Before the daemon's words: a Windows user outside docker-users is refused the pipe inside "error during connect"
  if (/permission denied|access is denied/i.test(text)) return { problem: 'permission', detail: cut(lastLine(text)) }
  if (/Cannot connect to the Docker daemon|error during connect|Is the docker daemon running|The system cannot find the file specified/i.test(text))
    return { problem: 'daemon', detail: cut(lastLine(text)) }
  return { problem: 'failed', detail: cut(lastLine(text) || `docker exited with ${r.code}`) }
}

class NotJson extends Error {}

/**
 * One JSON value per line, as `--format '{{json .}}'` prints them.
 * @param {string} text
 * @param {string} command
 * @returns {Record<string, any>[]}
 */
function jsonLines(text, command) {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => {
      try {
        const v = JSON.parse(l)
        if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error()
        return v
      } catch {
        throw new NotJson(`docker ${command} printed something that is not JSON`)
      }
    })
}

/**
 * Runs a read and hands its output to `read`; a failed call, or output that is not JSON, is a Failure.
 * @template T
 * @param {Reader} runner
 * @param {string[]} args
 * @param {(stdout: string) => T} read
 * @returns {Promise<{ ok: true, value: T } | Failure>}
 */
async function readWith(runner, args, read) {
  const r = await runner.run(args, { timeoutMs: READ_TIMEOUT_MS })
  const p = problemOf(r)
  if (p !== null) return { ok: false, ...p }
  try {
    return { ok: true, value: read(r.stdout) }
  } catch (e) {
    if (e instanceof NotJson) return { ok: false, problem: 'failed', detail: e.message }
    throw e
  }
}

/** @param {unknown} x */
const str = (x) => (typeof x === 'string' ? x : x === undefined || x === null ? '' : String(x))

/**
 * `com.docker.compose.project=a,note=x,y` as an object: split on a comma only where a `key=` follows, so a value may hold
 * commas.
 * @param {string} s
 * @returns {Record<string, string>}
 */
export function parseLabels(s) {
  /** @type {Record<string, string>} */
  const out = {}
  if (typeof s !== 'string' || s === '') return out
  for (const pair of s.split(/,(?=[^,=]+=)/)) {
    const at = pair.indexOf('=')
    if (at > 0) out[pair.slice(0, at)] = pair.slice(at + 1)
  }
  return out
}

/**
 * The CLI, the daemon, the current context and its endpoint (Docker resolves DOCKER_HOST and DOCKER_CONTEXT into it),
 * and which of those two variables the Host's environment sets.
 * @param {Reader} runner
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<Status>}
 */
export async function status(runner, env) {
  const [v, c] = await Promise.all([
    runner.run(['version', '--format', '{{json .}}'], { timeoutMs: READ_TIMEOUT_MS }),
    runner.run(['context', 'ls', '--format', '{{json .}}'], { timeoutMs: READ_TIMEOUT_MS })
  ])
  if (v.failure !== undefined) return { ok: false, .../** @type {{ problem: Problem, detail: string }} */ (problemOf(v)) }
  /** @type {any} */
  let version
  try {
    version = JSON.parse(v.stdout)
  } catch {
    version = null
  }
  const client = typeof version?.Client?.Version === 'string' ? version.Client.Version : null
  if (client === null) return { ok: false, ...(problemOf(v) ?? { problem: 'failed', detail: 'docker version printed something that is not JSON' }) }
  const cp = problemOf(c)
  if (cp !== null) return { ok: false, ...cp }
  /** @type {Record<string, any>[]} */
  let rows
  try {
    rows = jsonLines(c.stdout, 'context ls')
  } catch (e) {
    return { ok: false, problem: 'failed', detail: /** @type {Error} */ (e).message }
  }
  const contexts = rows.map((r) => ({ name: str(r.Name), endpoint: str(r.DockerEndpoint), local: isLocalEndpoint(str(r.DockerEndpoint)), current: r.Current === true, error: str(r.Error) }))
  const current = contexts.find((x) => x.current)
  const context = current
    ? { name: current.name, endpoint: current.endpoint, local: current.local }
    : { name: str(version.Client.Context), endpoint: '', local: false }
  const server = typeof version?.Server?.Version === 'string' ? version.Server.Version : null
  /** @type {Array<'DOCKER_HOST' | 'DOCKER_CONTEXT'>} */
  const overriddenBy = []
  for (const k of /** @type {const} */ (['DOCKER_HOST', 'DOCKER_CONTEXT'])) if (typeof env[k] === 'string' && env[k] !== '') overriddenBy.push(k)
  /** @type {Status} */
  const out = { ok: true, client, server, context, contexts, overriddenBy }
  if (server === null) out.problem = problemOf(v) ?? { problem: 'daemon', detail: 'Docker answered without its daemon' }
  return out
}

/**
 * @param {Reader} runner
 * @returns {Promise<{ ok: true, items: Container[] } | Failure>}
 */
export async function containers(runner) {
  const r = await readWith(runner, ['ps', '-a', '--no-trunc', '--format', '{{json .}}'], (out) =>
    jsonLines(out, 'ps').map((c) => {
      const labels = parseLabels(str(c.Labels))
      return {
        id: str(c.ID),
        name: str(c.Names).split(',')[0],
        image: str(c.Image),
        command: clip(maskCommandLine(str(c.Command))),
        state: str(c.State),
        status: str(c.Status),
        ports: clip(str(c.Ports)),
        created: str(c.CreatedAt),
        project: labels['com.docker.compose.project'] ?? null,
        workingDir: labels['com.docker.compose.project.working_dir'] ?? null
      }
    })
  )
  return r.ok ? { ok: true, items: r.value } : r
}

/**
 * @param {Reader} runner
 * @returns {Promise<{ ok: true, items: Image[] } | Failure>}
 */
export async function images(runner) {
  const r = await readWith(runner, ['images', '--format', '{{json .}}'], (out) =>
    jsonLines(out, 'images').map((i) => ({ id: str(i.ID), repository: str(i.Repository), tag: str(i.Tag), size: str(i.Size), created: str(i.CreatedAt) }))
  )
  return r.ok ? { ok: true, items: r.value } : r
}

/**
 * @param {Reader} runner
 * @returns {Promise<{ ok: true, items: Project[] } | Failure>}
 */
export async function composeProjects(runner) {
  const r = await readWith(runner, ['compose', 'ls', '-a', '--format', 'json'], (out) => {
    /** @type {unknown} */
    let list
    try {
      list = out.trim() === '' ? [] : JSON.parse(out)
    } catch {
      throw new NotJson('docker compose ls printed something that is not JSON')
    }
    if (!Array.isArray(list)) throw new NotJson('docker compose ls printed something that is not a list')
    return list.map((p) => ({
      name: str(p?.Name),
      status: str(p?.Status),
      configFiles: str(p?.ConfigFiles)
        .split(',')
        .filter((f) => f !== '')
    }))
  })
  return r.ok ? { ok: true, items: r.value } : r
}

/**
 * A container's inspect, masked, as 2-space JSON cut at INSPECT_TEXT_MAX characters.
 * @param {Reader} runner
 * @param {string} id
 * @returns {Promise<{ ok: true, text: string, truncated: boolean } | Failure>}
 */
export async function inspect(runner, id) {
  const r = await readWith(runner, ['inspect', id], (out) => {
    try {
      return JSON.parse(out)
    } catch {
      throw new NotJson('docker inspect printed something that is not JSON')
    }
  })
  if (!r.ok) return r
  const text = JSON.stringify(maskInspect(r.value), null, 2)
  if (jsonBytes(text) <= INSPECT_TEXT_MAX) return { ok: true, text, truncated: false }
  // The longest start of the text whose JSON fits, never ending inside a surrogate pair
  let lo = 0
  let hi = Math.min(text.length, INSPECT_TEXT_MAX)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (jsonBytes(text.slice(0, mid)) <= INSPECT_TEXT_MAX) lo = mid
    else hi = mid - 1
  }
  const last = text.charCodeAt(lo - 1)
  if (last >= 0xd800 && last <= 0xdbff) lo--
  return { ok: true, text: text.slice(0, lo), truncated: true }
}

/** The bytes a text takes inside a JSON answer, its quotes included. */
/** @param {string} s */
const jsonBytes = (s) => Buffer.byteLength(JSON.stringify(s))

/**
 * One snapshot of resource use, of one container or of all running ones.
 * @param {Reader} runner
 * @param {string | null} id
 * @returns {Promise<{ ok: true, items: Stat[] } | Failure>}
 */
export async function stats(runner, id) {
  const r = await readWith(runner, ['stats', '--no-stream', '--format', '{{json .}}', ...(id !== null ? [id] : [])], (out) =>
    jsonLines(out, 'stats').map((s) => ({
      id: str(s.ID),
      name: str(s.Name),
      cpu: str(s.CPUPerc),
      memUsage: str(s.MemUsage),
      memPerc: str(s.MemPerc),
      netIO: str(s.NetIO),
      blockIO: str(s.BlockIO),
      pids: str(s.PIDs)
    }))
  )
  return r.ok ? { ok: true, items: r.value } : r
}
