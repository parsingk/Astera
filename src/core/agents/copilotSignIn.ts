// What a Copilot folder says about itself on the disk: who is signed in to it, which folders it was told to trust, and
// whether it asks before it acts. Only those are read, and nothing is written: where the operating system has no store, the
// file that names the user holds their token too.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isPathWithin } from '../files/tree'
import { parseJsonc } from '../jsonc'
import { presetOf, type ExternalReviewer } from '../settings/externalReviewers'
import { COPILOT_SIGN_IN_FILE, COPILOT_TOKENS } from './copilotAccount'
import { homeDirOf } from './homeAgents'

/** One of Copilot's files of JSON with comments; empty when it is not there or not one. */
async function readObject(file: string): Promise<Record<string, unknown>> {
  try {
    const v: unknown = parseJsonc(await fs.readFile(file, 'utf8'))
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** The GitHub user a folder's Copilot is signed in as; null for none. */
export async function copilotLoginOf(home: string): Promise<string | null> {
  const user = (await readObject(path.join(home, COPILOT_SIGN_IN_FILE))).lastLoggedInUser
  const login = typeof user === 'object' && user !== null ? (user as Record<string, unknown>).login : undefined
  return typeof login === 'string' && login !== '' ? login : null
}

/** Whether a folder's Copilot opens `cwd` without first asking if it can be trusted: one of its trusted folders holds it
 *  (measured, 1.0.128). */
export async function copilotTrusts(home: string, cwd: string, platform: NodeJS.Platform): Promise<boolean> {
  const folders = (await readObject(path.join(home, COPILOT_SIGN_IN_FILE))).trustedFolders
  return Array.isArray(folders) && folders.some((f) => typeof f === 'string' && isPathWithin(f, cwd, platform))
}

/** Whether a new terminal session of a folder's Copilot is known to start out asking. With no setting it "can start in
 *  manual or assisted mode" (its documentation), and in the second a model approves in the person's place. */
export async function copilotAsksByDefault(home: string): Promise<boolean> {
  return (await readObject(path.join(home, 'settings.json'))).defaultPermissionMode === 'manual'
}

/** Whether `r`'s Copilot has a GitHub user of its own to run as: the PC's, or one signed in to its folder or named by a
 *  token of the registration. Without one it asks the GitHub CLI for the PC's user and runs as them without a word;
 *  `--no-auto-login` has it answer that it needs a sign-in. Models of the person's own, which need no GitHub, start all the
 *  same (measured, 1.0.128 and 1.0.106). */
export async function copilotSignedIn(r: Pick<ExternalReviewer, 'env'>): Promise<boolean> {
  const dir = homeDirOf('copilot', r)
  return dir === null || r.env?.some((v) => COPILOT_TOKENS.includes(v.name.toUpperCase())) === true || (await copilotLoginOf(dir)) !== null
}

/** The arguments an ACP start of `r` runs with. */
export async function copilotAcpArgs(r: Pick<ExternalReviewer, 'command' | 'args' | 'preset' | 'env'>): Promise<string[]> {
  return presetOf(r) === 'copilot' && r.args.includes('--acp') && !(await copilotSignedIn(r)) ? [...r.args, '--no-auto-login'] : r.args
}
