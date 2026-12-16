// The temporary folders an ACP agent's probe runs in: Settings' Test (main/ipc.ts settings.testExternalReviewer) and
// `agents doctor --probe` (host/agents.ts). Each probe opens a session there and removes the folder after, but the agent
// has recorded that session in its own store (OpenCode's database, Antigravity's summaries), and the History reads those
// stores (agentHistory/sources.ts): without this it would list a gone folder for every probe, and main's folder check,
// which takes the History's folders, would allow each of them.
import * as path from 'node:path'
import { comparablePath } from '../files/tree'

/** What each probe's folder is named with; fs.mkdtemp adds six characters. */
export const PROBE_FOLDER_PREFIX = { test: 'astera-reviewer-test-', doctor: 'astera-agent-doctor-' } as const

const PROBE_NAME = /^astera-(?:reviewer-test|agent-doctor)-[A-Za-z0-9]{6}$/

/** Whether `folder` is a probe's: a prefix of PROBE_FOLDER_PREFIX and mkdtemp's six characters, right in the temporary
 *  folder under one of its spellings in `tmpdirs` (on macOS os.tmpdir() is under /var, its real path under /private/var,
 *  and an agent may record either). A folder of the same name anywhere else is a person's. */
export function isProbeFolder(folder: string, tmpdirs: readonly string[], platform: string = process.platform): boolean {
  if (folder === '' || !PROBE_NAME.test(path.basename(folder))) return false
  const parent = comparablePath(path.dirname(folder), platform)
  return tmpdirs.some((t) => t !== '' && comparablePath(t, platform) === parent)
}
