// The model of a conversation (mobile model design): what the button beside "send" says, what a choice asks for, and what a new
// session starts on. The names and the levels are the agent's own.
import type { ChangeEnd, ComputerView, SessionModels } from '../../../../packages/mobile-client/src'
import type { Say } from '../words'
import { failSaid } from './changes'
import type { Said } from './toast'
import { plain } from './words'

const rowOf = (said: SessionModels | null, id: string | null): SessionModels['models'][number] | undefined => said?.models.find((m) => m.id === id)

export interface Chip {
  name: string
  effort?: string
  /** A press opens the models. */
  picks: boolean
}
/** `model` is what its facts say, and all there is of a terminal, whose own screen changes it. `agent` is said where nobody
 *  knows the model. */
export function chipOf(o: { said: SessionModels | null; model: string | null; agent: string; terminal: boolean; may: ComputerView['may'] }): Chip {
  if (o.terminal) return { name: plain(o.model ?? o.agent), picks: false }
  const id = o.said?.model ?? o.model
  return {
    name: plain(rowOf(o.said, id)?.name ?? id ?? o.agent),
    ...(id !== null && o.said?.effort ? { effort: plain(o.said.effort) } : {}),
    picks: (o.said?.models.length ?? 0) > 0 && o.may('sessions-model') === null
  }
}

/** How hard `model` will think: as was picked, else as now, where it takes that. Null leaves it to the model. */
export function effortIn(said: SessionModels, model: string, picked: string | null): string | null {
  const takes = rowOf(said, model)?.efforts ?? []
  return [picked, said.effort].find((e) => e !== null && takes.includes(e)) ?? null
}

/** What `sessions-model` is asked, or null where nothing would change. */
export function changeArgs(id: string, said: SessionModels, model: string | null, picked: string | null): Record<string, unknown> | null {
  if (model === null || !rowOf(said, model)) return null
  const effort = effortIn(said, model, picked)
  if (model === said.model && (effort === null || effort === said.effort)) return null
  return { id, model, ...(effort === null ? {} : { effort }) }
}

export const modelSaid = (end: ChangeEnd, t: Say): Said | null => failSaid(end, { title: 'model.failed', gone: 'talk.gone' }, { title: 'model.lost', sub: 'model.lost.sub' }, t)

/** Chosen for a new session, of one account's list. */
export interface Chosen {
  account: string
  model: string
}
/** `usual`: it is what the account starts on by itself, and `model`, what is asked for, is null. */
export function startOn(said: SessionModels, account: string, chosen: Chosen | null): { name: string; usual: boolean; model: string | null } {
  const other = chosen?.account === account && chosen.model !== said.model ? rowOf(said, chosen.model) : undefined
  return other ? { name: plain(other.name), usual: false, model: other.id } : { name: plain(rowOf(said, said.model)?.name ?? said.model ?? ''), usual: true, model: null }
}
