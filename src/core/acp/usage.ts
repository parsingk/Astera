// No imports, so the renderer's types can name it.
/** What an agent reported about its own usage in one turn, in the units it reported (universal agents Task 21c). Nothing
 *  here is computed or priced by Astera: `tokens` come from the prompt response's `usage`, `context` and `cost` from the
 *  last `usage_update` notification (`used` of a context window of `size`; `cost` in the agent's own currency). A field the
 *  agent did not send, or sent malformed, is left out, and a turn with none carries no `usage` at all. */
export interface AcpUsage {
  tokens?: { input?: number; output?: number; total?: number; thought?: number; cachedRead?: number; cachedWrite?: number }
  context?: { used: number; size: number }
  cost?: { amount: number; currency: string }
}

const TOKEN_KEYS = ['input', 'output', 'total', 'thought', 'cachedRead', 'cachedWrite'] as const

/** Two turns of one attempt as one: token counts of a prompt response add up, while the context and the cost of a
 *  `usage_update` are cumulative in the session, so the later turn's stand. Undefined when neither reported anything. */
export function mergeUsage(a: AcpUsage | undefined, b: AcpUsage | undefined): AcpUsage | undefined {
  if (a === undefined) return b
  if (b === undefined) return a
  const out: AcpUsage = {}
  if (a.tokens || b.tokens) {
    const tokens: NonNullable<AcpUsage['tokens']> = {}
    for (const k of TOKEN_KEYS) {
      const x = a.tokens?.[k]
      const y = b.tokens?.[k]
      if (x !== undefined || y !== undefined) tokens[k] = (x ?? 0) + (y ?? 0)
    }
    out.tokens = tokens
  }
  const context = b.context ?? a.context
  if (context) out.context = context
  const cost = b.cost ?? a.cost
  if (cost) out.cost = cost
  return out
}
