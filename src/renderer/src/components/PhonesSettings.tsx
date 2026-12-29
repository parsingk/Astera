// Settings › Phones (Mobile M1 design §5, §11): whether phones may connect to this computer and at which address, the paired
// phones with what each may do and see, and pairing one more. What each control does is the Host's (host/phoneAdmin.ts);
// the sentences are phonesText.ts's.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, Smartphone } from 'lucide-react'
import type { PhoneGrant } from '../../../core/remote/phoneGrant'
import type { PhoneRow } from '../../../core/remote/phoneStatus'
import type { PhonesApi } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { confirmModal } from '../lib/confirm'
import { toast } from '../lib/toast'
import { PhoneActions, PhoneNamesOnly, PhoneProjects } from './PhoneGrantFields'
import { PhonePairDialog } from './PhonePairDialog'
import { addedLine, failureText, seenLine, summaryLine } from './phonesText'
import { addressLabel } from './remoteRuntimesText'
import { Select } from './Select'

type Answer = Awaited<ReturnType<PhonesApi['status']>>

/** The page after a read. One failed read (a Host restarting, a slow moment) does not take away a pairing under way, whose
 *  window is part of the page. */
export const nextAnswer = (was: Answer | null, got: Answer, pairing: boolean): Answer => (pairing && !got.ok && was?.ok ? was : got)

/** How often the page asks who is connected. Nothing tells it, and the answer comes from this computer. */
const EVERY_MS = 3000

export function PhoneCard({
  phone,
  projects,
  open,
  now,
  onOpen,
  onGrant,
  onRemove
}: {
  phone: PhoneRow
  projects: ReadonlyArray<{ id: string; name: string }>
  open: boolean
  now: number
  onOpen(): void
  onGrant(change: Partial<PhoneGrant>): void
  onRemove(): void
}): React.JSX.Element {
  const { t, lang } = useI18n()
  const { grant } = phone
  return (
    <div className="phone-card">
      <button className="phone-card-head" aria-expanded={open} onClick={onOpen}>
        <span className="phone-card-icon">
          <Smartphone size={18} aria-hidden="true" />
        </span>
        <span className="phone-card-text">
          <strong>{phone.name}</strong>
          <span className="settings-hint">{summaryLine(phone, projects, t)}</span>
        </span>
        <span className={`phone-card-seen ${phone.connected ? 'is-here' : ''}`}>{seenLine(phone, now, lang, t)}</span>
        <ChevronDown size={16} className="phone-card-caret" aria-hidden="true" />
      </button>
      {open && (
        <>
          <div className="phone-grant">
            <section>
              <h3>{t('settings.phones.can')}</h3>
              <PhoneActions actions={grant.actions} onChange={(actions) => onGrant({ actions })} />
            </section>
            <section>
              <h3>{t('settings.phones.see')}</h3>
              <PhoneProjects projects={projects} chosen={grant.projects} keepOne onChange={(chosen) => onGrant({ projects: chosen })} />
              <PhoneNamesOnly on={grant.namesOnly} onChange={(namesOnly) => onGrant({ namesOnly })} />
            </section>
          </div>
          <div className="phone-card-foot">
            <span className="settings-hint">{addedLine(phone, now, lang, t)}</span>
            <button className="phone-remove" onClick={onRemove}>
              {t('settings.phones.remove')}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

export function PhonesSettings(): React.JSX.Element {
  const { t } = useI18n()
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [openId, setOpenId] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  const [pairing, setPairing] = useState(false)
  const pairingNow = useRef(pairing)
  pairingNow.current = pairing
  /** Which read is the latest. A change counts as one: an answer asked for before it would put the switch back. */
  const reads = useRef(0)

  const reload = useCallback(async (): Promise<void> => {
    const mine = ++reads.current
    const r = await window.api.phones.status().catch((err: unknown): Answer => ({ ok: false, code: 'FAILED', message: String(err) }))
    if (mine !== reads.current) return
    setAnswer((was) => nextAnswer(was, r, pairingNow.current))
    setNow(Date.now())
  }, [])
  /** Changes on their way. Until the last one is answered, nothing is read: it would show the later ones as not made. */
  const changing = useRef(0)
  useEffect(() => {
    void reload()
    const every = setInterval(() => {
      if (document.visibilityState === 'visible' && changing.current === 0) void reload()
    }, EVERY_MS)
    return () => {
      clearInterval(every)
      reads.current++
    }
  }, [reload])

  /** Changes go one after another: two at once would each send the rest as it was before the other. */
  const turn = useRef<Promise<unknown>>(Promise.resolve())
  const changeGrant = (id: string, change: Partial<PhoneGrant>): void => {
    reads.current++
    changing.current++
    setAnswer((a) => (a?.ok ? { ok: true, body: { ...a.body, phones: a.body.phones.map((p) => (p.id === id ? { ...p, grant: { ...p.grant, ...change } } : p)) } } : a))
    turn.current = turn.current
      .then(() => window.api.phones.set(id, { grant: change }))
      .then((r) => {
        if (!r.ok) toast.error(failureText(r, t))
      })
      .catch((err: unknown) => toast.error(String(err)))
      .then(() => {
        if (--changing.current === 0) void reload()
      })
  }

  const connect = async (work: () => ReturnType<PhonesApi['on']>): Promise<void> => {
    if (switching) return
    setSwitching(true)
    const r = await work()
    setSwitching(false)
    if (!r.ok) toast.error(failureText(r, t))
    await reload()
  }

  const remove = async (p: PhoneRow): Promise<void> => {
    const sure = await confirmModal({ title: t('settings.phones.remove.title', { name: p.name }), body: t('settings.phones.remove.body'), confirmLabel: t('settings.phones.remove') })
    if (!sure) return
    const r = await window.api.phones.revoke(p.id)
    if (r.ok) toast.success(t('settings.phones.removed', { name: p.name }))
    else toast.error(failureText(r, t))
    await reload()
  }

  if (answer === null) return <div className="settings-stack" />
  if (!answer.ok) return <p className="settings-hint is-warning">{answer.code === 'HOST_NOT_RUNNING' ? t('settings.remote.thisMachine.unknown') : failureText(answer, t)}</p>
  const s = answer.body
  const gateway = s.gateway
  return (
    <div className="settings-stack">
      <div className="settings-group">
        <label className="settings-row">
          <span>{t('settings.phones.allow')}</span>
          <input type="checkbox" role="switch" className="plugin-switch" checked={s.on} disabled={switching} onChange={(e) => void connect(e.target.checked ? () => window.api.phones.on() : window.api.phones.off)} />
        </label>
        {s.on && (
          <div className="settings-row phone-address">
            <span>{t('settings.remote.start.address')}</span>
            <Select
              className="settings-gen-select"
              ariaLabel={t('settings.remote.start.address')}
              value={s.listen}
              onChange={(listen) => void connect(() => window.api.phones.on(listen))}
              // An address this computer has no more is still where it listens: shown, so another can be chosen
              items={[...(s.addresses.some((a) => a.address === s.listen) ? [] : [{ value: s.listen, label: s.listen }]), ...s.addresses.map((a) => ({ value: a.address, label: addressLabel({ ...a, local: false }, t as never) }))]}
            />
          </div>
        )}
        {s.on && gateway.state === 'failed' && <p className="settings-hint is-warning">{t('settings.remote.control.gatewayFailed', { code: gateway.code })}</p>}
      </div>

      <div className="settings-group">
        <div className="settings-row">
          <span>{s.phones.length === 0 ? t('settings.phones.none') : t('settings.phones.count', { n: s.phones.length })}</span>
          <button className="primary" disabled={!s.on || gateway.state !== 'ready'} onClick={() => setPairing(true)}>
            {t('settings.phones.add')}
          </button>
        </div>
        {s.unsaved.length > 0 && <p className="settings-hint is-warning">{t('settings.phones.unsaved')}</p>}
        {s.phones.map((p) => (
          <PhoneCard
            key={p.id}
            phone={p}
            projects={s.projects}
            open={openId === p.id}
            now={now}
            onOpen={() => setOpenId((cur) => (cur === p.id ? null : p.id))}
            onGrant={(change) => changeGrant(p.id, change)}
            onRemove={() => void remove(p)}
          />
        ))}
      </div>

      {pairing && (
        <PhonePairDialog
          projects={s.projects}
          onClose={() => setPairing(false)}
          onPaired={(name) => {
            setPairing(false)
            toast.success(t('settings.phones.paired', { name }))
            void reload()
          }}
        />
      )}
    </div>
  )
}
