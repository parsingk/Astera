// Pure data: no imports, so the renderer's types can name it.
/** What an agent reported about its own usage in one turn, in the units it reported (universal agents Task 21c). Nothing
 *  here is computed or priced by Astera: `tokens` come from the prompt response's `usage`, `context` and `cost` from the
 *  last `usage_update` notification (`used` of a context window of `size`; `cost` in the agent's own currency). A field the
 *  agent did not send, or sent malformed, is left out, and a turn with none carries no `usage` at all. */
export interface AcpUsage {
  tokens?: { input?: number; output?: number; total?: number; thought?: number; cachedRead?: number; cachedWrite?: number }
  context?: { used: number; size: number }
  cost?: { amount: number; currency: string }
}
