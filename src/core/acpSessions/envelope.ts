// The normalized event envelope (spec 3.4) and the mapping from ACP session/update notifications to it.
// Every agent-supplied free text passes through redactAgentText, but a message's: it arrives in chunks, and only the
// journal, which joins them, can tell a secret that one chunk begins and the next ends. `_meta` is never read.
import { configOptionsOf, type AcpUpdate } from '../acp/connection'
import type { AcpConfigOption } from '../acp/connection'
import { redactAgentText, TURN_TEXT_MAX } from '../acp/shared'

export const ENVELOPE_SCHEMA_VERSION = 1
export const TOOL_TEXT_MAX = 2_000
const TITLE_MAX = 300
const NAME_MAX = 100
const DESCRIPTION_MAX = 500
export const CONFIG_OPTIONS_MAX = 50
export const CONFIG_VALUES_MAX = 100
export const PLAN_ENTRIES_MAX = 100

export type EnvelopeKind = 'session.started' | 'session.ready' | 'session.closed' | 'session.state'
  | 'message.delta' | 'message.completed' | 'tool.requested' | 'tool.updated' | 'tool.result'
  | 'permission.requested' | 'permission.resolved' | 'config.updated' | 'usage.updated' | 'plan.updated'
  | 'turn.started' | 'turn.finished' | 'checkpoint.created' | 'transport.disconnected' | 'transport.reconnected' | 'error' | 'notice'

export interface ProviderEventEnvelope<T = unknown> {
  schemaVersion: number; eventId: string; sessionId: string; providerId: string; runtimeId: string
  generation: number; sequence: number; providerCursor?: string; turnId?: string; occurredAt: string
  kind: string; payload: T; replayed?: boolean
}
export interface EnvelopeDraft { kind: EnvelopeKind; payload: unknown; turnId?: string; replayed?: boolean }
export interface MessageDelta { messageId?: string; role: 'user' | 'assistant'; text: string }
export interface MessageCompleted { messageId?: string; role: 'user' | 'assistant'; final: true }
export interface ToolPayload { toolCallId: string; title?: string; kind?: string; status?: 'pending' | 'in_progress' | 'completed' | 'failed'; paths?: string[]; args?: string; result?: string }
export interface PermissionRequested { requestId: string; toolCallId?: string; title: string; kind?: string; options: { optionId: string; kind: string; name?: string }[]; expiresAt?: string }
export interface PermissionResolved { requestId: string; outcome: 'selected' | 'cancelled'; optionId?: string; by: 'person' | 'cli' | 'policy' | 'unattended' | 'cancel' | 'replay' }
export interface UsagePayload { used?: number; size?: number; cost?: { amount: number; currency: string } }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const STATUSES = ['pending', 'in_progress', 'completed', 'failed']

function blockText(c: unknown): string {
  if (!isObj(c)) return ''
  if (c.type === 'text') return typeof c.text === 'string' ? c.text : ''
  if (c.type === 'image') return '[image]'
  if (c.type === 'resource_link') return `[resource: ${str(c.uri) ?? ''}]`
  if (c.type === 'resource') return `[resource: ${(isObj(c.resource) ? str(c.resource.uri) : undefined) ?? ''}]`
  return ''
}

function toolText(v: unknown): string | undefined {
  if (v === undefined) return undefined
  let s: string | undefined
  try { s = JSON.stringify(v) } catch { s = undefined }
  return s === undefined ? undefined : redactAgentText(s, TOOL_TEXT_MAX)
}

function toolPayload(u: Record<string, unknown>): ToolPayload | undefined {
  const id = str(u.toolCallId)
  if (!id) return undefined
  const p: ToolPayload = { toolCallId: redactAgentText(id, NAME_MAX) }
  if (typeof u.title === 'string') p.title = redactAgentText(u.title, TITLE_MAX)
  if (typeof u.kind === 'string') p.kind = redactAgentText(u.kind, NAME_MAX)
  if (typeof u.status === 'string' && STATUSES.includes(u.status)) p.status = u.status as ToolPayload['status']
  if (Array.isArray(u.locations)) {
    const paths = u.locations.flatMap((l) => (isObj(l) && typeof l.path === 'string' ? [redactAgentText(l.path, 1_000)] : []))
    if (paths.length) p.paths = paths
  }
  const args = toolText(u.rawInput)
  if (args !== undefined) p.args = args
  const result = toolText(u.rawOutput !== undefined ? u.rawOutput : u.content)
  if (result !== undefined) p.result = result
  return p
}

const malformed = (name: unknown): EnvelopeDraft => ({
  kind: 'notice', payload: { cause: 'malformed-update', update: typeof name === 'string' ? redactAgentText(name, NAME_MAX) : '' }
})

function safeConfigOptions(v: unknown): AcpConfigOption[] {
  const r = (s: string, max: number): string => redactAgentText(s, max)
  return configOptionsOf(v).slice(0, CONFIG_OPTIONS_MAX).map((o) => ({
    id: r(o.id, NAME_MAX), name: r(o.name, TITLE_MAX), type: o.type,
    ...(o.description !== undefined ? { description: r(o.description, DESCRIPTION_MAX) } : {}),
    ...(o.category !== undefined ? { category: r(o.category, NAME_MAX) } : {}),
    currentValue: typeof o.currentValue === 'string' ? r(o.currentValue, NAME_MAX) : o.currentValue,
    ...(o.options ? { options: o.options.slice(0, CONFIG_VALUES_MAX).map((x) => ({
      value: r(x.value, NAME_MAX), name: r(x.name, TITLE_MAX),
      ...(x.description !== undefined ? { description: r(x.description, DESCRIPTION_MAX) } : {})
    })) } : {})
  }))
}

const OPTION_TEXT_MAX = 200
/** The agent's own text in an option (names, descriptions, values, the current value) redacted and capped, as the app and
 *  controllers read it; `id`, `category` and `type` are left as they are. */
export const redactedOptions = (options: AcpConfigOption[]): AcpConfigOption[] =>
  options.map((o) => ({
    ...o,
    name: redactAgentText(o.name, OPTION_TEXT_MAX),
    ...(o.description !== undefined ? { description: redactAgentText(o.description, OPTION_TEXT_MAX) } : {}),
    ...(typeof o.currentValue === 'string' ? { currentValue: redactAgentText(o.currentValue, OPTION_TEXT_MAX) } : {}),
    ...(o.options !== undefined
      ? {
          options: o.options.map((v) => ({
            ...v,
            value: redactAgentText(v.value, OPTION_TEXT_MAX),
            name: redactAgentText(v.name, OPTION_TEXT_MAX),
            ...(v.description !== undefined ? { description: redactAgentText(v.description, OPTION_TEXT_MAX) } : {})
          }))
        }
      : {})
  }))
/** The same for a file: `id` and `category` redacted too, since nothing is set by what a file holds. `v` is what a file
 *  held, so what is no option is left out. */
export const storedOptions = (v: unknown): AcpConfigOption[] =>
  redactedOptions(configOptionsOf(v)).map((o) => ({
    ...o,
    id: redactAgentText(o.id, OPTION_TEXT_MAX),
    ...(o.category !== undefined ? { category: redactAgentText(o.category, OPTION_TEXT_MAX) } : {})
  }))

export function normalizeUpdate(u: AcpUpdate, turnId: string | undefined): EnvelopeDraft[] {
  const up = u.update
  const out = ((): EnvelopeDraft[] => {
    switch (up.sessionUpdate) {
      case 'agent_message_chunk':
      case 'user_message_chunk': {
        if (blockText(up.content) === '') return []
        const payload: MessageDelta = {
          role: up.sessionUpdate === 'agent_message_chunk' ? 'assistant' : 'user',
          text: blockText(up.content).slice(0, TURN_TEXT_MAX)
        }
        const messageId = str(up.messageId)
        if (messageId) payload.messageId = redactAgentText(messageId, NAME_MAX)
        return [{ kind: 'message.delta', payload }]
      }
      case 'agent_thought_chunk':
      case 'available_commands_update':
      case 'session_info_update':
        return []
      case 'tool_call': {
        const p = toolPayload(up)
        return p ? [{ kind: 'tool.requested', payload: p }] : [malformed(up.sessionUpdate)]
      }
      case 'tool_call_update': {
        const p = toolPayload(up)
        if (!p) return [malformed(up.sessionUpdate)]
        return [{ kind: p.status === 'completed' || p.status === 'failed' ? 'tool.result' : 'tool.updated', payload: p }]
      }
      case 'plan': {
        const entries = Array.isArray(up.entries) ? up.entries.slice(0, PLAN_ENTRIES_MAX).flatMap((e) => {
          if (!isObj(e) || typeof e.content !== 'string') return []
          const o: Record<string, string> = { content: redactAgentText(e.content, TITLE_MAX) }
          if (typeof e.priority === 'string') o.priority = redactAgentText(e.priority, NAME_MAX)
          if (typeof e.status === 'string') o.status = redactAgentText(e.status, NAME_MAX)
          return [o]
        }) : []
        return [{ kind: 'plan.updated', payload: { entries } }]
      }
      case 'usage_update': {
        const p: UsagePayload = {}
        if (typeof up.used === 'number') p.used = up.used
        if (typeof up.size === 'number') p.size = up.size
        if (isObj(up.cost) && typeof up.cost.amount === 'number' && typeof up.cost.currency === 'string')
          p.cost = { amount: up.cost.amount, currency: redactAgentText(up.cost.currency, 10) }
        return [{ kind: 'usage.updated', payload: p }]
      }
      case 'config_option_update':
        return [{ kind: 'config.updated', payload: { configOptions: safeConfigOptions(up.configOptions), confirmed: true } }]
      case 'current_mode_update': {
        const modeId = str(up.currentModeId)
        return modeId ? [{ kind: 'config.updated', payload: { modeId: redactAgentText(modeId, NAME_MAX) } }] : []
      }
      default:
        if (typeof up.sessionUpdate !== 'string') return [malformed(up.sessionUpdate)]
        return [{ kind: 'notice', payload: { cause: 'unknown-update', update: redactAgentText(String(up.sessionUpdate), NAME_MAX) } }]
    }
  })()
  return out.map((d) => {
    const r: EnvelopeDraft = { kind: d.kind, payload: d.payload }
    if (turnId !== undefined) r.turnId = turnId
    if (u.replaying) r.replayed = true
    return r
  })
}
