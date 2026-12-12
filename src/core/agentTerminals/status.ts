import type { PresetKey } from '../settings/externalReviewers'
import type { SessionUsage } from '../types'
import type { SessionState } from '../hooks/sessionState'

export interface AgentTerminalStatus {
  /** When the writer wrote it (epoch ms, its own clock): agy's capture and OpenCode's plugin both stamp the file. */
  at?: number
  state?: SessionState
  prompt?: 'permission' | 'question' | null
  conversationId?: string
  model?: string
  usage?: SessionUsage
  /** agy's `context_window.total_output_tokens`: a finite number of at least 0, else absent. */
  outputTokens?: number
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

/** What a session's status file says, for the preset that wrote it. Bad input reads as nothing; absent fields stay absent. */
export function readAgentStatus(preset: PresetKey, json: unknown): AgentTerminalStatus {
  if (!isObj(json)) return {}
  const fields = preset === 'opencode' ? readOpenCode(json) : preset === 'antigravity' ? readAgy(json) : null
  if (fields === null) return {}
  const at = num(json.at)
  return at !== undefined ? { at, ...fields } : fields
}

function readOpenCode(j: Record<string, unknown>): AgentTerminalStatus {
  const out: AgentTerminalStatus = {}
  if (j.state === 'working' || j.state === 'waiting' || j.state === 'unknown') out.state = j.state
  if (j.prompt === 'permission' || j.prompt === 'question' || j.prompt === null) out.prompt = j.prompt
  const id = str(j.sessionId)
  if (id !== undefined) out.conversationId = id
  return out
}

function readAgy(j: Record<string, unknown>): AgentTerminalStatus {
  const out: AgentTerminalStatus = {}
  if (j.agent_state === 'working' || j.agent_state === 'tool_use') out.state = 'working'
  else if (j.agent_state === 'idle') out.state = 'waiting'
  if (j.tool_confirmation_pending === true) out.prompt = 'permission'
  const id = str(j.conversation_id)
  if (id !== undefined) out.conversationId = id
  if (isObj(j.model)) {
    const m = str(j.model.display_name) ?? str(j.model.id)
    if (m !== undefined) out.model = m
  }
  let context: SessionUsage['context'] = null
  const cw = j.context_window
  const outTokens = isObj(cw) ? num(cw.total_output_tokens) : undefined
  if (outTokens !== undefined && outTokens >= 0) out.outputTokens = outTokens
  const pct = isObj(cw) ? num(cw.used_percentage) : undefined
  if (isObj(cw) && pct !== undefined) {
    context = {
      usedPercent: Math.round(pct),
      usedTokens: num(cw.total_input_tokens) ?? null,
      windowSize: num(cw.context_window_size) ?? null
    }
  }
  let weekly: SessionUsage['weekly'] = null
  if (isObj(j.quota)) {
    for (const [name, b] of Object.entries(j.quota)) {
      if (!name.endsWith('weekly') || !isObj(b)) continue
      const rem = num(b.remaining_fraction)
      if (rem === undefined) continue
      weekly = { usedPercent: Math.round((1 - rem) * 100), resetsAt: str(b.reset_time) ?? null }
      break
    }
  }
  if (context !== null || weekly !== null) out.usage = { context, session: null, weekly }
  return out
}
