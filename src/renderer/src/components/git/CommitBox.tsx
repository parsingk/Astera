// The commit box under the uncommitted lists (git panel design §7): the message (its first line the subject), 마지막
// 커밋 수정 (amend: fills a blank box with the last message and warns when that commit is already on its upstream), and
// 커밋. The message goes to `git commit -F` through main; hooks run as git runs them, and a refusal shows git's output.
import { useEffect, useRef, useState } from 'react'
import type { GitAmendInfo, GitWriteReply } from '../../../../core/git/panelTypes'
import { getDraft, setDraft } from '../../lib/commitDraft'
import { confirmModal } from '../../lib/confirm'
import { useI18n } from '../../i18n/I18nProvider'
import { GitWriteError } from './GitWriteError'

type Failed = Extract<GitWriteReply, { ok: false }>

/** A message that is not blank, nothing running, and something staged or the last commit amended. */
export function canCommit(a: { message: string; amend: boolean; staged: number; running: boolean }): boolean {
  return a.message.trim() !== '' && !a.running && (a.staged > 0 || a.amend)
}

export function CommitBox({
  root,
  staged,
  headless,
  running,
  focusAsk,
  onCommitted
}: {
  root: string
  /** How many files are staged. */
  staged: number
  /** No commit yet: nothing to amend. */
  headless: boolean
  /** A write for this repository runs (from any tab). */
  running: boolean
  /** A new value focuses the message box (the toolbar's 커밋). */
  focusAsk: number
  onCommitted: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [message, setMessage] = useState(() => getDraft(root))
  const messageRef = useRef(message)
  messageRef.current = message
  const [amend, setAmend] = useState(false)
  const [info, setInfo] = useState<GitAmendInfo | null>(null)
  const [committing, setCommitting] = useState(false)
  const [failure, setFailure] = useState<{ reply: Failed; again: () => void } | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)

  // The value it mounted with is not a press: the box may mount because of the press, which comes again a frame later
  const seenAsk = useRef(focusAsk)
  useEffect(() => {
    if (focusAsk !== seenAsk.current) area.current?.focus()
    seenAsk.current = focusAsk
  }, [focusAsk])

  const write = (text: string): void => {
    setMessage(text)
    setDraft(root, text)
  }
  const toggleAmend = (on: boolean): void => {
    setAmend(on)
    setInfo(null)
    if (!on) return
    void window.api.gitPanel.amendInfo(root).then(
      (i) => {
        setInfo(i)
        if (i !== null && messageRef.current.trim() === '') write(i.message)
      },
      () => undefined
    )
  }
  const run = async (text: string, withAmend: boolean): Promise<void> => {
    setCommitting(true)
    setFailure(null)
    const answer = await window.api.gitPanel
      .commit(root, { message: text, amend: withAmend })
      .catch((e: unknown): GitWriteReply => ({ ok: false, reason: 'failed', output: e instanceof Error ? e.message : String(e) }))
    setCommitting(false)
    if (!answer.ok) {
      setFailure({ reply: answer, again: () => void run(text, withAmend) })
      return
    }
    write('')
    setAmend(false)
    setInfo(null)
    onCommitted()
  }
  const busy = running || committing
  const ready = canCommit({ message, amend, staged, running: busy })
  const commit = async (): Promise<void> => {
    if (!ready) return
    if (amend && info?.pushed) {
      const ok = await confirmModal({
        title: t('git.commit.amendTitle'),
        body: t('git.commit.amendBody', { upstream: info.upstream ?? '' }),
        confirmLabel: t('git.commit.amendConfirm')
      })
      if (!ok) return
    }
    await run(message, amend)
  }

  return (
    <div className="git-commit">
      {failure && <GitWriteError reply={failure.reply} onRetry={failure.again} onDismiss={() => setFailure(null)} />}
      <textarea
        ref={area}
        className="git-commit-text"
        placeholder={t('git.commit.placeholder')}
        value={message}
        spellCheck={false}
        onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            void commit()
          }
        }}
      />
      {amend && info?.pushed && <p className="git-commit-warn">{t('git.commit.pushed', { upstream: info.upstream ?? '' })}</p>}
      <div className="git-commit-row">
        <label className="git-commit-amend">
          <input type="checkbox" checked={amend} disabled={headless || busy} onChange={(e) => toggleAmend(e.target.checked)} />
          {t('git.commit.amend')}
        </label>
        <span className="git-spacer" />
        <span className="git-commit-hint">{t('git.commit.shortcut')}</span>
        <button type="button" className="primary git-commit-btn" disabled={!ready} onClick={() => void commit()}>
          {committing ? t('git.write.running.commit') : t('git.commit.button')}
        </button>
      </div>
    </div>
  )
}
