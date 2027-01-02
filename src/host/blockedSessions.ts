// Which agent sessions wait on their own screen for a person (headless runtime design §4): Claude's consent for skipping
// permissions, a folder trust question, a sign-in, a permission question, a Codex approval. After a session's output the
// screen its live terminal holds is read again (at most once a throttle window), judged by blockedReasonOf, and the mark
// set, kept or cleared; the session's real end drops it. The marks are a map in memory the command layer reads
// synchronously (`runs get`, and `runs wait` and `runs follow` on every probe), never state and never journaled.
// Nothing here answers a screen.
import type { PtyRegistry } from './registry'
import { blockedReasonOf, type ScreenProvider, type SessionBlock } from '../core/orchestration/blockedScreen'

/** How long after a session's output its screen is read: a dialog has settled by then, and a Run's wait learns of it
 *  within this much of its appearing. While output keeps coming, a read every window. */
export const BLOCKED_READ_MS = 1_000

/** How long an account not found stays not found before it is asked for again. */
const MISS_RETRY_MS = 60_000

export interface BlockedSessionsDeps {
  registry: Pick<PtyRegistry, 'onData' | 'onExit' | 'metaOf' | 'sessionPty' | 'readScreen'>
  /** The provider of the account a session runs with, or null for one whose screens are not read (an account removed,
   *  or an agent other than claude and codex). */
  providerOf(accountId: string): Promise<ScreenProvider | null>
  now(): string
  log(m: string): void
  schedule?(f: () => void, ms: number): void
}

export interface BlockedSessions {
  /** The marks by session id, as they are now. */
  snapshot(): ReadonlyMap<string, SessionBlock>
  /** Each mark as it is set, with a new reason too, and as its screen goes (null). Not a session's end, which whoever
   *  follows its terminal hears there. Returns the unsubscribe. */
  subscribe(cb: (sessionId: string, block: SessionBlock | null) => void): () => void
}

const defaultSchedule = (f: () => void, ms: number): void => {
  setTimeout(f, ms).unref?.()
}

export function createBlockedSessions(d: BlockedSessionsDeps): BlockedSessions {
  const marks = new Map<string, SessionBlock>()
  const pending = new Set<string>()
  const listeners = new Set<(sessionId: string, block: SessionBlock | null) => void>()
  const tell = (sessionId: string, block: SessionBlock | null): void => {
    for (const cb of listeners) cb(sessionId, block)
  }
  // An account's provider never changes. One not found (another agent's account: accounts.json holds only claude and
  // codex, or one written after the spawn) is asked again only after MISS_RETRY_MS, not on every window of output.
  const providers = new Map<string, ScreenProvider>()
  const misses = new Map<string, number>()
  const providerFor = async (accountId: string): Promise<ScreenProvider | null> => {
    const known = providers.get(accountId)
    if (known) return known
    const now = Date.parse(d.now())
    const missed = misses.get(accountId)
    if (missed !== undefined && now - missed < MISS_RETRY_MS) return null
    const p = await d.providerOf(accountId)
    if (p !== null) {
      providers.set(accountId, p)
      misses.delete(accountId)
    } else misses.set(accountId, now)
    return p
  }
  const schedule = d.schedule ?? defaultSchedule

  const judge = async (ptyId: string): Promise<void> => {
    pending.delete(ptyId)
    const meta = d.registry.metaOf(ptyId)
    if (meta?.kind !== 'session') return
    const sessionId = meta.id
    // A pty that is no longer the session's live one (it ended, or a respawn took the id) says nothing about it now.
    if (d.registry.sessionPty(sessionId) !== ptyId) return
    const accountId = meta.restore.accountId
    const provider = typeof accountId === 'string' ? await providerFor(accountId) : null
    if (provider === null) return
    const screen = await d.registry.readScreen(ptyId, 0)
    if (screen === null || d.registry.sessionPty(sessionId) !== ptyId) return
    const reason = blockedReasonOf(provider, screen.screen)
    const was = marks.get(sessionId)
    if (reason === null) {
      if (was) {
        marks.delete(sessionId)
        d.log(`session ${sessionId} no longer waits at ${was.reason}`)
        tell(sessionId, null)
      }
      return
    }
    if (was?.reason === reason) return
    const block: SessionBlock = { reason, since: d.now() }
    marks.set(sessionId, block)
    d.log(`session ${sessionId} waits at ${reason}`)
    tell(sessionId, block)
  }

  d.registry.onData((ptyId) => {
    if (pending.has(ptyId) || d.registry.metaOf(ptyId)?.kind !== 'session') return
    pending.add(ptyId)
    schedule(() => {
      judge(ptyId).catch((err) => d.log(`could not read the screen of pty ${ptyId}: ${String(err)}`))
    }, BLOCKED_READ_MS)
  })
  d.registry.onExit((ptyId) => {
    const meta = d.registry.metaOf(ptyId)
    if (meta?.kind !== 'session') return
    // A session still live in another pty did not end (rolling.ts's rule for the same exit).
    if (d.registry.sessionPty(meta.id) !== null) return
    marks.delete(meta.id)
  })

  return { snapshot: () => marks, subscribe: (cb) => (listeners.add(cb), () => void listeners.delete(cb)) }
}
