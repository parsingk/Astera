// What the person does with finished work from its result (Mobile M3c design §4, §5): it goes back to its agent with a word of
// theirs, or its checks run again. A button is there only where the computer says it works and this phone was given it; where
// the one that is looked for is not, one sentence says why.
import type { ChangeEnd, ComputerView, TaskResult } from '../../../../packages/mobile-client/src'
import type { Key, Say } from '../words'
import { clean, failSaid } from './changes'
import type { Drafts } from './drafts'
import { headline, isBad, isOver } from './result'
import type { Said } from './toast'

export type TaskAct = 'ask' | 'recheck'
export const COMMANDS = { ask: 'tasks-revise', recheck: 'tasks-recheck' } as const satisfies Record<TaskAct, string>

/** No longer than the computer takes (core/orchestration/types.ts). */
export const MORE_MAX = 20_000
/** What is being written of a Task is kept as what is written to a session is. */
export const draftOf = (task: string): string => `more ${task}`

export interface Why {
  said: string
  sub?: string
  /** The work is out of reach, and what is left is to begin with something new. */
  anew: boolean
}
const OUT_OF_REACH: readonly unknown[] = ['merged', 'github', 'folder-gone']
const CANNOT = { ask: ['more.not', 'cannot.reply'], recheck: ['recheck.not', 'recheck.not-allowed'] } as const satisfies Record<TaskAct, readonly [Key, Key]>

export function whyNot(act: TaskAct, next: TaskResult['next'], may: ComputerView['may'], t: Say): Why | null {
  const why = next[act]
  const [unknown, notAllowed] = CANNOT[act]
  if (why === 'unknown') return { said: t(unknown), sub: t('act.pc'), anew: false }
  if (why !== true) return { said: t(`why.${why}`), anew: OUT_OF_REACH.includes(why) && may('sessions-create') === null }
  return may(COMMANDS[act]) === null ? null : { said: t(notAllowed), sub: t('cannot.reply.sub'), anew: false }
}

export interface Foot {
  /** `main`: it is what the result asks for. */
  acts: { act: TaskAct; main: boolean }[]
  why: Why | null
}
export function footOf(r: TaskResult, may: ComputerView['may'], t: Say): Foot {
  if (!isOver(r) || r.recheck) return { acts: [], why: null }
  const not = { ask: whyNot('ask', r.next, may, t), recheck: whyNot('recheck', r.next, may, t) }
  // What is known is of other code: whether it is right comes before what else is to be done
  if (r.commit.changed) return not.recheck === null ? { acts: [{ act: 'recheck', main: true }], why: null } : not.ask === null ? { acts: [{ act: 'ask', main: true }], why: null } : { acts: [], why: not.recheck }
  const acts: Foot['acts'] = []
  if (not.ask === null) acts.push({ act: 'ask', main: headline(r).mark === 'fail' })
  // One that ran out of time, or fails now and then
  if (not.recheck === null && r.checks.some(isBad)) acts.push({ act: 'recheck', main: false })
  return { acts, why: not.ask }
}

export const canAsk = (text: string, live: boolean): boolean => live && clean(text).trim() !== '' && text.length <= MORE_MAX

/** Sends the work back with the person's words, once. They stay written until it is known that they arrived. */
export async function sendBack(computer: Pick<ComputerView, 'runtimeId' | 'run'>, task: string, text: string, drafts: Drafts): Promise<ChangeEnd> {
  const end = await computer.run(COMMANDS.ask, { task, instruction: clean(text).trim() }).end
  if (end.at === 'done') drafts.set(computer.runtimeId, draftOf(task), '')
  return end
}

const NOT: Record<TaskAct, Key> = { ask: 'more.failed', recheck: 'result.again.failed' }
const LOST: Record<TaskAct, Key> = { ask: 'more.lost', recheck: 'recheck.lost' }
/** What became of it, where it did not come to pass. `over`: pressing once more is of no use, or may do it twice. */
export function moreSaid(end: ChangeEnd, act: TaskAct, t: Say): (Said & { over: boolean }) | null {
  const said = failSaid(end, { title: NOT[act], gone: 'task.gone' }, { title: 'sent.lost', sub: LOST[act] }, t)
  return said && { ...said, over: end.at === 'lost' || (end.at === 'refused' && (end.said.say === 'not-now' || end.said.say === 'gone')) }
}
