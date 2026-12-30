import { useEffect, useState } from 'react'
import type { CompletionView } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'
import { replyNote } from '../lib/orchDoor'
import { CompletionChecks } from './CompletionChecks'

/**
 * 고른 Task 가 **왜** 완료 정책을 못 넘었는가 — 칩이 말하지 않는 나머지.
 *
 * 노드의 칩 줄은 "무엇이 몇 개 중 어디서 멈췄나" 까지만 말한다(첫 조각 U6). 그 다음 물음인 "그래서
 * 뭐가 틀렸나" 는 검사가 뱉은 출력과 리뷰어가 적은 이슈에만 있고, 그것은 스냅숏에 실리지 않는다 —
 * 스냅숏은 오케스트레이션이 바뀔 때마다 사이드바로 푸시되기 때문이다(U4). 그래서 **펼칠 때 한 번**
 * 따로 가져온다(2조각 설계 W1).
 *
 * 접힌 채로 시작한다. 이 창을 여는 사람 대부분은 무엇이 도는지를 보러 오고, 꼬리 넷이 펼쳐진 채
 * 기다리면 그래프가 화면 밖으로 밀린다.
 */
export function CompletionBlock({
  projectPath,
  runId,
  taskId,
  completed,
  recheckAt,
  runtimeId
}: {
  projectPath: string
  runId: string
  /** 고른 노드. 바뀌면 다시 가져온다 */
  taskId: string
  /** Nothing stopped it: what is here is what its checks came to, not why it failed. */
  completed: boolean
  /** Since when its checks run again (JobTask.recheckAt): what is shown is read again when that begins and when it ends */
  recheckAt?: string
  /** A paired Runtime's Task (remote runtime design Phase 6); absent for this computer's own. */
  runtimeId?: string
}): React.JSX.Element | null {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  /** undefined = 아직 안 가져왔다, null = 가져왔는데 보여 줄 것이 없다 */
  const [detail, setDetail] = useState<CompletionView | null | undefined>(undefined)
  /** 꼬리를 펼친 검사들 */
  const [tails, setTails] = useState<Set<string>>(new Set())
  /** The checks were asked to run again, and the answer is not here yet */
  const [asking, setAsking] = useState(false)
  /** Counts the asks that were answered: what may be done now is read again after each */
  const [asked, setAsked] = useState(0)

  // 노드를 바꾸면 접고 비운다 — 안 그러면 새 Task 를 열었는데 이전 Task 의 꼬리가 펼쳐진 채 남는다.
  useEffect(() => {
    setOpen(false)
    setDetail(undefined)
    setTails(new Set())
  }, [taskId])

  // 펼칠 때 한 번. 닫았다 다시 열면 다시 가져온다 — 그 사이 라운드가 한 번 더 돌았을 수 있고,
  // 낡은 꼬리를 현재형으로 보여 주는 것이 이 블록이 피해야 할 바로 그것이다.
  useEffect(() => {
    if (!open) return
    let alive = true
    void window.api.orch.completion(projectPath, runId, taskId, runtimeId).then(
      (d) => {
        if (alive) setDetail(d)
      },
      () => {
        if (alive) setDetail(null)
      }
    )
    return () => {
      alive = false
    }
  }, [open, projectPath, runId, taskId, runtimeId, recheckAt, asked])

  const recheck = async (): Promise<void> => {
    setAsking(true)
    const r = await window.api.orch
      .command(projectPath, 'tasks-recheck', { task: taskId }, runtimeId)
      .catch((e: unknown) => ({ status: 0, body: { error: e instanceof Error ? e.message : String(e) } }))
    if (r.status !== 200) toast.error(replyNote(r, t as never, t('jobs.recheck.failed', { reason: String((r.body as { error?: unknown } | null)?.error ?? r.status) })))
    setAsking(false)
    setAsked((n) => n + 1)
  }

  const toggleTail = (configId: string): void =>
    setTails((prev) => {
      const next = new Set(prev)
      if (next.has(configId)) next.delete(configId)
      else next.add(configId)
      return next
    })

  return (
    <div className="detail-completion">
      <button className="detail-completion-head" onClick={() => setOpen((p) => !p)}>
        {open ? t('jobs.completion.hide') : t(completed ? 'jobs.completion.showChecks' : 'jobs.completion.show')}
      </button>
      {open && detail === undefined && <p className="modal-hint">{t('files.editor.loading')}</p>}
      {open && detail === null && <p className="modal-hint">{t('jobs.completion.empty')}</p>}
      {open && detail !== null && detail !== undefined && (
        <>
          <CompletionChecks
            checks={detail.checks}
            tails={tails}
            onToggleTail={toggleTail}
            // main checks the link again (parseAllowedExternalUrl) before the browser opens it
            onOpenLink={(url) => void window.api.system.openExternal(url)}
            commit={detail.commit}
            recheck={detail.recheck}
            recheckFailed={detail.recheckFailed}
            asking={asking}
            onRecheck={detail.recheckMay ? () => void recheck() : undefined}
          />

          {detail.blockingIssues.length > 0 && (
            <>
              <p className="detail-completion-label">
                {t('jobs.completion.blocking', { n: detail.blockingIssues.length })}
              </p>
              <ul className="detail-completion-issues">
                {detail.blockingIssues.map((i) => (
                  <li key={i.id}>
                    <span className={`detail-completion-sev sev-${i.severity}`}>{i.severity}</span>
                    <span className="detail-completion-issue-title">{i.title}</span>
                    {i.file !== undefined && (
                      <span className="detail-completion-where">
                        {i.line !== undefined ? `${i.file}:${i.line}` : i.file}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {/* 막지 않는 이슈는 개수만 — 있다는 사실은 말한다. 리뷰어가 아무 말도 안 한 것과 다르다 */}
          {detail.otherIssueCount > 0 && (
            <p className="modal-hint">{t('jobs.completion.other', { n: detail.otherIssueCount })}</p>
          )}

          {/* 설계 G3(명세 §36·§37) — 이 Task 가 도는 동안 완료 정책 자체가 달라졌다. 막지 않고
              말하기만 한다: 정당한 수정일 수 있고, 판정은 리뷰어와 사람의 몫이다 */}
          {detail.policyChanged && (
            <p className="settings-cli-failed">{t('jobs.completion.policyChanged')}</p>
          )}

          {/* Task K fix round 1: the review of sandboxed work ran as Claude Code on Windows, with its file tools kept out of
              the login folders and its shell unrestricted (E2), as a check's "validated outside the sandbox" says */}
          {detail.reviewFileToolsOnly === true && <p className="modal-hint">{t('jobs.completion.reviewFileToolsOnly')}</p>}

          {/* 명세 §38 — 검사 설정을 건드린 파일. 리뷰어에게 넘어간 그 목록을 사람도 본다 */}
          {detail.suspiciousFiles.length > 0 && (
            <>
              <p className="detail-completion-label">{t('jobs.completion.suspicious')}</p>
              <ul className="detail-completion-files">
                {detail.suspiciousFiles.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  )
}
