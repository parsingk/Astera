// Whether a terminal session asks a person something now, asked of the Host (Mobile M3b design §4.1). The Host holds the
// session's pty: it reads what the CLI says of itself, its hook events and its screen, none of which the app keeps.
import type { Asks } from '../../core/sessions/sessionDriver'

/** False too when nobody can say: no Host, one that does not hold the session, or an older one. The session is then typed
 *  into as it was before. */
export function hostSessionAsks(call: (cmd: 'sessions-facts', args: { id: string }) => Promise<{ status: number; body: unknown }>): Asks {
  return async (id) => {
    const r = await call('sessions-facts', { id }).catch(() => null)
    const facts = r?.status === 200 ? (r.body as { status?: unknown; prompt?: unknown } | null) : null
    return facts?.status === 'waiting' && (facts.prompt === 'permission' || facts.prompt === 'question')
  }
}
