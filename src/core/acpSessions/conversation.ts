// An ACP session's journal rendered as the conversation view's turns (S5 Task 5), and the two shapes made from those
// turns: `sessions read`'s ChatTurn lines and the checkpoint briefing's TabResumeInput. Pure and node-free: every import
// but shared.ts's redaction is a type. No text of its own: what a turn says is what the journal holds; the trimmed and
// incomplete notices travel as flags beside the turns and are worded by the app (Task 11).
import { redactAgentText, TURN_TEXT_MAX } from '../acp/shared'
import type { ConvPart, ConvToolOutcome, ConvTurn, ToolPart } from '../history/convTypes'
import type { ChatTurn } from '../sessions/chatRead'
import type { TabResumeInput } from '../orchestration/tabResume'
import type { TranscriptMessage } from '../types'
import type { ProviderEventEnvelope } from './envelope'

/** An error's message, cut like a tool's text (envelope.ts's TOOL_TEXT_MAX, not imported: envelope.ts is not node-free). */
const FAILURE_TEXT_MAX = 2_000
/** The ACP tool kinds that change files, whose paths are the briefing's edited files. */
const EDIT_KINDS = new Set(['edit', 'delete', 'move'])
/** Paths a file-changing tool part carries, at most; the briefing lists 20 files in all (tabResume.ts HANDOVER_FILES_MAX). */
const EDIT_PATHS_MAX = 20
/** How many turns the briefing's tail holds (tabResume.ts TAIL_MESSAGES_MAX). */
const RESUME_TAIL_TURNS = 6

/** The tool part of an ACP `edit`, `delete` or `move`, with the paths it changed: still a `ConvPart` to every reader (the
 *  pane and chatTurnsOf read only the fields `ConvPart` declares), and the only place resumeInputOf finds the paths, since
 *  `target` is the title when there is one. */
type EditToolPart = ToolPart & { paths?: string[] }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

interface TextB { kind: 'text'; chunks: string[] }
interface ToolB { kind: 'tool'; id: string; title?: string; acpKind?: string; paths?: string[]; outcome: ConvToolOutcome | null }
interface FailureB { kind: 'failure'; message: string }
interface TurnB { id: string; role: 'user' | 'assistant'; timestamp: string; parts: Array<TextB | ToolB | FailureB> }

/** The first `n` characters of `s`, never ending inside a surrogate pair. */
const firstChars = (s: string, n: number): string => {
  const c = s.charCodeAt(n - 1)
  return s.slice(0, n > 0 && c >= 0xd800 && c <= 0xdbff ? n - 1 : n)
}

/** A turn's text parts cut so their text is at most TURN_TEXT_MAX characters and ends with `…` when anything was cut; its
 *  tool and failure parts are kept. */
function capped(parts: ConvPart[]): ConvPart[] {
  let total = 0
  for (const p of parts) if (p.kind === 'text') total += p.text.length
  if (total <= TURN_TEXT_MAX) return parts
  let budget = TURN_TEXT_MAX - 1
  let cut = false
  const out: ConvPart[] = []
  for (const p of parts) {
    if (p.kind !== 'text') out.push(p)
    else if (cut) continue
    else if (p.text.length <= budget) {
      out.push(p)
      budget -= p.text.length
    } else {
      out.push({ kind: 'text', text: `${firstChars(p.text, budget)}…` })
      cut = true
    }
  }
  return out
}

function finished(p: TextB | ToolB | FailureB): ConvPart {
  if (p.kind === 'failure') return p
  // Merged, the text is checked again as a whole: a secret split across two deltas passed the normalizer chunk by chunk
  if (p.kind === 'text') return { kind: 'text', text: redactAgentText(p.chunks.join(''), Number.MAX_SAFE_INTEGER) }
  const part: EditToolPart = { kind: 'tool', id: p.id, name: p.acpKind ?? 'tool', target: p.title ?? p.paths?.[0] ?? '', outcome: p.outcome }
  if (p.acpKind !== undefined && EDIT_KINDS.has(p.acpKind) && p.paths !== undefined) part.paths = p.paths.slice(0, EDIT_PATHS_MAX)
  return part
}

/** The conversation a journal holds, oldest turn first. Replayed events (a `session/load` history, journaled once already
 *  as it happened) and any eventId seen before are skipped (UA-12, UA-21). `message.delta`s join the text part of their
 *  `messageId`, wherever it is; one with no id joins the text right before it of the same role. A turn is the run of
 *  parts of one role, except that each user message with an id is a turn of its own; tool parts and failures are the
 *  agent's. A tool's call and updates, in any order, are one part: an
 *  update's fields win, the call fills what no update set, and the outcome is the `tool.result`'s status. Tool `args` and
 *  `result` are never read (they may be cut JSON). `message.completed`, and every kind with no part, are skipped. */
export function conversationOf(events: readonly ProviderEventEnvelope[]): ConvTurn[] {
  const seen = new Set<string>()
  const turns: TurnB[] = []
  const messages = new Map<string, TextB>()
  const tools = new Map<string, ToolB>()

  /** The last turn when it is `role`'s, else a new one; `own` asks for a new one anyway. */
  const turnFor = (e: ProviderEventEnvelope, role: 'user' | 'assistant', own = false): TurnB => {
    const last = turns.at(-1)
    if (!own && last !== undefined && last.role === role) return last
    const t: TurnB = { id: e.eventId, role, timestamp: e.occurredAt, parts: [] }
    turns.push(t)
    return t
  }

  const onDelta = (e: ProviderEventEnvelope): void => {
    const p = e.payload
    if (!isObj(p) || (p.role !== 'user' && p.role !== 'assistant') || typeof p.text !== 'string') return
    const role = p.role
    const key = typeof p.messageId === 'string' ? `${role}\n${p.messageId}` : undefined
    const known = key === undefined ? undefined : messages.get(key)
    if (known !== undefined) {
      known.chunks.push(p.text)
      return
    }
    // Each message the person sent is a turn of its own (round 3 fix round, H9), as a Claude or Codex conversation draws
    // two in a row at c102087c (history/conversation.ts, history/codexConversation.ts: one user turn per record): a user
    // message with an id not seen yet starts one. The agent's messages in a row stay one turn, as an assistant run does
    // there; an unnamed chunk joins the text before it, as it always did, since nothing says where its message began
    const turn = turnFor(e, role, role === 'user' && key !== undefined)
    const last = turn.parts.at(-1)
    if (key === undefined && last?.kind === 'text') {
      last.chunks.push(p.text)
      return
    }
    const part: TextB = { kind: 'text', chunks: [p.text] }
    turn.parts.push(part)
    if (key !== undefined) messages.set(key, part)
  }

  const onTool = (e: ProviderEventEnvelope): void => {
    const p = e.payload
    if (!isObj(p) || typeof p.toolCallId !== 'string') return
    let t = tools.get(p.toolCallId)
    if (t === undefined) {
      t = { kind: 'tool', id: p.toolCallId, outcome: null }
      turnFor(e, 'assistant').parts.push(t)
      tools.set(p.toolCallId, t)
    }
    const fill = e.kind === 'tool.requested'
    const title = str(p.title)
    if (title !== undefined && !(fill && t.title !== undefined)) t.title = title
    const kind = str(p.kind)
    if (kind !== undefined && !(fill && t.acpKind !== undefined)) t.acpKind = kind
    const paths = Array.isArray(p.paths) ? p.paths.filter((x): x is string => typeof x === 'string') : []
    if (paths.length > 0 && !(fill && t.paths !== undefined)) t.paths = paths
    if (e.kind === 'tool.result' && (p.status === 'completed' || p.status === 'failed')) t.outcome = { ok: p.status === 'completed', detail: '' }
  }

  const onError = (e: ProviderEventEnvelope): void => {
    const p = e.payload
    if (!isObj(p)) return
    const message = str(p.message) ?? str(p.code) ?? ''
    turnFor(e, 'assistant').parts.push({ kind: 'failure', message: redactAgentText(message, FAILURE_TEXT_MAX) })
  }

  for (const e of events) {
    if (e.replayed === true || seen.has(e.eventId)) continue
    seen.add(e.eventId)
    if (e.kind === 'message.delta') onDelta(e)
    else if (e.kind === 'tool.requested' || e.kind === 'tool.updated' || e.kind === 'tool.result') onTool(e)
    else if (e.kind === 'error') onError(e)
  }

  return turns.map((t) => ({ id: t.id, role: t.role, parts: capped(t.parts.map(finished)), timestamp: t.timestamp }))
}

/** One tool line per call, as chatRead.ts's chatTurnOf writes it. Kept in step with it here because chatRead.ts reads
 *  transcript files and this module stays node-free; conversation.test.ts pins the two to the same output. */
const oneLine = (s: string): string => {
  const lines = s.split(/\r?\n/)
  return lines.length > 1 ? `${lines[0]} …` : s
}

function chatTurnOf(t: ConvTurn): ChatTurn {
  const text: string[] = []
  const tools: string[] = []
  for (const p of t.parts) {
    if (p.kind === 'text') text.push(p.text)
    else if (p.kind === 'failure') text.push(`Turn failed: ${p.message}`)
    else {
      const head = p.target === '' ? p.name : `${p.name} ${oneLine(p.target)}`
      const tail = p.outcome === null ? '' : ` (${p.outcome.ok ? 'ok' : 'failed'}${p.outcome.detail === '' ? '' : `: ${p.outcome.detail}`})`
      tools.push(head + tail)
    }
  }
  return { role: t.role, text: text.join('\n\n'), tools }
}

/** The last `last` turns as `sessions read` prints a chat's turns, oldest first. */
export function chatTurnsOf(turns: readonly ConvTurn[], last: number): ChatTurn[] {
  if (!(last > 0)) return []
  return turns.slice(-Math.floor(last)).map(chatTurnOf)
}

const textOf = (t: ConvTurn): string => t.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : [])).join('\n\n')

/** A delivery marker (`[dlv_…]`), which chatNewsPort's `carried` reads in a user turn as proof that batch was carried. */
const DELIVERY_MARKER = /\[dlv_[^\]]*\]/g

/** The briefing a checkpoint restart starts from (Task 10). **Without any delivery marker**, in every form it is formatted
 *  in: the briefing is the new chat's own first user turn, and a marker quoted from an old news turn there would make an open
 *  Delivery read as carried (chatNews's titleLine strips them for the same reason). Only the ACP side strips: the Claude and
 *  Codex tab resume (resumePacket.ts) takes its input from elsewhere and is unchanged. `requests`: each user turn's text, oldest first. `tail`: the
 *  last six turns that have text. `editedFiles`: the paths of every `edit`, `delete` and `move` tool part, first change
 *  first, once each. Nothing here is a judgement of what the session was doing: the formatter cuts each list. */
export function resumeInputOf(
  turns: readonly ConvTurn[],
  o: { cwd: string; title: string | null; git: TabResumeInput['git'] }
): TabResumeInput {
  const plain = (t: ConvTurn): string => textOf(t).replace(DELIVERY_MARKER, '')
  const requests = turns.filter((t) => t.role === 'user').map(plain).filter((s) => s.trim() !== '')
  const tail: TranscriptMessage[] = turns
    .map((t) => ({ t, text: plain(t) }))
    .filter((x) => x.text.trim() !== '')
    .slice(-RESUME_TAIL_TURNS)
    .map(({ t, text }) => ({ role: t.role, text, ...(t.timestamp !== undefined ? { timestamp: t.timestamp } : {}) }))
  const editedFiles: string[] = []
  const listed = new Set<string>()
  for (const t of turns) {
    for (const p of t.parts) {
      if (p.kind !== 'tool' || !EDIT_KINDS.has(p.name)) continue
      for (const f of (p as EditToolPart).paths ?? []) {
        if (listed.has(f)) continue
        listed.add(f)
        editedFiles.push(f)
      }
    }
  }
  return {
    cwd: o.cwd, title: o.title?.replace(DELIVERY_MARKER, '') ?? null, requests, editedFiles, editedFilesSource: 'transcript', git: o.git, tail,
    lastCommand: null, handoff: { state: 'none' }
  }
}
