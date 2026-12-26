// `astera runtime restore [<copy>]` (remote update design §5.8): the copies made before each new version, and one put
// back. A person's on the remote itself: it changes which version may start there, and no Host may run meanwhile.
import type { CliError } from '../../core/orchestration/cliOutput'
import { listCopies, putBack } from '../../core/profile/versionCopies'
import { withProfileVersionLock } from '../../core/profile/versionFile'
import { compareVersions } from '../../core/versions'
import type { HostCommandResult } from '../host'

export interface RestoreDeps {
  profileDir: string
  agentSession: boolean
  /** The version of this command line: what would start on the records put back. */
  installed: string
  hostAnswers(): Promise<boolean>
  /** The update hold (updateHold.ts): while it is on, `astera runtime serve` starts no Host. */
  holdService(on: boolean): void
  now(): Date
}

/** The detail of a refusal over records a newer version wrote, for a start as for a restore (design §5.6). */
export const RECORDS_NEWER = 'RECORDS_NEWER'
export const recordsNewer = (installed: string, writtenBy: string): CliError => ({
  code: 'CONFLICT',
  message: `Astera ${installed} is installed, and these records were written by the newer version ${writtenBy}, which it cannot read. Install ${writtenBy} or later, or put back a copy from before it with \`astera runtime restore\``,
  details: { code: RECORDS_NEWER, installed, writtenBy }
})

const failure = (code: CliError['code'], message: string, details?: Record<string, unknown>): HostCommandResult => ({
  ok: false,
  error: { code, message, ...(details ? { details } : {}) }
})

const RUNNING = 'a Host is running on this profile; stop the service with `systemctl --user stop astera-runtime` and the Host with `astera host stop`, then run this again'

export async function runRestore(args: { copy?: string }, d: RestoreDeps): Promise<HostCommandResult> {
  const copies = await listCopies(d.profileDir)
  if (args.copy === undefined)
    return { ok: true, body: { copies: copies.map(({ name, writtenBy, madeFor, at }) => ({ name, writtenBy, madeFor, at })) } }
  if (d.agentSession) return failure('PERMISSION_DENIED', 'astera runtime restore is for a person at their own shell, not an agent session')
  const copy = copies.find((c) => c.name === args.copy)
  if (!copy) return failure('NOT_FOUND', `no copy is named "${args.copy}"; \`astera runtime restore\` lists them`)
  if (copy.writtenBy !== null && compareVersions(copy.writtenBy, d.installed) > 0) return { ok: false, error: recordsNewer(d.installed, copy.writtenBy) }
  if (await d.hostAnswers()) return failure('CONFLICT', RUNNING)
  d.holdService(true)
  try {
    return await withProfileVersionLock(d.profileDir, async () => {
      // One that was opening the profile while this waited runs by now
      if (await d.hostAnswers()) return failure('CONFLICT', RUNNING)
      const before = await putBack({ profileDir: d.profileDir, name: copy.name, now: d.now() })
      return {
        ok: true,
        body: {
          restored: copy.name,
          writtenBy: copy.writtenBy,
          keptAs: before.name,
          notUndone: 'work folders, branches and files made since are still there, and so are the logins of accounts added since; permission settings are as they were then'
        }
      }
    })
  } catch (e) {
    return failure('FAILED', `the copy could not be put back: ${e instanceof Error ? e.message : String(e)}`)
  } finally {
    d.holdService(false)
  }
}
