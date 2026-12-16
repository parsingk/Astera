// Whether an agent terminal session (an `agt_` id) is free to be typed into. Node-free. The spawner answers null for
// these sessions; the agent terminal manager's turn answers here. Free only when it is alive, waiting and showing no
// prompt: working, any permission or question prompt, an unknown state and a gone session all count as busy, so
// nothing is typed at a prompt or into a state nobody has read.
import type { SessionState } from '../hooks/sessionState'

export function agentTerminalBusy(
  t: { alive: boolean; state: SessionState; prompt: 'permission' | 'question' | null } | null
): boolean | null {
  if (t === null) return null
  return !(t.alive && t.state === 'waiting' && t.prompt === null)
}
