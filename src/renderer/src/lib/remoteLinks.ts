// A path printed in a remote session (remote render and outputs design §7.8). The path is the Runtime's, so this
// computer cannot tell whether it names a file: the Runtime is asked (`files-link`), and answers with the file's path
// from its project's root, or with nothing. Only a Runtime that has the command is asked, and only for a session whose
// folder a registered project holds: outside every project there is nothing a tab could open.

import { SERVER_LINK_CAPABILITY } from '../../../core/remote/outputs'
import { remoteCall } from './remoteSessions'

/** The resolver of one session's paths, or null when there can be none: the Runtime's hello does not name
 *  `remote.files-link` (or was never heard), or no project holds the session. `cwd` is the folder a relative path is
 *  read from, the Runtime's own path; null reads it from the project's root. A refusal, an answer with no file, an
 *  answer in a shape this app does not know and a call that failed are all a miss. */
export function remoteLinkResolver(a: {
  runtimeId: string
  capabilities: readonly string[] | undefined
  projectId: string | null
  cwd: string | null
  call?: typeof remoteCall
}): ((target: string) => Promise<string | null>) | null {
  if (a.projectId === null || a.capabilities?.includes(SERVER_LINK_CAPABILITY) !== true) return null
  const { runtimeId, projectId, cwd } = a
  const call = a.call ?? remoteCall
  return async (target) => {
    if (target === '') return null
    try {
      const r = await call(runtimeId, 'files-link', { root: projectId, ...(cwd !== null ? { cwd } : {}), target })
      const rel = r.status === 200 ? (r.body as { rel?: unknown } | null)?.rel : null
      return typeof rel === 'string' && rel !== '' ? rel : null
    } catch {
      return null
    }
  }
}
