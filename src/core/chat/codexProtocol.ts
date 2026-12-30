// The pure codec between `codex app-server`'s JSON-RPC lines (one JSON per line, over stdio) and this
// app's ChatRequest / ChatAnswer / ChatEvent (core/chat/types.ts). No process, no Node import — the
// adapter (a later task) drives a ProcLike through this codec; everything here is a total function from
// a line (or params already parsed out of one) to a value, tested without a real server running.
// Measured facts encoded below (see .../slice2-records/appserver-measurements.md): the wire's enums are
// kebab-case strings, plan mode is a per-turn struct whose `settings.model` is required, and
// `availableDecisions` is an experimental field the generated types don't carry — read defensively.

import type { ChatRequest, ChatAnswer, ChatEvent, ApprovalDecision, RateLimitInfo, PermissionModeChoice, ShownPermissionMode } from './types'
import { isPermissionMode } from './types'
import type { AskForm } from '../prompts/askUserQuestion'
import { expectedAnswers } from '../prompts/askUserQuestion'
import type { ModelDescriptor } from '../models/types'
import { parseCodexModels } from '../models/parse'
import { CODEX_PROFILE } from '../sandbox/codexProfile'

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
const arr = (v: unknown): unknown[] | null => (Array.isArray(v) ? v : null)

export type JsonRpcId = string | number
export type CodexFrame =
  | { kind: 'response'; id: JsonRpcId; result?: unknown; error?: { code: number; message: string } }
  | { kind: 'request'; id: JsonRpcId; method: string; params: unknown }
  | { kind: 'notification'; method: string; params: unknown }

/** null when the line is not JSON, or is JSON that fits none of the three shapes above. */
export function decodeFrame(line: string): CodexFrame | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }
  const o = obj(parsed)
  if (!o) return null
  const id = o.id
  const hasId = typeof id === 'string' || typeof id === 'number'
  const method = str(o.method)
  if (method !== null) return hasId ? { kind: 'request', id, method, params: o.params } : { kind: 'notification', method, params: o.params }
  if (!hasId) return null
  const err = obj(o.error)
  if (err) return { kind: 'response', id, error: { code: typeof err.code === 'number' ? err.code : 0, message: str(err.message) ?? '' } }
  if ('result' in o) return { kind: 'response', id, result: o.result }
  return null
}

export function encodeRequest(id: JsonRpcId, method: string, params: unknown): string {
  return JSON.stringify({ id, method, params })
}
export function encodeNotification(method: string, params: unknown): string {
  return JSON.stringify({ method, params })
}
export function encodeResponse(id: JsonRpcId, result: unknown): string {
  return JSON.stringify({ id, result })
}
export function encodeError(id: JsonRpcId, code: number, message: string): string {
  return JSON.stringify({ id, error: { code, message } })
}
export const UNSUPPORTED_REQUEST = -32601

export const OPT_OUT_NOTIFICATIONS: readonly string[] = [
  'item/agentMessage/delta',
  'item/reasoning/textDelta',
  'item/reasoning/summaryTextDelta',
  'item/commandExecution/outputDelta',
  'item/fileChange/outputDelta',
  'thread/tokenUsage/updated',
  'account/rateLimits/updated'
]

export function initializeParams(version: string): { clientInfo: { name: 'astera'; title: 'Astera'; version: string }; capabilities: { experimentalApi: true; optOutNotificationMethods: string[] } } {
  return { clientInfo: { name: 'astera', title: 'Astera', version }, capabilities: { experimentalApi: true, optOutNotificationMethods: [...OPT_OUT_NOTIFICATIONS] } }
}

export type ThreadStartParams =
  | { cwd: string; approvalPolicy: 'on-request' | 'never'; sandbox: 'workspace-write' | 'danger-full-access' }
  | { cwd: string; approvalPolicy: 'never'; permissions: typeof CODEX_PROFILE }

/** The permission profile a `thread/start` or `thread/resume` answer says the thread runs under
 *  (`activePermissionProfile.id`, measured present, inventory §23.3), or null when it names none. */
export function activePermissionProfileOf(result: unknown): string | null {
  const p = (result as { activePermissionProfile?: unknown } | null)?.activePermissionProfile
  const id = typeof p === 'object' && p !== null ? (p as { id?: unknown }).id : undefined
  return typeof id === 'string' ? id : null
}

/** `sandbox`: the app-server was started with the Astera permission profile's `-c` arguments (sandbox design §6), so the
 *  thread names that profile and never asks, as a sandboxed terminal session's `-a never` does: every command still runs
 *  inside the profile, which the bypass pair would have turned off. The `sandbox` key is left out, since Codex refuses it
 *  beside `permissions` (they "cannot be combined", thread.rs). Measured in inventory §23: the answer names
 *  `activePermissionProfile: astera`. Unsandboxed, the parameters are what they always were. */
export function threadStartParams(a: { cwd: string; bypass: boolean; sandbox?: boolean }): ThreadStartParams {
  if (a.sandbox === true) return { cwd: a.cwd, approvalPolicy: 'never', permissions: CODEX_PROFILE }
  return { cwd: a.cwd, approvalPolicy: a.bypass ? 'never' : 'on-request', sandbox: a.bypass ? 'danger-full-access' : 'workspace-write' }
}

/** thread/resume takes the thread/start overrides (its answer carries `activePermissionProfile` too), so a sandboxed chat
 *  resumed by a roll or a reopen names the same profile. Not measured on resume itself: the app-server's own
 *  `default_permissions` names it as well. */
export function threadResumeParams(a: { threadId: string; cwd: string; bypass: boolean; sandbox?: boolean }): ThreadStartParams & { threadId: string; excludeTurns: true } {
  return { ...threadStartParams(a), threadId: a.threadId, excludeTurns: true }
}

/** thread/start and thread/resume results. rolloutPath is `thread.path` when it is a string, else null. */
export function threadOf(result: unknown): { threadId: string; rolloutPath: string | null; model: string | null; effort: string | null } | null {
  const o = obj(result)
  const thread = o ? obj(o.thread) : null
  if (!o || !thread) return null
  const threadId = str(thread.id)
  if (!threadId) return null
  return { threadId, rolloutPath: str(thread.path ?? null), model: str(o.model), effort: str(o.reasoningEffort) }
}

/** The entry with mode 'plan' in a collaborationMode/list result, its reasoning_effort, else null. */
export function planEffortOf(modesResult: unknown): string | null {
  const data = arr(obj(modesResult)?.data ?? null)
  if (!data) return null
  for (const entry of data) {
    const e = obj(entry)
    if (e && e.mode === 'plan') return str(e.reasoning_effort)
  }
  return null
}

/** The modes codex offers, off the same `collaborationMode/list` result `planEffortOf` reads. Entries
 *  this app has no mode for are dropped rather than passed through: the control can only ask for the
 *  three it knows, and a row that cannot be honoured is worse than one that is not there. An absent
 *  or refused list answers empty, which leaves the control unpressable instead of guessing. */
export function permissionModesOf(modesResult: unknown): PermissionModeChoice[] {
  const data = arr(obj(modesResult)?.data ?? null)
  if (!data) return []
  const out: PermissionModeChoice[] = []
  for (const entry of data) {
    const e = obj(entry)
    if (!e || !isPermissionMode(e.mode)) continue
    out.push({ key: e.mode, label: str(e.name) || e.mode })
  }
  return out
}

export function modelsOf(modelListResult: unknown): ModelDescriptor[] {
  return parseCodexModels(obj(modelListResult)?.data)
}

export function turnStartParams(a: {
  threadId: string; text: string; model: string | null; effort: string | null
  planMode: boolean; planEffort: string | null; threadModel: string | null; threadEffort: string | null
}): Record<string, unknown> {
  const effectiveModel = a.model ?? a.threadModel
  // Said in the struct too: codex takes the struct's over the turn's own `effort`, and one without it for the model's default
  // (measured on 0.172), so a chat ran below what its config and its person had set
  const effort = a.planMode ? a.planEffort : a.model ? a.effort : a.threadEffort
  const collab = effectiveModel && { mode: a.planMode ? 'plan' : 'default', settings: { model: effectiveModel, ...(effort ? { reasoning_effort: effort } : {}) } }
  return {
    threadId: a.threadId,
    input: [{ type: 'text', text: a.text }],
    ...(a.model ? { model: a.model } : {}),
    ...(a.effort ? { effort: a.effort } : {}),
    ...(collab ? { collaborationMode: collab } : {})
  }
}

// The two Codex built-ins that have a chat path. Shapes read from `codex app-server generate-ts`,
// codex-cli 0.172.0 (upstream codex-rs/app-server-protocol: v2/review.rs for review/start, common.rs for
// the method names thread/compact/start and review/start). `delivery` is left out: inline is the default.
export function compactStartParams(threadId: string): { threadId: string } {
  return { threadId }
}

export function reviewStartParams(threadId: string): { threadId: string; target: { type: 'uncommittedChanges' } } {
  return { threadId, target: { type: 'uncommittedChanges' } }
}

export interface FileChange {
  path: string
  kind: string
  diff: string
}
export interface DecodedRequest {
  request: ChatRequest
  questionIds: string[] | null
  /** Claude's `tool_use_id` for the call this request is about — Codex has no equivalent field. */
  toolUseId?: string
  /** The tool call's raw input, carried through so the answer can echo it back unchanged. */
  input?: Record<string, unknown>
  /** Claude's `permission_suggestions` filtered to `destination: 'session'` — what `acceptForSession` grants. */
  suggestions?: unknown[]
}

export function askFormOf(questions: unknown): AskForm {
  const list = arr(questions) ?? []
  return {
    questions: list.map((q) => {
      const qo = obj(q) ?? {}
      const options = arr(qo.options) ?? []
      return {
        header: str(qo.header) ?? '',
        question: str(qo.question) ?? '',
        options: options.map((o) => {
          const oo = obj(o) ?? {}
          return { label: str(oo.label) ?? '', description: str(oo.description) || null }
        }),
        multiSelect: false
      }
    })
  }
}

/** Kept only when `availableDecisions` is absent, or names 'acceptForSession' among its entries. */
function decisionsOf(availableDecisions: unknown): ApprovalDecision[] {
  const list = arr(availableDecisions)
  const keepAcceptForSession = list === null || list.some((d) => d === 'acceptForSession')
  return keepAcceptForSession ? ['accept', 'acceptForSession', 'decline'] : ['accept', 'decline']
}

/** A diff's lines, dropping the one trailing empty line a final newline produces. */
function diffLines(diff: string): string[] {
  const lines = diff.split(/\r?\n/)
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function cutLines(lines: string[], max: number): string[] {
  return lines.length <= max ? lines : [...lines.slice(0, max - 1), '…']
}

/** null means "not one this adapter answers" — the caller sends encodeError(UNSUPPORTED_REQUEST). */
export function decodeServerRequest(
  frame: Extract<CodexFrame, { kind: 'request' }>,
  fileChanges: ReadonlyMap<string, FileChange[]>
): DecodedRequest | null {
  const p = obj(frame.params) ?? {}
  const id = String(frame.id)
  switch (frame.method) {
    case 'item/tool/requestUserInput':
    case 'tool/requestUserInput': {
      const questions = arr(p.questions) ?? []
      const questionIds = questions.map((q) => str(obj(q)?.id) ?? '')
      return { request: { id, kind: 'question', form: askFormOf(p.questions) }, questionIds }
    }
    case 'item/commandExecution/requestApproval': {
      const actionCommands = (arr(p.commandActions) ?? [])
        .map((a) => str(obj(a)?.command))
        .filter((c): c is string => !!c)
      const command = str(p.command)
      const lines = actionCommands.length > 0 ? actionCommands : command ? [command] : []
      const reason = str(p.reason)
      if (reason) lines.push(reason)
      return { request: { id, kind: 'approval', about: { tool: 'shell', lines }, decisions: decisionsOf(p.availableDecisions) }, questionIds: null }
    }
    case 'item/fileChange/requestApproval': {
      const itemId = str(p.itemId) ?? ''
      const changes = fileChanges.get(itemId) ?? []
      const changeLines = changes.flatMap((c) => [`${c.kind} ${c.path}`, ...diffLines(c.diff)])
      const lines = changes.length === 0 ? [itemId] : cutLines(changeLines, 60)
      return { request: { id, kind: 'approval', about: { tool: 'apply_patch', lines }, decisions: decisionsOf(p.availableDecisions) }, questionIds: null }
    }
    default:
      return null
  }
}

export function encodeAnswer(id: JsonRpcId, decoded: DecodedRequest, answer: ChatAnswer): string {
  if (answer.kind === 'approval') return encodeResponse(id, { decision: answer.decision })
  const form = decoded.request.kind === 'question' ? decoded.request.form : { questions: [] }
  const questionIds = decoded.questionIds ?? []
  const answers = Object.fromEntries(questionIds.map((qid, i) => [qid, { answers: expectedAnswers(form, answer.answers, i) }]))
  return encodeResponse(id, { answers })
}

export type ProtocolEffect =
  | { type: 'event'; event: ChatEvent }
  | { type: 'thread'; threadId: string; rolloutPath: string | null }
  | { type: 'turn'; turnId: string | null }
  | { type: 'resolved'; requestId: JsonRpcId }
  | { type: 'fileChange'; itemId: string; changes: FileChange[] }
  /** Claude only: a tool_use this session asked about has been answered — the `user` echo carrying
   *  its `tool_result`. Mirrors `resolved` for Codex's requestId, keyed by Claude's `tool_use_id`. */
  | { type: 'resolvedTool'; toolUseId: string }
  /** Claude only: `system/status`'s `permissionMode` is a partial update — it says nothing about the
   *  model, so it cannot be folded into a full `model` event without inventing one. The adapter
   *  patches `state.model.permissionMode` in place and leaves the rest of the model alone. */
  | { type: 'permissionMode'; mode: ShownPermissionMode }
  /** Claude only, for now: a rate-limit signal, straight through to a ChatEvent of the same shape —
   *  see RateLimitInfo (core/chat/types.ts) for where each field comes from. */
  | { type: 'rateLimit'; info: RateLimitInfo }
  /** Claude only: what a completed turn left sitting in the context. `windowByModel` is every model
   *  the frame accounted for, the sub-agent's included, because the frame does not say which one the
   *  conversation is on and the adapter does. Emitted only when the figures are usable, so an aborted
   *  turn's row of zeros cannot blank a chip that was reading correctly a moment ago. */
  | { type: 'usage'; usedTokens: number; windowByModel: Record<string, number> }
  /** Claude only: `system/commands_changed` — the full list of commands, as the wire sent it (unfiltered;
   *  core/chat/claudeCommands.ts shapes it). */
  | { type: 'commands'; commands: unknown }
  /** Claude only: `system/init`'s `terminal_slash_commands`, the names bound to a local terminal. */
  | { type: 'terminalCommands'; names: string[] }

/** The sentence a failed codex turn's message carries. codex 0.160 forwards the API's own error body
 *  as the message (`{"type":"error","status":400,"error":{"type":…,"message":"…"}}`, measured
 *  2026-10-04), which the pane printed as JSON. Anything that is not such a body is returned as is. */
export function readableCodexError(message: string): string {
  if (!message.trimStart().startsWith('{')) return message
  try {
    const body = obj(JSON.parse(message))
    return str(obj(body?.error)?.message ?? null) ?? str(body?.message ?? null) ?? message
  } catch {
    return message
  }
}

export function effectsOf(frame: Extract<CodexFrame, { kind: 'notification' }>): ProtocolEffect[] {
  const p = obj(frame.params) ?? {}
  switch (frame.method) {
    case 'thread/started': {
      const thread = obj(p.thread)
      const threadId = thread ? str(thread.id) : null
      return threadId ? [{ type: 'thread', threadId, rolloutPath: str(thread?.path ?? null) }] : []
    }
    case 'turn/started': {
      const turnId = str(obj(p.turn)?.id ?? null)
      return turnId ? [{ type: 'turn', turnId }, { type: 'event', event: { type: 'status', status: 'working' } }] : []
    }
    case 'turn/completed': {
      const turn = obj(p.turn) ?? {}
      const out: ProtocolEffect[] = [{ type: 'turn', turnId: null }]
      if (turn.status === 'failed') {
        const message = readableCodexError(str(obj(turn.error)?.message ?? null) ?? 'turn failed')
        out.push({ type: 'event', event: { type: 'error', message } })
      }
      out.push({ type: 'event', event: { type: 'status', status: 'idle' } })
      return out
    }
    case 'thread/settings/updated': {
      const ts = obj(p.threadSettings) ?? {}
      const collab = obj(ts.collaborationMode)
      const model = {
        model: str(ts.model),
        effort: str(ts.effort),
        permissionMode: isPermissionMode(collab?.mode) ? collab.mode : 'default'
      }
      return [{ type: 'event', event: { type: 'model', model } }]
    }
    case 'serverRequest/resolved': {
      const requestId = p.requestId
      return typeof requestId === 'string' || typeof requestId === 'number' ? [{ type: 'resolved', requestId }] : []
    }
    case 'item/started': {
      const item = obj(p.item)
      if (!item || item.type !== 'fileChange') return []
      const itemId = str(item.id)
      if (!itemId) return []
      const changes = (arr(item.changes) ?? []).map((c) => {
        const co = obj(c) ?? {}
        return { path: str(co.path) ?? '', kind: str(obj(co.kind)?.type ?? null) ?? 'update', diff: str(co.diff) ?? '' }
      })
      return [{ type: 'fileChange', itemId, changes }]
    }
    case 'error': {
      const message = str(obj(p.error)?.message ?? null)
      return message === null ? [] : [{ type: 'event', event: { type: 'error', message } }]
    }
    default:
      return []
  }
}
