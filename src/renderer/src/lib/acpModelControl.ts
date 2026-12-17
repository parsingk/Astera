// What an agent chat's model button (ModelControl, the one the Claude chat draws) shows and does, from the options the
// agent offered (`configOptions` of the session's facts, already redacted by the Host). The agent's model, thought level
// and mode are its `model`, `thought_level` and `mode` options; a row the agent does not offer is simply absent.
import { t } from '../../../core/i18n'
import type { AcpLifecycle } from '../../../core/acpSessions/lifecycle'
import type { ModelChoice } from '../components/conversation/ModelControl'

/** core/acp/connection.ts `AcpConfigOption`, as `sessions-facts` carries it (the renderer cannot import that node module). */
export interface AcpConfigOptionFact {
  id: string
  name: string
  description?: string
  category?: string
  type: 'select' | 'boolean'
  currentValue: string | boolean
  options?: { value: string; name: string; description?: string }[]
}

export interface AcpModelControl {
  /** The button's text: the model, and the thought level after it when the agent has both. */
  line: string | null
  models: ModelChoice[]
  /** The option ids a pick is sent through (`sessions-option --config`). */
  modelId: string | null
  currentModel: string | null
  efforts: ModelChoice[]
  effortId: string | null
  currentEffort: string | null
  modes: { key: string; label: string }[]
  modeId: string | null
  currentMode: string | null
  /** The mode pill is lit for any mode but the agent's `default`, as Claude's is, or its first when it has none so named. */
  modeLit: boolean
}

const SEP = ' / '

/** A model's label: the agent's name for it without the provider before the last " / "
 *  ("Ollama (local) / gpt-oss:20b" is "gpt-oss:20b"). */
function modelLabelOf(name: string): string {
  const at = name.lastIndexOf(SEP)
  return at < 0 ? name : name.slice(at + SEP.length)
}

const selectOf = (options: readonly AcpConfigOptionFact[], category: string): AcpConfigOptionFact | undefined =>
  options.find((o) => o.category === category && o.type === 'select' && typeof o.currentValue === 'string' && o.options !== undefined && o.options.length > 0)

/** The model button's content, or null when the agent offers none of a model, a thought level and a mode. `held` is what
 *  the person picked and the agent does not show yet: the control shows it in place of the agent's own value. */
export function acpModelControlOf(
  options: readonly AcpConfigOptionFact[],
  held: ReadonlyMap<string, string> = new Map(),
  /** `conversation.model.line` in the person's language (the English one when not given). */
  format: (model: string, effort: string) => string = (model, effort) => t('en', 'conversation.model.line', { model, effort })
): AcpModelControl | null {
  const model = selectOf(options, 'model')
  const effort = selectOf(options, 'thought_level')
  const mode = selectOf(options, 'mode')
  if (!model && !effort && !mode) return null
  const valueOf = (o: AcpConfigOptionFact | undefined): string | null => (o ? (held.get(o.id) ?? (o.currentValue as string)) : null)
  const labelOf = (o: AcpConfigOptionFact | undefined, value: string | null, tidy: (n: string) => string): string | null => {
    if (!o || value === null) return null
    const row = o.options?.find((v) => v.value === value)
    return row ? tidy(row.name) : value
  }
  const currentModel = valueOf(model)
  const currentEffort = valueOf(effort)
  const currentMode = valueOf(mode)
  const modelLabel = labelOf(model, currentModel, modelLabelOf)
  const effortLabel = labelOf(effort, currentEffort, (n) => n)
  const modes = (mode?.options ?? []).map((v) => ({ key: v.value, label: v.name }))
  return {
    // The thought level alone reads as the line when the agent offers no model
    line: modelLabel === null ? effortLabel : effortLabel === null ? modelLabel : format(modelLabel, effortLabel),
    models: (model?.options ?? []).map((v) => ({ key: v.value, label: modelLabelOf(v.name) })),
    modelId: model?.id ?? null,
    currentModel,
    efforts: (effort?.options ?? []).map((v) => ({ key: v.value, label: v.name })),
    effortId: effort?.id ?? null,
    currentEffort,
    modes,
    modeId: mode?.id ?? null,
    currentMode,
    modeLit: currentMode !== ((modes.find((m) => m.key === 'default') ?? modes[0])?.key ?? null)
  }
}

/** Whether the head row still says the model: not while the model button does (a read-only pairing has no button). */
export function headShowsModel(options: readonly AcpConfigOptionFact[] | undefined, readOnly: boolean): boolean {
  return readOnly || !hasModelButton(acpModelControlOf(options ?? []))
}

/** Whether the control has anything for the model/effort button: a model row or a thought level row. A mode alone leaves
 *  the button out (the mode pill still shows). */
export function hasModelButton(c: AcpModelControl | null): boolean {
  return c !== null && (c.models.length > 0 || c.efforts.length > 0)
}

/** A pick made while the session cannot take it: the latest per option wins, in the order the options were first picked.
 *  A new map, the given one is not changed. */
export function holdAcpOption(held: Map<string, string>, configId: string, value: string): Map<string, string> {
  const next = new Map(held)
  next.set(configId, value)
  return next
}

/** The one held pick to send now, or null. Only while the session is ready (a pick while a turn runs, or a permission
 *  card is open, waits); one at a time; not one the agent already shows, nor one already sent (`sent`: option id to the
 *  value that went out, kept until the agent shows it). */
export function nextAcpPick(
  held: ReadonlyMap<string, string>,
  sent: ReadonlyMap<string, string>,
  lifecycle: AcpLifecycle | null,
  options: readonly AcpConfigOptionFact[]
): { config: string; value: string } | null {
  if (lifecycle !== 'ready') return null
  for (const [config, value] of held) {
    if (sent.get(config) === value) continue
    if (options.find((o) => o.id === config)?.currentValue === value) continue
    return { config, value }
  }
  return null
}

const ENDED: readonly AcpLifecycle[] = ['closing', 'closed', 'failed']

/** What stays held: a pick drops once the agent shows it, and all of them when the session ends. */
export function settledAcpPicks(held: Map<string, string>, options: readonly AcpConfigOptionFact[], lifecycle: AcpLifecycle | null): Map<string, string> {
  if (lifecycle !== null && ENDED.includes(lifecycle)) return new Map()
  const next = new Map([...held].filter(([config, value]) => options.find((o) => o.id === config)?.currentValue !== value))
  return next.size === held.size ? held : next
}

/** What a `sessions-option` answer means for the pick: it went and the agent took it (`sent`, shown until the agent's own
 *  facts say so), it went and the agent confirmed another value (`differs`: let it go, the facts are right), the Host
 *  refused it as BUSY, the session not being ready (`keep`: still held, sent at the next ready), or it was refused for
 *  good (`refused`: toasted, and let go). */
export function acpPickOutcome(r: { status: number; body: unknown }, pick: { config: string; value: string }): 'sent' | 'keep' | 'refused' | 'differs' {
  const body = (typeof r.body === 'object' && r.body !== null ? r.body : {}) as { code?: unknown; configOptions?: unknown }
  if (r.status === 200) {
    const confirmed = Array.isArray(body.configOptions) ? (body.configOptions as AcpConfigOptionFact[]).find((o) => o.id === pick.config) : undefined
    return confirmed !== undefined && confirmed.currentValue !== pick.value ? 'differs' : 'sent'
  }
  return r.status === 409 && body.code === 'BUSY' ? 'keep' : 'refused'
}
