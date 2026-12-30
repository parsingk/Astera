// The app's half of `sessions-cancel` for a chat it writes (Mobile M3b design §4.2): the Host asks through the orch-act
// `chatInterrupt` (HOST_ACT_CHAT_INTERRUPT), and ipc.ts answers it here. Never rejects, as answerSlackCard does not: the
// Host reads the reason from the value.
export async function interruptChat(
  chat: { has(id: string): boolean; stopTurn(id: string): Promise<{ outcome: 'confirmed' | 'not-running' }> },
  args: unknown
): Promise<{ outcome: 'confirmed' | 'not-running' } | { reason: string }> {
  const [id] = Array.isArray(args) ? (args as unknown[]) : []
  if (typeof id !== 'string') return { reason: 'bad-args' }
  if (!chat.has(id)) return { reason: 'not-held' }
  try {
    return await chat.stopTurn(id)
  } catch (err) {
    return { reason: err instanceof Error ? err.message : String(err) }
  }
}
