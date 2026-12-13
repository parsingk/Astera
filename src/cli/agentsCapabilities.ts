// `astera agents capabilities`, answered in the CLI process (Phase 5 A1): what each kind of worker can do, from the
// provider contract, no Host. Without `--json` it is that table and nothing is read, exactly as before. With `--json`
// it adds `agents`, the per-agent role matrix as `agents list` gives it (universal agents Task 6), built from the
// profile's accounts.json and app-settings.json: files only, still no Host and no process started.
import path from 'node:path'
import type { CliError } from '../core/orchestration/cliOutput'
import { capabilityTable } from '../core/providers/capabilities'
import { readAccountEntries } from '../core/accounts/accountsFile'
import { readReviewerSettings } from '../core/settings/externalReviewersFile'
import { RepairNeeded } from '../core/settings/repairNeeded'
import { providerOf } from '../core/providers/meta'
import { agentRows } from '../core/agents/view'

type Outcome = { ok: true; body: unknown } | { ok: false; error: CliError }

/** A profile file only the app repairs, refused as `skills` refuses it (6, `repair` naming the file). */
const unreadable = (err: unknown, file: string): Outcome => ({
  ok: false,
  error: { code: 'CONFLICT', message: err instanceof Error ? err.message : String(err), details: { repair: err instanceof RepairNeeded ? err.file : file } }
})

export async function agentsCapabilities(a: { json: boolean; profileDir: string; platform: NodeJS.Platform }): Promise<Outcome> {
  // The table alone, as an array, so the envelope stays `data.items` byte for byte
  if (!a.json) return { ok: true, body: capabilityTable() }
  let accounts
  try {
    accounts = await readAccountEntries(path.join(a.profileDir, 'accounts.json'))
  } catch (err) {
    return unreadable(err, 'accounts.json')
  }
  let registrations
  try {
    registrations = (await readReviewerSettings(path.join(a.profileDir, 'app-settings.json'))).reviewers
  } catch (err) {
    return unreadable(err, 'app-settings.json')
  }
  const agents = agentRows({ accounts: accounts.map((x) => ({ id: x.id, provider: providerOf(x) })), registrations, platform: a.platform, trusted: new Set() })
  return { ok: true, body: { items: capabilityTable(), agents } }
}
