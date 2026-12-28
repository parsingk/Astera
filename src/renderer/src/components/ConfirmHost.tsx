import { Fragment, useEffect, useRef, useState } from 'react'
import { Puzzle, Shield } from 'lucide-react'
import { settle, subscribe, type PendingConfirm } from '../lib/confirm'
import { useI18n } from '../i18n/I18nProvider'
import { backdropProps } from '../lib/backdrop'
import { restoreTarget } from '../lib/dialogFocus'

/** Where confirmation modals are displayed — mounted exactly once, at App's root. It only subscribes to
 *  the store (lib/confirm), so the asking side does nothing but await confirmModal(...). The cancel paths
 *  match window.confirm: ESC and a backdrop click = cancel, and since the confirm button has focus,
 *  Enter = confirm, except in one that shows a command or asks for it (cancelFocus), where Cancel has focus. */
export function ConfirmHost(): React.JSX.Element | null {
  const [pending, setPending] = useState<PendingConfirm | null>(null)
  /** 켜진 choice 의 id 들. 창이 바뀌면 초기화한다 — 남겨 두면 다음 확인 창이 앞의 선택을 물려받는다 */
  const [checked, setChecked] = useState<string[]>([])
  /** input 에 친 글. 같은 이유로 창이 바뀌면 비운다 */
  const [text, setText] = useState('')
  /** What had the focus when a confirm was asked for, noted then: once drawn, its button takes the focus (autoFocus). */
  const opener = useRef<HTMLElement | null>(null)

  useEffect(
    () =>
      subscribe((next) => {
        if (next !== null && opener.current === null) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        setPending(next)
        setChecked((next?.choices ?? []).filter((c) => c.defaultChecked).map((c) => c.id))
        setText(next?.input?.initial ?? '')
      }),
    []
  )

  useEffect(() => {
    if (!pending) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation() // keeps it from leaking to the terminal and explorer ESC handlers
      settle(false, [], undefined, true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [pending])

  // The focus goes to the confirm's button as it opens; closed, it would be left on nothing, and a keyboard's place with
  // it, whichever the answer (test matrix T17, a plugin removed by keys). What had it gets it back, once the confirm has
  // left the page and only if nothing else took it meanwhile (lib/dialogFocus.ts). One confirm replacing another keeps
  // the first one's.
  const open = pending !== null
  useEffect(() => {
    if (open) return
    const saved = opener.current
    opener.current = null
    if (saved) queueMicrotask(() => restoreTarget(saved, document.activeElement, document.body)?.focus())
  }, [open])

  if (!pending) return null

  return <ConfirmView pending={pending} checked={checked} onChecked={setChecked} text={text} onText={setText} />
}

/** The modal itself, apart from the store so it is tested as markup: title, body, choices, footer, buttons; a plugin's
 *  consent in the approved mockup's head, sections and foot. */
export function ConfirmView({
  pending,
  checked,
  onChecked,
  text = '',
  onText = () => {}
}: {
  pending: PendingConfirm
  checked: string[]
  onChecked: (update: (prev: string[]) => string[]) => void
  /** What is typed in `pending.input`, held by ConfirmHost. */
  text?: string
  onText?: (text: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
  /** A confirmation that asks for a line of text is not confirmed without one, nor with one its check refuses. */
  const problem = pending.input?.check?.(text) ?? null
  const blank = (pending.input !== undefined && text.trim() === '') || problem !== null
  /** A prompt that holds no button in the focus takes it on its box: React's autoFocus moves it to a button or a field
   *  only, and the panel that opened a plugin's prompt would keep it, Escape going to the panel. */
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (pending.focusNone === true) box.current?.focus()
  }, [pending])
  const confirm = (): void => {
    if (!blank) settle(true, checked, pending.input !== undefined ? text : undefined)
  }
  const choiceRows = pending.choices?.map((c, i) => {
    // A group's name is drawn once, above its first choice, with a rule before every group but the first
    const startsGroup = c.group !== undefined && (i === 0 || pending.choices?.[i - 1]?.group !== c.group)
    return (
      <Fragment key={c.id}>
        {startsGroup && i > 0 && <hr className="confirm-choices-rule" />}
        {startsGroup && <span className="confirm-choices-group">{c.group}</span>}
        <label className="check-small">
          <input
            type="checkbox"
            checked={checked.includes(c.id)}
            onChange={(e) =>
              onChecked((prev) =>
                e.target.checked ? [...prev, c.id] : prev.filter((x) => x !== c.id)
              )
            }
          />
          <span>
            {c.label}
            {c.hint && <span className="confirm-choice-hint">{c.hint}</span>}
          </span>
        </label>
      </Fragment>
    )
  })
  /* A confirmation that shows a command can open without a click (a plugin job asking, Claude plugin sharing §5.4),
     so Cancel has focus there and a stray Enter does not run the command; so does a confirm that loses work */
  const buttons = (
    <div className="row right">
      <button type="button" autoFocus={(pending.code !== undefined || pending.cancelFocus === true) && pending.input === undefined && pending.focusNone !== true} onClick={() => settle(false)}>
        {pending.cancelLabel ?? t('common.cancel')}
      </button>
      <button className="primary" type="button" disabled={blank} autoFocus={pending.code === undefined && pending.cancelFocus !== true && pending.input === undefined && pending.focusNone !== true} onClick={confirm}>
        {pending.confirmLabel ?? t('common.confirm')}
      </button>
    </div>
  )
  const consent = pending.consent
  if (consent !== undefined) {
    const notice = pending.notice
    return (
      <div className="modal-backdrop" {...backdropProps(() => settle(false, [], undefined, true))}>
        <div ref={box} className="modal confirm-modal confirm-consent" onClick={(e) => e.stopPropagation()} {...(pending.focusNone === true ? { tabIndex: -1 } : {})}>
          <div className="consent-head">
            <span className="plugin-tile" aria-hidden="true">
              <Puzzle size={16} />
            </span>
            <div className="consent-head-text">
              <h2>{pending.title}</h2>
              <p className="consent-meta">{consent.meta}</p>
            </div>
          </div>
          <div className="consent-body">
            {pending.body !== '' && <p className="confirm-text consent-lines">{pending.body}</p>}
            {notice !== undefined && (
              <section className="consent-section">
                <h3 className={`consent-heading${notice.tone === 'plain' ? '' : ' warn'}`}>{notice.title}</h3>
                {notice.items.map((it, i) => (
                  <div key={i} className="consent-card">
                    <div className="consent-agent">
                      {it.icon}
                      <span className="consent-agent-name">{it.label}</span>
                      {it.meta !== undefined && <span className="consent-agent-meta">{it.meta}</span>}
                    </div>
                    {it.rows !== undefined && it.rows.length > 0 && (
                      <dl className="consent-rows">
                        {it.rows.map((r, j) => (
                          <Fragment key={j}>
                            <dt>{r.label}</dt>
                            <dd {...(r.gone === true ? { className: 'gone' } : {})}>
                              {r.code === true ? <code className="consent-code">{r.value}</code> : <span>{r.value}</span>}
                              {r.note !== undefined && <span className="consent-note">{r.note}</span>}
                            </dd>
                          </Fragment>
                        ))}
                      </dl>
                    )}
                  </div>
                ))}
              </section>
            )}
            <section className="consent-section">
              <h3 className="consent-heading">{consent.choicesTitle}</h3>
              <div className="consent-card consent-choices">{choiceRows !== undefined && choiceRows.length > 0 ? choiceRows : <span className="consent-empty">{consent.empty}</span>}</div>
            </section>
          </div>
          <div className="consent-foot">
            <span className="consent-trust" title={consent.trust.full}>
              <Shield size={13} aria-hidden="true" />
              {consent.trust.short}
            </span>
            {buttons}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="modal-backdrop" {...backdropProps(() => settle(false, [], undefined, true))}>
      <div ref={box} className="modal confirm-modal" onClick={(e) => e.stopPropagation()} {...(pending.focusNone === true ? { tabIndex: -1 } : {})}>
        <h2>{pending.title}</h2>
        <p className="confirm-text confirm-body">{pending.body}</p>
        {pending.code !== undefined && <pre className="confirm-code">{pending.code}</pre>}
        {pending.notice !== undefined && (
          <div className={`confirm-notice${pending.notice.tone === 'plain' ? ' plain' : ''}`}>
            <strong className="confirm-notice-title">{pending.notice.title}</strong>
            {pending.notice.hint !== undefined && <p className="confirm-notice-hint">{pending.notice.hint}</p>}
            <ul>
              {pending.notice.items.map((it, i) => (
                <li key={i}>
                  <div className="confirm-notice-head">
                    {it.icon}
                    <span>{it.label}</span>
                    {it.meta !== undefined && <span className="confirm-notice-meta">{it.meta}</span>}
                  </div>
                  {it.rows !== undefined && it.rows.length > 0 && (
                    <dl className="confirm-notice-rows">
                      {it.rows.map((r, j) => (
                        <Fragment key={j}>
                          <dt>{r.label}</dt>
                          <dd {...(r.gone === true ? { className: 'gone' } : {})}>
                            {r.code === true ? <code>{r.value}</code> : <span>{r.value}</span>}
                            {r.note !== undefined && <span className="confirm-notice-meta">{r.note}</span>}
                          </dd>
                        </Fragment>
                      ))}
                    </dl>
                  )}
                </li>
              ))}
            </ul>
            {pending.notice.note !== undefined && <p className="confirm-notice-note">{pending.notice.note}</p>}
          </div>
        )}
        {pending.input !== undefined && (
          <label className="field">
            <span>{pending.input.label}</span>
            <input
              className="confirm-input"
              type={pending.input.secret ? 'password' : 'text'}
              autoComplete={pending.input.secret ? 'off' : undefined}
              spellCheck={pending.input.secret ? false : undefined}
              autoFocus
              value={text}
              maxLength={pending.input.maxLength}
              onChange={(e) => onText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                confirm()
              }}
            />
            {problem !== null && <span className="confirm-check">{problem}</span>}
          </label>
        )}
        {/* 곁가지 선택. 되돌릴 수 없는 동작에 딸린 결정을 이 자리에서 받는다 — 확인 창을 닫고 다른
            곳에서 다시 묻게 하면 사람이 무엇을 고른 채로 지웠는지 알 수 없다 */}
        {pending.choices && pending.choices.length > 0 && <div className="confirm-choices">{choiceRows}</div>}
        {/* Read last, after the choices: a git question's line of the agent sessions in its folder */}
        {pending.footer !== undefined && pending.footer !== '' && <p className="confirm-text confirm-body">{pending.footer}</p>}
        {buttons}
      </div>
    </div>
  )
}
