// The commit box under the uncommitted lists (git panel design §7): the message (its first line the subject), 마지막
// 커밋 수정 (amend: fills a blank box with the last message and warns when that commit is already on its upstream), and
// 커밋. The message goes to `git commit -F` through main; hooks run as git runs them, and a refusal shows git's output.
// 커밋 후 바로 push (G3, design §8) has the panel push the current branch once the commit went through, so the push's
// refusal and its 다시 시도 stay when this box goes (the last staged file committed). An amended commit that may be on its
// upstream is not pushed: the push would be refused, and replacing it there is the Push dialog's force push.
// The box takes its commit and amend calls (server Git writes, design Part 2): the local panel gives it main's, the server
// Git view the server's, where no push follows (no onPush), a commit that cannot go says why (`blocked`) and a failure is
// the view's to show (`onFailed`).
import { useEffect, useRef, useState } from 'react'
import type { GitAmendInfo, GitPushRequest, GitWriteReply } from '../../../../core/git/panelTypes'
import { getDraft, setDraft } from '../../lib/commitDraft'
import { confirmModal } from '../../lib/confirm'
import { modKey } from '../../lib/platformKeys'
import { thrownWrite } from '../../lib/gitWriteFailure'
import { toast } from '../../lib/toast'
import { useI18n } from '../../i18n/I18nProvider'
import { GitWriteError } from './GitWriteError'

type Failed = Extract<GitWriteReply, { ok: false }>

/** A message that is not blank, nothing running, and something staged or the last commit amended. */
export function canCommit(a: { message: string; amend: boolean; staged: number; running: boolean; merging?: boolean }): boolean {
  return a.message.trim() !== '' && !a.running && (a.staged > 0 || a.amend || a.merging === true)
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

/** Where the push after a commit goes: nowhere when the box has no target, or when the commit amends one that is on its
 *  upstream or that git could not say about (read at commit time). */
export function pushAfterTarget(req: GitPushRequest | null, amend: boolean, info: GitAmendInfo | null): GitPushRequest | null {
  if (req === null) return null
  return amend && (info === null || info.pushed) ? null : req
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
  onPush,
  onWritten,
  commit: commitCall,
  amendInfo,
  blocked = null,
  merging = false,
  onFailed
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
  /** The push after a commit, run as the panel's own write. Absent: no 커밋 후 바로 push at all. */
  onPush?: (req: GitPushRequest) => Promise<void>
  /** After every commit, whatever git answered: the panel reads again (design §12). */
  onWritten: () => void
  /** The commit itself, the local panel's through main or the server's. A throw reads as a failed write. */
  commit: (req: { message: string; amend: boolean }) => Promise<GitWriteReply>
  /** The last commit for an amend; null when git could not say. */
  amendInfo: () => Promise<GitAmendInfo | null>
  /** Why no commit can go now, in one line over the button, which is off; null or absent: nothing stops it. */
  blocked?: string | null
  /** A merge with no conflict left waits for its commit, which git takes with nothing staged. */
  merging?: boolean
  /** A failed commit, shown by the caller instead of this box's own line. */
  onFailed?: (reply: Failed) => void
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
  /** Which tick an amend answer belongs to: one that comes after an untick, a new tick or a commit is not used. */
  const amendAsk = useRef(0)
  const toggleAmend = (on: boolean): void => {
    const n = ++amendAsk.current
    setAmend(on)
    setInfo(null)
    if (!on) return
    void amendInfo().then(
      (i) => {
        if (amendAsk.current !== n) return
        setInfo(i)
        if (i !== null && messageRef.current.trim() === '') write(i.message)
      },
      () => undefined
    )
  }
  const run = async (text: string, withAmend: boolean, push: boolean): Promise<void> => {
    if (text.trim() === '') return
    setCommitting(true)
    setFailure(null)
    const answer = await commitCall({ message: text, amend: withAmend }).catch(thrownWrite)
    setCommitting(false)
    onWritten()
    if (!answer.ok) {
      if (onFailed) {
        onFailed(answer)
        return
      }
      // 다시 시도 commits what the box holds then: the person may have fixed the message the hook refused
      setFailure({ reply: answer, again: () => void run(messageRef.current, withAmend, push) })
      return
    }
    write(messageAfterCommit(text, messageRef.current))
    amendAsk.current++
    setAmend(false)
    setInfo(null)
    if (push && pushAfter !== null && onPush) await onPush(pushAfter)
  }
  const busy = running || committing
  const ready = blocked === null && canCommit({ message, amend, staged, running: busy, merging })
  /** A press while the amend question is being read or asked is the same press. */
  const asking = useRef(false)
  const commit = async (): Promise<void> => {
    if (!ready || asking.current) return
    asking.current = true
    try {
      let fresh: GitAmendInfo | null = null
      if (amend) {
        // Read again rather than trust what ticking the box read: that answer may not have come yet, may have failed,
        // or a push from a terminal may have come since
        fresh = await amendInfo().catch(() => null)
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
      const push = pushOn && pushAfter !== null && onPush !== undefined
      const target = push ? pushAfterTarget(pushAfter, amend, fresh) : null
      if (push && target === null) toast.info(t('git.commit.pushSkipped'))
      await run(messageRef.current, amend, target !== null)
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
        {onPush && (
          <label className="git-commit-amend">
            <input type="checkbox" checked={pushOn && pushAfter !== null} disabled={pushAfter === null || busy} onChange={(e) => togglePush(e.target.checked)} />
            {t('git.commit.pushAfter')}
          </label>
        )}
      </div>
      {blocked !== null && <p className="git-commit-warn git-commit-blocked">{blocked}</p>}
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
