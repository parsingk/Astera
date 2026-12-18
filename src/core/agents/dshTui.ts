// Where DeepSeek Harness's terminal program is. dsh-tui (npm @deepseek-harness-tui/dsh-tui, by its community) is another
// program than the dsh a person confirmed, so it is looked for only in that program's folder, where npm puts both, and its
// path is confirmed with the registration (trustView.ts canonicalOf). Pure: the caller says what exists.
import path from 'node:path'

/** dsh-tui beside `command`, by absolute path; null when `command` names no folder or there is none there. */
export function dshTuiBeside(command: string, platform: NodeJS.Platform, exists: (p: string) => boolean): string | null {
  const p = platform === 'win32' ? path.win32 : path.posix
  if (!p.isAbsolute(command)) return null
  const found = p.join(p.dirname(command), platform === 'win32' ? 'dsh-tui.cmd' : 'dsh-tui')
  return exists(found) ? found : null
}
