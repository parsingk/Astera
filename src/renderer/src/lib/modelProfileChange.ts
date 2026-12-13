// What the app says when a session reopened on its conversation finds its model profile changed (model profiles design
// 3.5): the Host's 409 MODEL_PROFILE_CHANGED read, the person asked in Astera's own confirm, and the request sent once more
// with `acceptModelChange` when they agree. Cancel does nothing more: no refusal is said, nothing else is offered. The
// words name the models (the bindings' model ids), the addresses (their base URLs) and the profile by name, never a
// revision. Node-free.
import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { ModelBindingChange } from '../../../core/modelProfiles/types'
import { confirmModal } from './confirm'

type Words = (key: MessageKey, params?: MessageParams) => string
type Reply = { status: number; body: unknown }

/** What MODEL_PROFILE_CHANGED carries (core/modelProfiles/start.ts ModelProfileChangeDetails). */
export interface ModelChangeDetails {
  change: ModelBindingChange
  /** The session is an OpenCode 2.x terminal, which goes on with the conversation's last model whatever the profile says. */
  terminalKeepsLast: boolean
}

/** Asks the person about a change; true when they agreed to go on. */
export type ModelChangeConfirm = (details: ModelChangeDetails) => Promise<boolean>

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isModel = (v: unknown): v is { modelId: string; baseUrl: string } => isRecord(v) && typeof v.modelId === 'string' && typeof v.baseUrl === 'string'

/** The details of a 409 MODEL_PROFILE_CHANGED when they are whole; null for any other answer. */
export function modelChangeDetailsOf(r: Reply): ModelChangeDetails | null {
  if (r.status !== 409 || !isRecord(r.body) || r.body.code !== 'MODEL_PROFILE_CHANGED') return null
  const d = r.body.details
  if (!isRecord(d) || typeof d.terminalKeepsLast !== 'boolean' || !isRecord(d.change)) return null
  const c = d.change
  if (typeof c.name !== 'string' || !isModel(c.from)) return null
  if (c.kind === 'gone') return { change: { kind: 'gone', name: c.name, from: { modelId: c.from.modelId, baseUrl: c.from.baseUrl } }, terminalKeepsLast: d.terminalKeepsLast }
  if (c.kind !== 'changed' || !isModel(c.to)) return null
  return {
    change: { kind: 'changed', name: c.name, from: { modelId: c.from.modelId, baseUrl: c.from.baseUrl }, to: { modelId: c.to.modelId, baseUrl: c.to.baseUrl } },
    terminalKeepsLast: d.terminalKeepsLast
  }
}

/** The confirm's words for a change. A model that moved says who answers from here on, or, on a terminal that keeps its
 *  last model, that it goes on with that one and how to switch; an address that moved says both addresses, and on such a
 *  terminal that the model may not be at the new one. A profile gone says so, and goes on with OpenCode's own settings. */
export function modelChangeText(details: ModelChangeDetails, t: Words): { title: string; body: string; confirmLabel: string } {
  const title = t('modelProfiles.changed.title')
  const c = details.change
  if (c.kind === 'gone') return { title, body: t('modelProfiles.changed.gone', { name: c.name }), confirmLabel: t('modelProfiles.changed.continueAsIs') }
  const modelMoved = c.from.modelId !== c.to.modelId
  const addressMoved = c.from.baseUrl !== c.to.baseUrl
  const keepsLast = details.terminalKeepsLast && modelMoved
  const parts: string[] = []
  if (keepsLast) parts.push(t('modelProfiles.changed.keepsLast', { from: c.from.modelId, to: c.to.modelId }))
  else if (modelMoved) parts.push(t('modelProfiles.changed.model', { from: c.from.modelId, name: c.name, to: c.to.modelId }))
  if (addressMoved) {
    parts.push(t('modelProfiles.changed.address', { from: c.from.baseUrl, name: c.name, to: c.to.baseUrl }))
    // The model it goes on with is the conversation's last one, which the new address may not have
    if (details.terminalKeepsLast) parts.push(t('modelProfiles.changed.mayNotAnswer', { model: c.from.modelId }))
  }
  return {
    title,
    body: parts.join('\n\n'),
    confirmLabel: keepsLast ? t('modelProfiles.changed.continue') : t('modelProfiles.changed.continueWith', { model: c.to.modelId })
  }
}

/** Asks the person in Astera's confirm, Cancel focused: going on changes the model the conversation runs on. */
export async function confirmModelChange(details: ModelChangeDetails, t: Words): Promise<boolean> {
  const { title, body, confirmLabel } = modelChangeText(details, t)
  return confirmModal({ title, body, confirmLabel, cancelFocus: true })
}

/** Sends the request (`send({})`); on a 409 MODEL_PROFILE_CHANGED asks `confirm`, and when the person agrees sends it once
 *  more with `acceptModelChange`, whose answer is the answer. `canceled` when they did not agree: nothing more is sent.
 *  With no `confirm`, the refusal is the answer. */
export async function sendAcceptingModelChange(send: (extra: { acceptModelChange?: true }) => Promise<Reply>, confirm: ModelChangeConfirm | undefined): Promise<Reply | 'canceled'> {
  const r = await send({})
  const details = confirm !== undefined ? modelChangeDetailsOf(r) : null
  if (details === null || confirm === undefined) return r
  if (!(await confirm(details))) return 'canceled'
  return send({ acceptModelChange: true })
}
