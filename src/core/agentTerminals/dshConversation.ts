// The conversation a DeepSeek terminal opened: dsh-tui takes no id for a new one, and DeepSeek makes it only once the first
// message is sent (measured, 0.3.0-rc.2: about 4 s after it), so it is found among the account's conversations afterwards.
// A Hermes terminal's the same way: its TUI shows only the first 8 characters of the id, and its store holds the chats'
// conversations beside the terminals' (measured, 1.0.7), so one a chat opened is never taken.
import path from 'node:path'
import type { AgentConversation } from '../agentHistory/types'

export const sameFolder = (a: string, b: string, platform: NodeJS.Platform): boolean => {
  const p = platform === 'win32' ? path.win32 : path.posix
  const norm = (f: string): string => {
    const r = p.resolve(f)
    return platform === 'win32' ? r.toLowerCase() : r
  }
  return norm(a) === norm(b)
}

/** The one made in `cwd` after `openedAt` that no other tab holds (`taken`) and no chat opened, the nearest to the opening
 *  when there are more; null when there is none yet. */
export function newDshConversation(
  list: readonly AgentConversation[],
  o: { cwd: string; openedAt: number; taken: ReadonlySet<string>; platform?: NodeJS.Platform }
): string | null {
  const platform = o.platform ?? process.platform
  let best: { id: string; at: number } | null = null
  for (const c of list) {
    const at = Date.parse(c.createdAt ?? c.updatedAt)
    if (!(at >= o.openedAt) || c.openedIn === 'chat' || o.taken.has(c.id) || !sameFolder(c.folder, o.cwd, platform)) continue
    if (best === null || at < best.at) best = { id: c.id, at }
  }
  return best?.id ?? null
}
