import { taskTitleOf } from './checkText'
import { useEffect, useState } from 'react'
import type { Account, JobTask } from '../../../core/types'
import { providerOf } from '../../../core/providers/meta'
import { useI18n } from '../i18n/I18nProvider'
import { formFailure, type OrchDoor } from '../lib/orchDoor'
import { AccountSelect } from './AccountSelect'
import { AgentProfileField } from './AgentProfileField'
import { useAgentProfiles } from '../lib/agentProfiles'
import { AUTOMATIC_REVIEWER, reviewerArgOf, reviewerEntriesOf, reviewerItemsOf, type ReviewerEntry } from '../lib/reviewerChoices'
import { Select, type SelectOption } from './Select'
import { X } from 'lucide-react'

/** 계정 슬롯 최대 개수. 새 세션 대화상자의 MAX_ROLL_ACCOUNTS 와 같은 값이지만 **상수를 공유하지
 *  않는다** — 저쪽은 탭 세션의 롤링이고 이쪽은 Task 의 체인이다. 한쪽을 늘릴 때 다른 쪽이 따라
 *  움직이면 안 된다. core·CLI 에는 상한이 없다(롤링 코디네이터에 상한이 없다) — 이것은 레이아웃
 *  사정이고, 이 폼은 만들기 전용이라 CLI 로 넷 이상 지정한 Task 를 여기서 보여 줄 일이 없다. */
const MAX_TASK_ACCOUNTS = 3

/** RunDetail 의 그래프가 Task 를 짓는 동안 상세 창의 아래 칸(.detail-events)이 통째로 바뀌는 폼.
 *  이름은 NewRunModal 을 따랐지만 그 컴포넌트처럼 `.modal-backdrop` 을 새로 세우지 않는다 — 그 배경은
 *  화면 전체의 클릭을 삼킨다. **예전 이유는 "위의 그래프가 계속 눌려야 한다"였다** — 의존을 그래프
 *  노드를 눌러 골랐기 때문이다. 지금은 폼 안의 셀렉트로 고르므로 그 이유는 없어졌고, 그래도 이 자리에
 *  남는 이유는 바뀌었다: 의존을 **이름으로** 고르는 동안 위 그래프가 계속 **보여야** 한다. 무엇에
 *  붙이는지 판단할 근거가 그 그림이고, 새 모달을 세우면 그것을 가린다.
 *
 *  NewRunModal 과 같은 관례로 로컬 draft 만 들고(제출 버튼 하나로 끝나는 한 번짜리 폼, flush/onBlur
 *  배선 없음), 실패해도 폼을 닫지 않는다 — 닫으면 에러를 보여줄 자리가 없어진다. */
export function NewTaskModal({
  door,
  runId,
  tasks,
  accounts,
  runConfigs,
  jobAgentProfileId,
  onClose,
  onCreated
}: {
  /** Where the Task is made: this computer or a paired Runtime (lib/orchDoor.ts, Phase 7). */
  door: OrchDoor
  runId: string
  /** 이 Run 의 Task 들 — 의존 셀렉트의 항목이다. 제목이 필요하므로 id 목록으로는 안 된다.
   *  자기 자신은 아직 만들어지지 않았으므로 목록에 있을 수가 없고, 그래서 "자신을 의존으로 고르는"
   *  경우를 걸러 낼 필요가 없다. */
  tasks: JobTask[]
  /** 고를 수 있는 계정 — **provider 로 걸러지지 않은 전부**다. 이 폼에서 고른 첫 계정이 이 Task 의
   *  provider 를 정하므로(orchestration/types.ts 의 Task.accountIds), 걸러 올 기준이 부르는 쪽에
   *  없다. 둘째 칸부터 첫 계정의 provider 로 좁히는 일은 이 폼이 한다. null 은 아직 안 온 것 */
  accounts: Account[] | null
  /** 검증 구성 목록. null 은 아직 안 온 것. The checks a Task can name: the run configurations, then this computer's
   *  check plugins as `plugin:<id>` (plugin Phase 5 C6, RunDetail's checkChoicesOf) */
  runConfigs: { id: string; name: string }[] | null
  /** 이 Job 의 에이전트 프로필(JobRow.agentProfileId). 있으면 고르지 않은 Task 가 그것을 물려받으므로(task-create),
   *  빈 선택지는 "없음" 이 아니라 그 프로필을 따른다고 말한다. */
  jobAgentProfileId?: string
  onClose: () => void
  onCreated: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [title, setTitle] = useState('')
  const [spec, setSpec] = useState('')
  /** 고른 의존. **이 폼이 소유한다** — 예전에는 그래프가 들고 있었다(고르는 자리가 그래프였다).
   *  셀렉트로 옮기면서 값과 그 값을 고치는 화면이 같은 자리에 있게 됐다. */
  const [deps, setDeps] = useState<string[]>([])
  /** 이 Task 를 띄울 계정들, 순서대로. **하나는 반드시 있어야 한다** — 이 목록이 provider 의 유일한
   *  출처이므로(Task.accountIds), 비면 어느 에이전트로 띄울지 알 방법이 없다. 예전에는 빈 배열이
   *  "지정 안 함"이었고 그때는 Run 이 정한 provider 의 기본 계정으로 갔다.
   *
   *  첫 계정으로 띄우고 나머지는 한도에 걸렸을 때 갈아탈 순서다. **첫 칸을 비우면 뒤 칸도 함께
   *  사라진다** — 첫 계정이 provider 를 정하므로 그것 없이 "두 번째 계정" 만 있는 상태는 뜻이 없다. */
  const [accountIds, setAccountIds] = useState<string[]>([])
  /** 고른 에이전트 프로필(Agent Profiles design §6). '' 는 고르지 않은 것 — Job 에 프로필이 없으면 지금까지와 같고,
   *  있으면 task-create 가 그것을 물려준다(빈 선택지가 그렇게 말한다, jobAgentProfileId). 고르면 그 프로필의 계정이 accountIds 를 채우고, 사람이 그 목록을 고쳐도 MCP 와
   *  권한은 프로필이 정한다. 짝 지은 Runtime 의 Task 에는 칸이 없다: 이 컴퓨터의 프로필은 그쪽에 없다. */
  const [agentProfileId, setAgentProfileId] = useState('')
  const profiles = useAgentProfiles()
  /** Phase 5 A1: an external agent registered in Settings, Agents, that works the Task instead of accounts. '' is none.
   *  This computer's list, so a paired Runtime's Task has no such field. */
  const [externalAgentId, setExternalAgentId] = useState('')
  const [externalAgents, setExternalAgents] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    if (door.runtimeId) return
    let alive = true
    window.api.settings
      .getReviewerSettings()
      .then((s) => {
        if (alive) setExternalAgents(s.reviewers.map((r) => ({ id: r.id, name: r.name })))
      })
      .catch(() => {
        // Unreadable settings: no external agent to offer, and the form works on accounts as before
      })
    return () => {
      alive = false
    }
  }, [door.runtimeId])
  const external = externalAgentId !== ''
  /** 완료 검사 — 고른 RunConfig id, **이 순서가 실행 순서다**(Plan 1 설계 D9: 첫 실패에서 멈춘다). 그래서 Set 이
   *  아니라 배열이고, 순서를 바꾸는 손잡이(↑↓)가 있다. */
  const [checks, setChecks] = useState<string[]>([])
  const [review, setReview] = useState(false)
  /** Universal agents Task 18: who reviews it, picked from who may review a Task of this Run (the Host's agents-eligible).
   *  AUTOMATIC_REVIEWER sends none, and Settings decide as they always did. Offered once a review is asked for. */
  const [reviewer, setReviewer] = useState(AUTOMATIC_REVIEWER)
  /** The list as read: still reading, could not be read (the picker stays on Automatic and says so), or its entries. */
  const [reviewers, setReviewers] = useState<{ state: 'loading' } | { state: 'failed' } | { state: 'ready'; entries: ReviewerEntry[] }>({ state: 'loading' })
  useEffect(() => {
    // A paired Runtime answers no agents-eligible to a controller (controllerGate) and its agents are its own: its Task
    // keeps Automatic, as it has no external agent field either
    if (door.runtimeId) return
    let alive = true
    door
      .command('agents-eligible', { run: runId, role: 'reviewer' })
      .then((r) => {
        const entries = reviewerEntriesOf(r)
        if (alive) setReviewers(entries === null ? { state: 'failed' } : { state: 'ready', entries })
      })
      .catch(() => {
        if (alive) setReviewers({ state: 'failed' })
      })
    return () => {
      alive = false
    }
  }, [door, runId])
  /** The picked reviewer as sent: only with a review asked for and a list it was picked from. */
  const chosenReviewer = review && reviewers.state === 'ready' && door.runtimeId === undefined ? reviewer : AUTOMATIC_REVIEWER
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The Task may have been made on a Runtime whose answer was lost: not sent again from this form. */
  const [locked, setLocked] = useState(false)

  /** 검사 목록의 도우미. runConfigs 가 null(아직 안 온 것)이면 칸 자체를 접으므로(아래 마크업) 여기서는 빈 배열로 본다 */
  const configs = runConfigs ?? []
  const checkNameOf = (id: string): string => configs.find((c) => c.id === id)?.name ?? id
  const unpicked = configs.filter((c) => !checks.includes(c.id))
  const addCheck = (id: string): void => setChecks((xs) => [...xs, id])
  const removeCheck = (id: string): void => setChecks((xs) => xs.filter((x) => x !== id))
  /** 이웃과 자리를 바꾼다. 끝에서는 부르는 쪽 버튼이 disabled 라 범위 밖으로 가지 않는다 */
  const moveCheck = (i: number, dir: -1 | 1): void =>
    setChecks((xs) => {
      const ys = [...xs]
      ;[ys[i], ys[i + dir]] = [ys[i + dir], ys[i]]
      return ys
    })

  /** 아직 안 고른 Task 만 항목으로 낸다 — 고른 것을 다시 고르면 deps 에 같은 id 가 둘 들어가고
   *  그래프가 같은 선을 두 번 긋는다. 이 셀렉트는 값을 들고 있지 않고(value 는 늘 '') 고르는 순간
   *  목록에 더하는 **더하기 손잡이**다: 의존은 여럿일 수 있는데 Select 의 값은 하나이므로, 고른
   *  것들은 아래 칩으로 서고 그 자리에서 지운다. */
  const depItems: SelectOption[] = tasks
    .filter((tk) => !deps.includes(tk.id))
    .map((tk) => ({ value: tk.id, label: taskTitleOf(tk, t as never) }))
  // The lifecycle Task's title in the app's language (G7b final review I2)
  const titleOf = (id: string): string => {
    const tk = tasks.find((x) => x.id === id)
    return tk ? taskTitleOf(tk, t as never) : id
  }

  /** 뒤에 빈 칸을 하나 더 세울지 — **그 칸에서 고를 것이 남았을 때만 세운다.** 이미 고른 계정은 다른
   *  칸의 항목에서 빠지므로(아래 filter), 계정이 하나뿐인 사람이 그것을 고르면 둘째 칸의 목록이 비고
   *  '추가 안 함' 한 줄만 있는 죽은 드롭다운이 남는다 — 계정이 하나인 사람이 가장 흔한 경우다.
   *  새 세션 대화상자가 '계정 추가' 버튼에 같은 판단을 쓴다(NewSessionDialog.tsx 의 canAdd).
   *  상한도 여기서 본다: 이것이 칸을 늘리는 유일한 길이므로 accountIds 는 상한을 넘을 수 없다. */
  /** 첫 계정이 정한 provider. 아직 아무것도 안 골랐거나 그 id 가 목록에 없으면 null — 그때는
   *  좁힐 기준이 없으므로 모든 칸이 전부 보여 준다. */
  const head = (accounts ?? []).find((a) => a.id === accountIds[0])
  const headProvider = head ? providerOf(head) : null

  /** 그 칸에서 고를 수 있는 계정. **둘째 칸부터는 첫 계정과 같은 provider 만 낸다** — 섞이면 첫
   *  계정으로 띄운 CLI 가 한도에 걸렸을 때 다른 CLI 의 계정으로 갈아타려 하고, 그것은 갈아타기가
   *  아니라 다른 프로그램을 띄우는 일이다. task-create 도 섞인 목록을 거절하지만(server.ts), 고를
   *  수 없게 두는 것이 거절보다 낫다 — 사람이 고른 뒤에 안 된다고 말할 일이 없다. */
  const choicesFor = (index: number, slot: string): Account[] =>
    (accounts ?? []).filter(
      (a) =>
        (a.id === slot || !accountIds.includes(a.id)) &&
        (index === 0 || headProvider === null || providerOf(a) === headProvider)
    )

  const canAddSlot =
    accountIds.length < MAX_TASK_ACCOUNTS &&
    choicesFor(accountIds.length, '').length > 0

  const create = async (): Promise<void> => {
    const trimmedSpec = spec.trim()
    // busy 로 다시 걸러 이중 클릭이 Task 를 두 개 만들지 못하게 한다 — NewRunModal.create 와 같은
    // 이유다: 버튼의 disabled 는 같은 프레임에 반영되지 않을 수 있다.
    // 계정도 함께 본다 — 버튼의 disabled 와 같은 조건이고, 같은 이유로 두 번 본다(위 주석).
    if (!trimmedSpec || (accountIds.length === 0 && !external) || busy || locked) return
    setBusy(true)
    setError(null)
    try {
      const reply = await door.command('task-create', {
        // runId 를 언제나 명시한다 — task-create 의 기본값(`s.runs[마지막]`)에 기대면, 이 창이 아닌
        // 다른 프로젝트에서 방금 만들어진 Run 에 이 Task 가 들어간다(Global Constraints).
        runId,
        title: title.trim(),
        spec: trimmedSpec,
        deps,
        // 쉼표로 보낸다 — task-create 의 문법이다(server.ts). **언제나 보낸다** — 아래 버튼이
        // 빈 목록으로는 눌리지 않으므로 이 자리에 빈 값이 오지 않는다.
        // An external agent works it instead of accounts (Phase 5 A1): task-create takes one or the other
        ...(external ? { externalAgent: externalAgentId } : { account: accountIds.join(',') }),
        // 쉼표 목록 — task-create 의 문법이다(server.ts, `--account` 와 같은 규약). 고른 순서가 실행 순서다.
        // 하나도 안 골랐으면 키를 보내지 않는다: 빈 문자열은 서버가 400 으로 거절한다.
        ...(checks.length > 0 ? { validate: checks.join(',') } : {}),
        ...(review ? { review: true } : {}),
        // Automatic sends none: task-create then makes the Task as it always did
        ...reviewerArgOf(chosenReviewer),
        ...(agentProfileId !== '' && !external ? { agentProfileId } : {})
        // parent 는 보내지 않는다 — parentId 는 통합(integration) Task 의 표식이라, 이 폼에서 보내면
        // 스케줄러가 이 Task 를 병합 단계 없이 프로젝트 폴더에서 돌리는 통합 Task 로 취급하게 된다.
      })
      if (reply.status >= 400) {
        // 실패해도 폼은 닫지 않는다 — 닫으면 에러를 보여줄 자리가 없고, 사용자는 눌러도 아무 일도
        // 없었다고 여긴다(NewRunModal.create 와 같은 이유).
        const f = formFailure(reply, t as never, 'jobs.task.failed')
        setError(f.message)
        if (f.lock) setLocked(true)
        return
      }
      onCreated()
    } catch {
      // orch.command 자체가 reject 하는 경우(IPC 실패) — 거부 팔이 없으면 DevTools 에
      // Uncaught (in promise) 가 뜬다. status>=400 과 같은 문구로 접는다: 사용자에게는 둘 다
      // "만들지 못했다"이지 원인을 구분해 보여줄 이유가 없다.
      setError(t('jobs.task.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {/* .detail-filter/.detail-clear 를 그대로 빌린다 — 걸러 놓은 Task 를 보여 주던 바로 그 자리에
          지금은 "무엇을 짓고 있는가"를 보여 준다. 같은 모양의 줄이 이 칸에서 늘 하던 일과 같은 일을
          하므로 새 CSS 를 만들 이유가 없다. */}
      <div className="detail-filter">
        <b>{t('jobs.task.new')}</b>
        <button
          className="detail-clear"
          title={t('common.cancel')}
          aria-label={t('common.cancel')}
          onClick={() => !busy && onClose()}
        >
          <X size={12} />
        </button>
      </div>
      <div className="detail-task-fields">
        <div className="field">
          <label>{t('jobs.task.title')}</label>
          <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </div>
        <div className="field">
          <label>{t('jobs.task.spec')}</label>
          <textarea rows={4} value={spec} onChange={(e) => setSpec(e.target.value)} />
        </div>
        {/* 고를 것도 고른 것도 없으면 이 칸을 아예 그리지 않는다 — Run 의 첫 Task 를 만들 때가
            그렇다(가리킬 Task 가 존재하지 않는다). 라벨과 안내문만 남기면 무엇을 해야 하는지 알 수
            없는 죽은 칸이 된다. 셀렉트만 감추는 것으로 부족한 이유가 그것이다 */}
        {(depItems.length > 0 || deps.length > 0) && (
          <div className="field">
            <label>{t('jobs.task.deps')}</label>
            {/* 다 골랐으면 셀렉트가 빠진다 — 빈 셀렉트는 눌러도 아무것도 없는 자리가 된다 */}
            {depItems.length > 0 && (
              <Select
                items={depItems}
                value=""
                placeholder={t('jobs.task.depsAdd')}
                onChange={(id) => setDeps((cur) => [...cur, id])}
                ariaLabel={t('jobs.task.deps')}
              />
            )}
            {deps.length > 0 && (
              <div className="detail-dep-list">
                {deps.map((id) => (
                  <span key={id} className="detail-chip detail-dep">
                    <span>{titleOf(id)}</span>
                    <button
                      type="button"
                      title={t('common.cancel')}
                      aria-label={`${t('common.cancel')}: ${titleOf(id)}`}
                      onClick={() => setDeps((cur) => cur.filter((x) => x !== id))}
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <p className="modal-hint">{t('jobs.task.depsHint')}</p>
          </div>
        )}
        {/* Phase 5 A1: an agent registered in Settings, Agents can work the Task instead of accounts. Shown only when one
            is registered: an empty choice would be a control with nothing to pick. */}
        {externalAgents.length > 0 && (
          <div className="field">
            <label>{t('jobs.task.externalAgent')}</label>
            <Select
              items={[{ value: '', label: t('jobs.task.externalAgentNone') }, ...externalAgents.map((a) => ({ value: a.id, label: a.name }))]}
              value={externalAgentId}
              onChange={setExternalAgentId}
              ariaLabel={t('jobs.task.externalAgent')}
            />
            <p className="modal-hint">{t('jobs.task.externalAgentHint')}</p>
          </div>
        )}
        {/* 에이전트 프로필(Agent Profiles design §6): 계정 칸 위에 둔다. 고르면 그 계정 칸을 채운다. An external agent works the Task
            instead of accounts and a profile (Phase 5 A1), so neither field shows once one is picked */}
        {accounts !== null && door.runtimeId === undefined && !external && (
          <AgentProfileField
            profiles={profiles}
            accounts={accounts}
            value={agentProfileId}
            {...(jobAgentProfileId !== undefined ? { jobProfileId: jobAgentProfileId } : {})}
            onChange={(p, ids) => {
              setAgentProfileId(p?.id ?? '')
              if (p) setAccountIds(ids)
            }}
          />
        )}
        {/* **계정이 하나도 없을 때만 접는다** — 위 선행 Task 칸과 같은 규칙이다: 고를 것이 없는
            컨트롤만 감춘다. 한때 "둘 이상일 때만" 이었는데 둘이 어긋났다. (1) 계정이 하나여도
            "지정 안 함"과 "이 계정으로 못박음"은 뜻이 다르다 — 그 계정이 로그아웃되고 둘째가
            등록되면 지정 없는 Task 는 새 계정으로 조용히 넘어가고 못박은 Task 는 Gate 를 연다.
            (2) 칸이 없는 이유를 화면이 말하지 않아, 계정이 하나인 사람은 기능이 빠진 줄 안다.
            null 은 아직 안 온 것이라 같이 접힌다 */}
        {accounts !== null && !external && (
          <div className="field">
            <label>{t('jobs.task.account')}</label>
            {/* 슬롯 하나씩. 첫 칸은 '지정 안 함'(빈 값)을 가질 수 있고, 뒤 칸은 고른 것만 남는다 —
                빈 뒤 칸은 뜻이 없으므로 값을 비우면 그 칸이 사라진다. 이미 고른 계정은 다른 칸의
                항목에서 빠진다(같은 계정을 두 칸에 넣으면 롤링이 두 계정인 줄 알고 같은 계정으로
                "갈아탄다" — task-create 도 그 조합을 거절한다). 맨 뒤의 빈 칸은 고를 것이 남았을
                때만 붙는다(canAddSlot). */}
            {(canAddSlot ? [...accountIds, ''] : accountIds).map((slot, i) => (
              <AccountSelect
                key={i}
                className="stack-item"
                accounts={choicesFor(i, slot)}
                value={slot}
                onChange={(id) =>
                  setAccountIds((prev) => {
                    const next = [...prev]
                    if (id === '') next.splice(i) // 이 칸부터 뒤를 버린다 — 위 주석
                    else next[i] = id
                    return next.filter((x) => x !== '')
                  })
                }
                // 첫 칸의 빈 값은 더 이상 "기본 계정" 이 아니라 **아직 안 골랐다**는 뜻이다 —
                // 계정이 provider 를 정하므로 지정 없이 띄울 수 있는 길이 없다.
                allLabel={i === 0 ? t('jobs.task.accountPick') : t('jobs.task.accountNone')}
              />
            ))}
            <p className="modal-hint">{t('jobs.task.accountHint')}</p>
            {/* 계정이 하나도 등록되지 않았으면 고를 것이 없어 이 Task 를 만들 수 없다 — 칸을
                감추면 왜 만들기 버튼이 죽어 있는지 화면이 말하지 않는다. */}
            {accounts.length === 0 && (
              <p className="warn-text">{door.runtimeId ? t('jobs.runtime.noAccounts') : t('jobs.task.accountEmpty')}</p>
            )}
            {accountIds.length > 0 && <p className="warn-text">{t('jobs.task.accountTrust')}</p>}
          </div>
        )}
        {/* 완료 검사. 고른 순서가 실행 순서라 번호를 세우고 ↑↓ 로 바꾼다 — 첫 실패에서 멈추므로 순서가 비용을
            좌우한다. 드래그가 아닌 이유: 이 모달에 드래그 선례가 없고 셋 안팎의 목록에는 버튼이 더 빠르다. 아이콘만
            있는 버튼이라 aria-label 을 단다; 첫 항목의 ↑ 와 마지막의 ↓ 는 갈 곳이 없어 disabled. null 은 아직 안 온
            것이라 계정 칸과 같은 규칙으로 접는다. */}
        {runConfigs !== null && (
          <div className="field">
            <label>{t('jobs.task.validate')}</label>
            {checks.length > 0 && (
              <ol className="detail-check-list">
                {checks.map((id, i) => (
                  <li key={id} className="detail-check-row">
                    <span className="detail-check-no">{i + 1}</span>
                    <span className="detail-check-name">{checkNameOf(id)}</span>
                    <button
                      type="button"
                      title={t('jobs.task.checkUp')}
                      aria-label={`${t('jobs.task.checkUp')}: ${checkNameOf(id)}`}
                      disabled={i === 0}
                      onClick={() => moveCheck(i, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      title={t('jobs.task.checkDown')}
                      aria-label={`${t('jobs.task.checkDown')}: ${checkNameOf(id)}`}
                      disabled={i === checks.length - 1}
                      onClick={() => moveCheck(i, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      title={t('jobs.task.checkRemove')}
                      aria-label={`${t('jobs.task.checkRemove')}: ${checkNameOf(id)}`}
                      onClick={() => removeCheck(id)}
                    >
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ol>
            )}
            {/* A Runtime's plugins are its own and a controller cannot list them (C14): say where its plugin checks are added */}
            {door.runtimeId !== undefined && (
              <p className="modal-hint">{t('jobs.task.checksRuntimePlugins', { runtime: door.runtimeId, run: runId })}</p>
            )}
            {configs.length === 0 ? (
              <p className="modal-hint">{t('jobs.task.checksNone')}</p>
            ) : (
              <>
                <p className="modal-hint">{t('jobs.task.checksHint')}</p>
                {/* 다 골랐으면 이 줄이 빠진다 — 빈 "고르지 않은 것" 은 죽은 칸이다(의존 셀렉트와 같은 판단) */}
                {unpicked.length > 0 && (
                  <div className="detail-check-pick">
                    <span className="modal-hint">{t('jobs.task.checksUnpicked')}</span>
                    {unpicked.map((c) => (
                      <button key={c.id} type="button" className="detail-check-add" onClick={() => addCheck(c.id)}>
                        + {c.name}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
        <label className="row check-small">
          <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />
          {t('jobs.task.review')}
        </label>
        {/* Universal agents Task 18: who reviews it. Automatic first; an eligible agent with its status as the Host gave it,
            one that may not review here listed disabled with its reason. While the list is read, or when it could not be,
            the picker stays on Automatic and says so. */}
        {review && door.runtimeId === undefined && (
          <div className="field">
            <label>{t('jobs.task.reviewer')}</label>
            <Select
              items={
                reviewers.state === 'ready'
                  ? reviewerItemsOf(reviewers.entries, accounts ?? [], t as never)
                  : [{ value: AUTOMATIC_REVIEWER, label: t('jobs.task.reviewerAuto') }]
              }
              value={reviewers.state === 'ready' ? reviewer : AUTOMATIC_REVIEWER}
              onChange={setReviewer}
              ariaLabel={t('jobs.task.reviewer')}
              disabled={reviewers.state !== 'ready'}
            />
            <p className="modal-hint">
              {reviewers.state === 'ready'
                ? t('jobs.task.reviewerHint')
                : reviewers.state === 'failed'
                  ? t('jobs.task.reviewerFailed')
                  : t('jobs.task.reviewerLoading')}
            </p>
          </div>
        )}
        {error && <p className="warn">{error}</p>}
      </div>
      <div className="row right">
        <button onClick={onClose} disabled={busy}>
          {t('common.cancel')}
        </button>
        {/* 계정이 없으면 만들 수 없다 — provider 를 알 방법이 없다(accountIds 의 주석) */}
        <button
          className="primary"
          disabled={locked || busy || !spec.trim() || (accountIds.length === 0 && !external)}
          onClick={() => void create()}
        >
          {t('jobs.task.create')}
        </button>
      </div>
    </>
  )
}
