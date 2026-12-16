// The public agent support table of the universal agents design (v1.2 §8): one row per catalog entry, each cell a
// capability's status as the evidence records gave it (ADR-UA-09), so the table changes when the evidence does and is never
// edited by hand. Pure over the entries given; docs/usage-guide.md carries its output between the two markers.
import { BUILTIN_CATALOG, LIMIT_RESUME_PREVIEW } from './catalog'
import type { AgentCapabilities, Availability, Capability, CatalogEntry, Evidence } from './types'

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
  { title: 'Chat coordinator', of: c => c.chatCoordinator },
  { title: 'Worker', of: c => c.roles.worker },
  { title: 'Reviewer', of: c => c.roles.reviewer },
  { title: 'Streaming', of: c => c.streaming },
  { title: 'Tool approval', of: c => c.permission },
  { title: 'Resume', of: c => c.resume },
  { title: 'Models', of: c => c.modelSelection },
  { title: 'Model profiles', of: c => c.modelProfiles },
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

/** Every real-account record across an entry's capabilities. */
function realRecords(e: CatalogEntry): Evidence[] {
  const c = e.capabilities
  const caps: Capability<unknown>[] = [
    ...Object.values(c.roles),
    ...Object.entries(c).filter(([k]) => k !== 'roles').map(([, v]) => v as Capability<unknown>)
  ]
  return caps.flatMap(x => (x.evidence ?? []).filter(ev => ev.kind === 'real-account'))
}

/** The newest date of a real-account record across an entry's capabilities, or undefined. */
function testedOf(e: CatalogEntry): string | undefined {
  const dates = realRecords(e).map(ev => ev.date)
  return dates.length === 0 ? undefined : dates.reduce((a, b) => (b > a ? b : a))
}

const PLATFORM: Readonly<Record<string, string>> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }

const byVersion = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true })

/** One or two versions are named, three or more as the span from the lowest to the highest. */
function versionsText(versions: string[]): string {
  const v = [...new Set(versions)].sort(byVersion)
  return v.length <= 2 ? v.join(' and ') : `${v[0]}\u2013${v[v.length - 1]}`
}

/** What an entry's real-account records were measured on: its versions and platforms, or undefined when they carry neither. */
function measuredOn(e: CatalogEntry): string | undefined {
  const recs = realRecords(e)
  const versions = recs.flatMap(r => (r.version === undefined ? [] : [r.version]))
  const platforms = [...new Set(recs.flatMap(r => (r.platform === undefined ? [] : [PLATFORM[r.platform] ?? r.platform])))].sort()
  if (versions.length === 0 && platforms.length === 0) return undefined
  const where = platforms.length === 0 ? '' : ` on ${platforms.join(' and ')}`
  return `${e.name}${versions.length === 0 ? '' : ` ${versionsText(versions)}`}${where}`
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
  const measured = entries.flatMap(e => { const m = measuredOn(e); return m === undefined ? [] : [m] })
  if (measured.length > 0) lines.push('', `Real-account runs so far: ${measured.join('; ')}.`)
  return lines.join('\n')
}
