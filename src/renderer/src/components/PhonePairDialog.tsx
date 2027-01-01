// 모바일 기기 추가 (Mobile M1 design §6): the QR code, then the phone that read it with the number both show, and what it may do.
// Closing the window at any point takes the code back, and tells a phone that asks no.
import { useEffect, useRef, useState } from 'react'
import { Smartphone } from 'lucide-react'
import type { PhoneAction, PhoneGrant } from '../../../core/remote/phoneGrant'
import type { PhoneProject } from '../../../core/remote/phoneStatus'
import { useI18n } from '../i18n/I18nProvider'
import { backdropProps } from '../lib/backdrop'
import { useDialogFocus } from '../lib/dialogFocus'
import { startPairing, type PairStep } from '../lib/phonePairing'
import { toast } from '../lib/toast'
import { PhoneActions, PhoneProjects } from './PhoneGrantFields'
import { PhoneQr } from './PhoneQr'
import { digitsShown, failureText, timeLeft } from './phonesText'

type Projects = readonly PhoneProject[]

/** The code, how to use it, and how long it lasts. */
export function PairCode({ step, now, text, onText }: { step: Extract<PairStep, { at: 'code' }>; now: number; text: boolean; onText(): void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <>
      <div className="phone-pair-code">
        <PhoneQr text={step.text} label={t('settings.phones.pair.qr')} />
        <ol className="phone-pair-steps">
          <li>{t('settings.phones.pair.open')}</li>
          <li>{t('settings.phones.pair.scan')}</li>
          <li>{t('settings.phones.pair.compare')}</li>
        </ol>
      </div>
      <div className="phone-pair-line">
        <span className="settings-hint">{t('settings.phones.pair.left', { time: timeLeft(step.expiresAt, now) })}</span>
        {!text && <button onClick={onText}>{t('settings.phones.pair.show')}</button>}
      </div>
      {text && (
        <div className="remote-actions">
          <input className="settings-gen-input remote-actions-grow" readOnly value={step.text} aria-label={t('settings.phones.pair.show')} spellCheck={false} onFocus={(e) => e.target.select()} />
          <button
            className="settings-gen-refresh"
            onClick={() => {
              window.api.clipboard.writeText(step.text)
              toast.success(t('settings.remote.newPair.copied'))
            }}
          >
            {t('settings.remote.newPair.copy')}
          </button>
        </div>
      )}
    </>
  )
}

/** The phone that asks. Everything is off and nothing chosen until the person says so. */
export function PairAsk({
  step,
  projects,
  busy,
  onAccept,
  onClose
}: {
  step: Extract<PairStep, { at: 'asked' }>
  projects: Projects
  busy: boolean
  onAccept(grant: PhoneGrant): void
  onClose(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [actions, setActions] = useState<PhoneAction[]>([])
  const [chosen, setChosen] = useState<string[]>([])
  return (
    <>
      <h2>{t('settings.phones.ask.title')}</h2>
      <div className="phone-ask-who">
        <Smartphone size={24} aria-hidden="true" />
        <span className="phone-ask-name">
          <strong>{step.name}</strong>
          <span className="settings-hint">{t('settings.phones.ask.same')}</span>
        </span>
        <span className="phone-digits">{digitsShown(step.digits)}</span>
      </div>
      <div className="phone-grant">
        <section>
          <h3>{t('settings.phones.ask.allow')}</h3>
          <PhoneActions actions={actions} onChange={setActions} />
        </section>
        <section>
          <h3>{t('settings.phones.see')}</h3>
          <PhoneProjects projects={projects} chosen={chosen} onChange={setChosen} />
        </section>
      </div>
      <div className="row right phone-pair-foot">
        {projects.length > 0 && chosen.length === 0 && <span className="settings-hint">{t('settings.phones.see.last')}</span>}
        <button onClick={onClose}>{t('common.cancel')}</button>
        <button className="primary" disabled={busy || chosen.length === 0} onClick={() => onAccept({ actions, projects: chosen, namesOnly: false })}>
          {t('settings.remote.connect.button')}
        </button>
      </div>
    </>
  )
}

export function PhonePairDialog({ projects, onPaired, onClose }: { projects: Projects; onPaired(name: string): void; onClose(): void }): React.JSX.Element {
  const { t } = useI18n()
  const [step, setStep] = useState<PairStep>({ at: 'making' })
  /** Counts the codes made in this window: 새 QR 코드 asks for one more. */
  const [turn, setTurn] = useState(0)
  const [text, setText] = useState(false)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: () => null, onClose })
  useEffect(() => {
    setText(false)
    const pairing = startPairing(window.api.phones, setStep)
    return () => pairing.stop()
  }, [turn])
  useEffect(() => {
    const every = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(every)
  }, [])

  const accept = async (asked: Extract<PairStep, { at: 'asked' }>, grant: PhoneGrant): Promise<void> => {
    setBusy(true)
    const r = await window.api.phones
      .answer({ id: asked.id, digits: asked.digits, accept: true, grant })
      .catch((err: unknown) => ({ ok: false as const, code: 'FAILED', message: String(err) }))
    setBusy(false)
    if (r.ok) return onPaired(r.body.phone?.name ?? asked.name)
    if (r.code === 'PHONE_LEFT' || r.code === 'PHONE_NOT_ASKED') setStep({ at: 'ended', why: 'left' })
    else toast.error(failureText(r, t))
  }

  return (
    <div className="modal-backdrop" {...backdropProps(onClose)}>
      <div ref={box} className="modal phone-pair" role="dialog" aria-modal="true" aria-label={t(step.at === 'asked' ? 'settings.phones.ask.title' : 'settings.phones.add')} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        {step.at === 'asked' ? (
          <PairAsk key={step.id} step={step} projects={projects} busy={busy} onAccept={(grant) => void accept(step, grant)} onClose={onClose} />
        ) : (
          <>
            <h2>{t('settings.phones.add')}</h2>
            {step.at === 'making' && <p className="settings-hint">{t('settings.phones.pair.making')}</p>}
            {step.at === 'code' && <PairCode step={step} now={now} text={text} onText={() => setText(true)} />}
            {step.at === 'ended' && <p>{t(step.why === 'left' ? 'settings.phones.pair.gone' : 'settings.phones.pair.over')}</p>}
            {step.at === 'failed' && <p className="settings-hint is-warning">{failureText(step, t)}</p>}
            <div className="row right phone-pair-foot">
              <button onClick={onClose}>{t('common.cancel')}</button>
              {(step.at === 'ended' || step.at === 'failed') && (
                <button className="primary" onClick={() => setTurn((n) => n + 1)}>
                  {t('settings.phones.pair.again')}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
