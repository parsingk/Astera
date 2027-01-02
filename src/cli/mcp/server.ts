// `astera mcp serve` (MCP design §4): the SDK's McpServer over stdio, every tool one Host command
// through the link. stdout is the protocol's; every diagnostic goes to stderr.
import { PassThrough, type Readable, type Writable } from 'node:stream'
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'
import { connectHost } from '../../core/host/connect'
import {
  codeForStatus,
  dataFor,
  nextStepsFor,
  refusalDetailsOf,
  bodyCodeOf,
  type CliErrorCode
} from '../../core/orchestration/cliOutput'
import type { JobEvent } from '../../core/types'
import type { McpClient } from '../../core/continuity/actor'
import { eventKey } from '../../core/orchestration/cliFollow'
import { publicEvent, publicFor } from '../../core/orchestration/cliPublic'
import { sanitize } from '../../core/orchestration/checkpoint'
import { cliHostTarget, runHostCommand, workloadTokenFor } from '../host'
import { openHostLink, type HostLink } from './hostLink'
import { openMcpRuntimes, type McpRuntimes } from './remoteLink'
import { hostSaysSandboxed, inAgentSession, rememberedSandboxed } from '../callerSandboxed'
import { remoteTarget } from '../../core/remote/targets'
import { resolveRuntime } from '../runtimes'
import { MCP_COORDINATOR_COMMANDS } from '../../core/orchestration/mcpCoordinator'
import { LIST_LIMIT, cursorOffset, orderAndCut } from './lists'
import { registerPrompts, registerResources } from './resources'
import { SESSION_TEXT_CAP, capSession, redactRows } from './sessionText'
import { MCP_LIMITS, RUNTIME_TOOLS, TOOLS, convergenceRefusal, githubTargetRefusal, rerunTargetRefusal, sendTextRefusal, taskTargetRefusal, type ToolDef } from './tools'

/** The fields that carry free text, from a person or an agent, at any depth. Only these go through the
 *  checkpoint's secret filter: ids, paths, cwd, worktrees and timestamps are left exactly as they are,
 *  because a filter that rewrites a path breaks the next call that uses it. The set is one for every
 *  tool on purpose: a field added for the GitHub tools (`name`, `text`, `body`...) is filtered wherever
 *  it appears, which costs at most a redacted word and never lets a secret through. */
const FREE_TEXT = new Set([
  'question',
  'resolution',
  'spec',
  'result',
  'objective',
  'error',
  'message',
  'summary',
  'answer',
  'failureSummary',
  'lastFailure',
  'title',
  'description',
  'suggestedFix',
  'retryOnceFailed',
  // The GitHub tools (MCP P2-B): an issue's and a pull request's text is written by someone else, and a
  // CI log is whatever the build printed.
  'body',
  'name',
  'workflow',
  'labels',
  'author',
  'text',
  // How It Works records (MCP P2-C): the person's request, verbatim, and every field of the agent's
  // write-up. A Job's name and a session's label are a person's text too.
  'request',
  'reason',
  'overview',
  'userVisibleChanges',
  'condition',
  'role',
  'label',
  'sourceLabel',
  'jobName',
  'outcome',
  // A Run's timeline events (MCP P2-D, wait_for_run): `summary` is above; a Task's title rides on each.
  'taskTitle',
  // A job source's item (plugin Phase 4 J22): its fields and its status are someone else's text, as an issue's body is.
  'fields',
  'status',
  // A plugin check's findings and link (plugin Phase 5 C13): the plugin's text, as a check's output is. Its summary and
  // each finding's message are under `summary` and `message` above; this takes a finding's file and the link too.
  'diagnostics',
  'externalUrl'
])

/** Every object in a `checks` array, at any depth, without its `outputTail` and the `detail` of its findings: raw validator
 *  output (up to 4000 characters of a log, and what each test failed with) does not leave through MCP. Status and exit code stay. */
const dropCheckOutput = (v: unknown, raw?: 'outputTail' | 'detail'): unknown =>
  Array.isArray(v)
    ? v.map((x) => dropCheckOutput(x, raw))
    : v !== null && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([k]) => k !== raw)
            .map(([k, x]) => [k, dropCheckOutput(x, k === 'checks' ? 'outputTail' : raw === 'outputTail' && k === 'diagnostics' ? 'detail' : undefined)])
        )
      : v

/** Every string under a free-text key, however deep (an array or an object under such a key included). */
const redactAll = (v: unknown): unknown =>
  typeof v === 'string'
    ? sanitize(v)
    : Array.isArray(v)
      ? v.map(redactAll)
      : v !== null && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactAll(x)]))
        : v

/** The fields of each P1 tool's result that carry a session's or a worker's text (P1 design §4),
 *  redacted by name rather than through FREE_TEXT: a screen row, a turn or a log line is text from
 *  wherever it was printed, so every string in them, at any depth, goes through the filter. */
const OUTPUT_TEXT: Record<string, readonly string[]> = {
  get_session: ['screen', 'scrollback', 'turns', 'pending'],
  get_check_output: ['text'],
  get_task_output: ['lines']
}

/** The fields list_model_profiles answers of each profile, and its endpoint's address as `baseUrl` (model profiles design
 *  3.7, fix round 1): named one by one, so a field the store gains later (a credential's reference) never reaches an MCP
 *  client. The allowed endpoints are addresses alone. */
const MODEL_PROFILE_FIELDS = ['id', 'name', 'agentProviderId', 'modelProviderId', 'modelId', 'status', 'allowInCollaboration'] as const

export function mcpModelProfiles(body: unknown): { profiles: Array<Record<string, unknown>>; allowedEndpoints: string[] } {
  const o = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const profiles = (Array.isArray(o.profiles) ? o.profiles : [])
    .filter((p): p is Record<string, unknown> => p !== null && typeof p === 'object' && !Array.isArray(p))
    .map((p) => {
      const out: Record<string, unknown> = {}
      for (const k of MODEL_PROFILE_FIELDS) if (Object.hasOwn(p, k)) out[k] = p[k]
      const baseUrl = (p.endpoint as { baseUrl?: unknown } | null | undefined)?.baseUrl
      if (typeof baseUrl === 'string') out.baseUrl = baseUrl
      return out
    })
  const allowedEndpoints = (Array.isArray(o.allowedEndpoints) ? o.allowedEndpoints : []).filter((e): e is string => typeof e === 'string')
  return { profiles, allowedEndpoints }
}

/** A tool whose answer MCP names field by field itself, after the public allowlist (publicFor), which passes this one whole. */
const TOOL_SHAPE: Record<string, (v: unknown) => unknown> = { list_model_profiles: mcpModelProfiles }
const shapeForTool = (tool: string, v: unknown): unknown => (Object.hasOwn(TOOL_SHAPE, tool) ? TOOL_SHAPE[tool](v) : v)

const redactOutput = (tool: string, v: unknown): unknown => {
  const keys = OUTPUT_TEXT[tool]
  if (keys === undefined || v === null || typeof v !== 'object' || Array.isArray(v)) return v
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(v).map(([k, x]) => [k, keys.includes(k) ? redactAll(x) : x])
  )
  // A terminal's rows are visual rows: a line wider than the tab wraps onto the next, a secret with
  // it. The scrollback runs straight on into the screen, so the two are redacted as one list of rows,
  // joined back into lines first (sessionText.ts).
  const o = v as Record<string, unknown>
  if (tool === 'get_session' && Array.isArray(o.screen) && Array.isArray(o.scrollback)) {
    let scrollback = o.scrollback.map(String)
    let screen = o.screen.map(String)
    let marks =
      Array.isArray(o.scrollbackWrapped) && Array.isArray(o.screenWrapped)
        ? [...o.scrollbackWrapped, ...o.screenWrapped].map((m) => m === true)
        : undefined
    // **Rows that continue a line above the window are left out** (P1 final review I2): the line's
    // head, and the head of any secret on it, is not in the read, and a key's tail alone matches no
    // pattern. Their marks go with them, and droppedPartialRows says how many.
    let dropped = 0
    if (marks !== undefined && marks.length === scrollback.length + screen.length) {
      while (dropped < marks.length && marks[dropped]) dropped++
      if (dropped > 0) {
        const fromScrollback = Math.min(dropped, scrollback.length)
        const scrollbackMarks = marks.slice(fromScrollback, scrollback.length)
        scrollback = scrollback.slice(fromScrollback)
        screen = screen.slice(dropped - fromScrollback)
        marks = marks.slice(dropped)
        out.scrollbackWrapped = scrollbackMarks
        out.screenWrapped = marks.slice(scrollbackMarks.length)
        out.droppedPartialRows = dropped
      }
    }
    const rows = redactRows([...scrollback, ...screen], marks, typeof o.cols === 'number' ? o.cols : undefined)
    out.scrollback = rows.slice(0, scrollback.length)
    out.screen = rows.slice(scrollback.length)
  }
  // A worker's screen wraps a long line itself, so a key can run over two of these lines: each
  // adjacent pair is redacted together as well (P1 final review I3).
  if (tool === 'get_task_output' && Array.isArray(o.lines)) out.lines = redactRows(o.lines.map(String), undefined)
  return out
}

const redact = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(redact)
    : v !== null && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, FREE_TEXT.has(k) ? redactAll(x) : redact(x)]))
      : v

/** One text block: the sentence, a newline, then the structured data as JSON. No outputSchema is
 *  declared, so a client may read only `content`, and it must find the data there too. */
const textResult = (sentence: string, data: Record<string, unknown>): CallToolResult['content'] => [
  { type: 'text', text: `${sentence}\n${JSON.stringify(data)}` }
]

const errorResult = (code: CliErrorCode, message: string, cmd?: string, body?: unknown): CallToolResult => {
  // The same details the CLI's envelope carries (run.ts), so nextSteps branches the same way: a
  // request in flight points at `requests show`, a repair only the app can make gets none.
  let details = refusalDetailsOf(body)
  // A Runtime this computer disconnected from names itself, so the next step is the reconnect, as the command line's is
  const runtime = code === 'RUNTIME_DISCONNECTED' ? (body as { runtime?: unknown } | null | undefined)?.runtime : undefined
  if (typeof runtime === 'string' && runtime !== '') details = { ...details, runtime }
  const nextSteps = nextStepsFor({ code, cmd, details })
  // A create_pr that failed after its push left the branch on the remote: the Host says so in `pushed`.
  const pushed = cmd === 'github-pr-create' ? (body as { pushed?: unknown } | undefined)?.pushed : undefined
  if (typeof pushed === 'boolean') details = { ...details, pushed }
  const data = { code, message, nextSteps, ...(details ? { details } : {}) }
  // **No structuredContent on an error.** Cursor validates it even when isError is set, so an error
  // carries its data only in `content`: the code/message line, then the same JSON.
  return { isError: true, content: textResult(`${code}: ${message}`, data) }
}

/** The code an error result opens its text with (`CODE: message`). */
const errorCodeOf = (r: CallToolResult): string => {
  const first = r.content[0]
  return first?.type === 'text' ? first.text.slice(0, first.text.indexOf(':')) : 'error'
}

const refusalMessage = (status: number, body: unknown): string => {
  const error = (body as { error?: unknown } | null)?.error
  return typeof error === 'string' ? sanitize(error) : `status ${status}`
}

/** How many Runs wait_for_run remembers the sent events of, the most recently followed kept. */
export const WAIT_MEMORY_RUNS = 50

/** The keys (`eventKey`, as `astera runs follow` builds them) of the events this server has sent, per
 *  Run. `astera mcp serve` is one process per client, so this is that client's follow. */
export type WaitMemory = Map<string, Set<string>>

/**
 * wait_for_run's answer from runs-follow's (MCP P2-D). Once the Run has more events than `seen`, the
 * Host sends its whole timeline, in order, and nothing promises that a new event sorts last: a journal
 * row the Host served late from its cache can carry a time before an event already sent. So, like
 * `astera runs follow`, the events sent are remembered by key: when the caller's `seen` is the count
 * this server handed out for that Run, the answer is every event not sent yet, wherever it sorts.
 *
 * **Any other `seen` falls back to the events after the first `seen`** in the Host's order: a seen
 * from another session, from a server that restarted, or from before the Run was forgotten. Then a
 * late row that sorts before one already seen shifts the cut by one, and the memory starts again
 * from this answer's timeline. An answer with no events leaves the memory as it was.
 *
 * Each event carries the public fields `runs follow` prints.
 */
const waitAnswer = (data: Record<string, unknown>, seen: number, memory: WaitMemory): Record<string, unknown> => {
  const all = (Array.isArray(data.events) ? data.events : []) as Array<Pick<JobEvent, 'kind' | 'sourceId'>>
  const runId = String(data.runId)
  const sent = memory.get(runId)
  const fresh = sent !== undefined && sent.size === seen ? all.filter((e) => !sent.has(eventKey(e))) : all.slice(seen)
  if (all.length > 0) {
    // Most recently followed last, so the first key is the one to forget.
    memory.delete(runId)
    memory.set(runId, new Set(all.map(eventKey)))
    if (memory.size > WAIT_MEMORY_RUNS) memory.delete(memory.keys().next().value as string)
  } else if (sent !== undefined) {
    memory.delete(runId)
    memory.set(runId, sent)
  }
  return {
    runId: data.runId,
    jobId: data.jobId,
    seen: data.count,
    progress: data.progress,
    events: fresh.map(publicEvent),
    ending: data.ending ?? null
  }
}

/** get_session's terminal rows when no `lines` is given (P1 Global Constraints). */
const SESSION_LINES_DEFAULT = 100

/** The kind sessions-list gives a session (undefined for an id it does not have), read before the
 *  tool's own call, or that read's error. **The error is the tool's** (P1 final review M5): the
 *  client called get_session or send_message, so a refusal names it, not sessions-list. */
async function sessionKind(link: HostLink, t: ToolDef, id: unknown): Promise<string | undefined | CallToolResult> {
  const listed = await link.call('sessions-list', {})
  if ('code' in listed) return errorResult(listed.code, listed.message, t.cmd)
  if (listed.status !== 200)
    return errorResult(
      codeForStatus(listed.status),
      refusalMessage(listed.status, listed.body).replaceAll('sessions-list', t.name),
      t.cmd,
      listed.body
    )
  const session = Array.isArray(listed.body)
    ? (listed.body as Array<{ id?: unknown; kind?: unknown }>).find((x) => x.id === id)
    : undefined
  return typeof session?.kind === 'string' ? session.kind : undefined
}

/** A link whose every call is marked as made for a `tools/call`, so the Host can tell a tool's use from the reads a resources
 *  listing makes when a client connects (the first-turn warning of a chat coordinator). */
const asToolCalls = (l: HostLink): HostLink => ({ call: (cmd, args, request) => l.call(cmd, args, request, { tool: true }), close: () => l.close() })

/** The one read path under a tool and a resource (MCP P2-A), so they cannot drift: the Host call, the
 *  refusal mapped to its CLI code, then the public allowlist, the check-output drop and the redaction.
 *  `tool` names the tool whose result this is, for the output redaction that is per tool. */
export type HostRead =
  | { ok: true; shaped: unknown; replayed: boolean }
  | { ok: false; code: CliErrorCode; message: string; body?: unknown }

export async function hostRead(link: HostLink, cmd: string, tool: string, args: Record<string, unknown>, request?: string): Promise<HostRead> {
  const r = await link.call(cmd, args, request)
  // A link failure's reason (managed SSH design §5) reaches the error's details as a refusal body's does
  if ('code' in r) return { ok: false, code: r.code, message: r.message, ...(r.details && { body: r.details }) }
  if (r.status < 200 || r.status >= 300)
    return { ok: false, code: bodyCodeOf(r.body) ?? codeForStatus(r.status), message: refusalMessage(r.status, r.body), body: r.body }
  return { ok: true, shaped: redactOutput(tool, redact(dropCheckOutput(shapeForTool(tool, publicFor(cmd, r.body))))), replayed: r.replayed === true }
}

async function runTool(link: HostLink, t: ToolDef, input: Record<string, unknown>, memory: WaitMemory): Promise<CallToolResult> {
  let args = input
  // A list tool's cursor (lists.ts) is read before anything reaches the Host: one from another tool,
  // or one that is no cursor at all, is the caller's mistake.
  // list_source_items's cursor is the source's own, passed through to the Host (plugin 4b R4).
  const offset = typeof input.cursor === 'string' && t.name !== 'list_source_items' ? cursorOffset(t.name, input.cursor) : 0
  if (typeof offset !== 'number') return errorResult('INVALID_ARGUMENTS', offset.error)
  const refused =
    t.name === 'create_job' || t.name === 'create_job_from_issue' || t.name === 'create_job_from_source'
      ? convergenceRefusal(input)
      : t.name === 'create_task'
        ? taskTargetRefusal(input)
        : t.name === 'get_pr_status'
          ? githubTargetRefusal(input, 'branch')
          : t.name === 'get_ci'
            ? githubTargetRefusal(input, 'pr')
            : t.name === 'retry_ci'
              ? rerunTargetRefusal(input)
              : null
  if (refused !== null) return errorResult('INVALID_ARGUMENTS', refused)
  // create_task without an accountId runs on the Job's coordinator account, the default the
  // coordinator's own planning brief uses. jobs-get takes a Job id or a Run id. An agent profile, the Task's own or
  // its Job's, gives the accounts instead, and the Host copies them (Agent Profiles design §6). An external agent (Phase 5
  // A1) works the Task instead of accounts, so none is defaulted. A Job an agent coordinates (release step 2) has no
  // coordinator account: its worker account is the default. A Task on another computer runs on an account of that one.
  if (t.name === 'create_task' && input.accountId === undefined && input.on === undefined && input.agentProfileId === undefined && input.externalAgentId === undefined) {
    const job = await link.call('jobs-get', { id: input.jobId ?? input.runId })
    if ('code' in job) return errorResult(job.code, job.message, 'jobs-get')
    if (job.status !== 200)
      return errorResult(codeForStatus(job.status), refusalMessage(job.status, job.body), 'jobs-get', job.body)
    const { coordinatorAccountId, workerAccountId, agentProfileId: profile } = job.body as {
      coordinatorAccountId?: unknown
      workerAccountId?: unknown
      agentProfileId?: unknown
    }
    if (typeof profile !== 'string') {
      const account = typeof coordinatorAccountId === 'string' ? coordinatorAccountId : workerAccountId
      if (typeof account !== 'string')
        return errorResult('INVALID_ARGUMENTS', 'accountId is required: this Job has no coordinator account to default to')
      args = { ...input, accountId: account }
    }
  }
  // create_job and list_jobs take a project id; the Host's jobs-create (`--cwd`) and jobs-list
  // (`--project`) take the project's folder. An unknown id is projects-get's own NOT_FOUND.
  // create_session (`--cwd`) and list_sessions (`--project`) the same; the Host checks again that an
  // MCP session starts in a registered project's root.
  if (
    t.name === 'create_job' ||
    t.name === 'start_run' ||
    t.name === 'create_session' ||
    ((t.name === 'list_jobs' || t.name === 'list_sessions') && input.projectId !== undefined)
  ) {
    const project = await link.call('projects-get', { id: input.projectId })
    if ('code' in project) return errorResult(project.code, project.message, 'projects-get')
    if (project.status !== 200)
      return errorResult(
        codeForStatus(project.status),
        refusalMessage(project.status, project.body),
        'projects-get',
        project.body
      )
    args = { ...input, projectPath: (project.body as { path: string }).path }
  }
  // create_session without an accountId runs on its provider's default account, the one
  // accounts-list marks `default: true` (claude unless another provider is given). An agent profile picks the
  // account itself, on the Host (Agent Profiles design §6).
  if (t.name === 'create_session' && input.accountId === undefined && input.agentProfileId === undefined) {
    const provider = input.provider ?? 'claude'
    const accounts = await link.call('accounts-list', { agent: provider })
    if ('code' in accounts) return errorResult(accounts.code, accounts.message, 'accounts-list')
    if (accounts.status !== 200)
      return errorResult(codeForStatus(accounts.status), refusalMessage(accounts.status, accounts.body), 'accounts-list', accounts.body)
    const found = Array.isArray(accounts.body)
      ? (accounts.body as Array<{ id?: unknown; provider?: unknown; default?: unknown }>).find(
          (a) => a.default === true && a.provider === provider
        )
      : undefined
    if (typeof found?.id !== 'string')
      return errorResult('INVALID_ARGUMENTS', `accountId is required: no ${provider} account is logged in to default to`)
    args = { ...args, accountId: found.id }
  }
  // get_session with neither bound: a terminal session reads 100 rows (P1 limits), not the Host's
  // 200, and a chat session takes no `lines` at all (the Host refuses it), so the kind is read first.
  // An id the list does not have goes to the read as it is, for its own NOT_FOUND.
  if (t.name === 'get_session' && input.lines === undefined && input.turns === undefined) {
    const kind = await sessionKind(link, t, input.sessionId)
    if (typeof kind === 'object') return kind
    if (kind === 'terminal') args = { ...input, lines: SESSION_LINES_DEFAULT }
  }
  // send_message types its text as it is (P1 final review I4): a control character is a key, and a
  // line break or a tab into a terminal is one too (Enter; Tab, a Claude Code key like Shift+Tab), so
  // only a session the list says is a chat takes them.
  if (t.name === 'send_message') {
    const text = String(input.text)
    const bad = sendTextRefusal(text)
    if (bad !== null) return errorResult('INVALID_ARGUMENTS', bad)
    if (text.includes('\n') || text.includes('\t')) {
      const kind = await sessionKind(link, t, input.sessionId)
      if (typeof kind === 'object') return kind
      if (kind !== 'chat')
        return errorResult(
          'INVALID_ARGUMENTS',
          'text holds a line break or a tab, which only a chat session takes: a terminal session takes them as keys (Enter, Tab), so send a terminal one line at a time, without tabs'
        )
    }
  }
  // The command this input reads: list_agents given an agent reads that one agent (ToolDef.cmdFor)
  const cmd = t.cmdFor?.(args) ?? t.cmd
  const read = await hostRead(link, cmd, t.name, t.args(args), typeof input.requestId === 'string' ? input.requestId : undefined)
  if (!read.ok) return errorResult(read.code, read.message, cmd, read.body)
  const { shaped, replayed } = read
  // A list tool orders its rows and cuts the page the cursor names (lists.ts); `truncated`, `total`
  // and `nextCursor` sit beside the list.
  const cut = Array.isArray(shaped)
    ? orderAndCut(t.name, shaped, typeof input.limit === 'number' ? input.limit : LIST_LIMIT.default, offset)
    : null
  const count = cut === null ? '' : cut.total === undefined ? ` (${cut.list.length})` : ` (${cut.list.length} of ${cut.total})`
  // MCP structured content is an object: a list goes under its name, as in the CLI's `data`.
  let data =
    cut === null
      ? dataFor(cmd, shaped)
      : {
          ...dataFor(cmd, cut.list),
          ...(cut.truncated ? { truncated: true, total: cut.total } : {}),
          ...(cut.nextCursor !== undefined ? { nextCursor: cut.nextCursor } : {})
        }
  // get_session holds at most SESSION_TEXT_CAP characters of text, the newest, cut after redaction.
  let note = ''
  if (t.name === 'get_session') {
    if (typeof data.droppedPartialRows === 'number')
      note = `, without its first ${data.droppedPartialRows} rows: they continue a line that starts above them, so ask for more lines to read it whole`
    const capped = capSession(data)
    if (capped.truncated) {
      data = { ...capped.data, truncated: true }
      note += `, cut to its newest ${SESSION_TEXT_CAP} characters of text: ask for fewer lines or turns to read less at once`
    }
  }
  if (t.name === 'wait_for_run') {
    data = waitAnswer(data, typeof input.seen === 'number' ? input.seen : 0, memory)
    const n = (data.events as unknown[]).length
    const ending = data.ending as { state?: unknown } | null
    note =
      n === 0 && ending === null
        ? ', nothing new within the window'
        : `, ${n} new event${n === 1 ? '' : 's'}${ending !== null ? `, ending: ${String(ending.state)}` : ''}`
  }
  // get_check_output pages the log only once all of it is redacted (P1 final review I1): `total`
  // and `offset` count the redacted text, so a page can never begin inside a secret.
  if (t.name === 'get_check_output' && typeof data.text === 'string') {
    const from = typeof input.offset === 'number' ? input.offset : 0
    const take = typeof input.limit === 'number' ? input.limit : MCP_LIMITS.checkOutput
    data = { ...data, total: data.text.length, offset: from, text: data.text.slice(from, from + take) }
  }
  return {
    content: textResult(`${t.title}${count}${note}${replayed ? ', replayed from the first call with this requestId' : ''}.`, data),
    structuredContent: data
  }
}

const isLink = (x: HostLink | CallToolResult): x is HostLink => typeof (x as HostLink).call === 'function'

/** list_runtimes and get_runtime: this machine's registry, never a Host. */
async function runtimeTool(runtimes: McpRuntimes | undefined, t: ToolDef, input: Record<string, unknown>): Promise<CallToolResult> {
  // Reads, under this machine's MCP access like any other read (Phase 4 review M2): asked as a project list would be.
  const refused = (await runtimes?.refusal('projects-list')) ?? null
  if (refused !== null) return errorResult('PERMISSION_DENIED', refused)
  const list = (await runtimes?.list()) ?? []
  // The kept facts as last read, never the report (remote governance design §10.3): MCP gets no Control Plane reads.
  const shown = list.map((r) => ({
    runtimeId: r.runtimeId,
    name: r.name,
    address: r.address,
    port: r.port,
    permission: r.permission,
    ...(r.facts && { asteraVersion: r.facts.asteraVersion, platform: r.facts.platform }),
    lastSeenAt: r.lastSeenAt,
    // Disconnected on this machine on purpose (remote status design §7.8): a tool sent there is refused, so it is said
    ...(r.disconnected && { disconnected: true })
  }))
  if (t.name === 'list_runtimes') {
    const data = { runtimes: shown }
    return { content: textResult(`${t.title} (${shown.length}).`, data), structuredContent: data }
  }
  const found = resolveRuntime(list, String(input.runtimeId))
  if ('code' in found) return errorResult(found.code, found.message)
  const data = shown.find((r) => r.runtimeId === found.runtimeId) ?? {}
  return { content: textResult(`${t.title}.`, data), structuredContent: data }
}

/** The link a tool call goes through: this machine's Host, or the paired Runtime its `runtimeId` names, after the
 *  laptop's own settings and the remote target table (remote runtime design §2.8, X1-07). The Runtime's controller gate
 *  is the third check, there. */
async function linkForCall(a: { link: HostLink; runtimes?: McpRuntimes }, t: ToolDef, input: Record<string, unknown>): Promise<HostLink | CallToolResult> {
  if (typeof input.runtimeId !== 'string') return a.link
  const cmd = t.cmdFor?.(input) ?? t.cmd
  // The chat that coordinates a Run is on this computer: a Runtime's Host cannot tell which chat calls it
  if (MCP_COORDINATOR_COMMANDS.has(cmd))
    return errorResult('RUNTIME_CAPABILITY_MISSING', `${t.name} works on this computer only: it needs the chat that coordinates the Run`)
  if (remoteTarget(cmd) === 'no')
    return errorResult('RUNTIME_CAPABILITY_MISSING', `${t.name} works on this machine only; leave runtimeId out`)
  if (!a.runtimes) return errorResult('RUNTIME_CAPABILITY_MISSING', 'this MCP server reaches no paired Runtime')
  const refused = await a.runtimes.refusal(cmd, input)
  if (refused !== null) return errorResult('PERMISSION_DENIED', refused)
  const link = await a.runtimes.linkFor(input.runtimeId)
  if ('code' in link) return errorResult(link.code, link.message, undefined, link.details)
  return link
}

export function createMcpServer(a: { link: HostLink; version: string; log(m: string): void; debug?: boolean; runtimes?: McpRuntimes }): McpServer {
  const server = new McpServer(
    { name: 'astera', version: a.version },
    {
      instructions:
        'Control Astera projects, Jobs, Runs, Tasks, questions, and completion state through the local Astera Host, and, when the person allows it in Astera Settings, its sessions.'
    }
  )
  // wait_for_run's events sent, per Run, for this server's one client.
  const memory: WaitMemory = new Map()
  // A server with no paired Runtimes behind it (the HTTP entrance) does not offer the two Runtime tools (review M3); a
  // runtimeId given to any other tool there answers RUNTIME_CAPABILITY_MISSING (linkForCall).
  for (const t of TOOLS.filter((x) => a.runtimes !== undefined || !RUNTIME_TOOLS.has(x.name)))
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: t.description,
        inputSchema: z.object(t.inputSchema),
        annotations: { readOnlyHint: t.readOnly, destructiveHint: false, idempotentHint: t.readOnly, openWorldHint: false }
      },
      async (input: Record<string, unknown>) => {
        const chosen = RUNTIME_TOOLS.has(t.name) ? null : await linkForCall(a, t, input)
        const result =
          chosen === null
            ? await runtimeTool(a.runtimes, t, input)
            : isLink(chosen)
              ? await runTool(asToolCalls(chosen), t, input, memory)
              : chosen
        if (a.debug) a.log(`${t.name}: ${result.isError ? errorCodeOf(result) : 'ok'}`)
        return result
      }
    )
  registerResources(server, (cmd, tool, args) => hostRead(a.link, cmd, tool, args), a.log)
  registerPrompts(server)
  return server
}

/** The Host link of one MCP client, as `role: 'mcp'`. It opens at the first tool call, after
 *  initialize, so the hello names the client that initialize named (MCP spec §29); connectHost cleans
 *  it before it is sent. stdio starts a Host when none answers (M4); the HTTP process does not, its
 *  Host is its parent (MCP HTTP design §1), and passes the caller's address as `remote`. */
export function openMcpHostLink(a: {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  home: string
  version: string
  log(m: string): void
  client(): McpClient | undefined
  remote?: string
  startsHost: boolean
}): HostLink {
  const target = cliHostTarget({ env: a.env, platform: a.platform, home: a.home })
  const token = workloadTokenFor({ env: a.env, platform: a.platform, home: a.home, profileDir: target.profileDir, address: target.address })
  return openHostLink({
    identity: { session: a.env.ASTERA_SESSION ?? '', ...(token !== undefined ? { token } : {}) },
    connect: () =>
      connectHost({
        address: target.address,
        profileDir: target.profileDir,
        app: a.version,
        role: 'mcp',
        client: a.client(),
        ...(a.remote !== undefined ? { remote: a.remote } : {}),
        log: a.log
      }),
    startHost: async () =>
      a.startsHost &&
      (await runHostCommand({ cmd: 'host-start', env: a.env, platform: a.platform, home: a.home, noKeepalive: true })).ok,
    log: a.log
  })
}

/** How long the end of stdin waits for calls still in flight. */
const DRAIN_CAP_MS = 10_000

export async function serveMcp(a: {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  home: string
  version: string
  stdin?: Readable
  stdout?: Writable
  /** Test injection; without it the real link to this profile's Host is opened. */
  link?: HostLink
  /** Test injection; without it this profile's paired Runtimes are opened. */
  runtimes?: McpRuntimes
  /** How long the end of stdin waits for calls still in flight before closing anyway. Test injection. */
  drainCapMs?: number
}): Promise<void> {
  const log = (m: string): void => void process.stderr.write(`astera mcp: ${m}\n`)
  const stdin = a.stdin ?? process.stdin
  const inner =
    a.link ??
    openMcpHostLink({ env: a.env, platform: a.platform, home: a.home, version: a.version, log, client: () => server.server.getClientVersion(), startsHost: true })

  // **Calls in flight are counted so the end of stdin does not cut them off.** A client may write its
  // last request and close stdin at once (a pipe does), and closing the server aborts every handler
  // still running, so their answers would never be written.
  let inFlight = 0
  let idle: () => void = () => {}
  /** A link whose calls count toward the drain: this machine's Host's, and each paired Runtime's (review M8). */
  const counted = (l: HostLink): HostLink => ({
    async call(cmd, args, request, opts) {
      inFlight++
      try {
        return await l.call(cmd, args, request, opts)
      } finally {
        inFlight--
        if (inFlight === 0) idle()
      }
    },
    close: () => l.close()
  })
  const link = counted(inner)

  // The paired Runtimes of this profile, for the tools given a runtimeId (remote runtime design §2.8). Whether this
  // server's session is sandboxed is asked at a change until the Host answers, then kept (remote governance design §7.4).
  // An env with no session is an agent whose MCP client did not pass it to this server: refused, never asked.
  const opened =
    a.runtimes ??
    openMcpRuntimes({
      profileDir: cliHostTarget({ env: a.env, platform: a.platform, home: a.home }).profileDir,
      version: a.version,
      client: () => server.server.getClientVersion(),
      noSession: !inAgentSession(a.env),
      sandboxed: rememberedSandboxed(() => hostSaysSandboxed({ env: a.env, platform: a.platform, home: a.home, version: a.version }))
    })
  const runtimes: McpRuntimes = {
    list: () => opened.list(),
    refusal: (cmd, args) => opened.refusal(cmd, args),
    linkFor: async (key) => {
      const l = await opened.linkFor(key)
      return 'code' in l ? l : counted(l)
    },
    close: () => opened.close()
  }
  const server = createMcpServer({ link, version: a.version, log, debug: a.env.ASTERA_MCP_LOG_LEVEL === 'debug', runtimes })
  // The transport's own onclose belongs to the SDK (Protocol.connect chains it); the server's hook
  // fires on every close, ours below or one the transport makes on a broken stream.
  const closed = new Promise<void>((resolve) => (server.server.onclose = resolve))
  // The transport closes itself when the stream it reads ends, which drops the answers of calls in flight; the end of
  // stdin is waited for below, so the transport reads a stream that does not end with it. A pipe carries no error, and one
  // nobody listens for would end the process: a broken stdin also closes, which is what is waited for
  const input = new PassThrough()
  stdin.on('error', (err: Error) => log(`stdin failed: ${err.message}`))
  stdin.pipe(input, { end: false })
  await server.connect(new StdioServerTransport(input, a.stdout ?? process.stdout))

  const ended = new Promise<void>((resolve) => {
    stdin.once('end', resolve)
    stdin.once('close', resolve)
  })
  await Promise.race([ended, closed])
  // A turn of the event loop lets the last lines read start their handlers; then wait for their Host
  // calls, and one more turn for each answer to be written. **At most `drainCapMs`**: a call the
  // Host never answers must not keep a client's server alive after the client has gone.
  const turn = (): Promise<void> => new Promise((r) => setImmediate(r))
  let cap: NodeJS.Timeout | undefined
  const capped = new Promise<'cap'>((r) => (cap = setTimeout(() => r('cap'), a.drainCapMs ?? DRAIN_CAP_MS)))
  const drained = (async (): Promise<'drained'> => {
    await turn()
    while (inFlight > 0) {
      await new Promise<void>((r) => (idle = r))
      await turn()
    }
    return 'drained'
  })()
  if ((await Promise.race([drained, capped])) === 'cap') log(`closing with ${inFlight} call(s) still unanswered`)
  clearTimeout(cap)
  await server.close()
  await closed
  stdin.unpipe(input)
  link.close()
  runtimes.close()
}
