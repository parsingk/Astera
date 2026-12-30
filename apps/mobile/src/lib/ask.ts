// What a session or a Task asks the person, as one thing to answer, and what became of the answer (Mobile M3b design §6). An
// answer names the request it was read from: the computer applies the first one alone, and never to another request.
import type { Asks, Card, ChangeEnd, ComputerView, Facts, QuestionRow, View } from '../../../../packages/mobile-client/src'
import { allAnswered, type Answer, type AskForm, type AskQuestion } from '../../../../src/core/prompts/askUserQuestion'
import { approvalAskOf, approvalLinesOf, inOrder, type ApprovalLine } from '../../../../src/core/prompts/toolRequest'
import type { Say } from '../words'
import { whyNot } from './changes'

export const DECISIONS = ['accept', 'acceptForSession', 'decline'] as const
export type Decision = (typeof DECISIONS)[number]
/** `proc`: which run of the session it is of, for the numbers of its requests may come again in the next. */
export interface OfSession {
  session: string
  request: string
  proc?: string
}
export type Ask =
  | ({ kind: 'approval'; key: string; tool: string; lines: ApprovalLine[]; /** What it is for, in the agent's words. */ about: string; may: Decision[] } & OfSession)
  /** `own`: it takes the person's own words too. */
  /** `command`: what a permission is asked for, which stands apart from the question. */
  | { kind: 'question'; key: string; to: { question: string } | OfSession; form: AskForm; own: boolean; command?: string }
export type Given = { decision: Decision } | { answers: Answer[] }

const text = (v: unknown): v is string => typeof v === 'string'

/** Null where any of it cannot be read: a question is answered whole. */
function formOf(v: unknown): AskForm | null {
  if (!Array.isArray(v) || v.length === 0) return null
  const questions = v.map((q): AskQuestion | null => {
    const { header, question, options, multiSelect } = Object(q) as Record<string, unknown>
    if (!text(question) || !Array.isArray(options)) return null
    const all = options.map((o) => Object(o) as Record<string, unknown>)
    if (!all.every((o): o is { label: string } => text(o.label))) return null
    return { header: text(header) ? header : '', question, options: all.map((o) => ({ label: o.label, description: text((o as Record<string, unknown>).description) ? ((o as Record<string, unknown>).description as string) : null })), multiSelect: multiSelect === true }
  })
  return questions.every((q) => q !== null) ? { questions } : null
}

export function cardAsk(session: string, card: Card, proc: string | undefined): Ask | null {
  const at = { session, request: card.id, ...(proc === undefined ? {} : { proc }) }
  const key = [session, proc, card.id].filter((x) => x !== undefined).join(' ')
  if (card.kind === 'question') {
    const form = formOf(card.form.questions)
    return form && { kind: 'question', key, to: at, form, own: true }
  }
  const tool = text(card.about.tool) ? card.about.tool : ''
  const may = DECISIONS.filter((d) => card.decisions.includes(d))
  if (may.length === 0) return null
  const lines = approvalLinesOf({ tool, lines: Array.isArray(card.about.lines) ? card.about.lines.filter(text) : [] })
  return { kind: 'approval', key, ...at, tool, lines: lines.filter((l) => l.tone !== 'sub'), about: lines.flatMap((l) => (l.tone === 'sub' ? [l.text] : [])).join('\n'), may }
}

/** `needs`: what the row that points at it says of it. */
export function askOf(asks: Asks, facts: Facts | null, question: QuestionRow | undefined, needs?: string): Ask | null {
  if ('session' in asks) {
    const card = facts?.alive ? facts.requests[0] : undefined
    return card ? cardAsk(asks.session, card, facts?.proc) : null
  }
  if (!question || question.question === '') return null
  const options = question.options ?? []
  return {
    kind: 'question', key: question.id, to: { question: question.id }, own: needs !== 'permission' || options.length === 0, ...(needs === 'permission' ? { command: inOrder(question.question) } : {}),
    form: { questions: [{ header: '', question: question.question, options: options.map((label) => ({ label, description: null })), multiSelect: false }] }
  }
}

/** The question of a permission, by what the tool does. */
export const permissionSaid = (tool: string, t: Say): string => t(`ask.may.${approvalAskOf(tool)}`, { tool })
export const titleOf = (ask: Ask, t: Say): string => (ask.kind === 'approval' ? permissionSaid(ask.tool, t) : ask.command !== undefined ? t('job.asks.permission') : ask.form.questions.length === 1 ? ask.form.questions[0].question : t('job.asks.answer'))

const BEST = /\s*[(（](?:recommended|추천|推奨|おすすめ|recomendad[oa])[)）]\s*$/i
/** An agent marks the one it would choose at the end of its name. */
export function choiceOf(label: string): { name: string; best: boolean } {
  const name = label.replace(BEST, '')
  return name === '' || name === label ? { name: label, best: false } : { name, best: true }
}

const whereOf = ({ session: id, request, proc }: OfSession): Record<string, string> => ({ id, request, ...(proc === undefined ? {} : { proc }) })

/** Null until it is whole. */
export function answerOf(ask: Ask, given: Given): { cmd: 'sessions-answer' | 'questions-answer'; args: Record<string, unknown> } | null {
  if (ask.kind === 'approval') {
    if (!('decision' in given) || !ask.may.includes(given.decision)) return null
    return { cmd: 'sessions-answer', args: { ...whereOf(ask), answer: { kind: 'approval', decision: given.decision } } }
  }
  if (!('answers' in given) || !allAnswered(ask.form, given.answers)) return null
  if ('session' in ask.to) return { cmd: 'sessions-answer', args: { ...whereOf(ask.to), answer: { kind: 'question', answers: given.answers } } }
  const [{ picks, other }] = given.answers
  return { cmd: 'questions-answer', args: { id: ask.to.question, answer: picks.length > 0 ? ask.form.questions[0].options[picks[0]].label : other.trim() } }
}

/** Whether this phone can answer it at all: a menu of a terminal is answered at the computer. */
export function canAnswer(c: Pick<ComputerView, 'may' | 'state' | 'sessions'>, asks: Asks | undefined): boolean {
  if (!asks || c.state.at !== 'live') return false
  if ('question' in asks) return c.may('questions-answer') === null
  return c.may('sessions-answer') === null && c.sessions.value?.find((s) => s.id === asks.session)?.kind === 'chat'
}

export type Did = Decision | 'answer'
export interface Answered {
  key: string
  change: string
  did: Did
  /** Null while it is on its way. */
  end: ChangeEnd | null
}
export interface Answers {
  /** False, and nothing is done, where it is not whole, or one before it is on its way or was taken. */
  give(runtimeId: string, ask: Ask, given: Given): boolean
  of(runtimeId: string, key: string): Answered | null
  on(cb: () => void): () => void
  onEnd(cb: (runtimeId: string, a: Answered) => void): () => void
  forget(runtimeId: string): void
}

export function createAnswers(o: { run(runtimeId: string, cmd: string, args: Record<string, unknown>): ReturnType<ComputerView['run']> | null }): Answers {
  const all = new Map<string, Answered>()
  const listeners = new Set<() => void>()
  const enders = new Set<(runtimeId: string, a: Answered) => void>()
  const put = (at: string, a: Answered): void => {
    all.set(at, a)
    listeners.forEach((cb) => cb())
  }
  return {
    give: (runtimeId, ask, given) => {
      const at = `${runtimeId} ${ask.key}`
      const before = all.get(at)
      if (before && (before.end === null || before.end.at === 'done')) return false
      const answer = answerOf(ask, given)
      const run = answer && o.run(runtimeId, answer.cmd, answer.args)
      if (!run) return false
      const a: Answered = { key: ask.key, change: run.id, did: 'decision' in given ? given.decision : 'answer', end: null }
      put(at, a)
      void run.end.then((end) => {
        if (all.get(at) !== a) return
        const ended = { ...a, end }
        put(at, ended)
        enders.forEach((cb) => cb(runtimeId, ended))
      })
      return true
    },
    of: (runtimeId, key) => all.get(`${runtimeId} ${key}`) ?? null,
    on: (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    onEnd: (cb) => {
      enders.add(cb)
      return () => void enders.delete(cb)
    },
    forget: (runtimeId) => {
      for (const k of [...all.keys()]) if (k.startsWith(`${runtimeId} `)) all.delete(k)
    }
  }
}

/** `over`: it takes no answer any more. `no`: this one did nothing. `lost`: nobody can tell; the same one again does no harm. */
export interface AnswerSaid {
  at: 'done' | 'over' | 'no' | 'lost'
  title: string
  sub?: string
}
export function answerSaid(end: ChangeEnd, did: Did, t: Say): AnswerSaid {
  if (end.at === 'done') return { at: 'done', title: t(did === 'answer' ? 'ask.did.answer' : did === 'decline' ? 'ask.did.deny' : 'ask.did.allow') }
  if (end.at === 'answered-before' && end.answer !== undefined) return { at: 'over', title: t('ask.taken'), sub: t('ask.taken.sub') }
  if (end.at === 'answered-before' || (end.at === 'refused' && (end.said.say === 'gone' || end.said.say === 'answered-before'))) return { at: 'over', title: t('ask.over'), sub: t('ask.over.mine') }
  if (end.at === 'not-sent' || end.at === 'not-landed') return { at: 'no', title: t('sent.no') }
  if (end.at === 'lost' || end.said.say === 'unknown') return { at: 'lost', title: t('sent.lost'), sub: t('ask.lost.sub') }
  return { at: 'no', title: t('sent.no'), sub: t(whyNot(end.said, null)) }
}

/** Whether the computer still waits for it; null before it says. */
export function isOpen(ask: Ask, facts: Facts | null, questions: View<QuestionRow[]>): boolean | null {
  if (ask.kind === 'question' && 'question' in ask.to) {
    const { question } = ask.to
    return questions.value === null || questions.kept ? null : questions.value.some((q) => q.id === question)
  }
  const { request, proc } = ask.kind === 'approval' ? ask : (ask.to as OfSession)
  return facts && facts.alive && facts.proc === proc && facts.requests.some((r) => r.id === request)
}

/** How what is asked stands, with what there is to say of it. */
export type Stand = { at: 'open'; said?: AnswerSaid } | { at: 'sending' | 'done' } | { at: 'over'; said: AnswerSaid }
export function standOf(open: boolean | null, answered: Answered | null, t: Say): Stand {
  if (answered && !answered.end) return { at: 'sending' }
  const said = answered?.end ? answerSaid(answered.end, answered.did, t) : undefined
  if (said?.at === 'done') return { at: 'done' }
  if (said?.at === 'over') return { at: 'over', said }
  if (open !== false) return said ? { at: 'open', said } : { at: 'open' }
  const title = t('ask.over')
  // An answer nobody can tell of may be what ended it
  return { at: 'over', said: said?.at === 'lost' ? { at: 'over', title } : { at: 'over', title, sub: t(said ? 'ask.over.mine' : 'ask.over.sub') } }
}

/** Whether the end of a text that scrolls was on the screen. */
export const isSeen = (o: { y: number; shown: number; whole: number }): boolean => o.shown > 0 && o.whole > 0 && o.y + o.shown >= o.whole - 1
