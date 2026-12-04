// An install's approval in Settings › Plugins (PE-D part 2b, spec §5.2): a raised trust level or another publisher is asked
// about on its own first, then the install warning with every permission (nothing new checked), and on going back the
// restore choice. One flow for a folder, an npm package and the catalog, from the catalog card and from a plugin's row.
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { confirmModal, confirmModalWithChoices } from '../lib/confirm'
import { toast } from '../lib/toast'
import { failureLine, installFailureLine, installPrompt, replacesOf, splitChoices, updateConfirm } from './pluginsText'

type T = (key: MessageKey, params?: MessageParams) => string
type Row = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Asks the person to approve what `inspection` shows; null when they did not. */
export async function approveInstall(
  inspection: Row,
  from: Parameters<typeof installPrompt>[1],
  t: T,
  previous?: Parameters<typeof installPrompt>[3]
): Promise<{ grant: string[]; data?: 'restore' } | null> {
  const first = updateConfirm(inspection, t)
  if (first && !(await confirmModal(first))) return null
  const answer = await confirmModalWithChoices(installPrompt(inspection, from, t, previous))
  if (!answer.ok) return null
  return splitChoices(answer.checked)
}

/** Installs `version` of `id` from the catalog after the person approves it (`before` is the installed plugin's row, on
 *  an update or going back); says whether it was installed. A failure's line goes to `onFailed` too (the tab's alert,
 *  PE-E part 1); an install a person cancelled says so, as no failure. */
export async function installFromCatalog(id: string, version: string, before: Row | undefined, t: T, onFailed?: (line: string) => void): Promise<boolean> {
  const failed = (e: unknown) => ({ ok: false as const, code: 'HOST_LOST', message: e instanceof Error ? e.message : String(e) })
  const name = str(before?.displayName) || id
  const seen = await window.api.plugins.catalogInspect({ id, version }).catch(failed)
  if (!seen.ok) {
    if ('cancelled' in seen && seen.cancelled === true) {
      toast.info(t('settings.plugins.progress.cancelled', { name }))
      return false
    }
    const line = failureLine(seen, t)
    toast.error(line)
    onFailed?.(line)
    return false
  }
  const shown = seen.body
  const meta = isRow(shown.catalog) ? shown.catalog : {}
  const approved = await approveInstall(shown, { catalog: { publisher: str(meta.publisher), sha256: str(meta.sha256) } }, t, before)
  if (!approved) return false
  const r = await window.api.plugins
    .catalogInstall({
      id,
      version: str(shown.version),
      grant: approved.grant,
      ...(approved.data !== undefined ? { data: approved.data } : {}),
      // PE-D part 1: the installed source the dialog showed as changed goes back with the approval
      expect: { name: str(shown.id), version: str(shown.version), sha256: str(meta.sha256), ...(str(shown.trust) !== '' ? { trust: str(shown.trust) } : {}), ...replacesOf(shown) }
    })
    .catch(failed)
  if (!r.ok) {
    if ('cancelled' in r && r.cancelled === true) {
      toast.info(t('settings.plugins.progress.cancelled', { name: str(shown.displayName) || name }))
      return false
    }
    const line = installFailureLine(r, t)
    toast.error(line)
    onFailed?.(line)
    return false
  }
  toast.success(t('settings.plugins.installed', { name: str(shown.displayName) || id }))
  return true
}
