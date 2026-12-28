import { useEffect, useState } from 'react'
import type { Account, ScheduleRule } from '../../../core/types'
import { DEFAULT_BLOCKING_SEVERITY } from '../../../core/orchestration/convergence'
import { FAILURE_LIMIT, MAX_REVIEW_ROUNDS } from '../../../core/orchestration/types'
import { useI18n } from '../i18n/I18nProvider'
import { formFailure, type OrchDoor } from '../lib/orchDoor'
import { CoordinatorField } from './CoordinatorField'
import { coordinatorArgsOf, type CoordinatorKind } from '../lib/coordinatorPick'
import { limitResumeFields } from '../lib/agentTerminals'
import type { SessionPick } from '../lib/sessionPick'
import { AgentProfileField } from './AgentProfileField'
import { ModelProfileField, modelProfileFields } from './ModelProfileField'
import { useAgentProfiles } from '../lib/agentProfiles'
import { presetOf } from '../../../core/settings/externalReviewers'
import { ScheduleRuleFields } from './ScheduleRuleFields'
import { backdropProps } from '../lib/backdrop'
import { LifecycleField, lifecycleBlocksCreate, useLifecyclePreflight } from './LifecycleField'
import type { GitHubLifecycleDefaults } from '../../../core/github/lifecycleDefaults'
import { ComputersField } from './ComputersField'
import { HERE, useJobComputers } from '../lib/jobComputers'

/** 사이드바의 '+ 새 작업'이 여는 폼. 여기서 만든 Run 은 앱이 스스로 돌린다 — 워커를 붙이고
 *  검증·병합까지 미는 스케줄러는 이미 있고(Task 1~6), 이 컴포넌트는 그 스케줄러가 볼 첫 Run 하나를
 *  만들 뿐이다.
 *
 *  RunConfigForm 과 같은 관례로 로컬 draft 를 들지만, 이 폼은 '저장'이 아니라 '한 번 제출하고
 *  끝'이라 flush/onBlur 배선은 없다 — 제출 버튼 하나가 전부다. */
export function NewRunModal({
  door,
  cwd,
  projectFolderBusy,
  accounts,
  agentCoordinators,
  chatCoordinators,
  onClose,
  onCreated,
  initialObjective
}: {
  /** 이 프로젝트 폴더에서 이미 일하는 워커가 있는가(OrchSnapshot.projectFolderBusy). 동시 실행 1 을
   *  고르면 이 Run 의 워커도 그 폴더로 가므로 둘이 한 작업 트리를 나눠 쓰게 된다 — 그때 경고한다.
   *  **막지 않는다**: 파일을 안 건드리는 워커끼리는 충돌할 것이 없고 앱은 그것을 알 수 없다. */
  projectFolderBusy: boolean
  /** Where the Job is made: this computer or a paired Runtime (lib/orchDoor.ts, Phase 7). */
  door: OrchDoor
  /** The folder the Job works in: this computer's project, or the Runtime project's own path. null: no folder to make
   *  one in (a Runtime's unregistered folders), so the form says so and makes nothing. */
  cwd: string | null
  /** 고를 수 있는 계정 전부. null 은 아직 안 온 것 — NewTaskModal 의 같은 prop 과 같은 뜻이다 */
  accounts: Account[] | null
  /** Whether Antigravity and OpenCode are listed as coordinators (`agentCoordinatorsOffered`): false for a paired Runtime, or a Host that does not announce them. */
  agentCoordinators: boolean
  /** Whether a registered agent may coordinate from a chat session (`chatHostOffered`). */
  chatCoordinators: boolean
  onClose: () => void
  /** 만들어진 Run 의 id — 부르는 쪽이 곧바로 상세 창을 열어 Task 를 짜게 한다 */
  onCreated: (runId: string) => void
  /** What the objective starts as: a repair Job drafted from a diff hunk (spec W4). Absent: empty. */
  initialObjective?: string
}): React.JSX.Element {
  const { t } = useI18n()
  const [objective, setObjective] = useState(initialObjective ?? '')
  const [concurrency, setConcurrency] = useState(3)
  /** 이 Run 을 관리할 코디네이터 세션의 계정. **하나다**(Run.coordinatorAccountId). 고르기 전에는
   *  만들 수 없다 — 이 폼은 코디네이터 없는 Run 을 만들지 않는다. 코드에는 그 갈래가 남아 있지만
   *  (옛 Run·CLI) 여기서 만드는 것은 언제나 관리자가 있는 Run 이다. */
  const [coordinator, setCoordinator] = useState<SessionPick | null>(null)
  /** The Claude/Codex account an agent coordinator hands work to (CoordinatorField preselects the first). */
  /** Terminal or chat, for Antigravity and OpenCode (CoordinatorField keeps it to what the pick allows). */
  const [coordinatorKind, setCoordinatorKind] = useState<CoordinatorKind>('terminal')
  const [workerAccountId, setWorkerAccountId] = useState<string | null>(null)
  /** An Antigravity coordinator's limit auto-resume: ticked, and its text (CoordinatorField draws it; it starts unticked). */
  const [limitOn, setLimitOn] = useState(false)
  const [limitPrompt, setLimitPrompt] = useState('')
  /** 이 Job 의 Task 들이 따로 고르지 않으면 쓰는 에이전트 프로필(Agent Profiles design §6). '' 는 없음.
   *  코디네이터 계정은 바꾸지 않는다: 코디네이터는 Astera 의 역할이라 프로필 없이 뜬다. 짝 지은 Runtime 의 Job 에는
   *  고르는 칸이 없다: 이 컴퓨터의 프로필은 그 Runtime 에 없다. */
  const [agentProfileId, setAgentProfileId] = useState('')
  const profiles = useAgentProfiles()
  const [scheduled, setScheduled] = useState(false)
  const [schedule, setSchedule] = useState<ScheduleRule | null>(null)
  /** 통과할 때까지 자동 수정(Plan 1 설계 D12). 기본 꺼짐 — 켜면 검사·검토 실패가 코디네이터가 아니라 앱의 손으로
   *  같은 워커에게 돌아간다. 이 폼은 켜기만 하고 숫자 셋은 CLI 플래그(--max-fix-attempts 등)에 남긴다. */
  const [convergence, setConvergence] = useState(false)
  /** The GitHub lifecycle (G7a, design §8): off by default. On, the folder is asked of the Host that makes the Job
   *  (`github-preflight`, through the door: this computer's Host or the paired Runtime's) and Create waits for it. */
  const [github, setGithub] = useState(false)
  const githubPreflight = useLifecyclePreflight((c) => door.command('github-preflight', { cwd: c }), github, cwd)
  /** This computer's Settings › GitHub; a paired Runtime makes the Job with its own, which this computer cannot read. */
  const [githubDefaults, setGithubDefaults] = useState<GitHubLifecycleDefaults | 'runtime' | null>(null)
  const remote = door.runtimeId !== undefined
  /** The model profile the Job's OpenCode Tasks run on unless one picks its own (model profiles design 3.7); '' is none.
   *  Offered only when an OpenCode agent is registered on this computer: a paired Runtime's Job has no field, since this
   *  computer's profiles are not there. */
  const [modelProfileId, setModelProfileId] = useState('')
  const [opencodeRegistered, setOpencodeRegistered] = useState(false)
  useEffect(() => {
    if (remote) return
    let alive = true
    window.api.settings
      .getReviewerSettings()
      .then((s) => {
        if (alive) setOpencodeRegistered(s.reviewers.some((r) => presetOf(r) === 'opencode'))
      })
      .catch(() => {
        // Unreadable settings: no OpenCode agent to offer a default for, and the form is as before
      })
    return () => {
      alive = false
    }
  }, [remote])
  const modelPreset = opencodeRegistered && !remote ? 'opencode' : undefined
  useEffect(() => {
    if (!github) return
    if (remote) setGithubDefaults('runtime')
    else void window.api.settings.getGithubLifecycle().then(setGithubDefaults, () => {})
  }, [github, remote])
  /** The computers its Tasks may run on (several-remotes design §17); the field is there once one is paired. */
  const computers = useJobComputers(door, cwd === null ? null : { cwd })
  const [onComputers, setOnComputers] = useState<string[]>([HERE])
  const elsewhere = onComputers.some((id) => id !== HERE)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The create may have gone through on a Runtime whose answer was lost: not sent again from this form. */
  const [locked, setLocked] = useState(false)

  const create = async (): Promise<void> => {
    const trimmed = objective.trim()
    // busy 로 다시 걸러 이중 클릭이 Run 을 두 개 만들지 못하게 한다 — 버튼의 disabled 는 같은
    // 프레임에 반영되지 않을 수 있어 여기서도 확인한다.
    // 계정도 함께 본다 — 아래 버튼의 disabled 와 같은 조건이고, 같은 이유로 두 번 본다(위 주석)
    if (!trimmed || coordinator === null || onComputers.length === 0 || busy || cwd === null || locked || lifecycleBlocksCreate(github, githubPreflight)) return
    setBusy(true)
    setError(null)
    try {
      const reply = await door.command('run-create', {
        objective: trimmed,
        cwd,
        // **provider 를 보내지 않는다** — Run 은 더 이상 그것을 정하지 않고, Task 의 계정이
        // 정한다(orchestration/types.ts 의 Task.accountIds). run-create 는 이 플래그를 이제
        // 거절한다(server.ts).
        concurrency,
        // **언제나 보낸다** — 아래 버튼이 계정 없이는 눌리지 않는다
        ...coordinatorArgsOf(coordinator, workerAccountId, limitResumeFields(true, limitOn, limitPrompt).limitResume, coordinatorKind),
        // **`auto` 는 예약에도 보낸다.** 뜻은 "앱이 이것을 돌린다" 이고, 예약도 앱이 돌린다 —
        // 발화가 앱의 ticker 다. 이 UI 로 만든 Run 은 언제나 자동이므로 사용자에게 스위치를 주지
        // 않는다(스펙 5절).
        //
        // 한때 예약에는 보내지 않았다. 이유는 맞았지만 막는 자리가 틀렸다: 예약의 계획은 스스로
        // 돌지 않고, 그것을 지키는 것은 run-create 다 — 예약이면 계획에 `autoDispatch` 를 주지
        // 않는다. 그런데 `pendingStart`("아직 시작하지 않았다")도 같은 깃발을 타고 있어서, 보내지
        // 않으면 예약 템플릿에 **'실행' 버튼이 아예 붙지 않았다** — 실제로 그렇게 보고됐다.
        //
        // 발화가 만든 회차는 `jobs run` 의 회차처럼 시작한다(U1). 이 폼은 언제나 코디네이터 계정을
        // 보내므로 회차마다 제 코디네이터가 뜬다(run-spawn). 코디네이터 계정이 없는 예약은 CLI 로만
        // 만들어지고, 그 회차는 앱이 배치한다(JobRun.autoDispatch).
        ...(scheduled && schedule ? { schedule } : {}),
        // run-create 는 `convergence === true` 를 본다(server.ts). 안 켰으면 키 자체를 보내지 않는다 — false 를
        // 보내면 서버가 "플래그가 왔다" 로 읽을 여지를 남긴다.
        ...(convergence || github ? { convergence: true } : {}),
        // G7a: the Host makes it (the app sends a lifecycle create there, needsHostGitHub) and copies Settings › GitHub in
        ...(github ? { githubLifecycle: true } : {}),
        ...(agentProfileId !== '' && coordinator.kind === 'account' ? { agentProfileId } : {}),
        // The Job's default for its OpenCode Tasks, only when one is picked (model profiles design 3.7)
        ...modelProfileFields(modelPreset, modelProfileId),
        ...(elsewhere ? { computers: onComputers.join(',') } : {}),
        auto: true
      })
      if (reply.status >= 400) {
        // 실패해도 모달은 닫지 않는다 — 닫으면 사용자는 눌러도 아무 일도 없었다고 여긴다
        // A lifecycle create went to the Host, whose reason (a preflight gone stale, Settings it could not read) is the
        // person's to read (G7a final review I1), and so is what became of a computer since it was ticked
        const f = formFailure(reply, t as never, 'jobs.new.failed', { reason: github || elsewhere })
        setError(f.message)
        if (f.lock) setLocked(true)
        return
      }
      onCreated((reply.body as { id: string }).id)
    } catch {
      // orch.command 자체가 reject 하는 경우(IPC 실패) — 여기서 잡지 않으면 DevTools 에
      // Uncaught (in promise) 가 뜬다. status>=400 과 같은 문구로 접는다: 사용자에게는 둘 다
      // "만들지 못했다"이지 원인을 구분해 보여줄 이유가 없다.
      setError(t('jobs.new.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" {...backdropProps(() => !busy && onClose())}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>{t('jobs.new.title')}</h2>
        {/* 전제조건이라 폼보다 앞에 둔다. 워커는 언제나 워크트리에서 일하고 워크트리는 git 의
            것이므로, 저장소가 아닌 폴더에서는 이 작업을 만들 수는 있어도 시작하지 못한다 — 그
            사실을 '실행' 을 누른 뒤 Gate 에서 알게 되는 것이 늦다. 막지 않고 알리기만 하는 이유:
            저장소인지 확인하려면 main 에 물어야 하고, 그 왕복을 모달을 여는 길에 넣는 것은 이
            한 줄이 사는 값보다 크다(docs/jobs.md 에 같은 사실이 적혀 있다). */}
        <p className="modal-hint">{t('jobs.new.gitRequired')}</p>
        {/* A paired Runtime's "Unregistered folders" has no folder to make a Job in (Phase 7). */}
        {cwd === null && <p className="warn-text">{t('jobs.runtime.noFolder')}</p>}
        <div className="field">
          <label>{t('jobs.new.objective')}</label>
          {/* A textarea: an objective can be several lines, and a repair draft is (spec W4). A single-line input strips
              every line break of what it shows and reports, which squashed a drafted hunk into one line. */}
          <textarea
            className="new-run-objective"
            rows={initialObjective ? 12 : 3}
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            autoFocus
          />
        </div>
        <div className="field">
          <label>{t('jobs.new.concurrency')}</label>
          <input
            type="number"
            className="jobs-concurrency"
            min={1}
            value={concurrency}
            onChange={(e) => {
              const n = e.target.valueAsNumber
              setConcurrency(Number.isFinite(n) && n >= 1 ? Math.trunc(n) : 1)
            }}
          />
          <p className="modal-hint">{t('jobs.new.concurrencyHint')}</p>
          {/* 동시 실행 1 을 골랐고 그 폴더에 이미 워커가 있을 때만. 2 이상이면 배치 규칙이 워커마다
              워크트리를 주므로 나눠 쓸 일이 없다(ipc.ts 의 배치) — 그때 이 줄을 띄우면 틀린 말이다.
              **하필 조심스러운 값(1)이 위험한 값이다**: 상한 1 의 안전 논거는 "그 폴더에 한 번에
              하나"였는데 그 보장이 Run 별이고 위험은 폴더별이라, 상한 1 인 Run 둘이 각자 1슬롯씩
              받으면 워커 둘이 한 폴더에서 동시에 일한다. 그러고도 커밋 의무도 병합 단계도 붙지
              않아 앱의 어떤 기계도 알아채지 못한다 — 그래서 만들기 전에 여기서 말한다. */}
          {concurrency <= 1 && projectFolderBusy && (
            <p className="warn-text">{t('jobs.new.folderBusy')}</p>
          )}
        </div>
        {computers !== null && computers.rows.length > 0 && <ComputersField computers={computers} picked={onComputers} onPick={setOnComputers} />}
        {/* 에이전트 프로필(Agent Profiles design §6): 이 Job 의 Task 들이 기본으로 쓰는 것. 코디네이터 칸 위에 둔다 */}
        {accounts !== null && !remote && coordinator?.kind !== 'agent' && (
          <AgentProfileField
            profiles={profiles}
            accounts={accounts}
            value={agentProfileId}
            hint={t('agentProfiles.pick.jobHint')}
            onChange={(p) => setAgentProfileId(p?.id ?? '')}
          />
        )}
        {/* Model profiles design 3.7: the Job's default for its OpenCode Tasks, beside the agent profile they default to */}
        {modelPreset !== undefined && (
          <ModelProfileField preset={modelPreset} value={modelProfileId} onChange={setModelProfileId} hint={t('modelProfiles.pick.jobHint')} />
        )}
        {/* 계정이 없어도 칸을 접지 않는다 — 접으면 만들기 버튼이 왜 죽어 있는지 화면이 말하지
            않는다(NewTaskModal 의 같은 판단). null 은 아직 안 온 것이라 그때만 접는다. */}
        {accounts !== null && (
          <CoordinatorField
            accounts={accounts}
            agentsOffered={agentCoordinators && !remote}
            chatHost={chatCoordinators && !remote}
            kind={coordinatorKind}
            onKind={setCoordinatorKind}
            value={coordinator}
            onChange={setCoordinator}
            workerAccountId={workerAccountId}
            onWorkerAccount={setWorkerAccountId}
            door={door}
            limit={{ on: limitOn, onOn: setLimitOn, prompt: limitPrompt, onPrompt: setLimitPrompt }}
          >
            {accounts.length === 0 && (
              // A Runtime's accounts are added on that machine: "add one under Settings" here would not help.
              <p className="warn-text">{door.runtimeId ? t('jobs.runtime.noAccounts') : t('jobs.task.accountEmpty')}</p>
            )}
          </CoordinatorField>
        )}
        <div className="field">
          <label className="check-small">
            <input
              type="checkbox"
              checked={scheduled}
              onChange={(e) => setScheduled(e.target.checked)}
            />
            {t('jobs.new.schedule')}
          </label>
          {scheduled && (
            <div className="jobs-sched">
              <ScheduleRuleFields onChange={setSchedule} />
              <p className="modal-hint">{t('jobs.new.scheduleHint')}</p>
              {/* 겹침을 막지 않기로 한 결정을 사람에게 알린다 — 상한이 3 인 예약의 회차 둘이
                  겹치면 워커는 여섯이다. 막지 않는 이유는 폴더 공유 경고와 같다: 파일을 안
                  건드리는 워커끼리는 충돌할 것이 없고 앱은 그것을 알 수 없다 */}
              <p className="warn-text">{t('jobs.new.scheduleOverlapHint')}</p>
            </div>
          )}
        </div>
        {/* 숫자 셋은 CLI 플래그만이고 여기서는 기본값을 **보여만** 준다: 안 보이면 "얼마나 시도하는 건데?" 에 답이
            없다. 값은 core 의 상수에서 읽는다 — 문자 그대로 박으면 상수가 바뀌는 날 화면이 거짓말한다. */}
        <div className="field">
          <label className="check-small">
            {/* On with the GitHub lifecycle, which repairs through it */}
            <input
              type="checkbox"
              checked={convergence || github}
              disabled={github}
              onChange={(e) => setConvergence(e.target.checked)}
            />
            {t('jobs.new.convergence')}
          </label>
          <p className="modal-hint">{t('jobs.new.convergenceHint')}</p>
          <p className="modal-hint">
            {t('jobs.new.convergenceDefaults', {
              fix: FAILURE_LIMIT,
              review: MAX_REVIEW_ROUNDS,
              severity: DEFAULT_BLOCKING_SEVERITY
            })}
          </p>
        </div>
        <LifecycleField checked={github} onChange={setGithub} preflight={githubPreflight} defaults={githubDefaults} />
        {error && <p className="warn">{error}</p>}
        <div className="row right">
          <button onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button
            className="primary"
            // 코디네이터 계정 없이는 만들 수 없다 — 이 폼은 관리자 있는 Run 만 만든다
            disabled={
              busy ||
              locked ||
              cwd === null ||
              !objective.trim() ||
              coordinator === null ||
              onComputers.length === 0 ||
              (scheduled && schedule === null) ||
              lifecycleBlocksCreate(github, githubPreflight)
            }
            onClick={() => void create()}
          >
            {t('jobs.new.create')}
          </button>
        </div>
      </div>
    </div>
  )
}
