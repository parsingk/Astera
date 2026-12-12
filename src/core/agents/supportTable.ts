// The public agent support table of the universal agents design (v1.2 §8): one row per catalog entry, each cell a
// capability's status as the evidence records gave it (ADR-UA-09), so the table changes when the evidence does and is never
// edited by hand. Pure over the entries given; docs/usage-guide.md carries its output between the two markers.
import { BUILTIN_CATALOG, LIMIT_RESUME_PREVIEW } from './catalog'
import type { AgentCapabilities, Availability, Capability, CatalogEntry } from './types'

export const SUPPORT_TABLE_START = '<!-- agent-support-table:start -->'
export const SUPPORT_TABLE_END = '<!-- agent-support-table:end -->'

const WORD: Readonly<Record<Availability, string>> = {
  supported: 'Supported',
  limited: 'Limited',
  unsupported: 'Unsupported',
  unverified: 'Unverified'
}

/** The columns after Integration, in order; the Tested column is derived. */
const COLUMNS: readonly { title: string; of: (c: AgentCapabilities) => Capability<unknown> }[] = [
  { title: 'Interactive', of: c => c.roles.interactive },
  { title: 'Coordinator', of: c => c.roles.coordinator },
  { title: 'Worker', of: c => c.roles.worker },
  { title: 'Reviewer', of: c => c.roles.reviewer },
  { title: 'Streaming', of: c => c.streaming },
  { title: 'Tool approval', of: c => c.permission },
  { title: 'Resume', of: c => c.resume },
  { title: 'Models', of: c => c.modelSelection },
  { title: 'Usage', of: c => c.usage },
  { title: 'Account selection', of: c => c.accountSelection },
  { title: 'Account rolling', of: c => c.accountRolling },
  { title: 'Limit resume', of: c => c.limitResume },
  { title: 'MCP', of: c => c.mcp },
  { title: 'Attachments', of: c => c.attachments },
  { title: 'Cancel', of: c => c.cancel },
  { title: 'Remote', of: c => c.remote },
  { title: 'Isolation', of: c => c.filesystemIsolation }
]

function cell(c: Capability<unknown>): string {
  return c.reason === LIMIT_RESUME_PREVIEW ? `${WORD[c.status]} (preview)` : WORD[c.status]
}

/** The newest date of a real-account record across an entry's capabilities, or undefined. */
function testedOf(e: CatalogEntry): string | undefined {
  const c = e.capabilities
  const caps: Capability<unknown>[] = [
    ...Object.values(c.roles),
    ...Object.entries(c).filter(([k]) => k !== 'roles').map(([, v]) => v as Capability<unknown>)
  ]
  const dates = caps.flatMap(x => (x.evidence ?? []).filter(ev => ev.kind === 'real-account').map(ev => ev.date))
  return dates.length === 0 ? undefined : dates.reduce((a, b) => (b > a ? b : a))
}

export function agentSupportTable(entries: readonly CatalogEntry[] = BUILTIN_CATALOG): string {
  const titles = ['Agent', 'Integration', ...COLUMNS.map(c => c.title), 'Tested']
  const lines = [`| ${titles.join(' | ')} |`, `|${titles.map(() => ' --- ').join('|')}|`]
  let tested = 0
  for (const e of entries) {
    const date = testedOf(e)
    if (date !== undefined) tested++
    const name = e.stage === 'stable' ? e.name : `${e.name} (${e.stage})`
    lines.push(`| ${[name, e.kind, ...COLUMNS.map(c => cell(c.of(e.capabilities))), date ?? '—'].join(' | ')} |`)
  }
  lines.push('', `Statuses come from Astera's evidence records: Supported needs a run with a real account, and a capability with contract tests only is Unverified. ${entries.length} agents listed, ${tested} with a real-account record.`)
  return lines.join('\n')
}
