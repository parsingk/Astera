import { useEffect, useState } from 'react'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { ModelProfile, ModelProfileInput } from '../../../core/modelProfiles/types'
import { OLLAMA_DEFAULT_URL } from '../../../core/modelProfiles/types'
import type { PluginsCallAnswer } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'
import { reloadModelProfiles, useModelProfiles } from '../lib/modelProfiles'
import { failureLine } from './extensionsText'
import { Select } from './Select'

type T = (key: MessageKey, params?: MessageParams) => string
type Failure = Extract<PluginsCallAnswer, { ok: false }>
/** Every field a save sends. */
type Draft = Required<ModelProfileInput>

/** A call that threw (main gone, an IPC error) answers like one the Host refused, so every path says why. */
const failed = (e: unknown): PluginsCallAnswer => ({ ok: false, code: 'FAILED', message: e instanceof Error ? e.message : String(e) })

const draftOf = (p?: ModelProfile): Draft => ({
  name: p?.name ?? '',
  modelId: p?.modelId ?? '',
  baseUrl: p?.endpoint.baseUrl ?? OLLAMA_DEFAULT_URL,
  allowInCollaboration: p?.allowInCollaboration ?? false
})

/** Where the Ollama is: this computer for a loopback address, else the host name. */
export function whereOf(baseUrl: string, t: T): string {
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '')
    if (host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return t('settings.modelProfiles.thisComputer')
    return host
  } catch {
    return baseUrl
  }
}

/** The words for why a load or a try failed: six sentences, every refusal of the address policy being one of them. */
export function checkKey(reason: string): MessageKey {
  switch (reason) {
    case 'model-missing':
      return 'settings.modelProfiles.check.modelMissing'
    case 'no-tools':
      return 'settings.modelProfiles.check.noTools'
    case 'unreachable':
      return 'settings.modelProfiles.check.unreachable'
    case 'redirect':
    case 'bad-answer':
      return 'settings.modelProfiles.check.badAnswer'
    default:
      return 'settings.modelProfiles.check.refused'
  }
}

/** The words for a refused save, or null for a reason this build does not know. */
export function rejectionKey(reason: string): MessageKey | null {
  switch (reason) {
    case 'name-empty':
      return 'settings.modelProfiles.rejected.nameEmpty'
    case 'name-too-long':
      return 'settings.modelProfiles.rejected.nameTooLong'
    case 'name-taken':
      return 'settings.modelProfiles.rejected.nameTaken'
    case 'model-empty':
      return 'settings.modelProfiles.rejected.modelEmpty'
    case 'model-invalid':
      return 'settings.modelProfiles.rejected.modelInvalid'
    case 'url-invalid':
      return 'settings.modelProfiles.rejected.urlInvalid'
    default:
      return null
  }
}

/** Why a change did not happen: a save refusal in its words, else the Host's own line. */
function changeFailureLine(r: Failure, t: T): string {
  const key = r.reason === undefined ? null : rejectionKey(r.reason)
  return key !== null ? t(key) : failureLine(r, t)
}

/** Saving names the profile and nothing more: no Ollama is asked. */
export async function saveProfile(id: string | null, d: Draft): Promise<PluginsCallAnswer> {
  return (id === null ? window.api.modelProfiles.create(d) : window.api.modelProfiles.update(id, d)).catch(failed)
}

export async function setArchived(id: string, archive: boolean): Promise<PluginsCallAnswer> {
  return (archive ? window.api.modelProfiles.archive(id) : window.api.modelProfiles.restore(id)).catch(failed)
}

/** 모델 불러오기: the models the Ollama at `baseUrl` has, or why it could not say. */
export async function loadModelList(baseUrl: string): Promise<{ models: string[] } | { failure: Failure }> {
  const r = await window.api.modelProfiles.models(baseUrl).catch(failed)
  if (!r.ok) return { failure: r }
  return { models: Array.isArray(r.body.models) ? (r.body.models as unknown[]).filter((m): m is string => typeof m === 'string') : [] }
}

/** 시험해 보기: the one line the check ends in, for the model and address as typed (not yet saved). */
export async function tryModel(d: Draft, t: T): Promise<string> {
  const r = await window.api.modelProfiles.check({ baseUrl: d.baseUrl, modelId: d.modelId }).catch(failed)
  if (r.ok) return t('settings.modelProfiles.check.ok')
  if (r.reason === undefined) return failureLine(r, t)
  return t(checkKey(r.reason), { model: d.modelId })
}

/** The allowed addresses, as typed: blanks dropped. */
export async function saveEndpoints(rows: string[]): Promise<PluginsCallAnswer> {
  return window.api.modelProfiles.setEndpoints(rows.map((r) => r.trim()).filter((r) => r !== '')).catch(failed)
}

/** Settings › Model profiles: a named Ollama model that an OpenCode session can run on. Laid out like Agent profiles:
 *  collapsed rows that open on a click, and the addresses the person allowed at the bottom. The Host owns the store and
 *  checks every change. Saving makes no network call; only 모델 불러오기 and 시험해 보기 reach an Ollama. */
export function ModelProfilesSettings(): React.JSX.Element {
  const { t } = useI18n()
  const { profiles, allowedEndpoints } = useModelProfiles()
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const toggleOpen = (id: string): void =>
    setOpen((o) => {
      const next = new Set(o)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  /** Runs one change, says why when it did not happen, and reads the list again. True when it happened. */
  const change = async (work: () => Promise<PluginsCallAnswer>): Promise<boolean> => {
    if (busy) return false
    setBusy(true)
    try {
      const r = await work()
      if (!r.ok) {
        toast.error(changeFailureLine(r, t))
        return false
      }
      await reloadModelProfiles()
      return true
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-stack">
      <p className="settings-hint">{t('settings.modelProfiles.hint')}</p>
      {!creating && (
        <button className="settings-gen-refresh" disabled={busy} onClick={() => setCreating(true)}>
          {t('settings.modelProfiles.new')}
        </button>
      )}
      {creating && (
        <div className="agent-profile-new">
          <ProfileEditor
            initial={draftOf()}
            busy={busy}
            saveLabel={t('settings.modelProfiles.create')}
            onSave={(d) =>
              void change(() => saveProfile(null, d)).then((ok) => {
                if (ok) setCreating(false)
              })
            }
            onCancel={() => setCreating(false)}
          />
        </div>
      )}
      {profiles.length === 0 && !creating && <p className="settings-hint">{t('settings.modelProfiles.none')}</p>}
      {profiles.length > 0 && (
        <div className="ext-list is-uncapped">
          {profiles.map((p) => {
            const isOpen = open.has(p.id)
            return (
              <div key={p.id} className={`ext-row${isOpen ? ' is-open' : ''}`}>
                <button type="button" className="ext-row-head" aria-expanded={isOpen} onClick={() => toggleOpen(p.id)}>
                  <span className="ext-row-chevron" aria-hidden="true">
                    {isOpen ? '▾' : '▸'}
                  </span>
                  <span className="plugin-name">{p.name}</span>
                  <span className="settings-hint">
                    {t('settings.modelProfiles.rowLine', { provider: 'Ollama', where: whereOf(p.endpoint.baseUrl, t), auth: t('settings.modelProfiles.auth') })}
                  </span>
                  <span className="plugin-status">{t(p.status === 'archived' ? 'settings.modelProfiles.status.archived' : 'settings.modelProfiles.status.active')}</span>
                </button>
                {isOpen && (
                  <ProfileEditor
                    // Read again after a save: the editor starts over from what the Host kept
                    key={p.updatedAt}
                    initial={draftOf(p)}
                    busy={busy}
                    saveLabel={t('settings.modelProfiles.save')}
                    onSave={(d) => void change(() => saveProfile(p.id, d))}
                  >
                    <button className="settings-gen-refresh" disabled={busy} onClick={() => void change(() => setArchived(p.id, p.status === 'active'))}>
                      {p.status === 'archived' ? t('settings.modelProfiles.restore') : t('settings.modelProfiles.archive')}
                    </button>
                  </ProfileEditor>
                )}
              </div>
            )
          })}
        </div>
      )}
      <Endpoints key={allowedEndpoints.join('\n')} saved={allowedEndpoints} busy={busy} onSave={(rows) => void change(() => saveEndpoints(rows))} />
    </div>
  )
}

/** One profile's fields: name, model (typed, or picked from the models just loaded), address and whether agents may
 *  choose it, then 시험해 보기, Save and whatever the row adds. */
function ProfileEditor({
  initial,
  busy,
  saveLabel,
  onSave,
  onCancel,
  children
}: {
  initial: Draft
  busy: boolean
  saveLabel: string
  onSave: (d: Draft) => void
  onCancel?: () => void
  children?: React.ReactNode
}): React.JSX.Element {
  const { t } = useI18n()
  const [d, setD] = useState<Draft>(initial)
  const [models, setModels] = useState<string[] | null>(null)
  /** The line the last 모델 불러오기 or 시험해 보기 ended in. */
  const [result, setResult] = useState<{ text: string; warning: boolean } | null>(null)
  const [working, setWorking] = useState(false)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]): void => setD((x) => ({ ...x, [k]: v }))

  const load = async (): Promise<void> => {
    setWorking(true)
    setResult(null)
    const r = await loadModelList(d.baseUrl)
    setWorking(false)
    if ('models' in r) return void setModels(r.models)
    setModels(null)
    setResult({ text: r.failure.reason === undefined ? failureLine(r.failure, t) : t(checkKey(r.failure.reason), { model: d.modelId }), warning: true })
  }
  const tryIt = async (): Promise<void> => {
    setWorking(true)
    setResult(null)
    const text = await tryModel(d, t)
    setWorking(false)
    setResult({ text, warning: text !== t('settings.modelProfiles.check.ok') })
  }

  return (
    <div className="ext-row-body">
      <label className="plugin-field">
        <span className="plugin-field-label">{t('settings.modelProfiles.name')}</span>
        <input type="text" className="settings-gen-input" value={d.name} maxLength={60} onChange={(e) => set('name', e.target.value)} />
      </label>
      <div className="plugin-field">
        <span className="plugin-field-label">{t('settings.modelProfiles.agent')}</span>
        <span>{'OpenCode'}</span>
      </div>
      <div className="plugin-field">
        <span className="plugin-field-label">{t('settings.modelProfiles.provider')}</span>
        <span>{'Ollama'}</span>
      </div>
      <label className="plugin-field">
        <span className="plugin-field-label">{t('settings.modelProfiles.address')}</span>
        <input type="text" className="settings-gen-input" value={d.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} />
      </label>
      <label className="plugin-field">
        <span className="plugin-field-label">{t('settings.modelProfiles.model')}</span>
        <input type="text" className="settings-gen-input" value={d.modelId} onChange={(e) => set('modelId', e.target.value)} />
      </label>
      <div className="remote-actions">
        <button className="settings-gen-refresh" disabled={busy || working} onClick={() => void load()}>
          {t('settings.modelProfiles.load')}
        </button>
        {models !== null && models.length > 0 && (
          <Select
            items={models.map((m) => ({ value: m, label: m }))}
            value={models.includes(d.modelId) ? d.modelId : ''}
            placeholder={t('settings.modelProfiles.modelPick')}
            ariaLabel={t('settings.modelProfiles.modelPick')}
            onChange={(m) => set('modelId', m)}
          />
        )}
      </div>
      <div className="plugin-field">
        <span className="plugin-field-label">{t('settings.modelProfiles.billingLabel')}</span>
        <span>{t('settings.modelProfiles.billing')}</span>
      </div>
      <div className="plugin-field">
        <span className="plugin-field-label">{t('settings.modelProfiles.authLabel')}</span>
        <span>{t('settings.modelProfiles.auth')}</span>
      </div>
      <div className="plugin-field">
        <label className="check-small">
          <input type="checkbox" checked={d.allowInCollaboration} onChange={(e) => set('allowInCollaboration', e.target.checked)} />
          <span>{t('settings.modelProfiles.allow')}</span>
        </label>
      </div>
      {result !== null && <span className={`settings-hint${result.warning ? ' is-warning' : ''}`}>{result.text}</span>}
      <div className="remote-actions">
        <button className="settings-gen-refresh" disabled={busy || working} onClick={() => void tryIt()}>
          {t('settings.modelProfiles.try')}
        </button>
        <button className="settings-gen-refresh" disabled={busy} onClick={() => onSave(d)}>
          {saveLabel}
        </button>
        {onCancel && (
          <button className="settings-gen-refresh" disabled={busy} onClick={onCancel}>
            {t('common.cancel')}
          </button>
        )}
        {children}
      </div>
    </div>
  )
}

/** The addresses the person allowed beyond this computer's Ollama: rows to add and remove, saved together. */
function Endpoints({ saved, busy, onSave }: { saved: string[]; busy: boolean; onSave: (rows: string[]) => void }): React.JSX.Element {
  const { t } = useI18n()
  const [rows, setRows] = useState<string[]>(saved)
  useEffect(() => setRows(saved), [saved.join('\n')])
  return (
    <div className="plugin-field">
      <span className="plugin-field-label">{t('settings.modelProfiles.endpoints')}</span>
      <span className="settings-hint">{t('settings.modelProfiles.endpointsHint')}</span>
      {rows.map((row, i) => (
        <div key={i} className="remote-actions">
          <input
            type="text"
            className="settings-gen-input remote-actions-grow"
            aria-label={t('settings.modelProfiles.endpoints')}
            value={row}
            onChange={(e) => setRows(rows.map((r, j) => (j === i ? e.target.value : r)))}
          />
          <button className="settings-gen-refresh" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
            {t('settings.modelProfiles.endpointRemove')}
          </button>
        </div>
      ))}
      <div className="remote-actions">
        <button className="settings-gen-refresh" onClick={() => setRows([...rows, ''])}>
          {t('settings.modelProfiles.endpointAdd')}
        </button>
        <button className="settings-gen-refresh" disabled={busy} onClick={() => onSave(rows)}>
          {t('settings.modelProfiles.endpointsSave')}
        </button>
      </div>
    </div>
  )
}
