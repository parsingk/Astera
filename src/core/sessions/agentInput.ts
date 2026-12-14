// The one way text goes into an agent session (an `agt_` terminal or an `acp_` chat) from something that is not the
// person at the keyboard: the scheduler, a Slack reply, the app's browser send (release step 7), and the Host continuing
// an Antigravity session once its limit lifts (release step 9, host/agentLimitResume.ts). The Host answers it
// (host/agentInput.ts); this file is the shape of its answer and the one cleaning of the text, node-free so core/slack can
// use both.

/** Who is typing: a schedule's round, a person's Slack reply, a person's send from the app (the browser's), or the Host
 *  continuing a session after its limit lifted (`limit`, release step 9), which is no person's typing, as a round is not, nor is `news`, Astera's report of a Run to its chat coordinator. */
export type AgentInputBy = 'schedule' | 'slack' | 'person' | 'limit' | 'news'

/** `typed: true` says the text is already in the agent's input and only the Enter was withheld (a prompt opened, or the
 *  agent went unreadable or ended, while the text was being drawn): sending it again would type it twice.
 *  `BUSY` says why nothing was typed: the agent is working, shows a prompt, is in a state nobody has read, or (a chat
 *  session) is not ready for a turn. */
export type AgentInputResult =
  | { ok: true }
  | { ok: false; code: 'NOT_FOUND' | 'EMPTY' }
  | { ok: false; code: 'ENDED'; typed?: true }
  | { ok: false; code: 'BUSY'; reason: 'working' | 'prompt' | 'unknown' | 'not-ready'; typed?: true }

export interface AgentInput {
  deliver(id: string, text: string, by: AgentInputBy): Promise<AgentInputResult>
}

/** The text as one line a TUI takes as typing: line breaks and runs of spaces become one space, other control
 *  characters (an ESC or Ctrl-C would act on the agent, not type) are dropped, the ends are trimmed. */
export function agentInputText(text: string): string {
  return text
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
