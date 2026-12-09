// The commit box under the uncommitted lists (git panel design §7): the message (its first line the subject), 마지막
// 커밋 수정 (amend: fills a blank box with the last message and warns when that commit is already on its upstream), and
// 커밋. The message goes to `git commit -F` through main; hooks run as git runs them, and a refusal shows git's output.
// 커밋 후 바로 push (G3, design §8) pushes the current branch once the commit went through.
import { useEffect, useRef, useState } from 'react'
import type { GitAmendInfo, GitPushRequest, GitWriteReply } from '../../../../core/git/panelTypes'
import { getDraft, setDraft } from '../../lib/commitDraft'
import { confirmModal } from '../../lib/confirm'
import { modKey } from '../../lib/platformKeys'
import { thrownWrite } from '../../lib/gitWriteFailure'
import { useI18n } from '../../i18n/I18nProvider'
import { GitWriteError } from './GitWriteError'

type Failed = Extract<GitWriteReply, { ok: false }>

/** A message that is not blank, nothing running, and something staged or the last commit amended. */
export function canCommit(a: { message: string; amend: boolean; staged: number; running: boolean }): boolean {
  return a.message.trim() !== '' && !a.running && (a.staged > 0 || a.amend)
}

/** Whether amending asks first (design §11.3): when the last commit is on its upstream, and when git could not say. */
export function amendQuestion(info: GitAmendInfo | null): { upstream: string } | 'unknown' | null {
  if (info === null) return 'unknown'
  return info.pushed ? { upstream: info.upstream ?? '' } : null
}

const PUSH_AFTER_KEY = 'astera.git.pushAfterCommit'
const savedPushAfter = (): boolean => {
  try {
    return localStorage.getItem(PUSH_AFTER_KEY) === 'true'
  } catch {
    return false
  }
}

/** The box after a commit: emptied, unless the person typed on while it ran (a slow hook). */
export function messageAfterCommit(committed: string, now: string): string {
  return now === committed ? '' : now
}

export function CommitBox({
  root,
  staged,
  headless,
  running,
  focusAsk,
  pushAfter,
  onWritten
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
  /** Where 커밋 후 바로 push sends the current branch; null on a detached HEAD or with no remote (the box is off). */
  pushAfter: GitPushRequest | null
  /** After every commit, whatever git answered: the panel reads again (design §12). */
  onWritten: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [message, setMessage] = useState(() => getDraft(root))
  const messageRef = useRef(message)
  messageRef.current = message
  const [amend, setAmend] = useState(false)
  const [info, setInfo] = useState<GitAmendInfo | null>(null)
  const [committing, setCommitting] = useState(false)
  const [pushOn, setPushOn] = useState(savedPushAfter)
  const togglePush = (on: boolean): void => {
    setPushOn(on)
    try {
      localStorage.setItem(PUSH_AFTER_KEY, String(on))
    } catch {
      // the choice just is not remembered
    }
  }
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
  /** The push after a commit. Refused, it shows in the box, and 다시 시도 pushes again: the commit is already made. */
  const pushNow = async (req: GitPushRequest): Promise<void> => {
    setCommitting(true)
    const answer = await window.api.gitPanel.push(root, req).catch(thrownWrite)
    setCommitting(false)
    onWritten()
    if (!answer.ok) setFailure({ reply: answer, again: () => void pushNow(req) })
  }
  const run = async (text: string, withAmend: boolean): Promise<void> => {
    if (text.trim() === '') return
    setCommitting(true)
    setFailure(null)
    const answer = await window.api.gitPanel.commit(root, { message: text, amend: withAmend }).catch(thrownWrite)
    setCommitting(false)
    onWritten()
    if (!answer.ok) {
      // 다시 시도 commits what the box holds then: the person may have fixed the message the hook refused
      setFailure({ reply: answer, again: () => void run(messageRef.current, withAmend) })
      return
    }
    write(messageAfterCommit(text, messageRef.current))
    setAmend(false)
    setInfo(null)
    if (pushOn && pushAfter !== null) await pushNow(pushAfter)
  }
  const busy = running || committing
  const ready = canCommit({ message, amend, staged, running: busy })
  /** A press while the amend question is being read or asked is the same press. */
  const asking = useRef(false)
  const commit = async (): Promise<void> => {
    if (!ready || asking.current) return
    asking.current = true
    try {
      if (amend) {
        // Read again rather than trust what ticking the box read: that answer may not have come yet, may have failed,
        // or a push from a terminal may have come since
        const fresh = await window.api.gitPanel.amendInfo(root).catch(() => null)
        setInfo(fresh)
        const ask = amendQuestion(fresh)
        if (ask !== null) {
          const ok = await confirmModal({
            title: t('git.commit.amendTitle'),
            body: ask === 'unknown' ? t('git.commit.amendUnknownBody') : t('git.commit.amendBody', { upstream: ask.upstream }),
            confirmLabel: t('git.commit.amendConfirm')
          })
          if (!ok) return
        }
      }
      await run(messageRef.current, amend)
    } finally {
      asking.current = false
    }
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
      <div className="git-commit-opts">
        <label className="git-commit-amend">
          <input type="checkbox" checked={amend} disabled={headless || busy} onChange={(e) => toggleAmend(e.target.checked)} />
          {t('git.commit.amend')}
        </label>
        <label className="git-commit-amend">
          <input type="checkbox" checked={pushOn && pushAfter !== null} disabled={pushAfter === null || busy} onChange={(e) => togglePush(e.target.checked)} />
          {t('git.commit.pushAfter')}
        </label>
      </div>
      <div className="git-commit-row">
        <span className="git-spacer" />
        <span className="git-commit-hint">{t('git.commit.shortcut', { mod: modKey() })}</span>
        <button type="button" className="primary git-commit-btn" disabled={!ready} onClick={() => void commit()}>
          {committing ? t('git.write.running.commit') : t('git.commit.button')}
        </button>
      </div>
    </div>
  )
}
