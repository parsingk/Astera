import { taskTitleOf } from './checkText'
import { useEffect, useState } from 'react'
import type { Account, JobTask } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { formFailure, type OrchDoor } from '../lib/orchDoor'
import { TaskAccountsField, TaskChecksField } from './TaskFields'
import { TaskComputerField, placesOf } from './TaskComputerField'
import { HERE, accountsOn, checksOn, useJobComputers } from '../lib/jobComputers'
import { AgentProfileField } from './AgentProfileField'
import { ModelProfileField, modelProfileFields } from './ModelProfileField'
import { useAgentProfiles } from '../lib/agentProfiles'
import { untrustedIds } from '../lib/sessionPick'
import { presetOf } from '../../../core/settings/externalReviewers'
import { workerChoicesOf } from '../lib/reviewerSettingsView'
import { catalogIdOf } from '../../../core/agents/catalog'
import { agentBadgeKindOf } from '../lib/agentStatusBar'
import { AgentBadge } from './ProviderBadge'
import { Select, type SelectOption } from './Select'
import { X } from 'lucide-react'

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
  jobModelProfileName,
  jobId,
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
  /** The name of this Job's model profile (JobRow.modelProfileId), when it has one: a Task for an OpenCode agent that picks
   *  none takes it (task-create), so the empty choice says it follows that profile (model profiles design 3.7). */
  jobModelProfileName?: string
  /** The Job, when its Tasks may run on other computers (several-remotes design §17): the window then asks which. */
  jobId?: string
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
  const [externalAgentId, setExternalAgentIdRaw] = useState('')
  const [externalAgents, setExternalAgents] = useState<{ id: string; name: string; preset: string | undefined; catalogId: string; untrusted?: boolean }[]>([])
  /** The model profile an OpenCode agent works the Task on (model profiles design 3.7); '' is none picked, which follows the
   *  Job's profile when it has one. Another agent starts with none, so a pick never carries over to it. */
  const [modelProfileId, setModelProfileId] = useState('')
  const setExternalAgentId = (id: string): void => {
    setExternalAgentIdRaw(id)
    setModelProfileId('')
  }
  useEffect(() => {
    if (door.runtimeId) return
    let alive = true
    window.api.settings
      .getReviewerSettings()
      .then(async (s) => {
        // Only what is known is marked: states that cannot be read, or carry a problem, mark nothing
        const untrusted = untrustedIds(s.reviewers, await Promise.resolve().then(() => window.api.settings.agentStates()).catch(() => null))
        // A plugin's agent only when its plugin lets it work and it can start now (workerChoicesOf)
        if (alive) setExternalAgents(workerChoicesOf(s.reviewers).map((r) => ({ id: r.id, name: r.name, preset: presetOf(r) ?? undefined, catalogId: catalogIdOf(r), ...(untrusted?.has(r.id) ? { untrusted: true } : {}) })))
      })
      .catch(() => {
        // Unreadable settings: no external agent to offer, and the form works on accounts as before
      })
    return () => {
      alive = false
    }
  }, [door.runtimeId])
  const external = externalAgentId !== ''
  const externalPreset = externalAgents.find((a) => a.id === externalAgentId)?.preset
  /** 완료 검사 — 고른 RunConfig id, **이 순서가 실행 순서다**(Plan 1 설계 D9: 첫 실패에서 멈춘다). 그래서 Set 이
   *  아니라 배열이고, 순서를 바꾸는 손잡이(↑↓)가 있다. */
  const [checks, setChecks] = useState<string[]>([])
  const [review, setReview] = useState(false)
  /** The computer the Task runs on, of the Job's: this one while it is one of them and nothing else is picked. `far` is the
   *  picked one when it is another, whose own accounts and run configurations then fill the fields; the agents, profiles and
   *  plugins of this computer go with no Task there. */
  const computers = useJobComputers(door, jobId === undefined ? null : { job: jobId }, true)
  const [picked, setPicked] = useState<string>()
  const at = picked ?? (computers === null || computers.refused ? undefined : placesOf(computers)[0])
  const far = computers?.rows.find((r) => r.runtimeId === at)
  const local = jobId === undefined || at === HERE
  const takes = local ? accounts : far?.offers?.state === 'ready' ? accountsOn(far.offers) : null
  const configs = local ? runConfigs : far?.offers?.state === 'ready' ? checksOn(far.offers) : null
  const pickComputer = (id: string): void => {
    setPicked(id)
    setAccountIds([])
    setChecks([])
    setExternalAgentId('')
    setAgentProfileId('')
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The Task may have been made on a Runtime whose answer was lost: not sent again from this form. */
  const [locked, setLocked] = useState(false)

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
        ...(far ? { on: far.runtimeId } : {}),
        // 쉼표로 보낸다 — task-create 의 문법이다(server.ts). **언제나 보낸다** — 아래 버튼이
        // 빈 목록으로는 눌리지 않으므로 이 자리에 빈 값이 오지 않는다.
        // An external agent works it instead of accounts (Phase 5 A1): task-create takes one or the other
        ...(external ? { externalAgent: externalAgentId } : { account: accountIds.join(',') }),
        // Only for an OpenCode agent and a picked profile (model profiles design 3.7): any other Task sends what it always sent
        ...(external ? modelProfileFields(externalPreset, modelProfileId) : {}),
        // 쉼표 목록 — task-create 의 문법이다(server.ts, `--account` 와 같은 규약). 고른 순서가 실행 순서다.
        // 하나도 안 골랐으면 키를 보내지 않는다: 빈 문자열은 서버가 400 으로 거절한다.
        ...(checks.length > 0 ? { validate: checks.join(',') } : {}),
        ...(review ? { review: true } : {}),
        ...(agentProfileId !== '' && !external ? { agentProfileId } : {})
        // parent 는 보내지 않는다 — parentId 는 통합(integration) Task 의 표식이라, 이 폼에서 보내면
        // 스케줄러가 이 Task 를 병합 단계 없이 프로젝트 폴더에서 돌리는 통합 Task 로 취급하게 된다.
      })
      if (reply.status >= 400) {
        // 실패해도 폼은 닫지 않는다 — 닫으면 에러를 보여줄 자리가 없고, 사용자는 눌러도 아무 일도
        // 없었다고 여긴다(NewRunModal.create 와 같은 이유).
        // What became of the other computer since it was picked is the person's to read
        const f = formFailure(reply, t as never, 'jobs.task.failed', { reason: far !== undefined })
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
        {jobId !== undefined && <TaskComputerField computers={computers} value={at} onChange={pickComputer} />}
        {/* Phase 5 A1: an agent registered in Settings, Agents can work the Task instead of accounts. Shown only when one
            is registered: an empty choice would be a control with nothing to pick. */}
        {local && externalAgents.length > 0 && (
          <div className="field">
            <label>{t('jobs.task.externalAgent')}</label>
            <Select
              items={[{ value: '', label: t('jobs.task.externalAgentNone') }, ...externalAgents.map((a) => ({ value: a.id, label: a.untrusted === true ? `${a.name} · ${t('agents.trust.needed')}` : a.name, icon: <AgentBadge kind={agentBadgeKindOf(a.catalogId) ?? 'custom'} agentId={a.catalogId} /> }))]}
              value={externalAgentId}
              onChange={setExternalAgentId}
              ariaLabel={t('jobs.task.externalAgent')}
            />
            <p className="modal-hint">{t('jobs.task.externalAgentHint')}</p>
          </div>
        )}
        {/* Model profiles design 3.7: an OpenCode agent works the Task on a model profile, picked right under the agent */}
        {external && externalPreset === 'opencode' && (
          <ModelProfileField
            preset={externalPreset}
            value={modelProfileId}
            onChange={setModelProfileId}
            {...(jobModelProfileName !== undefined ? { followName: jobModelProfileName } : {})}
          />
        )}
        {/* 에이전트 프로필(Agent Profiles design §6): 계정 칸 위에 둔다. 고르면 그 계정 칸을 채운다. An external agent works the Task
            instead of accounts and a profile (Phase 5 A1), so neither field shows once one is picked */}
        {local && accounts !== null && door.runtimeId === undefined && !external && (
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
        {takes !== null && !external && (
          <TaskAccountsField
            accounts={takes}
            value={accountIds}
            onChange={setAccountIds}
            {...(far ? { on: far.name } : { elsewhere: door.runtimeId !== undefined })}
          />
        )}
        {/* null 은 아직 안 온 것이라 계정 칸과 같은 규칙으로 접는다. */}
        {configs !== null && (
          <TaskChecksField configs={configs} value={checks} onChange={setChecks} {...(far ? { on: far.name } : {})}>
            {/* A Runtime's plugins are its own and a controller cannot list them (C14): say where its plugin checks are added */}
            {door.runtimeId !== undefined && (
              <p className="modal-hint">{t('jobs.task.checksRuntimePlugins', { runtime: door.runtimeId, run: runId })}</p>
            )}
          </TaskChecksField>
        )}
        <label className="row check-small">
          <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />
          {t('jobs.task.review')}
        </label>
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
