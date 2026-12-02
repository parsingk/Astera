// What a plugin's panels were allowed (Plugin Ecosystem PE-B part 1): the origins they may reach (read or send, this
// computer or the local network, granted at install or when the person was asked), the secrets the person entered for
// them by name and origins, and the size of their stored state. Each can be taken back here; the Inspector shows the
// same without buttons. Names and addresses only: a secret's value never reaches the window.
import { useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { confirmModal } from '../lib/confirm'
import { toast } from '../lib/toast'
import { failureLine } from './pluginsText'
import { formatBytes } from './WorktreeCreateStatus'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const listOf = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
/** What a plugin with nothing stored holds: `{}`. */
const EMPTY_STORE_BYTES = 2

export function PluginAccessView({
  data,
  busy,
  readOnly = false,
  onRemoveOrigin,
  onDeleteSecret,
  onClear
}: {
  /** The Host's `plugins-grants` answer, or null while it is read. */
  data: Record<string, unknown> | null
  busy: boolean
  /** The Inspector's: the same rows, no button. */
  readOnly?: boolean
  onRemoveOrigin: (origin: string) => void
  onDeleteSecret: (name: string) => void
  onClear: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  if (data === null) return <p className="settings-hint">{t('settings.plugins.inspector.loading')}</p>
  const origins = listOf(data.origins)
  const secrets = listOf(data.secrets)
  const bytes = typeof data.storageBytes === 'number' ? data.storageBytes : EMPTY_STORE_BYTES
  return (
    // In Settings it is drawn as the Inspector is; in the Inspector it sits inside its box already
    <div className={readOnly ? 'plugin-access' : 'plugin-inspector plugin-access'}>
      <h4>{t('settings.plugins.access.origins')}</h4>
      <ul>
        {origins.length === 0 && <li className="plugin-inspector-dim">{t('settings.plugins.access.none')}</li>}
        {origins.map((o) => (
          <li key={str(o.origin)}>
            <span>{str(o.origin)}</span>
            {' · '}
            {t(o.access === 'send' ? 'settings.plugins.access.send' : 'settings.plugins.access.read')}
            {o.private === true && ` · ${t('settings.plugins.access.private')}`}
            {' · '}
            <span className="plugin-inspector-dim">{t(o.by === 'install' ? 'settings.plugins.access.byInstall' : 'settings.plugins.access.byPrompt')}</span>
            {!readOnly && (
              <>
                {' '}
                <button className="ghost" disabled={busy} onClick={() => onRemoveOrigin(str(o.origin))}>
                  {t('settings.plugins.access.remove')}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      <h4>{t('settings.plugins.access.secrets')}</h4>
      <ul>
        {secrets.length === 0 && <li className="plugin-inspector-dim">{t('settings.plugins.access.none')}</li>}
        {secrets.map((s) => (
          <li key={str(s.name)}>
            <span>{str(s.name)}</span>
            {' · '}
            <span className="plugin-inspector-dim">
              {t('settings.plugins.access.secretTo', { list: (Array.isArray(s.origins) ? s.origins : []).map(str).join(', ') })}
            </span>
            {!readOnly && (
              <>
                {' '}
                <button className="ghost" disabled={busy} onClick={() => onDeleteSecret(str(s.name))}>
                  {t('settings.plugins.access.remove')}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      <p className="settings-hint">
        {t('settings.plugins.access.storage', { size: formatBytes(bytes) })}
        {!readOnly && bytes > EMPTY_STORE_BYTES && (
          <>
            {' '}
            <button className="ghost" disabled={busy} onClick={onClear}>
              {t('settings.plugins.access.clear')}
            </button>
          </>
        )}
      </p>
    </div>
  )
}

/** Reads what a plugin's panels were allowed when it opens, and takes one of them back on the person's word. */
export function PluginAccess({ id, name, nonce }: { id: string; name: string; nonce: number }): React.JSX.Element {
  const { t } = useI18n()
  const [data, setData] = useState<Record<string, unknown> | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let current = true
    setData(null)
    void window.api.plugins.grants(id).then(
      (r) => {
        if (!current) return
        if (r.ok) setData(r.body)
        else toast.error(failureLine(r, t, { read: true }))
      },
      (e: unknown) => current && toast.error(e instanceof Error ? e.message : String(e))
    )
    return () => {
      current = false
    }
    // t is the language's, stable while it is one
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, nonce])
  const revoke = async (what: { origin: string } | { secret: string } | { storage: true }): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.api.plugins.revoke(id, what)
      if (!r.ok) return void toast.error(failureLine(r, t))
      setData(r.body)
      toast.success(t('settings.plugins.access.removed'))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <PluginAccessView
      data={data}
      busy={busy}
      onRemoveOrigin={(origin) => void revoke({ origin })}
      onDeleteSecret={(secret) => void revoke({ secret })}
      onClear={() =>
        void confirmModal({ title: t('settings.plugins.access.clearTitle', { name }), body: t('settings.plugins.access.clearBody'), confirmLabel: t('settings.plugins.access.clear') }).then(
          (ok) => {
            if (ok) void revoke({ storage: true })
          }
        )
      }
    />
  )
}
