// The model of one conversation as a phone reads it (mobile model design): the one it is on, how hard it thinks, and what
// may be picked instead. From the CLI's own list for a Claude or Codex chat, from the agent's own options for any other.
//
// No node: import, and no text of this app's: the names are the agent's.
import type { ModelDescriptor } from './types'

export interface SessionModel {
  id: string
  name: string
  default?: true
  /** The efforts it takes, or absent: it takes none, or they are not known before it is the model in use. */
  efforts?: string[]
}

export interface SessionModels {
  /** The id on the list, or the agent's own word for a model the list does not have. null: it has not said. */
  model: string | null
  effort: string | null
  models: SessionModel[]
}

/** An agent's option as these read it (core/acp/connection.ts AcpConfigOption). */
interface AgentOption {
  category?: string
  type: string
  currentValue: string | boolean
  options?: readonly { value: string; name: string }[]
}

/** Claude's row is the family ("Opus"), and its description begins with the version it stands for ("Opus 5.6 · …"). */
const nameOf = (m: ModelDescriptor): string => {
  const said = m.description?.split(' · ')[0] ?? ''
  return said.startsWith(`${m.name} `) && /^[\d.]+$/.test(said.slice(m.name.length + 1)) ? said : m.name
}

/** Claude's own first row, `default`, is the same model as another row: that one is said, as the default. */
const rowsOf = (list: readonly ModelDescriptor[]): ModelDescriptor[] => {
  const def = list.find((m) => m.isDefault === true)
  const same = def?.resolvedModel === undefined ? undefined : list.find((m) => m !== def && m.resolvedModel === def.resolvedModel)
  return same === undefined ? [...list] : list.flatMap((m) => (m === def ? [] : [m === same ? { ...m, isDefault: true } : m]))
}

export function sessionModelsOf(list: readonly ModelDescriptor[], now: { model: string | null; effort: string | null }): SessionModels {
  const rows = rowsOf(list)
  const called = (m: ModelDescriptor): boolean => m.id === now.model || m.resolvedModel === now.model || m.name === now.model
  // A row that is not said is found through the list as it came: `default` stands for the row that is
  const resolved = list.find(called)?.resolvedModel
  const on = rows.find((m) => m.id === now.model) ?? rows.find(called) ?? (resolved === undefined ? undefined : rows.find((m) => m.resolvedModel === resolved))
  return {
    model: on?.id ?? now.model,
    effort: now.effort,
    models: rows.map((m) => ({
      id: m.id,
      name: nameOf(m),
      ...(m.isDefault === true ? { default: true as const } : {}),
      ...(m.effortLevels !== undefined && m.effortLevels.length > 0 ? { efforts: m.effortLevels } : {})
    }))
  }
}

/** Why a pick is not one of what is offered, or null. What a phone writes reaches a command line through no other door. */
export function offeredPick(offered: Pick<SessionModels, 'models'>, model: string, effort: string | null): string | null {
  const row = offered.models.find((m) => m.id === model)
  if (row === undefined) return `the model ${JSON.stringify(model)} is not on its list`
  if (effort !== null && !(row.efforts ?? []).includes(effort)) return `the model ${JSON.stringify(model)} takes no effort ${JSON.stringify(effort)}`
  return null
}

/** A pick held to a CLI's own list: a RangeError for one that is not on it. The effort it goes out on where the person named
 *  none: the one in use if this model takes it, else the model's own, as Codex keeps a thread's effort also for a model that
 *  does not take it. */
export function pickOf(list: readonly ModelDescriptor[], now: { model: string | null; effort: string | null }, model: string, effort: string | null): { model: string; effort: string | null } {
  const problem = offeredPick(sessionModelsOf(list, now), model, effort)
  if (problem !== null) throw new RangeError(problem)
  const row = list.find((m) => m.id === model)
  return { model, effort: effort ?? (now.effort !== null && row?.effortLevels?.includes(now.effort) ? now.effort : (row?.defaultEffort ?? null)) }
}

/** The option of a category that has something to pick. */
export const agentOption = <T extends AgentOption>(options: readonly T[], category: 'model' | 'thought_level'): (T & { currentValue: string; options: NonNullable<T['options']> }) | undefined =>
  options.find((o) => o.category === category && o.type === 'select' && typeof o.currentValue === 'string' && (o.options?.length ?? 0) > 0) as never

/** Another agent's, from its options: never its `mode`, which says how much it asks. Its efforts are those of the model it is
 *  on: it says the others' once it is on them. */
export function acpSessionModels(options: readonly AgentOption[]): SessionModels {
  const model = agentOption(options, 'model')
  if (model === undefined) return { model: null, effort: null, models: [] }
  const effort = agentOption(options, 'thought_level')
  return {
    model: model.currentValue,
    effort: effort?.currentValue ?? null,
    models: model.options.map((o) => ({
      id: o.value,
      // Its provider before the last " / " is left out, as on the desktop (renderer acpModelControl.ts)
      name: o.name.split(' / ').at(-1)!,
      ...(o.value === model.currentValue && effort !== undefined ? { efforts: effort.options.map((e) => e.value) } : {})
    }))
  }
}
