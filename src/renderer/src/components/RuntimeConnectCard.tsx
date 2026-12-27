// Settings › Remote's connect card (remote workspace screens design §1.3, artboards 1 to 4): an SSH destination or a
// pairing string, a server key to choose, Remote to turn on, the result with the server's checks, or one card per
// failure with the form kept under it. RuntimeConnectView draws a step; RuntimeConnectCard holds it and asks main.
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { MessageKey } from '../../../core/i18n'
import { destinationError, destinationHost } from '../../../core/remote/sshDestination'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'
import { checkRows, connectRequest, nextStep, type ConnectForm, type ConnectStep, type FailureKind } from '../lib/runtimeConnect'

/** What the person runs on the server to read its key (artboard 2). */
const KEY_COMMAND = 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub'
/** The docs section the not-installed card's link opens. */
export const INSTALL_DOCS = 'https://github.com/parsingk/Astera/blob/main/docs/remote-runtime.md#install-on-a-server-with-no-desktop'

const EMPTY_FORM: ConnectForm = { method: 'ssh', destination: '', name: '', fullControl: false, remoteCommand: '', pairing: '' }

export interface RuntimeConnectViewProps {
  form: ConnectForm
  step: ConnectStep
  onForm(f: ConnectForm): void
  onConnect(): void
  onChoose(fingerprint: string): void
  onUseKey(): void
  onReviewKey(): void
  onStart(): void
  onCancel(): void
  onRetry(): void
  onClose(): void
  onCopy(text: string): void
  onOpenDocs(): void
  /** 프로젝트 열기 on the done card: the explorer's picker opens at this Runtime (remote workspace screens design §2.3).
   *  Without it the button is not shown. */
  onOpenProjects?(runtimeId: string): void
  /** The field for the remote's address. */
  addressRef?: RefObject<HTMLInputElement | null>
}

/** The name the card calls the server by: the one typed, else the destination's host. */
const shownName = (form: ConnectForm): string => form.name.trim() || destinationHost(form.destination)

export function RuntimeConnectView(p: RuntimeConnectViewProps): React.JSX.Element {
  const { t } = useI18n()
  const tt = t as (k: MessageKey, params?: Record<string, string | number>) => string
  const { form, step } = p
  const name = shownName(form)

  if (step.kind === 'hostKey') {
    if (step.changed && step.fingerprints === null)
      return (
        <div className="settings-group remote-connect">
          <div className="settings-field-label">{tt('settings.remote.connect.heading', { name })}</div>
          <div className="remote-connect-card is-danger" role="alert">
            <strong>{tt('settings.remote.connect.hostKey.changedTitle')}</strong>
            <p className="settings-hint">{tt('settings.remote.connect.hostKey.changedBody')}</p>
            <div className="remote-actions is-end">
              <button className="ghost" onClick={p.onCancel}>
                {tt('settings.remote.connect.hostKey.cancel')}
              </button>
              <button className="ghost danger" onClick={p.onReviewKey}>
                {tt('settings.remote.connect.hostKey.review')}
              </button>
            </div>
          </div>
        </div>
      )
    const keys = step.fingerprints ?? []
    return (
      <div className="settings-group remote-connect">
        <div className="settings-field-label">{tt('settings.remote.connect.heading', { name })}</div>
        <div className={step.changed ? 'remote-connect-card is-danger' : 'remote-connect-card'}>
          <strong>{tt(step.changed ? 'settings.remote.connect.hostKey.changedTitle' : 'settings.remote.connect.hostKey.unknownTitle')}</strong>
          <p className="settings-hint">{tt('settings.remote.connect.hostKey.unknownBody')}</p>
          <div className="settings-field-label">{tt('settings.remote.connect.hostKey.check')}</div>
          <div className="cli-path-hint">
            <code>{KEY_COMMAND}</code>
            <button onClick={() => p.onCopy(KEY_COMMAND)}>{tt('settings.remote.connect.hostKey.copy')}</button>
          </div>
          <div className="settings-field-label">{tt('settings.remote.connect.hostKey.offered', { name })}</div>
          <div className="remote-connect-keys" role="radiogroup" aria-label={tt('settings.remote.connect.hostKey.offered', { name })}>
            {keys.map((k) => (
              <label key={k.fingerprint} className={step.chosen === k.fingerprint ? 'remote-connect-key is-chosen' : 'remote-connect-key'}>
                <input type="radio" name="remote-connect-key" value={k.fingerprint} checked={step.chosen === k.fingerprint} onChange={() => p.onChoose(k.fingerprint)} />
                <span className="remote-connect-key-type">{k.type}</span>
                <span className="remote-connect-key-fp">{k.fingerprint}</span>
              </label>
            ))}
          </div>
          <div className="remote-actions is-end">
            <button className="ghost" onClick={p.onCancel}>
              {tt('settings.remote.connect.hostKey.cancel')}
            </button>
            <button className="primary" disabled={step.chosen === null} onClick={p.onUseKey}>
              {tt('settings.remote.connect.hostKey.use')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (step.kind === 'remoteOff')
    return (
      <div className="settings-group remote-connect">
        <div className="settings-field-label">{tt('settings.remote.connect.heading', { name })}</div>
        <div className="remote-connect-card">
          <strong>{tt('settings.remote.connect.off.title', { name })}</strong>
          <p className="settings-hint">{tt('settings.remote.connect.off.body')}</p>
          <div className="remote-actions is-end">
            <button className="ghost" onClick={p.onCancel}>
              {tt('settings.remote.connect.hostKey.cancel')}
            </button>
            <button className="primary" onClick={p.onStart}>
              {tt('settings.remote.connect.off.start')}
            </button>
          </div>
        </div>
      </div>
    )

  if (step.kind === 'done') {
    const r = step.runtime
    const { checks, nextSteps } = checkRows(r)
    const title = typeof r.name === 'string' && r.name !== '' ? r.name : name
    const permission = tt(r.permission === 'full-control' ? 'settings.remote.connect.fullControl' : 'settings.remote.connect.readOnly')
    const method = tt(r.ssh !== undefined ? 'settings.remote.connect.method.ssh' : 'settings.remote.connect.method.pair')
    return (
      <div className="settings-group remote-connect">
        <div className="remote-connect-card remote-connect-result" role="status">
          <strong>{tt('settings.remote.connect.done.title', { name: title })}</strong>
          <p className="settings-hint">{tt('settings.remote.connect.done.meta', { permission, method, seconds: step.seconds })}</p>
          {checks.map((c) => (
            <div key={c.id} className={`remote-connect-check is-${c.status}`}>
              <span className="remote-connect-mark" aria-hidden="true">
                {c.status === 'ok' ? '✓' : c.status === 'skipped' ? '·' : '!'}
              </span>
              <span className="remote-connect-check-label">{CHECK_LABELS[c.id] ? tt(CHECK_LABELS[c.id]) : c.id}</span>
              <span className="settings-hint">{CHECK_LINES[`${c.id}.${c.status}`] ? tt(CHECK_LINES[`${c.id}.${c.status}`]) : ''}</span>
              {c.fix !== undefined && <code>{c.fix}</code>}
            </div>
          ))}
          {nextSteps.length > 0 && (
            <div className="remote-connect-next">
              <span className="settings-hint">{tt('settings.remote.connect.done.next')}</span>
              {nextSteps.map((s) => (
                <code key={s}>{s}</code>
              ))}
            </div>
          )}
          <div className="remote-actions is-end">
            <button className="ghost" onClick={p.onClose}>
              {tt('settings.remote.connect.done.close')}
            </button>
            {p.onOpenProjects !== undefined && typeof r.runtimeId === 'string' && (
              <button className="primary" onClick={() => p.onOpenProjects?.(r.runtimeId as string)}>
                {tt('settings.remote.connect.done.open')}
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  // The form, with a failure's card above it: what was typed stays (artboard 4)
  const connecting = step.kind === 'connecting'
  const dest = form.destination.trim()
  const destError = dest !== '' && destinationError(dest) !== null
  const sshReady = dest !== '' && !destError
  const pairReady = form.pairing.trim().startsWith('astera-pair:')
  const set = (patch: Partial<ConnectForm>): void => p.onForm({ ...form, ...patch })
  return (
    <div className="settings-group remote-connect">
      <div className="settings-field-label">{tt('settings.remote.connect.title')}</div>
      {step.kind === 'failed' && <FailureCard step={step} host={destinationHost(dest)} onRetry={p.onRetry} onOpenDocs={p.onOpenDocs} />}
      <div className="kind-segmented" role="group" aria-label={tt('settings.remote.connect.title')}>
        <button className={form.method === 'ssh' ? 'segmented active' : 'segmented'} aria-pressed={form.method === 'ssh'} disabled={connecting} onClick={() => set({ method: 'ssh' })}>
          {tt('settings.remote.connect.method.ssh')}
        </button>
        <button className={form.method === 'pair' ? 'segmented active' : 'segmented'} aria-pressed={form.method === 'pair'} disabled={connecting} onClick={() => set({ method: 'pair' })}>
          {tt('settings.remote.connect.method.pair')}
        </button>
      </div>
      {form.method === 'ssh' ? (
        <>
          <label className="remote-connect-field">
            <span className="settings-field-label">{tt('settings.remote.connect.server')}</span>
            <input
              ref={p.addressRef}
              className="settings-gen-input"
              value={form.destination}
              placeholder="user@host"
              spellCheck={false}
              autoComplete="off"
              aria-invalid={destError}
              disabled={connecting}
              onChange={(e) => set({ destination: e.target.value })}
            />
            <span className={destError ? 'settings-hint is-warning' : 'settings-hint'}>
              {destError ? tt('settings.remote.connect.serverInvalid') : tt('settings.remote.connect.serverHint')}
            </span>
          </label>
          <label className="remote-connect-field">
            <span className="settings-field-label">{tt('settings.remote.connect.name')}</span>
            <input className="settings-gen-input" value={form.name} placeholder={dest !== '' ? destinationHost(dest) : ''} disabled={connecting} onChange={(e) => set({ name: e.target.value })} />
            <span className="settings-hint">{tt('settings.remote.connect.nameHint')}</span>
          </label>
          <fieldset className="remote-connect-permission" disabled={connecting}>
            <legend className="settings-field-label">{tt('settings.remote.connect.permission')}</legend>
            <label>
              <input type="radio" name="remote-connect-permission" value="read-only" checked={!form.fullControl} disabled={connecting} onChange={() => set({ fullControl: false })} />
              <span>{tt('settings.remote.connect.readOnly')}</span>
              <span className="settings-hint">{tt('settings.remote.connect.readOnlyHint')}</span>
            </label>
            <label>
              <input type="radio" name="remote-connect-permission" value="full-control" checked={form.fullControl} disabled={connecting} onChange={() => set({ fullControl: true })} />
              <span>{tt('settings.remote.connect.fullControl')}</span>
              <span className="settings-hint">{tt('settings.remote.connect.fullControlHint')}</span>
            </label>
          </fieldset>
          <details className="remote-connect-advanced">
            <summary className="settings-field-label">{tt('settings.remote.connect.advanced')}</summary>
            <label className="remote-connect-field">
              <span className="settings-field-label">{tt('settings.remote.connect.remoteCommand')}</span>
              <input className="settings-gen-input" value={form.remoteCommand} placeholder="~/.local/bin/astera" spellCheck={false} disabled={connecting} onChange={(e) => set({ remoteCommand: e.target.value })} />
            </label>
          </details>
          <p className="settings-hint">{tt('settings.remote.connect.noPort')}</p>
          <div className="remote-actions is-end">
            <button className="primary" disabled={connecting || !sshReady} onClick={p.onConnect}>
              {connecting ? tt('settings.remote.connect.connecting') : tt('settings.remote.connect.button')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="settings-hint">{tt('settings.remote.pair.hint')}</p>
          <input
            className="settings-gen-input"
            aria-label={tt('settings.remote.pair.title')}
            placeholder="astera-pair:v1:…"
            value={form.pairing}
            disabled={connecting}
            onChange={(e) => set({ pairing: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
          <input className="settings-gen-input" aria-label={tt('settings.remote.pair.name')} placeholder={tt('settings.remote.pair.name')} value={form.name} disabled={connecting} onChange={(e) => set({ name: e.target.value })} />
          <div className="remote-actions is-end">
            <button className="primary" disabled={connecting || !pairReady} onClick={p.onConnect}>
              {connecting ? tt('settings.remote.connect.connecting') : tt('settings.remote.pair.button')}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

const CHECK_LABELS: Record<string, MessageKey> = {
  agents: 'settings.remote.connect.check.agents',
  service: 'settings.remote.connect.check.service',
  version: 'settings.remote.connect.check.version'
}
const CHECK_LINES: Record<string, MessageKey> = {
  'agents.ok': 'settings.remote.connect.check.agents.ok',
  'agents.warn': 'settings.remote.connect.check.agents.warn',
  'service.ok': 'settings.remote.connect.check.service.ok',
  'service.warn': 'settings.remote.connect.check.service.warn',
  'service.skipped': 'settings.remote.connect.check.service.skipped'
}

/** One line and one action per failure (artboard 4); the general card carries the CLI's own message. */
function FailureCard(p: { step: Extract<ConnectStep, { kind: 'failed' }>; host: string; onRetry(): void; onOpenDocs(): void }): React.JSX.Element {
  const { t } = useI18n()
  const tt = t as (k: MessageKey, params?: Record<string, string | number>) => string
  const f: FailureKind = p.step.failure
  const params: Record<string, string> =
    f === 'ssh-dns' ? { name: p.host } : f === 'remote-elsewhere' ? { listen: p.step.listen ?? '' } : f === 'general' ? { code: p.step.code, message: p.step.message } : {}
  const body = `settings.remote.connect.fail.${f}.body` as MessageKey
  return (
    <div className="remote-connect-card is-warning" role="alert">
      <strong>{tt(`settings.remote.connect.fail.${f}.title` as MessageKey)}</strong>
      <p className="settings-hint">{Object.keys(params).length > 0 ? tt(body, params) : tt(body)}</p>
      {f === 'ssh-network' && (
        <div className="remote-actions">
          <button className="ghost" onClick={p.onRetry}>
            {tt('settings.remote.connect.fail.retry')}
          </button>
        </div>
      )}
      {f === 'not-installed' && (
        <div className="remote-actions">
          <button className="ghost" onClick={p.onOpenDocs}>
            {tt('settings.remote.connect.fail.install')}
          </button>
        </div>
      )}
    </div>
  )
}

/** The card with its step: one request in flight at a time, and only its answer moves the step (Review Focus 1). */
export function RuntimeConnectCard(p: {
  onConnected(): void
  onOpenProjects?(runtimeId: string): void
  /** The person came here to connect (remote verification design F5): the address field is brought into view and focused. */
  takeFocus?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const address = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (p.takeFocus !== true) return
    address.current?.scrollIntoView({ block: 'center' })
    address.current?.focus({ preventScroll: true })
  }, [p.takeFocus])
  const [form, setForm] = useState<ConnectForm>(EMPTY_FORM)
  const [step, setStep] = useState<ConnectStep>({ kind: 'form' })
  const requests = useRef(0)
  /** What the last request carried besides the form, for 다시 시도. */
  const last = useRef<{ hostKey?: string; newHostKey?: boolean; start?: boolean }>({})
  /** The step as of now, for an answer that lands after a later render. */
  const current = useRef<ConnectStep>(step)
  current.current = step

  const send = async (extra: { hostKey?: string; newHostKey?: boolean; start?: boolean }): Promise<void> => {
    const id = ++requests.current
    last.current = extra
    const connecting: ConnectStep = { kind: 'connecting', id, startedAt: Date.now(), sent: extra }
    current.current = connecting
    setStep(connecting)
    let answer: Awaited<ReturnType<typeof window.api.remote.add>>
    try {
      answer = await window.api.remote.add(connectRequest(form, extra))
    } catch (e) {
      answer = { ok: false, code: 'FAILED', message: e instanceof Error ? e.message : String(e) }
    }
    const next = nextStep(current.current, id, answer, Date.now())
    current.current = next
    setStep(next)
    if (next.kind === 'done') p.onConnected()
  }
  const chosen = step.kind === 'hostKey' ? step.chosen : null
  const changed = step.kind === 'hostKey' && step.changed

  return (
    <RuntimeConnectView
      addressRef={address}
      form={form}
      step={step}
      onForm={(f) => {
        setForm(f)
        // A change to the form after a failure clears its card: it spoke of what was there before
        if (step.kind === 'failed') setStep({ kind: 'form' })
      }}
      onConnect={() => void send({})}
      onChoose={(fp) => step.kind === 'hostKey' && setStep({ ...step, chosen: fp })}
      onUseKey={() => chosen !== null && void send({ hostKey: chosen, ...(changed && { newHostKey: true }) })}
      onReviewKey={() => void send({ newHostKey: true })}
      onStart={() => void send({ ...last.current, start: true })}
      onCancel={() => {
        requests.current++
        setStep({ kind: 'form' })
      }}
      onRetry={() => void send(last.current)}
      onClose={() => {
        setForm(EMPTY_FORM)
        setStep({ kind: 'form' })
      }}
      onCopy={(text) => {
        window.api.clipboard.writeText(text)
        toast.success(t('settings.remote.newPair.copied'))
      }}
      onOpenDocs={() => void window.api.system.openExternal(INSTALL_DOCS)}
      {...(p.onOpenProjects !== undefined && {
        onOpenProjects: (runtimeId: string) => {
          setForm(EMPTY_FORM)
          setStep({ kind: 'form' })
          p.onOpenProjects?.(runtimeId)
        }
      })}
    />
  )
}
