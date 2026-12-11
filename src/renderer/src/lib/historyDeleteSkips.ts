// What History > delete says about the projects it skipped. A reason is a tag from main (SESSION:<title>, RUN:<name>,
// FAILED, UNKNOWN when the Host did not answer, or AGENT_HISTORY when the folder keeps Antigravity/OpenCode
// conversations, which are never deleted, so it stays hidden), so the sentence is built here.
export interface HistorySkipMessage {
  key: 'settings.history.deleteBusy' | 'settings.history.deleteFailed' | 'history.delete.inUseUnknown' | 'settings.history.deleteAgentKept'
  params: { count: number; name?: string }
}

export function historySkipMessages(skipped: ReadonlyArray<{ projectPath: string; reason: string }>): HistorySkipMessage[] {
  const failed = skipped.filter((s) => s.reason === 'FAILED')
  const unknown = skipped.filter((s) => s.reason === 'UNKNOWN')
  const agentKept = skipped.filter((s) => s.reason === 'AGENT_HISTORY')
  const busy = skipped.filter((s) => s.reason !== 'FAILED' && s.reason !== 'UNKNOWN' && s.reason !== 'AGENT_HISTORY')
  const out: HistorySkipMessage[] = []
  if (busy.length > 0) out.push({ key: 'settings.history.deleteBusy', params: { count: busy.length, name: busy[0].reason.slice(busy[0].reason.indexOf(':') + 1) } })
  if (unknown.length > 0) out.push({ key: 'history.delete.inUseUnknown', params: { count: unknown.length } })
  if (failed.length > 0) out.push({ key: 'settings.history.deleteFailed', params: { count: failed.length } })
  if (agentKept.length > 0) out.push({ key: 'settings.history.deleteAgentKept', params: { count: agentKept.length } })
  return out
}
