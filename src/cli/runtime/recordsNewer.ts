// An older Astera on a newer one's records (remote update design §5.6): the one refusal a start, a change and a restore give.
import type { CliError } from '../../core/orchestration/cliOutput'

/** The detail of a refusal over records a newer version wrote, for a start as for a restore (design §5.6). */
export const RECORDS_NEWER = 'RECORDS_NEWER'
export const recordsNewer = (installed: string, writtenBy: string): CliError => ({
  code: 'CONFLICT',
  message: `Astera ${installed} is installed, and these records were written by the newer version ${writtenBy}, which it cannot read. Install ${writtenBy} or later, or put back a copy from before it with \`astera runtime restore\``,
  details: { code: RECORDS_NEWER, installed, writtenBy }
})
