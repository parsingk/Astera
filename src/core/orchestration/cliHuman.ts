// 사람이 읽는 출력 (공개 CLI 설계 §6).
//
// **순수하다.** 받는 것은 봉투 안의 `data` 이고 돌려주는 것은 글자뿐이다 — 프로세스도 TTY 도
// 모른다. 무엇을 보여 줄지 정하는 것과 언제 보여 줄지 정하는 것은 다른 일이고, 뒤쪽은 run.ts 가 한다.
//
// **스크립트는 이것을 읽으면 안 된다**(명세 §23). 그래서 이 모양에는 계약이 없다 — 칸이 늘고
// 너비가 바뀌는 것이 정상이다. 기계가 읽을 것은 `--json` 의 봉투다.

import { jobNameOf } from './jobName'
import { blockedAdvice } from './blockedScreen'
import type { BlockedReason } from '../publicContract'
import { diagnosticLine, findingsCountOf, oneLine } from './pluginChecks'
import type { CheckResult, JobSourceRef } from './types'
import type { AuditAction, CoverageNote, SandboxCoverageRow } from '../audit/types'
import { ACTION_PHRASES, COVERAGE_NOTE_PHRASES } from '../audit/phrases'
import { SANDBOX_TABLE_CAPTION, sandboxRowCaption } from '../sandbox/coverage'
import { t, type MessageKey } from '../i18n'
import { observeNote, unreadLine } from '../findings/note'
import type { FindingSource, ObserveHistory } from '../findings/types'
import type { RuntimeDetail } from '../types'
import { limitsRead } from '../remote/overview'
import { sizeText } from '../remote/outputs'
import { updateOf } from '../remote/update'
import { holdOf } from '../remote/limits'
import { holdFigure } from '../remote/holdText'
import type { ComparisonRow, ComparisonState } from '../controlPlane/compare'
import { trustWords } from '../plugins/manifest'

/** 상태 한 낱말. **파생값과 플래그를 한 낱말로 접는다** — 사람이 목록에서 훑는 것이 이것이고,
 *  훑으려면 한 칸에 있어야 한다.
 *
 *  순서가 뜻이다. 멈춘 것이 먼저다(사람이 세워 둔 것은 그 사실이 다른 무엇보다 앞선다), 그다음이
 *  예약(계획 자신은 돌지 않는다), 그다음이 사람을 기다리는 상태, 마지막이 Task 에서 나온 결과. */
export function stateWord(o: {
  outcome?: string
  questionsOpen?: number
  paused?: boolean
  pendingStart?: boolean
  schedule?: unknown
  blocked?: unknown
}): string {
  if (o.pendingStart === true) return 'PENDING'
  // A Job whose latest Run is paused says so in its outcome (command.ts jobView); the Job's own
  // `paused` is a schedule's hold.
  if (o.paused === true || o.outcome === 'paused') return 'PAUSED'
  if (o.schedule !== undefined && o.schedule !== null) return 'SCHEDULED'
  if ((o.questionsOpen ?? 0) > 0) return 'WAITING'
  // A session of the Run waits on its own screen for a person (headless runtime design §4)
  if (Array.isArray(o.blocked) && o.blocked.length > 0) return 'BLOCKED'
  if (o.outcome === 'completed') return 'COMPLETE'
  if (o.outcome === 'failed') return 'FAILED'
  if (o.outcome === 'running') return 'RUNNING'
  // A Job with no Run (command.ts jobView)
  if (o.outcome === 'pending') return 'PENDING'
  return '-'
}

/** 마지막 칸. 사람을 기다리는 중이면 그 수가 진행률보다 급한 소식이다(설계 §6 의 예시).
 *  A schedule that waits on an archived agent profile says which ahead of its progress (lifecycle design §5): its fires
 *  make no Run until the profile is restored. */
function progressWord(o: { questionsOpen?: number; progress?: { done: number; total: number }; archivedProfiles?: unknown; blocked?: unknown }): string {
  const open = o.questionsOpen ?? 0
  if (open > 0) return open === 1 ? '1 question' : `${open} questions`
  // What the first waiting session waits at, as `runs get` lists them all
  if (Array.isArray(o.blocked) && o.blocked.length > 0) return `blocked: ${str((o.blocked[0] as { reason?: unknown }).reason)}`
  if (Array.isArray(o.archivedProfiles) && o.archivedProfiles.length > 0) return `archived profile: ${o.archivedProfiles.map(String).join(', ')}`
  const p = o.progress
  return p ? `${p.done}/${p.total}` : ''
}

/**
 * 칸을 맞춘 표. 테두리는 없다 — 터미널에서 잘라 붙이는 것이 사람이 이 출력으로 하는 일이고,
 * 테두리는 그때 방해만 된다.
 *
 * **마지막 칸은 채우지 않는다.** 채우면 눈에 보이지 않는 공백이 줄 끝에 남아, 복사한 값이
 * 조용히 달라진다.
 */
const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f680, 0x1f6ff],
  [0x1f900, 0x1f9ff],
  [0x1fa70, 0x1faff],
  [0x20000, 0x3fffd]
]

/**
 * 터미널이 그 글자를 몇 칸으로 그리는가.
 *
 * **`length` 를 쓰면 한글 목록의 칸이 어긋난다.** 자바스크립트의 길이는 UTF-16 단위의 수고,
 * 한글·한자·가나는 한 글자가 두 칸이다 — 이 저장소의 Job 이름이 대개 한글이므로, 칸을
 * 맞추려는 모드가 바로 그 자리에서 틀어진다.
 *
 * 표는 East Asian Width 의 W·F 대역이다. 전시를 옮기지 않고 이 앱이 실제로 보여 주는 글자
 * — 한글, 한자, 가나, 전각 기호, 이모지 — 를 덮는다. 빠진 글자는 한 칸으로 세어 그 줄만 좀
 * 좁게 보일 뿐이다.
 */
export function displayWidth(text: string): number {
  let w = 0
  // 코드포인트로 돌진다 — 이모지는 UTF-16 두 칸을 차지하면서 한 글자다.
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    w += WIDE.some(([a, b]) => c >= a && c <= b) ? 2 : 1
  }
  return w
}

const padTo = (cell: string, to: number): string =>
  cell + ' '.repeat(Math.max(0, to - displayWidth(cell)))

export function columns(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return ''
  const width: number[] = []
  for (const row of rows)
    row.forEach((cell, i) => {
      if (i < row.length - 1) width[i] = Math.max(width[i] ?? 0, displayWidth(cell))
    })
  return rows
    .map((row) =>
      row
        .map((cell, i) => (i < row.length - 1 ? padTo(cell, width[i] ?? 0) : cell))
        .join('  ')
        .trimEnd()
    )
    .join('\n')
}

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v))
const bytesOf = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? sizeText(v) : '')

/** 한 개체를 이름과 값의 줄로. **목록을 따로 두지 않는다** — 무엇을 내보낼지는 가림막이 이미
 *  정했고(packages/client/src/shape.ts 의 publicFor), 여기서 또 고르면 두 곳이 갈라진다. */
function fields(o: Record<string, unknown>): string {
  return columns(
    Object.entries(o).map(([k, v]) => [
      k,
      // 진행은 사람이 가장 자주 읽는 값이다 — 목록과 같은 모양으로 낸다.
      k === 'progress' && v !== null && typeof v === 'object'
        ? `${str((v as { done?: unknown }).done)}/${str((v as { total?: unknown }).total)}`
        : v !== null && typeof v === 'object'
          ? JSON.stringify(v)
          : str(v)
    ])
  )
}

/** A size in bytes, KB or MB, one decimal (PE-E part 1, a download's progress). */
function sizeOf(n: number): string {
  if (n < 1024) return `${n} bytes`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** One change in flight (PE-E part 1), as `plugins progress` lists it. */
function progressLine(c: Record<string, unknown>): string {
  const id = str(c.id)
  const line =
    c.stage === 'downloading'
      ? `downloading ${id}${typeof c.bytes === 'number' ? `: ${sizeOf(c.bytes)}${typeof c.total === 'number' ? ` of ${sizeOf(c.total)}` : ''}` : ''}`
      : c.stage === 'installing-dependencies'
        ? `installing dependencies of ${id}`
        : c.stage === 'copying'
          ? `copying ${id}`
          : c.stage === 'committing'
            ? `placing ${id}`
            : `${str(c.stage)} ${id}`
  return c.cancelling === true ? `${line} (cancelling)` : c.cancellable === false ? `${line} (can no longer be cancelled)` : line
}

/** What a removal kept of a plugin (PE-D part 3): its settings, its panel data in bytes, its backups. */
function keptCounts(k: Record<string, unknown>): string {
  const n = (v: unknown, one: string, many: string): string => `${str(v)} ${v === 1 ? one : many}`
  return `${n(k.settings, 'setting', 'settings')}, ${n(k.storageBytes, 'byte', 'bytes')}, ${n(k.backups, 'backup', 'backups')}`
}

/** What the catalog says about an installed plugin (PE-D part 2a): revoked and what to install instead, an update, or a
 *  revocation of a version installed from elsewhere. */
function catalogMarks(p: Record<string, unknown>): string[] {
  const version = (v: unknown): string | null => (v !== null && typeof v === 'object' && typeof (v as { version?: unknown }).version === 'string' ? (v as { version: string }).version : null)
  const instead = version(p.replacement)
  const update = version(p.update)
  return [
    ...(typeof p.revoked === 'string' ? [`revoked: ${p.revoked}`] : []),
    ...(instead !== null ? [`install ${instead} instead`] : []),
    ...(update !== null ? [`update available: ${update}`] : []),
    ...(typeof p.catalogRevoked === 'string' ? [`the catalog revoked this version: ${p.catalogRevoked}`] : []),
    ...[deprecatedWords(p.deprecated)].filter((w): w is string => w !== null),
    ...autoUpdateMarks(p)
  ]
}

/** A deprecation in words (PE-J): why, and what replaces it by name or id; null for anything else. */
function deprecatedWords(v: unknown): string | null {
  if (v === null || typeof v !== 'object' || typeof (v as { reason?: unknown }).reason !== 'string') return null
  const d = v as { reason: string; replacement?: unknown; replacementName?: unknown }
  const by = typeof d.replacementName === 'string' ? d.replacementName : typeof d.replacement === 'string' ? d.replacement : null
  return `deprecated: ${d.reason}${by !== null ? ` (replaced by ${by})` : ''}`
}

/** Auto-update on a plugin (PE-D part 2b): on, why it waits, the version a going back skips, the last one it installed. */
function autoUpdateMarks(p: Record<string, unknown>): string[] {
  const wait = (p.autoUpdateWaits ?? null) as { version?: unknown; why?: unknown; detail?: unknown } | null
  const done = (p.autoUpdated ?? null) as { from?: unknown; to?: unknown } | null
  const why = (w: { why?: unknown; detail?: unknown }): string =>
    w.why === 'settings'
      ? `needs settings ${str(w.detail)}`
      : w.why === 'check-off'
        ? 'the automatic catalog check is off'
        : w.why === 'rolled-back'
          ? 'it failed its check before'
          : w.why === 'failed'
            ? `the last try failed: ${str(w.detail)}`
            : // Provider plugin SDK §8: what uses its agents
              w.why === 'in-use'
              ? `its agents are in use by ${str(w.detail)}`
              : str(w.detail)
  return [
    ...(p.autoUpdate === true ? ['auto-update on'] : []),
    ...(wait !== null && typeof wait.why === 'string' ? [`auto-update waits${typeof wait.version === 'string' ? ` for ${wait.version}` : ''}: ${why(wait)}`] : []),
    ...(typeof p.autoUpdateSkip === 'string' ? [`${p.autoUpdateSkip} skipped`] : []),
    // PE-E part 1: the version a person cancelled the auto-update of
    ...(typeof p.autoUpdateCancelled === 'string' ? [`auto-update skips ${p.autoUpdateCancelled}: you cancelled it`] : []),
    ...(done !== null && typeof done.from === 'string' && typeof done.to === 'string' ? [`auto-updated from ${done.from} to ${done.to}`] : [])
  ]
}

/** The day `at` falls on where the person is, as YYYY-MM-DD (a backup taken just after midnight is that day, not the UTC
 *  one before it). */
export const localDay = (at: number): string => localTime(new Date(at).toISOString()).slice(0, 10)

/** `plugins get`'s backups line (PE-D part 2b): each version and the day it was backed up, newest first. */
function backupLines(p: Record<string, unknown>): string[] {
  const list = (Array.isArray(p.backups) ? (p.backups as { version?: unknown; at?: unknown }[]) : []).filter((b) => typeof b.version === 'string' && typeof b.at === 'number')
  return list.length > 0 ? [`backups: ${list.map((b) => `${str(b.version)} (${localDay(b.at as number)})`).join(', ')}`] : []
}

/** A plugin's copy under its health check and its last automatic rollback, as the app shows them (PE-D part 1). */
function checkLines(p: Record<string, unknown>): string[] {
  const back = (p.rolledBack ?? null) as { from?: unknown; to?: unknown; reason?: unknown } | null
  return [
    ...(p.checking === true ? ['checking that it starts'] : []),
    ...(back !== null && typeof back.from === 'string' && typeof back.to === 'string' ? [`rolled back from ${back.from} to ${back.to}: ${str(back.reason)}`] : [])
  ]
}

const indent = (text: string): string =>
  text
    .split('\n')
    .map((l) => `  ${l}`)
    .join('\n')

const asList = (data: Record<string, unknown>, key: string): Record<string, unknown>[] => {
  const v = data[key]
  return Array.isArray(v) ? (v as Record<string, unknown>[]) : []
}

/** Each of the phones' addresses with the port. `now`, when it is known: those a phone can connect at, and the others say so. */
const eachAt = (addresses: unknown, port: unknown, now?: unknown): string =>
  (Array.isArray(addresses) ? addresses : []).map((a) => `${str(a)}:${str(port)}${Array.isArray(now) && !now.includes(a) ? ' (not now)' : ''}`).join(', ')
/** A phone's six digits as both screens show them. */
const digitsText = (v: unknown): string => str(v).replace(/^(\d{3})(\d{3})$/, '$1 $2')

/** What a phone may do, and the projects it may see, by name where the project is still there. */
const grantText = (v: unknown, names: ReadonlyMap<unknown, string>): [string, string] => {
  const g = (v ?? {}) as { actions?: unknown[]; projects?: unknown[]; namesOnly?: unknown }
  return [`${['sees', ...(g.actions ?? [])].join(', ')}${g.namesOnly === true ? ' (names only)' : ''}`, (g.projects ?? []).map((p) => names.get(p) ?? str(p)).join(', ')]
}

/** A report's Observe history as sent; one that does not read as one is off with no days, as an unread one reads. */
const observeOf = (v: unknown): ObserveHistory => {
  const o = v !== null && typeof v === 'object' ? (v as { on?: unknown; days?: unknown }) : {}
  return { on: o.on === true, days: typeof o.days === 'number' ? o.days : 0 }
}

/**
 * 그 명령의 사람용 출력. **모르는 명령은 null 이다** — 부르는 쪽이 JSON 으로 되돌린다. 공개
 * 표면이 아닌 명령(코디네이터의 것들)에 억지로 표를 씌우면 가이드가 시키는 것을 못 읽게 된다.
 */
/** Text for a terminal (security audit SEC-9): C0 controls but line feed and tab, DEL and C1 controls dropped, so a
 *  Runtime's Job title or turn cannot carry an escape sequence to the person's screen or clipboard. */
export function terminalSafe(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
}

/** JSON text with DEL and the C1 controls escaped too (final review M-6): JSON.stringify leaves them as they are, and a
 *  terminal reads U+009B as the start of an escape sequence. The text parses to the same value. */
export function jsonSafe(json: string): string {
  return json.replace(/[\u007f-\u009f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/** How many of a failed plugin check's findings `runs checks --human` shows under its row; JSON has them all. */
export const HUMAN_DIAGNOSTICS = 5

/** The lines a Task's plugin checks add under its `runs checks` row (plugin Phase 5 C13). Before the failure summary,
 *  in the round's order: one a person skipped, and one that could not run while its question waits (once the Task
 *  failed on it, the failure summary says so). After it: the failed one's first findings and its link, its summary being
 *  the failure summary's, so the findings sit under their own check. A round being run again shows none of the last
 *  one's. A command check has no summary and adds nothing: its failure summary says it all. */
function pluginCheckLines(validation: unknown): { before: string[]; after: string[] } {
  const v = validation !== null && typeof validation === 'object' ? (validation as { status?: unknown; checks?: unknown }) : {}
  if (!Array.isArray(v.checks) || v.status === 'running') return { before: [], after: [] }
  const plugins = (v.checks as CheckResult[]).filter((c) => typeof c.summary === 'string')
  const before = plugins.flatMap((c): string[] =>
    c.skipped === true
      ? [`  ${str(c.name)}: ${oneLine(c.summary!)}`]
      : c.status === 'error' && v.status !== 'failed'
        ? [`  ${str(c.name)} ${c.unknown === true ? 'could not tell' : 'could not run'}: ${oneLine(c.summary!)}`]
        : []
  )
  const after = plugins
    .filter((c) => c.status === 'failed')
    .flatMap((c): string[] => {
      const found = Array.isArray(c.diagnostics) ? c.diagnostics : []
      const shown = found.slice(0, HUMAN_DIAGNOSTICS)
      // The Host keeps 20 findings and counts the rest (5d): "more" is every finding not on screen
      const more = findingsCountOf(c) - shown.length
      return [
        ...shown.map((d) => `    ${oneLine(diagnosticLine(d))}`),
        ...(more > 0 ? [`    … and ${more} more`] : []),
        ...(typeof c.externalUrl === 'string' ? [`    Details: ${c.externalUrl}`] : [])
      ]
    })
  return { before, after }
}

/** What each action is called on a person's screen (observe mode design §11): a plain phrase, never `git.remote.write`,
 *  in the English of the table Settings › Security & Access says in the person's language (audit/phrases.ts). One this
 *  build does not know (a newer Host's) as it was named. */
const phraseOf = (action: unknown): string =>
  Object.hasOwn(ACTION_PHRASES, str(action)) ? t('en', ACTION_PHRASES[str(action) as AuditAction]) : str(action)

const two = (n: number): string => String(n).padStart(2, '0')

/** An ISO time as the person's clock shows it, to the second: the records span days, so the date is kept. */
function localTime(iso: unknown): string {
  const d = new Date(str(iso))
  if (!Number.isFinite(d.getTime())) return str(iso)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

/** Each ISO time in a line the Host worded, as localTime shows it: a finding's reason carries a snapshot's time in UTC
 *  (remote governance ruling R12-1), which --json keeps as it is. */
const localTimesIn = (line: string): string => line.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, (iso) => localTime(iso))

/** Terse column heads, not the screen's labels (en.ts `settings.security.coverage.class.*`): the CLI prints words a script reads. */
const COVERAGE_CLASSES = [
  ['shell', 'shell'],
  ['file-read', 'file read'],
  ['file-write', 'file write'],
  ['mcp', 'MCP'],
  ['network', 'network']
] as const

/** What observe can see, a row per provider and kind of session, with why a class is only partly seen. */
function coverageText(rows: Record<string, unknown>[]): string {
  return columns([
    ['', ...COVERAGE_CLASSES.map(([, name]) => name)],
    ...rows.map((row) => {
      const classes = (row.classes ?? {}) as Record<string, { level?: unknown; note?: unknown } | undefined>
      return [
        `${str(row.provider)} ${str(row.kind)}`,
        ...COVERAGE_CLASSES.map(([key]) => {
          const c = Object.hasOwn(classes, key) ? classes[key] : undefined
          const note =
            typeof c?.note === 'string' ? (Object.hasOwn(COVERAGE_NOTE_PHRASES, c.note) ? t('en', COVERAGE_NOTE_PHRASES[c.note as CoverageNote]) : c.note) : undefined
          return note === undefined ? str(c?.level) : `${str(c?.level)} (${note})`
        })
      ]
    })
  ])
}

/** The observe switch and the rules, a row each in the order they are tried, its place first (what `--at` and `--to`
 *  take); with `coverage`, as `policies show` answers, what observe can see under them, or in enforce what enforce
 *  blocks (`enforceCoverage`). */
function policyText(data: Record<string, unknown>): string {
  const p = (data.policy ?? {}) as { rules?: unknown; otherwise?: unknown }
  const rules = Array.isArray(p.rules) ? (p.rules as Record<string, unknown>[]) : []
  const parts = [
    columns([
      ['mode', str(data.mode)],
      ['otherwise', str(p.otherwise)]
    ]),
    rules.length === 0
      ? '(no rules)'
      : columns(rules.map((r, i) => [String(i), str(r.effect), str(r.action), r.scope === undefined ? 'anywhere' : str(r.scope), str(r.id)]))
  ]
  const coverage = data.mode === 'enforce' && Array.isArray(data.enforceCoverage) ? data.enforceCoverage : data.coverage
  if (Array.isArray(coverage)) parts.push(coverageText(coverage as Record<string, unknown>[]))
  if (Array.isArray(data.sandboxCoverage)) parts.push(sandboxCoverageText(data.sandboxCoverage as Record<string, unknown>[]))
  return parts.join('\n\n')
}

/** The sandbox table's terse heads (the screen's are `settings.security.sandboxCoverage.class.*`), and the OS names. */
const SANDBOX_CLASSES = [
  ['write', 'write'],
  ['sensitive', 'login folders'],
  ['stores', 'OS secret store'],
  ['network', 'network']
] as const
const OS_NAMES: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }

/** What the sandbox blocks (sandbox design §6), a row per CLI and OS, headed `sandbox` so it is not read as the table
 *  above it. A level is its own word but `seen`, which here is what the sandbox lets through: the network (E3). What a
 *  cell cannot say is said as the screen says it: beside its row (Claude Code's shell on Windows), and under the table
 *  (the home stays readable outside the login folders). */
function sandboxCoverageText(rows: Record<string, unknown>[]): string {
  const table = columns([
    ['sandbox', ...SANDBOX_CLASSES.map(([, name]) => name)],
    ...rows.map((row) => {
      const classes = (row.classes ?? {}) as Record<string, { level?: unknown; note?: unknown } | undefined>
      const os = str(row.os)
      const caption = sandboxRowCaption({ provider: row.provider as SandboxCoverageRow['provider'], os: os as SandboxCoverageRow['os'] })
      return [
        `${str(row.provider)} ${Object.hasOwn(OS_NAMES, os) ? OS_NAMES[os] : os}`,
        ...SANDBOX_CLASSES.map(([key]) => {
          const c = Object.hasOwn(classes, key) ? classes[key] : undefined
          const level = c?.level === 'seen' ? 'allowed' : str(c?.level)
          const note =
            typeof c?.note === 'string' ? (Object.hasOwn(COVERAGE_NOTE_PHRASES, c.note) ? t('en', COVERAGE_NOTE_PHRASES[c.note as CoverageNote]) : c.note) : undefined
          return note === undefined ? level : `${level} (${note})`
        }),
        ...(caption === null ? [] : [t('en', caption)])
      ]
    })
  ])
  return `${table}\n${t('en', SANDBOX_TABLE_CAPTION)}`
}

/** `audit list`'s flags that the next page asks again, as the parser keys them and as they are typed: all but the cursor
 *  (`--until`, `--before-id`), which the answer's `next` gives. */
const AUDIT_LIST_REPEATED: ReadonlyArray<readonly [string, string]> = [
  ['session', 'session'],
  ['job', 'job'],
  ['run', 'run'],
  ['task', 'task'],
  ['agentProfile', 'agent-profile'],
  ['action', 'action'],
  ['decision', 'decision'],
  ['since', 'since'],
  ['limit', 'limit']
]

export type ShellFamily = 'powershell' | 'posix'

/** The shell a pasted line is read by: PowerShell on Windows, unless the environment names a POSIX one (Git Bash sets
 *  MSYSTEM; a `SHELL` ending in sh, as bash, zsh or dash). Elsewhere always a POSIX shell. */
export const shellOf = (platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): ShellFamily => {
  if (platform !== 'win32') return 'posix'
  if ((env.MSYSTEM ?? '') !== '') return 'posix'
  return /(^|[\\/])(ba|z|da|k|fi|a)?sh(\.exe)?$/i.test(env.SHELL ?? '') ? 'posix' : 'powershell'
}

/** A flag's value as the shell it is pasted into reads it back: bare when it is plain, else in single quotes, which no
 *  shell expands (`$HOME` stays text). A quote inside is doubled in PowerShell (which counts the curly single quotes as
 *  quotes too), and closed, escaped and reopened in a POSIX shell. A comma or a percent sign is not plain: PowerShell reads
 *  the one as an array, cmd the other as a variable; a leading `@` is splatting there. */
export const flagValue = (v: unknown, shell: ShellFamily = shellOf()): string => {
  const s = String(v)
  if (/^[A-Za-z0-9._:/=+][A-Za-z0-9._:/@=+-]*$/.test(s)) return s
  return shell === 'powershell' ? `'${s.replace(/['‘’‚‛]/g, '$&$&')}'` : `'${s.replaceAll("'", "'\\''")}'`
}

/** A value the parser (cliArgs.ts) cannot take as a flag's value whatever the quoting: `-` is stdin, `--…` the next flag. */
const unpassable = (s: string): boolean => s === '-' || s.startsWith('--')

// A record rather than a list, so tsc flags a state added to compare.ts and not here.
const STATE_KEYS: Record<ComparisonState, MessageKey> = {
  missing: 'settings.remote.detail.state.missing',
  different: 'settings.remote.detail.state.different',
  off: 'settings.remote.detail.state.off',
  'secret-missing': 'settings.remote.detail.state.secretMissing',
  same: 'settings.remote.detail.state.same'
}

/** A comparison row's word: its state when it is expected, "only there" for an entry only there, a dash otherwise. */
const comparisonWord = (row: ComparisonRow): string =>
  row.state !== null ? t('en', STATE_KEYS[row.state]) : row.here === null ? t('en', 'settings.remote.detail.state.onlyThere') : '-'

/**
 * Remote governance design §10.1, §10.2: a paired Runtime as `runtimes get` read it, in the catalog's English the detail
 * says (ruling C6). Who it is, both versions and when it was last seen; whether to update there; why no fresh report
 * came, the line it does not answer above the last report's time (§5.4); then each part of that report. A state word a
 * newer Runtime sends is printed as it came (ruling R2-1), and a part the Runtime could not read says so rather than
 * reading as empty (ruling R9-3).
 */
function runtimeDetailText(d: RuntimeDetail): string {
  const en = (key: MessageKey, params?: Record<string, string | number>): string => t('en', key, params)
  const head = [
    d.name,
    d.runtimeId,
    ...(d.facts ? [en('settings.remote.detail.versions', { there: d.facts.asteraVersion, here: d.here }), d.facts.platform] : []),
    d.lastSeenAt === null ? en('settings.remote.paired.neverSeen') : en('settings.remote.paired.lastSeen', { at: localTime(d.lastSeenAt) })
  ].join('  ')
  const cannotReport = d.refusal?.code === 'RUNTIME_CAPABILITY_MISSING'
  const why =
    d.answering === false
      ? [en('settings.remote.paired.offline', { code: d.refusal?.code ?? '' })]
      : cannotReport
        ? [en('settings.remote.detail.unsupported')]
        : d.refusal
          ? [en('settings.remote.failed', { code: d.refusal.code, message: d.refusal.message })]
          : []
  const top = [
    head,
    // The unsupported line already says to update there
    ...(d.older && !cannotReport ? [en('settings.remote.detail.updateThere')] : []),
    ...why,
    d.snapshot ? en('settings.remote.detail.readAt', { at: localTime(d.snapshot.readAt) }) : en('settings.remote.detail.notReadYet')
  ].join('\n')
  if (!d.snapshot) return top
  const r = d.snapshot.report
  const unread = en('settings.remote.detail.unread')
  const block = (heading: MessageKey, lines: string[]): string => [en(heading), ...lines].join('\n')
  const extensions =
    r.extensions === null
      ? [en('settings.remote.detail.extensionsUnread')]
      : d.comparison.length === 0
        ? []
        : [columns(d.comparison.map((c) => [comparisonWord(c), c.kind, c.name, c.id]))]
  const agents = [
    ...(r.appBypass === null ? [] : [en(r.appBypass ? 'settings.remote.detail.bypassOn' : 'settings.remote.detail.bypassOff')]),
    ...(r.profiles === null
      ? [unread]
      : r.profiles.length === 0
        ? []
        : [columns(r.profiles.map((p) => [p.name, p.status, p.permission, p.sandbox ? 'sandbox on' : 'sandbox off', `accounts ${p.accountsThere}/${p.accountsNamed}`]))])
  ]
  const enforceWord = (code: string | null): string =>
    code === null ? en('settings.remote.detail.enforceReady') : en('settings.remote.detail.enforceBlocked', { code })
  const policy = r.policy
  const protection = [
    policy === null
      ? unread
      : `policy ${policy.mode}, otherwise ${policy.otherwise}, ${policy.rules} rules${policy.observingSince ? `, observing since ${localTime(policy.observingSince)}` : ''}`,
    columns(
      (['claude', 'codex'] as const).map((p) => [
        p,
        ...(policy?.enforce ? [`terminal: ${enforceWord(policy.enforce[p].terminal)}`, `chat: ${enforceWord(policy.enforce[p].chat)}`] : []),
        `sandbox ${r.sandbox[p].kind}${r.sandbox[p].blocker === null ? '' : ` (${r.sandbox[p].blocker})`}`,
        ...(policy ? [`CLI ${policy.cliVersions[p] ?? '-'}`] : []),
        ...(p === 'codex' && r.sandbox.codexAccounts ? [`accounts set up ${r.sandbox.codexAccounts.ready}/${r.sandbox.codexAccounts.total}`] : [])
      ])
    )
  ]
  const credentials = [
    en('settings.remote.detail.valuesStay'),
    ...(r.credentials === null
      ? [unread]
      : r.credentials.hideOnly.length + r.credentials.mcp.length === 0
        ? []
        : [
            columns([
              ...r.credentials.hideOnly.map((h) => [h.alias, h.envNames.join(', '), h.hidden ? 'hidden' : 'not hidden']),
              ...r.credentials.mcp.map((m) => [m.serverName, m.names.join(', '), m.hidden ? 'hidden' : 'not hidden'])
            ])
          ])
  ]
  const state = r.secretStore.ok
    ? en('settings.remote.detail.secretStoreOk')
    : en('settings.remote.detail.secretStoreFailed', { code: r.secretStore.code ?? 'failed' })
  const store =
    r.secretStore.kind === 'owner-only-files'
      ? en('settings.remote.detail.secretStore', { state })
      : en('settings.remote.detail.secretStoreOther', { kind: r.secretStore.kind, state })
  return [
    top,
    block('settings.remote.detail.extensions', extensions),
    block('settings.remote.detail.agents', agents),
    block('settings.remote.detail.protection', protection),
    block('settings.remote.detail.credentials', credentials),
    [store, ...(r.findings === null ? [] : [en('settings.remote.detail.findingsThere', { count: r.findings.total })])].join('\n')
  ].join('\n\n')
}

/** What `sessions read` reads, as before model profiles: a terminal's screen, its earlier rows first, or a chat's turns. */
function sessionReadText(data: Record<string, unknown>): string {
  if (data.kind !== 'chat') return [...asList(data, 'scrollback'), ...asList(data, 'screen')].map(str).join('\n')
  const turns = asList(data, 'turns').map((t) =>
    [
      `${str(t.role)}:`,
      ...(str(t.text) === '' ? [] : [str(t.text).split('\n').map((l) => (l === '' ? '' : `  ${l}`)).join('\n')]),
      ...(Array.isArray(t.tools) ? (t.tools as unknown[]).map((x) => `  [tool] ${str(x)}`) : [])
    ].join('\n')
  )
  const p = data.pending !== null && typeof data.pending === 'object' ? (data.pending as Record<string, unknown>) : null
  const tail = p === null ? [] : [`waiting on ${p.kind === 'approval' ? 'an approval' : 'a question'}: ${str(p.summary)}`]
  const body = [...turns, ...tail]
  return body.length === 0 ? '(no turns yet)' : body.join('\n\n')
}

/** The model profile a session row or read names (`model`, Task 5), when it is one; null otherwise, and the line prints as
 *  before. */
function sessionModelOf(x: Record<string, unknown>): { name: string; modelProviderId: string; modelId: string } | null {
  const m = x.model
  if (m === null || typeof m !== 'object') return null
  const { name, modelProviderId, modelId } = m as Record<string, unknown>
  return typeof name === 'string' && typeof modelProviderId === 'string' && typeof modelId === 'string' ? { name, modelProviderId, modelId } : null
}

const TOKEN_WORDS = ['input', 'output', 'total', 'thought', 'cachedRead', 'cachedWrite'] as const

/** One row of a Run's external usage (model profiles design 3.9): the agent, the model it ran on (`unknown` for a run on no
 *  profile whose model nobody reported), the profile or `-`, the runtime, the attempts, the tokens and the costs. */
function usageRow(u: Record<string, unknown>): string[] {
  const model = u.modelProviderId === 'unknown' || typeof u.modelProviderId !== 'string' ? 'unknown' : `${u.modelProviderId} · ${str(u.modelId)}`
  const attempts = typeof u.attempts === 'number' ? u.attempts : 0
  const tokens = u.tokens !== null && typeof u.tokens === 'object' ? (u.tokens as Record<string, unknown>) : {}
  const costs = Array.isArray(u.costs) ? (u.costs as Record<string, unknown>[]) : []
  return [
    str(u.agentId),
    model,
    typeof u.modelProfileId === 'string' ? u.modelProfileId : '-',
    str(u.runtimeId),
    `${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}`,
    TOKEN_WORDS.filter((k) => typeof tokens[k] === 'number').map((k) => `${k} ${String(tokens[k])}`).join(', '),
    costs.map((c) => `${str(c.currency)} ${str(c.amount)}`).join(', ')
  ]
}

/** `args`: the flags the command was typed with, as the parser keys them, for an answer that names how to ask again;
 *  `shell`, the family a hint is quoted for (this machine's). The CLI's words differ from the screen's (strings in
 *  en.ts) for decisions, coverage classes and levels: they are the flag words and terse column heads a script reads back. */
/** A plugin check's warnings, one line each: what an install takes but this Astera would not run. */
const warningLines = (data: Record<string, unknown>): string[] =>
  (Array.isArray(data.warnings) ? (data.warnings as Record<string, unknown>[]) : []).map((w) => `warning ${String(w.code)}: ${String(w.message)}`)

export function humanFor(
  cmd: string,
  data: Record<string, unknown>,
  args: Record<string, unknown> = {},
  shell: ShellFamily = shellOf()
): string | null {
  switch (cmd) {
    // Observe mode design §12: a row per call, its time on the person's clock and its action as a phrase. Under the table,
    // the flags that ask for the next page: the filters that were used, then where it starts.
    case 'audit-list': {
      const records = asList(data, 'records')
      const table =
        records.length === 0
          ? '(no records)'
          : columns(
              records.map((r) => [localTime(r.at), str(r.sessionId), phraseOf(r.action), str(r.target), str(r.decision), typeof r.ruleId === 'string' ? r.ruleId : '-'])
            )
      const next = data.next !== null && typeof data.next === 'object' ? (data.next as { until?: unknown; beforeId?: unknown }) : null
      if (next === null) return table
      const used = AUDIT_LIST_REPEATED.filter(([key]) => typeof args[key] === 'string' || typeof args[key] === 'number')
      const left = used.filter(([key]) => unpassable(String(args[key])))
      const again = used.filter((u) => !left.includes(u)).map(([key, flag]) => `--${flag} ${flagValue(args[key], shell)}`)
      const note = left.length === 0 ? [] : [`(${left.map(([, flag]) => `--${flag}`).join(', ')} is not repeated below: its value cannot be given on the command line)`, '']
      return [table, '', ...note, ['more:', ...again, `--until ${str(next.until)} --before-id ${str(next.beforeId)}`].join(' ')].join('\n')
    }
    // The totals, then a row per action, the most seen first
    case 'audit-summary': {
      // The calls Enforce stopped, once there are any: an observe-only summary reads as it did
      const blocked = typeof data.blocked === 'number' && data.blocked > 0
      const counts = (c: Record<string, unknown>): string[] => [
        `allow ${str(c.allow)}`,
        `would-deny ${str(c.wouldDeny)}`,
        `unknown ${str(c.unknown)}`,
        ...(blocked ? [`blocked ${str(c.blocked ?? 0)}`] : [])
      ]
      const total = (c: Record<string, unknown>): number => Number(c.allow ?? 0) + Number(c.wouldDeny ?? 0) + Number(c.unknown ?? 0) + Number(c.blocked ?? 0)
      const byAction = data.byAction !== null && typeof data.byAction === 'object' ? Object.entries(data.byAction as Record<string, Record<string, unknown>>) : []
      byAction.sort(([a, x], [b, y]) => total(y) - total(x) || a.localeCompare(b))
      return [
        counts(data).join(', '),
        ...(byAction.length === 0 ? [] : ['', columns(byAction.map(([action, c]) => [phraseOf(action), action, ...counts(c)]))]),
        // Days dropped to keep under the size limit, else a day that stopped recording at it (follow-up R-F6)
        ...(data.droppedAtLimit === true
          ? ['', '(days of this period were removed to stay under the size limit, so it holds fewer calls than were made)']
          : data.stoppedAtLimit === true
            ? ['', '(a day of this period stopped recording at the size limit, so it holds fewer calls than were made)']
            : [])
      ].join('\n')
    }
    // Credentials design §7: a row per entry (its name, kind, what it hides, where), never a value
    case 'credentials-list': {
      const entries = [...asList(data, 'entries'), ...asList(data, 'agents')]
      if (entries.length === 0) return '(nothing listed)'
      return columns(entries.map(credentialRow))
    }
    case 'credentials-show': {
      const e = data.entry !== null && typeof data.entry === 'object' ? (data.entry as Record<string, unknown>) : null
      if (e === null) return null
      const uses = asList(data, 'uses')
      return [columns([credentialRow(e)]), ...(uses.length === 0 ? [] : ['', columns(uses.map((u) => [localTime(u.at), str(u.sessionId ?? u.actor), str(u.resource), str(u.outcome)]))])].join('\n')
    }
    case 'credentials-doctor':
      return asList(data, 'lines')
        .map((l) => `${str(l.level).padEnd(6)}${str(l.text)}`)
        .join('\n')
    // Remote short resources design §5.5: the three limits in a column, then what waits now and why when a Host said,
    // then whether a change reached a running Host. A body with no limits it can read keeps the envelope.
    case 'runtime-limits': {
      const limits = limitsRead(data.limits)
      if (!limits) return null
      const line = (label: string, value: string): string => `${label.padEnd(22)}${value}`
      const lines = [
        line('job workers at once', String(limits.jobWorkers)),
        line('free disk kept', `${limits.freeDiskGb} GB${limits.freeDiskGb === 0 ? ' (never waits for disk)' : ''}`),
        line('free memory kept', `${limits.freeMemoryPercent}%${limits.freeMemoryPercent === 0 ? ' (never waits for memory)' : ''}`)
      ]
      const waiting = (data.waiting ?? null) as { n?: unknown; hold?: unknown } | null
      if (waiting !== null && typeof waiting === 'object' && typeof waiting.n === 'number') {
        const hold = holdOf(waiting.hold)
        lines.push(line('waiting now', `${waiting.n}${hold ? ` (${hold.why}: ${holdFigure(hold)})` : ''}`))
      }
      if (data.host === 'running') lines.push('the running Host read them')
      if (data.host === 'not running') lines.push('no Host is running; the next one reads them')
      if (data.enabled === false) lines.push('Remote Runtime is off: the limits apply only while other computers may connect (astera runtime start)')
      return lines.join('\n')
    }
    // Remote update design §6: what a change waits for and ends, or what became of it.
    case 'runtime-update': {
      const line = (label: string, value: string): string => `${label.padEnd(14)}${value}`
      if (data.state === 'changed') return `changed to ${str(data.installed)}`
      if (data.state === 'none')
        return data.host === 'not running'
          ? `no Host is running; the next one is ${str(data.installed)}`
          : typeof data.running === 'string' ? `not changing; ${data.running} goes on running` : 'not changing'
      const update = updateOf({ ...data, waiting: true })
      if (!update) return null
      const many = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
      const some = (parts: Array<[number | null, string]>): string => parts.filter(([n]) => n !== null && n > 0).map(([n, word]) => many(n!, word)).join(', ')
      const ends = [
        some([[update.ends.sessions, 'idle session'], [update.ends.terminals, 'terminal']]),
        update.ends.coordinated > 0 ? `${many(update.ends.coordinated, 'coordinator')} (start ${update.ends.coordinated === 1 ? 'it' : 'them'} again after it)` : ''
      ].filter((x) => x !== '')
      return [
        line('installed', update.installed),
        line('running', update.running),
        line('waiting for', some([[update.counts.job, 'job'], [update.counts.session, 'session'], [update.counts.run, 'run']])),
        ...(ends.length > 0 ? [line('ends', ends.join(', '))] : []),
        `new Job work starts on ${update.installed}`
      ].join('\n')
    }
    case 'runtime-restore': {
      const line = (label: string, value: string): string => `${label.padEnd(14)}${value}`
      const by = (v: unknown): string => (typeof v === 'string' ? v : 'an earlier version')
      if (typeof data.restored === 'string')
        return [
          line('put back', `${data.restored}, written by ${by(data.writtenBy)}`),
          line('kept', `what was there, as ${str(data.keptAs)}`),
          ...(Array.isArray(data.without) ? [line('without', `${data.without.join(', ')}, which stays as it is`)] : []),
          line('not undone', str(data.notUndone)),
          'start it with `astera runtime start`, or `systemctl --user start astera-runtime` for the service'
        ].join('\n')
      const copies = asList(data, 'copies')
      if (copies.length === 0) return 'no copy yet: one is made the first time a newer version starts'
      const wide = (key: string): number => Math.max(...copies.map((c) => str(c[key]).length)) + 3
      return copies.map((c) => `${str(c.name).padEnd(wide('name'))}${str(c.madeFor).padEnd(wide('madeFor'))}written by ${by(c.writtenBy)}${Array.isArray(c.without) ? `, without ${c.without.join(', ')}` : ''}`).join('\n')
    }
    // Remote logs and diagnosis design §5.8: a log's lines as they are, or the list of logs in columns.
    case 'runtime-logs': {
      if (typeof data.text === 'string') {
        const unchecked = Array.isArray(data.unchecked) && data.unchecked.length > 0 ? [`(could not be read, so not looked for in these lines: the secrets of ${data.unchecked.map(str).join(', ')})`] : []
        const text = data.text.endsWith('\n') ? data.text.slice(0, -1) : data.text
        return [text === '' ? 'nothing was written to it' : text, ...unchecked].join('\n')
      }
      if (!Array.isArray(data.logs)) return null
      const logs = asList(data, 'logs')
      if (logs.length === 0) return 'no log yet'
      const wide = Math.max(...logs.map((l) => str(l.name).length)) + 5
      const at = (v: unknown): string => (Number.isFinite(Date.parse(str(v))) ? localTime(str(v)) : str(v))
      return logs.map((l) => `${str(l.name).padEnd(wide)}${bytesOf(l.size).padEnd(12)}${at(l.at)}${typeof l.label === 'string' ? `   ${l.label}` : ''}`).join('\n')
    }
    case 'runtime-diagnose': {
      if (typeof data.file !== 'string') return null
      const left = Array.isArray(data.leftOut) ? data.leftOut.map(str) : []
      return [
        `wrote ${data.file} (${bytesOf(data.size)})`,
        ...(typeof data.why === 'string' ? [`made by this command: ${data.why}`] : []),
        ...(left.length > 0 ? ['not in it, or not all of it:', ...left.map((l) => `  ${l}`)] : [])
      ].join('\n')
    }
    // Headless Host package design §4: the Runtime's own fields (what Remote listens on, its identity, the Host and its
    // Gateway, the paired clients, the health counters that are not zero), then one line per check and its fix under it.
    // A body with no checks (an older CLI's shape) keeps the envelope.
    case 'runtime-status': {
      if (!Array.isArray(data.checks)) return null
      const gw = (data.gateway ?? null) as Record<string, unknown> | null
      const inst = (data.install ?? null) as Record<string, unknown> | null
      const health = (data.health ?? null) as Record<string, unknown> | null
      const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
      const gateway =
        gw === null || typeof gw.state !== 'string'
          ? ''
          : gw.state === 'failed'
            ? `, gateway failed: ${str(gw.code)}: ${str(gw.message)}`
            : `, gateway ${gw.state}`
      const burned = health && typeof health.burnedCodes === 'number' ? health.burnedCodes : 0
      const unsaved = health && Array.isArray(health.unsavedRevocations) ? health.unsavedRevocations.length : 0
      const lines = [
        data.enabled === true
          ? `remote: on, listening on ${str(data.listen)}:${str(data.port)}${data.phones === true ? `; phones connect at ${eachAt(data.phonesListen, data.port)}` : ''}`
          : data.phones === true
            ? `remote: off for computers; phones connect at ${eachAt(data.phonesListen, data.port)}`
            : 'remote: off',
        // Remote status design §7.10: shut down from another computer
        ...(data.shutDown === true ? ['shut down: nothing connects and the service starts no Host until `astera runtime start`'] : []),
        ...(typeof data.runtimeId === 'string' ? [`runtime: ${str(data.displayName)} (${data.runtimeId}), fingerprint ${str(data.fingerprint)}`] : []),
        ...(typeof data.identityError === 'string' ? [`runtime: the identity cannot be read: ${data.identityError}`] : []),
        `host: ${str(data.host)}${gateway}`,
        ...(Array.isArray(data.clients)
          ? [`clients: ${data.clients.length === 0 ? 'none paired' : asList(data, 'clients').map((c) => str(c.name ?? c.id)).join(', ')}`]
          : []),
        ...(Array.isArray(data.pairings) && data.pairings.length > 0 ? [`pairing codes waiting: ${data.pairings.length}`] : []),
        ...(burned + unsaved > 0
          ? [`health: ${[...(burned > 0 ? [plural(burned, 'burned code')] : []), ...(unsaved > 0 ? [plural(unsaved, 'unsaved revocation')] : [])].join(', ')}`]
          : []),
        ...(inst ? [`install: ${str(inst.kind)} ${str(inst.version)} (node ${str(inst.node)}, ${str(inst.arch)})`] : [])
      ]
      for (const c of asList(data, 'checks')) {
        lines.push(`${str(c.status).padEnd(9)}${str(c.id).padEnd(10)}${str(c.message)}`)
        if (typeof c.fix === 'string') lines.push(`${' '.repeat(19)}fix: ${c.fix}`)
      }
      return lines.join('\n')
    }
    // Remote governance design §8.2 to §8.4: what the unpairing did to the controller's scheduled Jobs, in the catalog's
    // English, then each Job whose pause was refused. An older Host answers without the counts: the envelope as before
    case 'runtime-revoke': {
      if (typeof data.pausedJobs !== 'number' || typeof data.unrecordedScheduled !== 'number') return null
      // The controller's name, which the record kept; a Host that sends none is named by the id (ruling R8-3)
      const name = str(data.name ?? data.clientId)
      const notPaused = asList(data, 'notPaused')
      // A controller that made no scheduled Job is just unpaired, in the line that said so before (ruling R8-3)
      if (data.pausedJobs === 0 && data.unrecordedScheduled === 0 && notPaused.length === 0) return t('en', 'settings.remote.revoke.done', { name })
      const head = t('en', 'settings.remote.revoke.paused', { name, paused: data.pausedJobs, unrecorded: data.unrecordedScheduled })
      const refused = notPaused.map(
        (n) => `job ${str(n.jobId)}: ${str(n.error)}${typeof n.reason === 'string' ? ` (reason: ${n.reason})` : ''}`
      )
      return [head, ...refused].join('\n')
    }
    // Mobile M1 design §11
    case 'phones-on':
      return [
        `phones: on, listening on ${eachAt(data.listen, data.port)}`,
        'pair one: astera phones pair'
      ].join('\n')
    case 'phones-off':
      return ['phones: off', ...(data.enabled === true ? [`other computers still connect at ${str(data.listen)}:${str(data.port)} (astera runtime stop)`] : [])].join('\n')
    case 'phones-pair':
      return [
        `${str(data.name)} asks to pair: ${digitsText(data.digits)}`,
        'only if the phone shows the same digits, and with the projects it may see:',
        `  astera phones approve ${str(data.digits)} --project <id,…>`,
        ...(asList(data, 'projects').length > 0 ? ['', columns(asList(data, 'projects').map((p) => [str(p.id), str(p.name)]))] : [])
      ].join('\n')
    case 'phones-status': {
      const names = new Map(asList(data, 'projects').map((p) => [p.id, str(p.name)]))
      const gw = (data.gateway ?? null) as Record<string, unknown> | null
      const offer = (data.offer ?? null) as Record<string, unknown> | null
      const phones = asList(data, 'phones')
      return [
        data.on === true ? `phones: on, listening on ${eachAt(data.listen, data.port, data.at)}` : 'phones: off',
        `host: ${str(data.host)}${gw && data.on === true ? `, gateway ${gw.state === 'failed' ? `failed: ${str(gw.code)}: ${str(gw.message)}` : str(gw.state)}` : ''}`,
        ...(offer?.state === 'asked' ? [`asks to pair now: ${str(offer.name)}, ${digitsText(offer.digits)}`] : []),
        ...(Array.isArray(data.phones)
          ? [phones.length === 0 ? 'none paired' : columns(phones.map((p) => [str(p.id), str(p.name), p.connected === true ? 'connected' : p.lastSeenAt ? `last seen ${localTimesIn(str(p.lastSeenAt))}` : 'never connected', ...grantText(p.grant, names)]))]
          : [])
      ].join('\n')
    }
    case 'phones-approve':
    case 'phones-set': {
      const phone = (data.phone ?? {}) as Record<string, unknown>
      return `${cmd === 'phones-set' ? 'changed' : 'paired'} ${str(phone.name)} (${str(phone.id)}): ${grantText(phone.grant, new Map())[0]}`
    }
    case 'phones-revoke':
      return `unpaired ${str(data.name)} (${str(data.id)})`
    case 'runtimes-get':
      return runtimeDetailText(data as unknown as RuntimeDetail)
    // Remote governance design §10.2: the lines Settings › Remote Runtimes says after a Ping
    case 'runtimes-ping':
      return data.answers === true
        ? t('en', 'settings.remote.paired.online', { version: str(data.asteraVersion), platform: str(data.platform) })
        : t('en', 'settings.remote.paired.offline', { code: str(data.code) })
    // Lifecycle design §4, §7, §8: the Observe note while the usage findings wait for their history, a row per finding
    // (its rule, what it is about, why and what would resolve it), the lines that are not findings, then what could not
    // be read. The English the Host worded (Finding.reason, .action), and the catalog's for the two notes
    case 'agent-profiles-audit': {
      const report = { observe: observeOf(data.observe), unread: Array.isArray(data.unread) ? (data.unread as FindingSource[]) : [] }
      const note = observeNote(report)
      const findings = asList(data, 'findings')
      const info = asList(data, 'info')
      const nameOf = (s: unknown): string => str((s as { name?: unknown } | null)?.name)
      const ignoredMark = (f: Record<string, unknown>): string[] =>
        f.ignored !== true ? [] : [typeof f.note === 'string' && f.note !== '' ? `(ignored: ${f.note})` : '(ignored)']
      const blocks = [
        ...(note === null ? [] : [t('en', note.key, note.params)]),
        // Beside "Could not read", nothing found is said of what could be read
        findings.length === 0 ? t('en', report.unread.length > 0 ? 'findings.noneRead' : 'findings.none') : columns(findings.map((f) => [str(f.rule), nameOf(f.subject), localTimesIn(str(f.reason)), `→ ${str(f.action)}`, ...ignoredMark(f)])),
        ...(info.length === 0 ? [] : [columns(info.map((l) => [nameOf(l.subject), localTimesIn(str(l.reason))]))]),
        ...[unreadLine('en', report.unread)].filter((l): l is string => l !== null)
      ]
      return blocks.join('\n\n')
    }
    case 'agent-profiles-audit-ignore':
      return `ignored ${str(data.key)}`
    case 'agent-profiles-audit-unignore':
      return data.removed === true ? `brought back ${str(data.key)}` : `${str(data.key)} was not ignored`
    case 'policies-show':
    case 'policies-set-mode':
    case 'policies-set-otherwise':
    case 'policies-rules-add':
    case 'policies-rules-edit':
    case 'policies-rules-remove':
    case 'policies-rules-move':
    case 'policies-rules-reset':
      return policyText(data)
    // Phase 3 Part 1: the attempt a person's repair request opened, or how the task would take one
    case 'tasks-repair': {
      if (typeof data.repairDispatchId === 'string') {
        const n = typeof data.asked === 'number' ? data.asked : 0
        return `asked task ${str(data.taskId)} to fix ${n} finding${n === 1 ? '' : 's'} (attempt ${data.repairDispatchId})`
      }
      // A Task on another computer: its next attempt there (several-remotes design §12)
      if (typeof data.revision === 'number') return `sent task ${str(data.taskId)} back to its computer to fix ${String(data.asked)} finding${data.asked === 1 ? '' : 's'} (revision ${data.revision})`
      const how =
        data.via === 'failed'
          ? 'it failed'
          : data.via === 'reopen'
            ? 'it is completed and nothing has moved on from it'
            : data.via === 'exhausted-gate'
              ? 'through its exhausted repairs question'
              : data.via === 'revision'
                ? 'by another attempt on its computer'
                : str(data.via)
      const would = typeof data.asked === 'number' ? ` (${data.asked} finding${data.asked === 1 ? '' : 's'} would go)` : ''
      return `task ${str(data.taskId)} can take a repair: ${how}${would}`
    }
    case 'tasks-recheck':
      return `running the ${data.checks === 1 ? 'check' : `${String(data.checks)} checks`} of task ${str(data.taskId)} again`
    // Phase 3 Part 1b: a task's findings, one line each, and how many a person set aside or took back
    case 'tasks-findings': {
      const findings = Array.isArray(data.findings) ? (data.findings as Record<string, unknown>[]) : []
      if (findings.length === 0) return `task ${str(data.taskId)} has no findings`
      return findings
        .map((f) => [str(f.ref), str(f.state), ...(typeof f.text === 'string' ? [f.text] : []), ...(typeof f.note === 'string' ? [`(note: ${f.note})`] : [])].join('  '))
        .join('\n')
    }
    case 'tasks-dismiss':
    case 'tasks-undismiss': {
      const n = Number(data.dismissed ?? data.undismissed ?? 0)
      return `${data.dismissed !== undefined ? 'dismissed' : 'undismissed'} ${n} finding${n === 1 ? '' : 's'} of task ${str(data.taskId)}`
    }
    case 'plugins-logs': {
      const lines = Array.isArray(data.lines) ? (data.lines as unknown[]).map(str) : []
      return lines.length > 0 ? lines.join('\n') : 'no log yet'
    }
    // Phase 2 gate: a record a line, its time on the person's clock, what a record does not hold left out
    case 'plugins-audit': {
      const entries = asList(data, 'entries')
      if (entries.length === 0) return 'no audit records yet'
      return entries
        .map((e) =>
          [
            // A time no date can hold is shown as it came, not thrown on (final review M5)
            typeof e.at === 'number' && Number.isFinite(new Date(e.at).getTime()) ? localTime(new Date(e.at).toISOString()) : str(e.at),
            str(e.plugin),
            [str(e.event), ...(typeof e.version === 'string' ? [e.version] : [])].join(' '),
            ...(typeof e.detail === 'string' ? [e.detail] : []),
            ...(typeof e.by === 'string' ? [`(by ${e.by})`] : []),
            // How many times it came since the line before of its kind (final review M5: "more" read as one too many)
            ...(typeof e.repeated === 'number' ? [`(${e.repeated} times)`] : [])
          ].join('  ')
        )
        .join('\n')
    }
    case 'plugins-settings':
    case 'plugins-configure': {
      const fields = Array.isArray(data.fields) ? (data.fields as Record<string, unknown>[]) : []
      if (fields.length === 0) return 'no settings'
      const values = (data.values ?? {}) as Record<string, unknown>
      const secrets = (data.secrets ?? {}) as Record<string, unknown>
      // A secret one says only whether it is set (spec §23): the Host never answers its value.
      const shown = (f: Record<string, unknown>): string =>
        f.secret === true
          ? secrets[str(f.key)] === 'set'
            ? '(secret, set)'
            : '(secret, not set)'
          : Object.hasOwn(values, str(f.key))
            ? str(values[str(f.key)])
            : '(not set)'
      const rows = columns(fields.map((f) => (f.required === true ? [str(f.key), shown(f), 'required'] : [str(f.key), shown(f)])))
      if (data.restarted === true) return `${rows}\n(restarted)`
      // configure says how the plugin stands after the change (2c final review M6): held back, or failed and waiting
      // for `plugins enable`.
      if (cmd !== 'plugins-configure' || typeof data.status !== 'string') return rows
      const reason = typeof data.reason === 'string' ? `: ${data.reason}` : ''
      const next = data.status === 'failed' ? `; start it again with astera plugins enable --id ${str(data.id)}` : ''
      return `${rows}\n(${data.status}${reason}${next})`
    }
    // Phase 2 step 4a: a folder that would install says which plugin it is and how it is trusted; problems are the error's
    case 'plugins-validate': {
      const p = (typeof data.plugin === 'object' && data.plugin !== null ? data.plugin : {}) as Record<string, unknown>
      return [`${str(p.id)} ${str(p.version)}, ${trustWords(p.trust)}: no problem found`, ...warningLines(data)].join('\n')
    }
    // A new plugin folder: where it is, then what to run next
    case 'plugins-init':
      return [`wrote ${str(data.folder)} (${str(data.template)})`, ...(Array.isArray(data.next) ? (data.next as unknown[]).map((l) => `next: ${str(l)}`) : [])].join('\n')
    // A package: where it is, its checksum, and what was left out of it
    case 'plugins-pack': {
      const left = Array.isArray(data.leftOut) ? (data.leftOut as unknown[]).map(str) : []
      const skipped = typeof data.skipped === 'number' && data.skipped > 0 ? [`not packed: ${data.skipped} ${data.skipped === 1 ? 'file' : 'files'} outside files or in node_modules`] : []
      return [`wrote ${str(data.file)} (${str(data.files)} files, ${str(data.bytes)} bytes)`, `sha256 ${str(data.sha256)}`, ...(left.length > 0 ? [`left out: ${left.join(', ')}`] : []), ...skipped, ...warningLines(data)].join('\n')
    }
    // PE-B part 1: what a plugin's panels were allowed, never a secret's value
    case 'plugins-grants':
    case 'plugins-revoke': {
      const origins = asList(data, 'origins')
      const secrets = asList(data, 'secrets')
      const lines = [
        ...(data.changed === false ? ['nothing was taken back: no such address or secret'] : []),
        ...(origins.length === 0
          ? ['no addresses allowed']
          : origins.map(
              (o) =>
                `${str(o.origin)}  ${o.access === 'send' ? 'read and send' : 'read'}${o.private === true ? ', this computer or local network' : ''}  (${o.by === 'install' ? 'allowed at install' : 'allowed when asked'})`
            )),
        ...(secrets.length === 0
          ? ['no secrets']
          : secrets.map((x) => `secret ${str(x.name)}: sent to ${Array.isArray(x.origins) ? (x.origins as unknown[]).map(str).join(', ') : ''}`)),
        `stored panel state: ${typeof data.storageBytes === 'number' ? data.storageBytes : 0} bytes`
      ]
      return lines.join('\n')
    }
    case 'plugins-doctor':
    case 'plugins-test':
      return [
        columns(
          (Array.isArray(data.checks) ? (data.checks as Record<string, unknown>[]) : []).map((c) => [c.ok !== true ? 'FAIL' : c.warn === true ? 'warn' : 'ok', str(c.name), str(c.detail)])
        ),
        ...warningLines(data)
      ].join('\n')
    // Agent Profiles design §6: its state first, as plugins list puts it, then what a person picks it by. The sandbox
    // switch (sandbox design §6) as `on`/`off`; a Host from before it sends none, which is off
    case 'agent-profiles-list':
      return columns(
        asList(data, 'profiles').map((p) => {
          const accounts = Array.isArray(p.accountIds) ? (p.accountIds as unknown[]).map(str) : []
          return [
            str(p.status).toUpperCase(),
            str(p.id),
            str(p.name),
            str(p.permission),
            p.sandbox === true ? 'on' : 'off',
            accounts.length > 0 ? accounts.join(',') : '-'
          ]
        })
      )
    // Model profiles: one line each, what it runs and where, and whether it is archived
    case 'model-profiles-list':
      return asList(data, 'profiles')
        .map((p) => {
          const endpoint = p.endpoint !== null && typeof p.endpoint === 'object' ? (p.endpoint as Record<string, unknown>) : {}
          return `${str(p.name)}  ${str(p.modelProviderId)} · ${str(p.modelId)} · ${str(endpoint.baseUrl)}${p.status === 'archived' ? '  [archived]' : ''}`
        })
        .join('\n')
    case 'plugins-list': {
      // PE-D part 3: the kept data of removed plugins, under the installed ones
      const keptRows = asList(data, 'kept').map((k) => [
        `  ${str(k.id)}`,
        `kept ${typeof k.keptAt === 'number' ? localDay(k.keptAt) : '?'}`,
        keptCounts(k)
      ])
      const keptBlock = keptRows.length > 0 ? ['kept data of removed plugins:', columns(keptRows)] : []
      // PE-D part 3: Safe Mode first, and why when the Host turned it on (host/plugins/safeMode.ts: 3 within 10 minutes)
      const safeLines =
        data.safeMode === true
          ? [
              'Safe Mode is on: no plugin runs',
              ...(data.safeModeBy === 'crash-loop'
                ? [
                    `the Host stopped 3 times within 10 minutes while starting plugins${typeof data.safeModeAt === 'number' ? ` (${localTime(new Date(data.safeModeAt).toISOString())})` : ''}; turn off or remove the plugin at fault, then astera plugins safe-mode --off`
                  ]
                : [])
            ]
          : []
      if (asList(data, 'plugins').length === 0) return [...safeLines, 'no plugins installed', ...keptBlock].join('\n')
      const installedRows = columns(
        asList(data, 'plugins').map((p) => {
          const granted = Array.isArray(p.permissions) ? (p.permissions as unknown[]).map(str) : []
          // What it offers, so a person finds the plugin:<id> a Task's checks can name (plugin Phase 5 C6)
          const offers = Array.isArray(p.capabilities) ? (p.capabilities as unknown[]).map(str) : []
          const row = [
            str(p.status).toUpperCase(),
            str(p.id),
            str(p.version),
            // ADR-008: a Host from before Plugin API 2 runs only trusted code
            p.trust === 'restricted-ui' || p.trust === 'declarative' ? p.trust : 'trusted',
            granted.length > 0 ? granted.join(',') : '-',
            offers.length > 0 ? offers.join(',') : '-'
          ]
          // Phase 4: a catalog install, and a version the catalog revoked, before why it does not run
          const source = p.source as { kind?: unknown } | undefined
          const marks = [
            ...(source?.kind === 'catalog' ? ['from the catalog'] : []),
            ...catalogMarks(p),
            ...(p.dev === true ? ['in development'] : []),
            ...checkLines(p)
          ]
          // Why it does not run, as docs/cli.md promises the list says.
          return typeof p.reason === 'string' ? [...row, ...marks, p.reason] : [...row, ...marks]
        })
      )
      return [...safeLines, installedRows, ...keptBlock].join('\n')
    }
    // PE-E part 1: what is being installed, and a person's cancel of it
    case 'plugins-progress': {
      const changes = asList(data, 'changes')
      return changes.length === 0 ? 'nothing is being installed' : changes.map(progressLine).join('\n')
    }
    case 'plugins-cancel':
      return `cancelled the install of ${str(data.id)}`
    // PE-D part 3: what a removal kept and deleted, and a change made with no Host
    case 'plugins-remove': {
      const noHost = data.offline === true ? ' (with no Host running; the Host reads it when it starts)' : ''
      if (data.keptDataDeleted === true) return `deleted the kept data of ${str(data.id)}${noHost}`
      const kept = data.kept !== null && typeof data.kept === 'object' ? (data.kept as Record<string, unknown>) : null
      const secrets = Array.isArray(data.deletedSecrets) ? (data.deletedSecrets as unknown[]).map(str) : []
      return [
        `removed ${str(data.id)}${typeof data.version === 'string' ? ` ${data.version}` : ''}${noHost}`,
        // Final review I4: where, and how to delete it, as the design's words say
        ...(kept !== null
          ? [
              `kept its settings and panel data (${keptCounts(kept)})${typeof kept.dir === 'string' ? ` in ${kept.dir}` : ''} for an install from the same place`,
              `astera plugins remove --id ${str(data.id)} --delete-data deletes them, as Delete under the kept data in Settings, Plugins does`
            ]
          : []),
        ...(secrets.length > 0 ? [`deleted its secrets: ${secrets.join(', ')}; a token you gave it may still work at its service: revoke it there`] : []),
        ...(typeof data.warning === 'string' ? [`warning: ${data.warning}`] : [])
      ].join('\n')
    }
    // Plugin agent tools design §2: a tool a row, changes marked, then the plugins that cannot answer
    case 'plugins-tools': {
      const tools = asList(data, 'tools')
      const unavailable = asList(data, 'unavailable')
      return [
        tools.length === 0 ? '(no plugin tools)' : columns(tools.map((t) => [str(t.plugin), str(t.name), t.effect === 'change' ? 'CHANGES' : 'reads', str(t.title)])),
        ...unavailable.map((u) => `${str(u.plugin)} cannot answer: ${str(u.reason)}`)
      ].join('\n')
    }
    // The summary, then the data as JSON; a waiting call says how to wait on it again
    case 'plugins-call': {
      if (data.state === 'waiting-approval')
        return [
          `waiting for the person's approval in ${str(data.plugin)}'s panel, until ${localTime(str(data.until))}${data.appOpen === false ? ' (the Astera app is not open: no one can approve yet)' : ''}`,
          `wait again: astera plugins call --plugin ${str(data.plugin)} --tool <name> --call-id ${str(data.callId)}`
        ].join('\n')
      if (data.state === 'refused') return `refused (${str(data.problem)}): ${str(data.detail)}`
      if (data.state === 'failed') return `failed: ${str(data.detail)}`
      const shown = (data.data as { value?: unknown; text?: unknown } | undefined) ?? undefined
      const value = shown === undefined ? undefined : 'text' in shown ? shown.text : shown.value
      return [str(data.summary), ...(value !== undefined ? ['', typeof value === 'string' ? value : JSON.stringify(value, null, 2)] : []), ...(data.cut === true ? ['(cut to 48,000 characters)'] : [])].join('\n')
    }
    // Plugin Phase 4 J21. Four cells on every row, the reason empty when there is none, so the names line up.
    case 'sources-list':
      return columns(
        asList(data, 'sources').map((s) => [s.ready === true ? 'READY' : 'NOT READY', str(s.id), str(s.displayName), str(s.reason)])
      )
    // An item's Jobs, else why it cannot be picked. Under the table, a cut the Host made and the next page's cursor.
    case 'sources-items': {
      const items = asList(data, 'items')
      const table =
        items.length === 0
          ? '(no items)'
          : columns(
              items.map((i) => {
                const jobs = Array.isArray(i.jobs) ? (i.jobs as unknown[]).map(str) : []
                return [str(i.id), str(i.status), str(i.title), jobs.length > 0 ? jobs.join(',') : i.selectable === false ? `cannot be picked: ${str(i.reason)}` : '']
              })
            )
      return [
        table,
        ...(data.cut === true ? ["(cut to Astera's limits)"] : []),
        ...(typeof data.nextCursor === 'string' ? ['', `more: --cursor ${data.nextCursor}`] : [])
      ].join('\n')
    }
    // The item's own fields, then the source's fields, then its body as the text it is: a table cell would cut it.
    case 'sources-show': {
      const { body, fields: theirs, ...own } = data
      const parts = [fields(own)]
      if (theirs !== null && typeof theirs === 'object' && Object.keys(theirs).length > 0)
        parts.push(`fields\n${indent(columns(Object.entries(theirs as Record<string, unknown>).map(([k, v]) => [k, str(v)])))}`)
      if (typeof body === 'string' && body !== '') parts.push(body)
      return parts.join('\n\n')
    }
    case 'projects-list':
      return columns(asList(data, 'projects').map((p) => [str(p.id), str(p.name), str(p.path)]))
    case 'jobs-list':
      return columns(
        asList(data, 'jobs').map((j) => [
          stateWord(j),
          str(j.id),
          // A Job made from a ticket by the ticket's title (plugin 4d), not by the objective Astera wrote for it
          jobNameOf({ objective: str(j.objective), source: j.source as JobSourceRef | undefined }),
          progressWord(j)
        ])
      )
    case 'runs-list':
      return columns(
        asList(data, 'runs').map((r) => [
          stateWord(r),
          str(r.id),
          str(r.jobId),
          `#${str(r.ordinal)}`,
          progressWord(r)
        ])
      )
    case 'tasks-list':
      return columns(
        asList(data, 'tasks').map((t) => [
          String(t.status ?? '-').toUpperCase(),
          str(t.id),
          str(t.title),
          // Of a Task on another computer
          ...(typeof t.computer === 'string' ? [`on ${t.computer}`] : [])
        ])
      )
    // One row per Task, and under a row that failed, what failed: that line is what a person reads
    // this command for, and a table cell would cut it.
    case 'runs-checks': {
      const tasks = asList(data, 'tasks')
      if (tasks.length === 0) return `(no tasks in ${str(data.runId)})`
      const standing = (v: unknown): string =>
        v !== null && typeof v === 'object' ? str((v as { status?: unknown }).status) : ''
      const table = columns(
        tasks.map((t) => [
          String(t.status ?? '-').toUpperCase(),
          str(t.id),
          `validation ${standing(t.validation)}`,
          `review ${standing(t.review)}`,
          str(t.title)
        ])
      ).split('\n')
      return tasks
        .flatMap((t, i) => {
          const plugin = pluginCheckLines(t.validation)
          return [table[i], ...plugin.before, ...(typeof t.failureSummary === 'string' ? [`  ${t.failureSummary}`] : []), ...plugin.after]
        })
        .join('\n')
    }
    case 'questions-list':
      return columns(
        asList(data, 'questions').map((q) => [
          String(q.status ?? '-').toUpperCase(),
          str(q.id),
          str(q.taskId),
          str(q.question)
        ])
      )
    case 'accounts-list':
      return columns(
        asList(data, 'accounts').map((a) => [str(a.id), str(a.provider), str(a.label)])
      )
    // Several-remotes design §16: each computer, whether it can be given a task, and the ids it is given one with
    case 'computers-list':
    case 'jobs-computers': {
      const remotes = asList(data, 'remotes')
      const idsOf = (v: unknown): string => (Array.isArray(v) ? v.map((x) => str((x as { id?: unknown } | null)?.id)).join(',') : '')
      return columns([
        ...(data.here === true ? [['here', 'ready', '', '', '', '']] : []),
        ...remotes.map((c) => [str(c.name), str(c.state), str(c.os), str((c.project as { path?: unknown } | null | undefined)?.path), idsOf(c.accounts), idsOf(c.checks)])
      ])
    }
    case 'run-configs-list':
      return columns(
        asList(data, 'runConfigs').map((c) => [str(c.id), str(c.type), str(c.name)])
      )
    // The protection a session has: its CLI's own sandbox (`sandbox`), Claude Code's deny rules on Windows (`deny-only`),
    // `sandboxed` for a kind this build does not name, `-` outside the sandbox. An OpenCode session on a model profile says
    // its model after its title
    case 'sessions-list':
      return columns(
        asList(data, 'sessions').map((x) => {
          const model = sessionModelOf(x)
          return [
            x.alive === true ? 'ALIVE' : 'ENDED',
            str(x.state),
            str(x.id),
            str(x.kind),
            x.sandboxed === true ? (typeof x.sandboxKind === 'string' ? x.sandboxKind : 'sandboxed') : '-',
            model === null ? str(x.title) : [str(x.title), `[${model.modelProviderId} · ${model.modelId}]`].filter((t) => t !== '').join(' ')
          ]
        })
      )
    // 프롬프트 하나에 한 줄. 앱에 묻지 못했으면 목록이 짧을 수 있다고 표 아래에 적는다 — 빈 목록이
    // "열린 것이 없다" 로 읽히면 안 된다.
    case 'chats-pending': {
      const rows = asList(data, 'prompts').map((x) => [str(x.sessionId), str(x.id), str(x.kind), str(x.tool), str(x.summary)])
      const short = data.complete === false ? ['Astera could not be asked, so this list may be short'] : []
      if (rows.length === 0) return short.length > 0 ? short[0] : '(no open prompts)'
      return [columns(rows), ...short].join('\n')
    }
    // 읽으라고 부른 화면이다 — 표로 싸면 사람이 읽으려던 것을 가린다.
    // 위의 줄들이 먼저, 그 아래 화면 — 터미널에서 보던 순서다.
    // 대화 세션은 화면이 아니라 턴이다 — 누가 말했는지 줄을 세우고, 글은 들여 쓰고, 도구는 한 줄씩.
    // 열린 카드는 맨 끝이다: 사람이 그 세션에서 가장 먼저 알아야 할 것이 거기 있다.
    case 'sessions-read': {
      // An OpenCode session on a model profile says it first
      const model = sessionModelOf(data)
      const read = sessionReadText(data)
      return model === null ? read : `model: ${model.name} (${model.modelProviderId} · ${model.modelId})\n${read}`
    }
    // 계정×스킬 한 줄씩. install 은 설정이 꺼져 심지 않은 것과 그것을 켜는 설정, 그리고 이미 열린
    // 세션은 새 스킬을 못 본다는 한 줄을 표 아래에 붙인다(cli/skills.ts).
    case 'skills-list':
    case 'skills-install': {
      const rows = asList(data, 'accounts').flatMap((a) =>
        asList(a, 'skills').map((s) =>
          cmd === 'skills-list'
            ? [str(a.id), str(a.provider), str(s.name), s.enabled === true ? 'on' : 'off', str(s.installed)]
            : [str(a.id), str(a.provider), str(s.name), str(s.result)]
        )
      )
      const off = asList(data, 'notEnabled')
      return [
        rows.length === 0 ? 'no accounts' : columns(rows),
        ...(off.length === 0
          ? []
          : ['', 'not enabled:', ...columns(off.map((n) => [str(n.name), str(n.setting)])).split('\n').map((l) => `  ${l}`)]),
        ...(typeof data.note === 'string' ? ['', data.note] : [])
      ].join('\n')
    }
    // 접어 실은 회차를 한 줄 JSON 으로 내면 읽으라고 만든 모드가 읽힐 수 없게 된다.
    case 'jobs-get': {
      const { run, ...job } = data
      const head = fields(job)
      return run !== null && typeof run === 'object'
        ? `${head}\n\nrun\n${indent(fields(run as Record<string, unknown>))}`
        : head
    }
    /**
     * **시한이 지난 `ask` 만 사람의 문장이 된다.**
     *
     * 답이 온 `ask` 는 `null` 로 떨어져 예전처럼 봉투로 나간다 — 그 답을 읽는 것은 워커이고,
     * 워커가 읽는 것은 JSON 이다. 시한이 지난 쪽만 다른 이유는 그 답이 **실패처럼 보이기**
     * 때문이다: 아무 일도 일어나지 않은 채 돌아온 명령을 사람도 에이전트도 "안 됐다" 로 읽고
     * 다시 묻는다. 기계가 읽을 줄은 `data.nextSteps` 가 싣고(cliOutput 의 askTimeoutBody),
     * 여기서는 같은 줄에 왜인지를 한 문장 붙인다 — 두 모드가 다른 말을 하지 않도록 문장도
     * 그 칸에서 만든다.
     */
    case 'ask': {
      if (data.timedOut !== true) return null
      const steps = Array.isArray(data.nextSteps)
        ? (data.nextSteps as unknown[]).filter((s): s is string => typeof s === 'string')
        : []
      const head = 'the deadline passed and the question is still open'
      if (steps.length === 0) {
        // `but` 로 잇는다 — 그 칸의 문장은 소문자로 시작하는 절이고(cliOutput 의 두 상수), 마침표
        // 뒤에 그대로 붙이면 문장이 소문자로 시작한다.
        const why =
          typeof data.cannotResume === 'string' ? data.cannotResume : 'it cannot be resumed safely'
        return `${head}, but ${why}`
      }
      return [`${head}. Do not ask again; keep waiting:`, ...steps.map((s) => `  ${s}`)].join('\n')
    }
    // The last line of a follow that ended well, under the event lines. The other endings are errors
    // and go out as one (run.ts), the same as `runs wait`'s.
    case 'runs-follow': {
      const p = data.progress !== null && typeof data.progress === 'object' ? (data.progress as { done?: unknown; total?: unknown }) : {}
      return `run ${str(data.runId)} ${str(data.state)}, ${str(p.done)}/${str(p.total)} tasks done`
    }
    case 'plugins-get':
    case 'plugins-install':
    case 'plugins-catalog-install': {
      // PE-D part 1: a copy under its check and the last rollback, above the fields; the install's own word for the
      // check is that line, so it is not a field too
      const { checking: _c, rolledBack: _r, activation, revoked: _v, replacement: _p, update: _u, catalogRevoked: _cr, deprecated: _dp, autoUpdate: _au, autoUpdateWaits: _aw, autoUpdateSkip: _as, autoUpdateCancelled: _ac, autoUpdated: _ad, backups: _b, keptDataUsed: _ku, keptDataDeleted: _kd, ...rest } = data
      const waiting = activation === 'checking' && data.checking !== true ? ['checked once it starts'] : []
      // PE-D part 3 final review m8: what an install did with a removed plugin's kept data, first
      const kept =
        data.keptDataUsed === true
          ? ['used the settings and panel data kept from the earlier install']
          : data.keptDataDeleted === true
            ? ['deleted the settings and panel data kept from an earlier install from another place']
            : []
      // PE-D part 2a: what the catalog says, above the fields too; PE-D part 2b: auto-update with it, the backups after
      return [...kept, ...catalogMarks(data), ...backupLines(data), ...checkLines(data), ...waiting, fields(rest)].join('\n')
    }
    // 잘 끝난 때만 여기까지 온다 — 나머지 끝은 종료 코드와 한 줄로 나간다(run.ts).
    case 'jobs-wait':
    case 'runs-wait':
    case 'projects-get':
    case 'agent-profiles-show':
    case 'model-profiles-show':
    case 'agent-profiles-create':
    case 'agent-profiles-update':
    case 'agent-profiles-archive':
    case 'agent-profiles-restore':
    case 'agent-profiles-delete':
    case 'plugins-enable':
    case 'plugins-disable':
      // PE-D part 3: turned off with no Host
      if (data.offline === true) {
        const off = Array.isArray(data.disabled) ? (data.disabled as unknown[]).map(str) : []
        return `${off.length > 0 ? `turned off: ${off.join(', ')}` : 'nothing was on'} (with no Host running; the Host reads it when it starts)`
      }
      return fields(data)
    // Universal agents Task 10: the Task, as `tasks add` prints one, then who places it or that its key made it before
    case 'tasks-delegate': {
      const task = data.task !== null && typeof data.task === 'object' ? (data.task as Record<string, unknown>) : {}
      return `${fields(task)}
${data.deduplicated === true ? 'delegated before with this key: nothing was started' : 'Astera places it'}`
    }
    // Universal agents Task 12: the Task, then the revision it is on now, or that its key made it before
    case 'tasks-revise': {
      const task = data.task !== null && typeof data.task === 'object' ? (data.task as Record<string, unknown>) : {}
      return `${fields(task)}
${data.deduplicated === true ? `revised before with this key: still revision ${String(data.revision)}, nothing changed` : `sent back as revision ${String(data.revision)}`}${typeof data.note === 'string' ? `\n${data.note}` : ''}`
    }
    case 'tasks-move': {
      const task = data.task !== null && typeof data.task === 'object' ? (data.task as Record<string, unknown>) : {}
      return `${fields(task)}\nstarts over on ${str(data.computer)}`
    }
    // Universal agents Task 13: the Task, then who reviews it, how that reviewer stands to the agent that did the work, and
    // whether the review starts now or waits for the one still to come
    case 'tasks-review': {
      const task = data.task !== null && typeof data.task === 'object' ? (data.task as Record<string, unknown>) : {}
      const review = data.review !== null && typeof data.review === 'object' ? (data.review as Record<string, unknown>) : {}
      const independence = review.independence !== null && typeof review.independence === 'object' ? (review.independence as Record<string, unknown>) : {}
      // A Run a person drives by hand: the note says what a verdict sends back is theirs to start
      const note = typeof data.note === 'string' && data.note !== '' ? `\n${data.note}` : ''
      // Whether the reviewer runs another model (model profiles design 3.11), beside the label; an older Host says none. Said
      // only when a model profile is in the review (the person's ruling 26): the work's, the Task's modelProfileId, from
      // which each attempt's Dispatch records its binding, or the reviewer's, its reviewer.modelProfileId. A review where
      // neither side runs on one (Claude to Codex) prints the line as it was before model profiles; the JSON keeps
      // independence.model on every review
      const reviewerOfTask = task.reviewer !== null && typeof task.reviewer === 'object' ? (task.reviewer as Record<string, unknown>) : {}
      const onProfile = typeof task.modelProfileId === 'string' || typeof reviewerOfTask.modelProfileId === 'string'
      const model = onProfile && typeof independence.model === 'string' ? `, ${independence.model}` : ''
      // A review that will be refused for its reviewer's model says so (model profiles design 3.11, fix round 1)
      const refused = typeof review.modelRefusal === 'string' ? `\nthe review will be refused when it starts: ${review.modelRefusal}` : ''
      return `${fields(task)}
reviewer ${String(review.reviewer)} (${String(independence.label)}${model}): ${review.queued === true ? 'it takes the review still to come' : 'the review starts now'}${refused}${note}`
    }
    // Universal agents Task 19: a header, then a row per directed pair with its status, the kinds of record that show it
    // ran (`ran`, so real-account reads as a kind of run, not as an account it runs on) and why it is blocked. Then the
    // pair tallies, contract and real-account counted apart, and each role's over its eligible agents. A pair with no
    // record reads unverified: nothing here says verified or supported without one. The triples are counted; the JSON
    // output lists them
    case 'agents-matrix': {
      const pairs = asList(data, 'pairs')
      const ran = (p: Record<string, unknown>): string => {
        const kinds = Array.isArray(p.records) ? (p.records as unknown[]).map(str) : p.verified === 'real-account' || p.verified === 'contract' ? [str(p.verified)] : []
        return kinds.length > 0 ? kinds.join(', ') : 'unverified'
      }
      const counts = data.counts !== null && typeof data.counts === 'object' ? (data.counts as Record<string, unknown>) : {}
      const roles = data.roles !== null && typeof data.roles === 'object' ? (data.roles as Record<string, Record<string, unknown> | undefined>) : {}
      const blocked = pairs.filter((p) => p.status !== 'eligible').length
      const roleLines = (['coordinator', 'worker', 'reviewer'] as const).flatMap((role) => {
        const r = roles[role]
        return r === undefined || r === null ? [] : [`eligible ${role}s: ${str(r.eligible)} (real-account ${str(r.realAccount)}, contract ${str(r.contract)}, unverified ${str(r.unverified)})`]
      })
      return [
        pairs.length === 0
          ? '(no agents)'
          : columns([['coordinator', 'worker', 'status', 'ran', 'reason'], ...pairs.map((p) => [str(p.coordinator), str(p.worker), str(p.status), ran(p), str(p.reason)])]),
        '',
        `eligible pairs: ${str(counts.eligiblePairs)} (real-account ${str(counts.realPassed)}, contract ${str(counts.contractPassed)}, unverified ${str(counts.unverified)}; a pair may count as both kinds); blocked: ${blocked}`,
        ...roleLines,
        `triples with a reviewer: ${asList(data, 'triples').length} (in the JSON output)`
      ].join('\n')
    }
    // Universal agents Task 14: the Task, then whether its stop was seen, and the Tasks left waiting on it
    case 'tasks-cancel': {
      const task = data.task !== null && typeof data.task === 'object' ? (data.task as Record<string, unknown>) : {}
      const record = data.cancelled !== null && typeof data.cancelled === 'object' ? (data.cancelled as Record<string, unknown>) : {}
      const dependents = Array.isArray(data.dependents) ? (data.dependents as unknown[]).map(String) : []
      const stop =
        record.confirmed === true
          ? 'cancelled: the stop was seen'
          : 'cancelled: the stop is not confirmed yet, so its work may still be running (tasks result says unknown until it is)'
      return `${fields(task)}
${data.repeated === true ? `cancelled before, by ${String(record.by)} at ${String(record.at)}; ` : ''}${stop}${
        dependents.length > 0 ? `
left pending: ${dependents.join(', ')}` : ''
      }`
    }
    // Model profiles Task 9 (design 3.9): a Run's external usage, a line per agent and the model it ran on, under its fields
    case 'runs-get': {
      const { externalUsage, blocked, ...run } = data
      const usage = Array.isArray(externalUsage) ? (externalUsage as Record<string, unknown>[]) : []
      // Who waits on their own screen for a person, in which session, at what, since when, then what to do for each
      // reason (headless runtime design §4)
      const marks = Array.isArray(blocked) ? (blocked as Record<string, unknown>[]) : []
      const parts = [fields(run)]
      if (marks.length > 0) {
        const rows = marks.map((m) => [`${str(m.who)} ${m.taskId === undefined ? '' : str(m.taskId)}`.trimEnd(), str(m.sessionId ?? ''), str(m.reason), `since ${localTime(m.since)}`])
        // An Astera newer than this one can send a reason this one has no sentence for: its code stays in the row.
        const advice = [...new Set(marks.map((m) => str(m.reason)))].map((r) => blockedAdvice(r as BlockedReason) as string | undefined).filter((a): a is string => typeof a === 'string')
        parts.push('', 'blocked:', ...columns(rows).split('\n').map((l) => `  ${l}`), ...advice.map((a) => `  ${a}`))
      }
      if (usage.length > 0) parts.push('', 'external usage:', ...columns(usage.map(usageRow)).split('\n').map((l) => `  ${l}`))
      return parts.join('\n')
    }
    case 'projects-find':
    case 'questions-get':
    case 'runs-delete':
    case 'jobs-create':
    case 'jobs-create-from-source':
    case 'tasks-add':
    case 'sessions-send':
    case 'chats-answer':
    case 'status':
    case 'version':
    case 'host-status':
    case 'host-start':
    case 'host-stop':
    case 'mcp-status':
      return fields(data)
    // Phase 4: the signed catalog, Safe Mode and the registry tools
    case 'plugins-catalog': {
      // Where the person is, as every other time this prints (PE-D part 2b final check)
      const when = typeof data.fetchedAt === 'number' ? `, read ${localTime(new Date(data.fetchedAt).toISOString())}` : ''
      // PE-C: the official catalog is the source when none is set
      const head = `${data.official === true ? 'official catalog' : 'catalog'} ${str(data.url)}${typeof data.sequence === 'number' ? `, index ${data.sequence}` : ''}${when}`
      const unavailable = Array.isArray(data.unavailable) ? data.unavailable.length : 0
      const rows = asList(data, 'plugins').map((p) => {
        const latest = (p.latest ?? null) as Record<string, unknown> | null
        const installed = (p.installed ?? null) as Record<string, unknown> | null
        const asks = Array.isArray(p.newPermissions) && p.newPermissions.length > 0 ? `update asks for ${(p.newPermissions as unknown[]).map(str).join(',')}` : ''
        const revoked = typeof p.installedRevoked === 'string' ? `installed version revoked: ${p.installedRevoked}` : ''
        // PE-J: after a revocation, before what an update asks for
        const deprecated = deprecatedWords(p.deprecated) ?? ''
        // Final review M5: a deprecation beside what an update asks, never hiding it
        return [str(p.id), latest ? str(latest.version) : '-', installed ? str(installed.version) : '-', trustWords(p.trustLevel), str(p.publisher), revoked || [deprecated, asks].filter((c) => c !== '').join('; ')].filter((c, i) => i < 5 || c !== '')
      })
      return [
        head,
        ...(data.expired === true ? ['the index expired: it installs nothing until it is refreshed'] : []),
        ...(typeof data.problem === 'string' ? [`the last refresh failed: ${data.problem}`] : []),
        // PE-D part 2a: the Host's automatic check turned off
        ...(data.autoCheck === false ? ['revocations are not checked automatically; refresh the catalog to check'] : []),
        ...(unavailable > 0 ? [`${unavailable} ${unavailable === 1 ? 'entry needs' : 'entries need'} a newer Astera`] : []),
        ...(rows.length > 0 ? [columns(rows)] : ['the index lists no plugin'])
      ].join('\n')
    }
    case 'plugins-catalog-configure':
      if (typeof data.autoCheck === 'boolean') return `automatic catalog check ${data.autoCheck ? 'on' : 'off'}`
      return data.official === true
        ? `using the official catalog: ${str(data.url)}`
        : `catalog set: ${str(data.url)}, checked with keys ${(Array.isArray(data.keys) ? data.keys : []).map(str).join(', ')}`
    case 'plugins-auto-update':
      return [
        `auto-update ${data.autoUpdate === true ? 'on' : 'off'} for ${str(data.id)}`,
        ...(data.autoUpdate === true && data.trust === 'trusted' ? ['updates from the same publisher at the same trust level that ask for nothing new now install without asking'] : [])
      ].join('\n')
    case 'plugins-safe-mode':
      return `${data.safeMode === true ? 'Safe Mode is on: no plugin runs' : 'Safe Mode is off: enabled plugins run'}${data.offline === true ? ' (set in the profile; no Host was running)' : ''}`
    case 'plugins-publish': {
      // PE-B part 3: with --registry, the patch and the pull request draft, or both texts in a dry run
      if (data.submitted === false) {
        const changes = (Array.isArray(data.changes) ? (data.changes as unknown[]) : []).map((c) => `  ${str(c)}`)
        const claim = typeof data.namespaceClaim === 'string' ? [`namespace claim for review: ${data.namespaceClaim}`] : []
        if (data.dryRun === true)
          return ['dry run: nothing was written, uploaded or submitted', `sha256 ${str(data.sha256)}`, 'what changes in index.json:', ...changes, ...claim, '', str(data.patch), str(data.pullRequest), ...warningLines(data)].join('\n')
        return [
          `wrote ${str(data.file)}`,
          `sha256 ${str(data.sha256)}`,
          `wrote ${str(data.patch)} and ${str(data.pullRequest)} (its first line is the pull request's title)`,
          'what changes in index.json:',
          ...changes,
          ...claim,
          'nothing was uploaded or submitted: release the package at its artifact address, then',
          ...(Array.isArray(data.next) ? (data.next as unknown[]).map((l) => `next: ${str(l)}`) : []),
          ...warningLines(data)
        ].join('\n')
      }
      return [`wrote ${str(data.file)}`, `sha256 ${str(data.sha256)}`, 'nothing was uploaded: serve the package at the artifact address, and add this entry to the registry index in a pull request', JSON.stringify(data.entry, null, 2), ...warningLines(data)].join('\n')
    }
    case 'plugins-registry-keygen':
      return [`key ${str(data.keyId)}${typeof data.role === 'string' ? ` (${data.role})` : ''}`, `public key ${str(data.publicKey)}`, `private key ${str(data.privateKeyFile)} (keep it private)`].join('\n')
    case 'plugins-registry-keys-sign':
      return `wrote ${str(data.signature)} (key ${str(data.keyId)}, key list version ${str(data.version)})`
    case 'plugins-registry-stamp':
      return `index ${str(data.sequence)}, generated ${str(data.generatedAt)}, good until ${str(data.expires)}`
    // PE-E part 2: the verified snapshot astera.run is built from
    case 'plugins-registry-snapshot': {
      const head = `snapshot of index ${str(data.sequence)} (${str(data.plugins)} plugins, ${str(data.screenshots)} screenshots) written to ${str(data.out)}; good until ${str(data.expires)}`
      // PE-J design §6: the counts, for the maintainer
      const c = (data.counts ?? null) as Record<string, unknown> | null
      if (c === null || typeof c !== 'object') return head
      return `${head}\n${str(c.packages)} packages, ${str(c.versions)} versions; ${str(c.official)} official, ${str(c.community)} community; ${str(c.deprecated)} deprecated; ${str(c.revoked)} versions revoked`
    }
    case 'plugins-registry-sign':
      return `wrote ${str(data.signature)} (key ${str(data.keyId)}, index sha256 ${str(data.sha256)})`
    case 'plugins-registry-validate': {
      const review = Array.isArray(data.review) ? data.review.map(str) : []
      const warnings = Array.isArray(data.warnings) ? data.warnings.map(str) : []
      return [
        `index ${str(data.sequence)}: ${str(data.plugins)} plugins, ${str(data.artifactsChecked)} packages checked, no problem found`,
        ...(review.length > 0 ? ['for a maintainer to review:', ...review.map((r) => `  ${r}`)] : []),
        // PE-J: a warning in the body reached only a JSON reader before
        ...(warnings.length > 0 ? ['warnings:', ...warnings.map((w) => `  ${w}`)] : [])
      ].join('\n')
    }
    default:
      return null
  }
}

/** `--quiet` — id 만, 한 줄에 하나. `for j in $(astera jobs list --quiet)` 가 jq 없이 돌게 한다.
 *
 *  **id 가 없으면 아무것도 내지 않는다.** status 나 version 처럼 id 가 없는 답이 있고, 그때
 *  없는 것을 지어내는 것보다 빈 줄이 정직하다.
 *
 *  `cmd`: the findings (lifecycle design §7) are named by their `key`, the id `audit-ignore` takes, so `agent-profiles
 *  audit` prints each finding's key, the ignored ones too under `--all`, as the Host left them in, and `agents list`
 *  each agent's agentId. */
export function quietFor(data: Record<string, unknown>, cmd?: string): string {
  if (cmd === 'agent-profiles-audit')
    return asList(data, 'findings')
      .flatMap((f) => (typeof f.key === 'string' ? [f.key] : []))
      .join('\n')
  // An agent is named by its agentId (universal agents Task 6), the id `agents inspect --agent` takes
  if (cmd === 'agents-list')
    return asList(data, 'agents')
      .flatMap((a) => (typeof a.agentId === 'string' ? [a.agentId] : []))
      .join('\n')
  // The phones, not the projects beside them; and nothing for `pair`, whose digits a person compares before anything is run
  if (cmd === 'phones-status') return asList(data, 'phones').map((p) => str(p.id)).join('\n')
  if (cmd === 'phones-pair') return ''
  if (cmd === 'computers-list' || cmd === 'jobs-computers')
    return asList(data, 'remotes')
      .flatMap((c) => (typeof c.runtimeId === 'string' ? [c.runtimeId] : []))
      .join('\n')
  const ids: string[] = []
  const take = (v: unknown): void => {
    if (v === null || typeof v !== 'object') return
    const id = (v as { id?: unknown }).id
    if (typeof id === 'string') ids.push(id)
  }
  // The Task it made or found again (universal agents Task 10), sent back (Task 12), put before a reviewer (Task 13) or
  // cancelled (Task 14)
  if (cmd === 'tasks-delegate' || cmd === 'tasks-revise' || cmd === 'tasks-move' || cmd === 'tasks-review' || cmd === 'tasks-cancel') {
    take(data.task)
    return ids.join('\n')
  }
  for (const v of Object.values(data)) {
    if (Array.isArray(v)) v.forEach(take)
  }
  if (ids.length === 0) take(data)
  return ids.join('\n')
}

/** One Credentials list entry as a row: its name, its kind, what it hides, and whether and where. */
function credentialRow(e: Record<string, unknown>): string[] {
  const names = Array.isArray(e.envNames) ? (e.envNames as unknown[]).map(String) : []
  const presets = Array.isArray(e.presets) ? (e.presets as unknown[]).map((p) => `preset ${String(p)}`) : []
  const hide = e.hide !== null && typeof e.hide === 'object' ? (e.hide as { on?: unknown; projects?: unknown }) : {}
  const where = Array.isArray(hide.projects) ? `hidden in ${(hide.projects as unknown[]).map(String).join(', ')}` : 'hidden in every agent session'
  return [
    str(e.kind === 'mcp-secret' ? e.serverName : e.kind === 'agent-secret' ? e.agentName : e.alias),
    e.kind === 'mcp-secret' ? 'MCP server' : e.kind === 'agent-secret' ? 'agent' : 'registered',
    [...names, ...presets].join(', ') || '-',
    e.kind === 'agent-secret' ? 'values never shown' : hide.on === true ? where : 'not hidden'
  ]
}
