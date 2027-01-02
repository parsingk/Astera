// A conversation as its screen draws it: its rows, what the tools of an agent did in a line, and what it waits for. The
// computer gives turns of texts and tools; whether any of it is shown is settled here too.
import type { ComputerView, Facts, LinkState, Part, SessionRow, Talk, View } from '../../../../packages/mobile-client/src'
import { KIND_BY_TOOL, type ToolKind } from '../../../../src/core/agents/toolKinds'
import { inOrder } from '../../../../src/core/prompts/toolRequest'
import type { Key, Say } from '../words'
import { cardAsk, permissionSaid, type Ask } from './ask'
import type { Sent } from './changes'
import { plain } from './words'

export type Tool = Extract<Part, { kind: 'tool' }>
export type Row = { key: string } & ({ kind: 'me' | 'said' | 'failure'; text: string } | { kind: 'tools'; tools: Tool[] })

/** The oldest first. */
export function talkRows(turns: Talk['turns']): Row[] {
  return turns.flatMap((turn) => {
    const rows: Row[] = []
    turn.parts.forEach((p, i) => {
      const key = `${turn.id} ${i}`
      const last = rows.at(-1)
      if (p.kind === 'failure') rows.push({ key, kind: 'failure', text: p.message })
      else if (p.kind === 'text') {
        if (p.text.trim() !== '') rows.push({ key, kind: turn.role === 'user' ? 'me' : 'said', text: p.text })
      } else if (last?.kind === 'tools') last.tools.push(p)
      else rows.push({ key, kind: 'tools', tools: [p] })
    })
    return rows
  })
}

const sameTool = (a: Tool, b: Tool): boolean => a.id === b.id && a.target === b.target && a.outcome?.ok === b.outcome?.ok && a.outcome?.detail === b.outcome?.detail
/** Whether two rows are drawn alike: what is on the screen is read again every few seconds. */
export function sameRow(a: Row, b: Row): boolean {
  if (a.kind === 'tools') return b.kind === 'tools' && a.tools.length === b.tools.length && a.tools.every((x, i) => sameTool(x, b.tools[i]))
  return b.kind === a.kind && a.text === b.text
}

const ICONS = { read: 'eye', find: 'search', edit: 'edit', create: 'edit', delete: 'edit', move: 'edit', run: 'term', fetch: 'globe', tool: 'tool' } as const satisfies Record<ToolKind, string>
export interface ToolsSaid {
  icon: (typeof ICONS)[ToolKind]
  text: string
  /** It is a command. */
  code: boolean
  failed: number
}

const kindOf = (name: string): ToolKind | undefined => (Object.hasOwn(KIND_BY_TOOL, name) ? KIND_BY_TOOL[name] : undefined)
const base = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
const ofFiles: ReadonlySet<ToolKind> = new Set<ToolKind>(['read', 'edit', 'create', 'delete', 'move'])

export function toolsSaid(tools: readonly Tool[], t: Say): ToolsSaid {
  const failed = tools.filter((x) => x.outcome?.ok === false).length
  const [first] = tools
  const kind = kindOf(first.name)
  const target = plain(first.target)
  if (tools.length === 1) {
    if (kind === undefined) return { icon: 'tool', text: [first.name, target].filter(Boolean).join(' '), code: false, failed }
    if (target !== '' && kind === 'run') return { icon: 'term', text: target, code: true, failed }
    if (target !== '' && kind !== 'tool') return { icon: ICONS[kind], text: t('tool.one', { what: ofFiles.has(kind) ? base(target) : target, did: t(`tool.${kind}`) }), code: false, failed }
  }
  // A file that was read twice is one file; a command that ran twice are two
  const by = new Map<ToolKind, Set<string>>()
  tools.forEach((x, i) => {
    const k = kindOf(x.name) ?? 'tool'
    by.set(k, (by.get(k) ?? new Set()).add(ofFiles.has(k) && x.target !== '' ? x.target : String(i)))
  })
  const all = [...by]
  const text = all.map(([k, { size: n }], i) => t(`tools.${k}${i < all.length - 1 ? '.and' : ''}${n === 1 ? '.one' : ''}` as Key, { n })).reduce((a, b) => t('tools.then', { a, b }))
  return { icon: ICONS[all[0][0]], text: text.charAt(0).toUpperCase() + text.slice(1), code: false, failed }
}

/** The last things an agent did, the newest first, for the Task it works on. */
export function activity(turns: Talk['turns'], t: Say): ToolsSaid[] {
  const runs: Tool[][] = []
  for (const x of turns.flatMap((turn) => turn.parts.filter((p) => p.kind === 'tool'))) {
    const last = runs.at(-1)
    if (last && kindOf(last[0].name) === kindOf(x.name)) last.push(x)
    else runs.push([x])
  }
  return runs.slice(-3).reverse().map((run) => toolsSaid(run, t))
}

/** One of them, where a row was opened. */
export function toolSaid(tool: Tool, t: Say): { what: string; target: string; detail: string; failed: boolean } {
  const kind = kindOf(tool.name)
  const failed = tool.outcome?.ok === false
  const detail = tool.outcome?.detail ?? ''
  return {
    what: kind === undefined ? tool.name : t(`tool.${kind}`),
    target: tool.files?.length ? tool.files.map(base).join(', ') : tool.target,
    detail: failed ? [t('mark.fail'), detail].filter(Boolean).join(', ') : detail,
    failed
  }
}

export interface Asked {
  title: string
  /** What it wants to do. */
  code?: string
  /** What it is for, in the agent's words. */
  about?: string
  /** This phone was not given it to answer. */
  off?: true
  questions: { text: string; choices: string[] }[]
}
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** What the session waits for the person with, the first of it. */
export function asked(facts: Facts | null, t: Say): Asked | null {
  if (!facts?.alive || (facts.prompt !== 'permission' && facts.prompt !== 'question')) return null
  const { asking } = facts
  if (asking) return { title: permissionSaid(asking.tool, t), code: inOrder(asking.command), ...(asking.about ? { about: inOrder(asking.about) } : {}), questions: [] }
  const [card] = facts.requests
  const title = t((card ? card.kind === 'approval' : facts.prompt === 'permission') ? 'job.asks.permission' : 'job.asks.answer')
  if (card?.kind === 'approval') {
    const code = inOrder(texts(card.about.lines).join('\n'))
    return { title, ...(code ? { code } : {}), questions: [] }
  }
  const form = Array.isArray(card?.form.questions) ? (card.form.questions as unknown[]) : []
  return {
    title,
    questions: form.flatMap((q) => {
      const { question, options } = Object(q) as { question?: unknown; options?: unknown }
      if (typeof question !== 'string') return []
      return [{ text: question, choices: texts(Array.isArray(options) ? options.map((o) => (Object(o) as { label?: unknown }).label) : []) }]
    })
  }
}

/** Since when it works on what the person wrote last; null while it does not. */
export function workingSince(talk: Talk): { since?: string } | null {
  if (!talk.facts?.alive || talk.facts.status !== 'working') return null
  const since = talk.turns.findLast((x) => x.role === 'user')?.timestamp
  return since === undefined ? {} : { since }
}

export type Low =
  /** `stop`: what it works on can be stopped. `now`: it takes a message at this moment. */
  | { at: 'composer'; stop: boolean; now: boolean }
  /** What this phone can answer. */
  | { at: 'card'; ask: Ask }
  /** What is answered on the computer. */
  | { at: 'asks'; asked: Asked }
  | { at: 'cannot'; why: 'no-reply' | 'menu' | 'not-now' | 'working' | 'limit' | 'ended'; stop: boolean }

/** What is below a conversation: the place to write to it, what it asks, or why there is neither. Null before that is known. */
export function lowOf(o: { computer: Pick<ComputerView, 'may'>; row: SessionRow | undefined; facts: Facts | null }, t: Say): Low | null {
  const { computer, row, facts } = o
  if (!row) return null
  const cannot = (why: Extract<Low, { at: 'cannot' }>['why'], stop = false): Low => ({ at: 'cannot', why, stop })
  if (!(facts?.alive ?? row.alive)) return cannot('ended')
  if (!facts) return null
  const waits = asked(facts, t)
  // A menu of a terminal: its choices are on the screen of the computer alone
  if (waits && row.kind === 'terminal') return waits.code === undefined ? cannot('menu') : { at: 'asks', asked: waits }
  if (waits) {
    const off = computer.may('sessions-answer') !== null
    const ask = !off && facts.requests.length > 0 ? cardAsk(row.id, facts.requests[0], facts.proc) : null
    return ask ? { at: 'card', ask } : { at: 'asks', asked: off ? { ...waits, off } : waits }
  }
  if (row.limit) return cannot('limit')
  const works = facts.status === 'working'
  if (row.kind === 'terminal' && facts.status !== 'waiting') return cannot(works ? 'working' : 'not-now')
  const stop = works && row.kind === 'chat' && computer.may('sessions-cancel') === null
  if (computer.may('sessions-send') !== null) return cannot('no-reply', stop)
  // Claude and Codex take what is said to them while they work; another agent takes one prompt at a time
  return { at: 'composer', stop, now: !works || row.agent === undefined }
}

/** What is known of a session may be of just before the words were left there. */
const LOOKED_MS = 2_000
/** The words that are in the input on the computer, and whether they are not any more. */
export function leftOf(sent: readonly Sent[], low: Low | null, readAt: number | null): { left: Sent; over: boolean } | null {
  const left = sent.findLast((s) => s.end?.at === 'refused' && s.end.said.say === 'left-in-input')
  if (!left) return null
  const goesOn = low?.at === 'composer' || (low?.at === 'cannot' && low.why !== 'menu' && low.why !== 'not-now')
  return { left, over: goesOn && readAt !== null && readAt > (left.endedAt ?? 0) + LOOKED_MS }
}

export type Show = 'talk' | 'reading' | 'nothing' | 'closed' | 'names' | 'gone' | 'revoked'

/** Whether what was said is shown, and what is where it is not. What is no more allowed is shown no longer, whatever is held. */
export function showOf(o: { state: LinkState; namesOnly: boolean; row: SessionRow | undefined; view: View<Talk> | null }): Show {
  if (o.state.at === 'ended' && o.state.why === 'not-paired') return 'revoked'
  const problem = o.view?.problem?.say
  if (o.namesOnly || problem === 'names-only') return 'names'
  if (problem === 'gone' || problem === 'not-allowed') return 'gone'
  const talk = o.view?.value
  if (!talk) return 'reading'
  if (talk.turns.length > 0) return 'talk'
  return !talk.available && o.row?.agent !== undefined && o.row.mark === undefined ? 'closed' : 'nothing'
}
