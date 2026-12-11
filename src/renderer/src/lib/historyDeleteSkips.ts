// What History > delete says about the projects it skipped. A reason is a tag from main (SESSION:<title>, RUN:<name>,
// FAILED, or UNKNOWN when the Host did not answer), so the sentence is built here.
export interface HistorySkipMessage {
  key: 'settings.history.deleteBusy' | 'settings.history.deleteFailed' | 'history.delete.inUseUnknown'
  params: { count: number; name?: string }
}

export function historySkipMessages(skipped: ReadonlyArray<{ projectPath: string; reason: string }>): HistorySkipMessage[] {
  const failed = skipped.filter((s) => s.reason === 'FAILED')
  const unknown = skipped.filter((s) => s.reason === 'UNKNOWN')
  const busy = skipped.filter((s) => s.reason !== 'FAILED' && s.reason !== 'UNKNOWN')
  const out: HistorySkipMessage[] = []
  if (busy.length > 0) out.push({ key: 'settings.history.deleteBusy', params: { count: busy.length, name: busy[0].reason.slice(busy[0].reason.indexOf(':') + 1) } })
  if (unknown.length > 0) out.push({ key: 'history.delete.inUseUnknown', params: { count: unknown.length } })
  if (failed.length > 0) out.push({ key: 'settings.history.deleteFailed', params: { count: failed.length } })
  return out
}
