// What History > delete says about the projects it skipped. A reason is a tag from main (SESSION:<title>, RUN:<name>,
// FAILED, UNKNOWN when the Host did not answer, AGENT_HISTORY when the folder keeps Antigravity/OpenCode conversations,
// which are never deleted, so it stays hidden, or AGENT_HISTORY_UNCHECKED when an agent store could not be read to tell,
// so it stays hidden too), so the sentence is built here.
export interface HistorySkipMessage {
  key: 'settings.history.deleteBusy' | 'settings.history.deleteFailed' | 'history.delete.inUseUnknown' | 'settings.history.deleteAgentKept' | 'settings.history.deleteAgentUnchecked'
  params: { count: number; name?: string }
}

/** The reasons that are not a busy folder's tag. */
const OWN_REASONS: ReadonlySet<string> = new Set(['FAILED', 'UNKNOWN', 'AGENT_HISTORY', 'AGENT_HISTORY_UNCHECKED'])

export function historySkipMessages(skipped: ReadonlyArray<{ projectPath: string; reason: string }>): HistorySkipMessage[] {
  const failed = skipped.filter((s) => s.reason === 'FAILED')
  const unknown = skipped.filter((s) => s.reason === 'UNKNOWN')
  const agentKept = skipped.filter((s) => s.reason === 'AGENT_HISTORY')
  const agentUnchecked = skipped.filter((s) => s.reason === 'AGENT_HISTORY_UNCHECKED')
  const busy = skipped.filter((s) => !OWN_REASONS.has(s.reason))
  const out: HistorySkipMessage[] = []
  if (busy.length > 0) out.push({ key: 'settings.history.deleteBusy', params: { count: busy.length, name: busy[0].reason.slice(busy[0].reason.indexOf(':') + 1) } })
  if (unknown.length > 0) out.push({ key: 'history.delete.inUseUnknown', params: { count: unknown.length } })
  if (failed.length > 0) out.push({ key: 'settings.history.deleteFailed', params: { count: failed.length } })
  if (agentKept.length > 0) out.push({ key: 'settings.history.deleteAgentKept', params: { count: agentKept.length } })
  if (agentUnchecked.length > 0) out.push({ key: 'settings.history.deleteAgentUnchecked', params: { count: agentUnchecked.length } })
  return out
}
