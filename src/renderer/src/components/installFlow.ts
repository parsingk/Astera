// An install's approval in Settings › Plugins (PE-D part 2b, spec §5.2): a raised trust level or another publisher is asked
// about on its own first, then the install warning with every permission (nothing new checked), and on going back the
// restore choice. One flow for a folder, an npm package and the catalog, from the catalog card and from a plugin's row.
import { createElement } from 'react'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { PluginsCallAnswer } from '../../../core/types'
import { confirmModal, confirmModalWithChoices, type ConfirmRequest } from '../lib/confirm'
import { toast } from '../lib/toast'
import { AgentBadge, AgentMark } from './ProviderBadge'
import { failureLine, inUseAsk, installFailureLine, installPrompt, replacesOf, splitChoices, updateConfirm, type InUseAction } from './pluginsText'

type T = (key: MessageKey, params?: MessageParams) => string
type Row = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The dialog's warning box of the sessions a change would end, each with its agent's badge (provider plugin SDK §8). */
export function inUseNotice(n: Extract<ReturnType<typeof inUseAsk>, { notice: unknown }>['notice']): NonNullable<ConfirmRequest['notice']> {
  return { ...n, items: n.items.map((it) => ({ label: it.label, meta: it.meta, icon: createElement(AgentBadge, { kind: 'plugin', agentId: it.agent }) })) }
}

/** A change the Host refused because the plugin's agents are in use (provider plugin SDK §8): the approved mockup's dialog
 *  lists their chats and terminals, and once the person agrees it runs again ending them first. Answered as cancelled
 *  when they keep the sessions; an agent working on a Task is not asked about, its refusal saying to wait. */
export async function endingSessionsFirst(
  dialog: { title: string; body: string; action: InUseAction },
  t: T,
  run: (ends?: { endSessions: true }) => Promise<PluginsCallAnswer>
): Promise<PluginsCallAnswer> {
  const first = await run()
  if (first.ok || first.code !== 'PLUGIN_AGENT_IN_USE' || first.inUse === undefined) return first
  const ask = inUseAsk(first.inUse, dialog.action, t)
  if ('wait' in ask || first.inUse.sessions.length === 0) return first
  if (!(await confirmModal({ title: dialog.title, body: dialog.body, notice: inUseNotice(ask.notice), confirmLabel: ask.confirmLabel }))) {
    return { ok: false, code: 'CANCELLED', message: '', cancelled: true }
  }
  return run({ endSessions: true })
}

/** Asks the person to approve what `inspection` shows; null when they did not. */
export async function approveInstall(
  inspection: Row,
  from: Parameters<typeof installPrompt>[1],
  t: T,
  previous?: Parameters<typeof installPrompt>[3]
): Promise<{ grant: string[]; data?: 'restore' } | null> {
  const first = updateConfirm(inspection, t)
  if (first && !(await confirmModal(first))) return null
  const { notice, ...prompt } = installPrompt(inspection, from, t, previous)
  // Provider plugin SDK §6: each agent it adds drawn with its own mark
  const answer = await confirmModalWithChoices({
    ...prompt,
    ...(notice !== undefined ? { notice: { ...notice, items: notice.items.map(({ mark, ...it }) => ({ ...it, icon: createElement(AgentMark, { mark }) })) } } : {})
  })
  if (!answer.ok) return null
  return splitChoices(answer.checked)
}

/** Installs `version` of `id` from the catalog after the person approves it (`before` is the installed plugin's row, on
 *  an update or going back); says whether it was installed. A failure's line goes to `onFailed` too (the tab's alert,
 *  PE-E part 1); an install a person cancelled is no failure, and the cancel's own answer said so. */
export async function installFromCatalog(id: string, version: string, before: Row | undefined, t: T, onFailed?: (line: string) => void): Promise<boolean> {
  const failed = (e: unknown) => ({ ok: false as const, code: 'HOST_LOST', message: e instanceof Error ? e.message : String(e) })
  const seen = await window.api.plugins.catalogInspect({ id, version }).catch(failed)
  if (!seen.ok) {
    if ('cancelled' in seen && seen.cancelled === true) return false
    const line = failureLine(seen, t)
    toast.error(line)
    onFailed?.(line)
    return false
  }
  const shown = seen.body
  const meta = isRow(shown.catalog) ? shown.catalog : {}
  const approved = await approveInstall(shown, { catalog: { publisher: str(meta.publisher), sha256: str(meta.sha256) } }, t, before)
  if (!approved) return false
  const name = str(shown.displayName) || id
  // Provider plugin SDK §8: an update while its agents are in use asks to end their sessions first
  const r = await endingSessionsFirst({ title: t('settings.plugins.inUse.updateTitle', { name }), body: t('settings.plugins.inUse.updateBody'), action: 'update' }, t, (ends) =>
    window.api.plugins
      .catalogInstall({
        id,
        version: str(shown.version),
        grant: approved.grant,
        ...(approved.data !== undefined ? { data: approved.data } : {}),
        // PE-D part 1: the installed source the dialog showed as changed goes back with the approval
        expect: { name: str(shown.id), version: str(shown.version), sha256: str(meta.sha256), ...(str(shown.trust) !== '' ? { trust: str(shown.trust) } : {}), ...replacesOf(shown) },
        ...ends
      })
      .catch(failed)
  )
  if (!r.ok) {
    if ('cancelled' in r && r.cancelled === true) return false
    const line = installFailureLine(r, t)
    toast.error(line)
    onFailed?.(line)
    return false
  }
  toast.success(t('settings.plugins.installed', { name }))
  return true
}
