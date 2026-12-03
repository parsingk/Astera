// A plugin's activation (PE-D part 1, spec §5.1 Activating → Active / Failed, §5.2 rollback): which installed copy may be
// kept as the previous version, and (Task 5) the watch that passes a copy once it has run steadily.
import type { PluginRecord } from './registry'

/** Whether the installed copy `r` may be kept as the previous version: it passed its check (or predates PE-D part 1 and was
 *  the active version), the runtime has not given up on it, this Astera runs it, and the catalog has not revoked it. */
export function isVerifiedCopy(r: PluginRecord, s: { failed: boolean; incompatible: string | null; revoked: string | null }): boolean {
  return r.activation === undefined && !s.failed && s.incompatible === null && s.revoked === null
}
