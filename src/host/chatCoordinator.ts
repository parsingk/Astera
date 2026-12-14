// A registered agent as a Run's coordinator, from an ACP chat session (the chat kind): the Host opens the agent's chat with
// no prompt, and once the Run's coordinator slot holds the chat (the command layer's `afterAttach`), sends it the chat
// hand-over brief as its first prompt. The chat has the Astera MCP tools (host/chatTools.ts), so the brief names
// them, and Astera sends it the Run's news as turns (the dispatch loop's chat branch). Nothing is written to the specs
// folder: the brief is the prompt itself, which an ACP prompt carries whole where a terminal's argv could not.
// **Why after the attach:** the chat's collaboration calls are admitted only for a session its Run's slot names, so a first
// turn that began inside the create would have its first calls refused.

import type { AcpSessionManager } from './acpSessions'

/** How long a brief refused as busy waits for the chat to read idle before it is given up (a news turn that got in first
 *  is short; a chat stuck running is not a coordinator that can be briefed). */
const BRIEF_IDLE_WAIT_MS = 120_000
/** How many times the brief is retried after a busy refusal: each one waits for the chat to read idle again. */
const BRIEF_RETRIES = 5

const isBusy = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 'BUSY'

/**
 * Opens a Run's chat coordinator and answers its session id and the step that briefs it. The create is asked as an unboxed
 * caller, as the terminal coordinator's is, with no `unattended` choice: the agent's permission prompts follow the app-wide
 * permission setting. A create that throws (the registration deleted, Enforce, a program that is not there) propagates, and
 * the command's start-failure path answers it as it answers any coordinator's. **A registration hidden since the Job was made
 * is not refused here**: the ACP create has no such check, so hostOrchDeps' chat branch asks first, before any process starts.
 *
 * `afterAttach` arms the first-turn watch (`arm`) and then sends the brief, in that order, so the first turn cannot end
 * before it is watched. A send refused as busy (a news turn got in first) does not fail it: it is retried, in the
 * background, each time the chat reads idle, up to a bound; giving up is logged. The log never holds the brief.
 */
export async function startChatCoordinator(
  d: {
    acp: Pick<AcpSessionManager, 'create' | 'send' | 'subscribe' | 'record'>
    log?: (line: string) => void
    /** The first-turn watch, told just before the brief is sent. */
    arm?: (sessionId: string) => void
    /** Default BRIEF_IDLE_WAIT_MS; tests shorten it. */
    idleWaitMs?: number
  },
  a: { runId: string; cwd: string; agentId: string; brief: string }
): Promise<{ sessionId: string; afterAttach: () => Promise<void> }> {
  const row = await d.acp.create(
    {
      agentId: a.agentId,
      cwd: a.cwd,
      // The title a terminal coordinator gets, so a person can tell what it is
      title: `Coordinator · ${a.runId.slice(0, 12)}`,
      startedBy: 'agent'
    },
    { callerBoxed: false }
  )
  const id = row.id
  d.log?.(`chat coordinator ${id} started for ${a.runId} on ${a.agentId}`)
  const waitMs = d.idleWaitMs ?? BRIEF_IDLE_WAIT_MS

  const attempt = async (): Promise<void> => {
    // Watched from the moment it can take the brief; a chat that is busy refuses the send below and is not armed
    if (d.acp.record(id)?.lifecycle === 'ready') d.arm?.(id)
    await d.acp.send(id, a.brief)
  }

  /** Resolves true when the chat reads idle (now, or at its next idle signal), false at the bound or when it ended. */
  const idle = (ms: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (d.acp.record(id)?.lifecycle === 'ready') return resolve(true)
      let off = (): void => {}
      const timer = setTimeout(() => done(false), ms)
      timer.unref?.()
      const done = (v: boolean): void => {
        clearTimeout(timer)
        off()
        resolve(v)
      }
      off = d.acp.subscribe((sid, s) => {
        if (sid !== id) return
        if (s.type === 'ended') done(false)
        else if (s.status === 'idle') done(true)
      })
    })

  const retry = async (): Promise<void> => {
    const deadline = Date.now() + waitMs
    for (let n = 0; n < BRIEF_RETRIES; n++) {
      const left = deadline - Date.now()
      if (left <= 0 || !(await idle(left))) break
      try {
        await attempt()
        return
      } catch (e) {
        if (!isBusy(e)) {
          d.log?.(`chat coordinator ${id}: its hand-over brief could not be sent: ${String(e)}`)
          return
        }
      }
    }
    d.log?.(`chat coordinator ${id}: gave up sending its hand-over brief, the chat never read idle`)
  }

  const afterAttach = async (): Promise<void> => {
    try {
      await attempt()
    } catch (e) {
      if (!isBusy(e)) throw e
      d.log?.(`chat coordinator ${id} is busy: its hand-over brief is sent once it is idle`)
      void retry().catch((err) => d.log?.(`chat coordinator ${id}: its hand-over brief could not be sent: ${String(err)}`))
    }
  }
  return { sessionId: id, afterAttach }
}
