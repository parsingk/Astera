// Where DeepSeek Harness's terminal program is. dsh-tui (npm @deepseek-harness-tui/dsh-tui, by its community) is another
// program than the dsh a person confirmed, so it is looked for only in that program's folder, where npm puts both, and its
// path is confirmed with the registration (trustView.ts canonicalOf). Pure: the caller says what exists.
import path from 'node:path'
import { presetOf, type ReviewerSettings } from '../settings/externalReviewers'

/** dsh-tui beside `command`, by absolute path; null when `command` names no folder or there is none there. */
export function dshTuiBeside(command: string, platform: NodeJS.Platform, exists: (p: string) => boolean): string | null {
  const p = platform === 'win32' ? path.win32 : path.posix
  if (!p.isAbsolute(command)) return null
  const found = p.join(p.dirname(command), platform === 'win32' ? 'dsh-tui.cmd' : 'dsh-tui')
  return exists(found) ? found : null
}

/** Each DeepSeek account the app made (`source: 'detected'`) with the dsh-tui beside its dsh now, or none: installed or
 *  taken away since, its path changes, and with it what the person confirmed. A registration by hand is left as it is: its
 *  owner wrote it. Returns `s` itself when nothing changed. */
export function withDshTerminals(s: ReviewerSettings, platform: NodeJS.Platform, exists: (p: string) => boolean): ReviewerSettings {
  let changed = false
  const reviewers = s.reviewers.map((r) => {
    if (r.source !== 'detected' || presetOf(r) !== 'deepseek-harness') return r
    const terminal = dshTuiBeside(r.command, platform, exists)
    if ((terminal ?? undefined) === r.terminal) return r
    changed = true
    const { terminal: _old, ...rest } = r
    return terminal === null ? rest : { ...rest, terminal }
  })
  return changed ? { ...s, reviewers } : s
}
