// 사이드바로 만든 Run 을 코디네이터 세션에 인계하는 프롬프트. 순수 함수다 — 문구가 곧 계약이고,
// 계약은 기계가 검사할 수 있어야 한다(schedule.ts 머리말과 같은 이유).
import type { Computer } from './computers'

/** 코디네이터 세션의 첫 입력. **영어인 이유**: 에이전트가 읽는 문구다 — spec 파일
 *  (coordinator.ts 의 buildSpecFile)과 재개 지시문(resumeSection.ts)이 영어인 것과 같은 자리이고,
 *  화면 문구가 아니므로 i18n 을 타지 않는다.
 *
 *  **일곱 가지가 다 들어가야 한다.** 하나라도 빠지면 코디네이터가 *지킬 수 없는* 규칙이 생긴다:
 *
 *  1. The plan: with Tasks, it was laid out before the Run — run it as it stands; with none (a Job
 *     from MCP `create_job` or `jobs create`), planning it is the coordinator's first job
 *  2. **아무것도 시작하기 전에 현황을 파악하라** — 중간에 들어왔을 수 있다
 *  3. 계정은 Task 에 있다(첫 계정이 provider 다)
 *  4. 동시 실행 한도 — 숫자를 문구에 박아 넣는다
 *  5. 배치 규칙 — **이유까지** 적는다
 *  6. 네가 받은편지함이다 — 턴을 끝내면 아무것도 안 온다
 *  7. 사람이 필요하면 Gate, 그리고 그 제약
 *
 *  **2 가 필요한 이유.** 사람이 사이드바의 버튼으로 코디네이터를 **다시** 띄울 수 있다(앱은 스스로
 *  되띄우지 않는다 — Run.coordinatorSessionId 의 주석). 그때 이 세션은 처음이 아니라 **중간에**
 *  들어온다: 끝난 Task 가 있고, 앞선 코디네이터가 띄운 워커가 아직 돌고 있을 수 있고, 답을 기다리며
 *  멈춘 질문과 열린 Gate 가 쌓여 있을 수 있다. 그것을 안 보고 시작하면 이미 도는 Task 에 두 번째
 *  워커를 띄우려 하고(worker-start 가 거절한다 — 턴 낭비), 멈춰 있는 워커는 계속 멈춰 있다.
 *
 *  **처음 뜬 코디네이터에게도 같은 문구를 준다.** 갓 만든 Run 에서는 그 조사가 몇 초로 끝나고 답이
 *  비어 있다. 두 갈래 문구를 두면 어느 쪽이 최신인지 갈리고, "지금은 처음인가" 를 앱이 잘못
 *  판단하는 순간 코디네이터가 틀린 전제로 시작한다.
 *
 *  **3·4 를 문구로 주는 이유.** 값은 `jobs get` 으로 읽을 수 있었지만 **지키라고 말한 적이 없었고**,
 *  배치 규칙은 가이드가 이름만 부르고 정의를 어디에도 두지 않았다. 읽을 수 있는 것과 알려 준 것은
 *  다르다. 서버도 둘을 거절하지만(worker-start), 거절만 있으면 코디네이터가 시행착오로 규칙을
 *  알아내며 턴을 쓴다 — 문구가 1차이고 거절이 2차다.
 *
 *  **4 에 이유를 적는 이유.** 규칙만 아는 코디네이터는 규칙이 닿지 않는 상황에서 아무 선택이나
 *  한다. 왜 병렬 워커가 한 폴더를 공유하면 안 되는지 알면 그 바깥에서도 옳게 판단한다. */
/** 코디네이터 세션에 실제로 들어가는 **한 줄**. 위 브리핑은 파일로 가고 이것이 그 파일을 가리킨다.
 *
 *  **왜 한 줄이어야 하는가.** 이 문구는 세션의 argv 로 간다(commands.ts 의 `initialPrompt`), 그리고
 *  win32 에서 세션은 `cmd.exe /c claude …` 로 뜬다 — **줄바꿈이 명령을 끊는다.** 여러 줄 브리핑을
 *  그대로 실어 보내면 첫 줄만 남거나 아무것도 프롬프트로 들어가지 않고, 세션은 방금 열린 빈
 *  화면으로 서 있는다(실측 2026-08-28: 코디네이터가 떴지만 Task 가 돌지 않았고, 그 세션에
 *  트랜스크립트가 아예 없었다).
 *
 *  **이 저장소가 이미 두 번 쓴 해법이다.** 워커의 spec 파일 + `launchPrompt`(coordinator.ts), 탭
 *  재개 브리핑 + `tabResumeLine`(resumePacket.ts) — 둘 다 같은 제약 때문에 파일과 한 줄로 갈렸다.
 *  워커 쪽 문구와 어투를 맞춘다: 이미 그 문장을 읽는 에이전트가 같은 종류의 세션이다. */
export function coordinatorLaunchPrompt(briefPath: string): string {
  return `Read ${briefPath} and follow the instructions in it — it describes the Job you are managing`
}

/** The input of buildHandoverPrompt, shared with the chat coordinator's brief (chatHandover.ts). */
export interface HandoverInput {
  runId: string
  objective: string
  /** 이미 풀린 값 — 부르는 쪽이 `run.concurrency ?? DEFAULT_CONCURRENCY` 를 계산해 넘긴다.
   *  여기서 기본값을 넣지 않는 이유는 JobRow 과 같다: 기본값을 두 곳에서 알면 갈라진다. */
  concurrency: number
  taskCount: number
  /** 이 Run 에 완료 수렴이 걸려 있는가(`policyOf(...) !== null` — `run.convergence !== undefined` 가
   *  아니다: 손으로 고친 `"convergence": null` 은 그 판별식으로는 정책이 있다고 잘못 읽힌다) — 부르는
   *  쪽이 이미 판정해 넘긴다. 켜져 있으면 이 인계문에 별도 절이 붙는다: 검증·검토가 딸린 Task 는
   *  실패해도 재시도가 코디네이터의 일이 아니게 되고, `worker-start`·`worker-release` 가 그 Task 를
   *  거절하기 시작한다 — 그 규칙을 모르는 코디네이터는 거절을 받고서야, 혹은 최악의 경우
   *  `task-update` 로 앱의 repair 를 밟고서야 알아챈다. */
  convergence?: boolean
  /** The Job has GitHub lifecycle on (GitHub lifecycle §3.2, self-review S11): the briefing says Astera carries the
   *  Run through GitHub once every Task is completed, so the coordinator does not read the 409 on `task-create` and the
   *  Run that stays open as faults. */
  githubLifecycle?: boolean
  /** The Job this Run belongs to: `run-configs list --job` takes a Job id, not a Run id. Only the
   *  planning section (no Tasks) names it. */
  jobId?: string
  /** The account this coordinator runs on, the default account of the Tasks it plans. Only the
   *  planning section (no Tasks) names it. */
  accountId?: string
  /** Who coordinates (release step 2): a Claude or Codex account (`'account'`, the default), or a registered Antigravity
   *  or OpenCode agent (`'agent'`), which runs on no account. Only the planning section's account line differs. */
  coordinator?: 'account' | 'agent'
  /** An agent coordinator's worker account, the one Claude or Codex account it may start work on; read only for
   *  `'agent'`. Without one (an empty one is none, as appCoordinatorOf reads an empty id) the agent hands every Task to a
   *  registered agent. */
  workerAccountId?: string
  /** The computers the Job's Tasks may run on, as they are now (jobComputers.ts briefComputers). Absent for a Job on this
   *  computer alone, whose brief says nothing of others. */
  computers?: BriefComputers
}

export interface BriefComputers {
  here: boolean
  remotes: Pick<Computer, 'name' | 'os' | 'state' | 'accounts' | 'checks'>[]
}

/** The section on a Job's computers, shared with the chat brief. `place`: how a Task is put on one, for a coordinator that
 *  plans; null for one that runs a plan already made. `again`: how the list is read again, when there is a way. */
export function computersSection(c: BriefComputers, place: string[] | null, start: string, again?: string): string[] {
  const row = (r: BriefComputers['remotes'][number]): string => {
    const name = `- ${r.name}${r.os !== undefined ? ` (${r.os})` : ''}`
    if (r.state !== 'ready') return `${name}: ${r.state === 'offline' ? 'does not answer now' : 'can be given no Task now'}`
    const accounts = r.accounts.filter((a) => a.signedIn).map((a) => `${a.id} (${a.label}, ${a.provider})`)
    const checks = r.checks.map((x) => `${x.id} (${x.name})`)
    return `${name}: ${accounts.length > 0 ? `accounts ${accounts.join(', ')}` : 'no account signed in'}; ${checks.length > 0 ? `run configurations ${checks.join(', ')}` : 'no run configurations'}`
  }
  return [
    '',
    'THE COMPUTERS OF THIS JOB',
    'A person chose where the Tasks of this Job may run:',
    c.here ? '- this computer' : '- This computer is not one of them: every Task runs on another one.',
    ...c.remotes.map(row),
    ...(place
      ? [
          ...place,
          '- Place by what a Task needs: a system, a tool, a machine that is free. Leave it on this computer when nothing',
          '  speaks for another one.'
        ]
      : []),
    `- Astera starts a Task on another computer by itself once it is ready, and merges what comes back: ${start} refuses it.`,
    '  Its report and its questions reach you like any other.',
    '- When a computer stops answering, the work there goes on and its result is taken once it is back. Moving the Task is',
    '  the decision of a person: never make the same Task again elsewhere.',
    ...(again !== undefined ? [again] : [])
  ]
}

export function buildHandoverPrompt(a: HandoverInput): string {
  const sequential = a.concurrency <= 1
  // A Job from MCP `create_job` or `jobs create` carries only its objective (e2e 2026-10-01, second
  // run): telling that coordinator "do not create Tasks" left it with nothing it may do, since a Gate
  // needs a Task too. So the plan section splits on whether any Task exists.
  const planning = a.taskCount === 0
  // An agent runs on no account, so "the one you run on" and the account list do not apply: the worker account is the only
  // one the Host lets it name (the worker-account rule), or there is none and every Task goes to a registered agent, made
  // with `tasks delegate` rather than task-create, which needs an account
  const workerAccountId = a.coordinator === 'agent' && a.workerAccountId ? a.workerAccountId : undefined
  const delegateOnly = a.coordinator === 'agent' && workerAccountId === undefined
  const createLines = delegateOnly
    ? [
        `- Create each one with \`astera tasks delegate --run ${a.runId} --objective - --agent <ext_id>\` (the work`,
        '  on stdin, in full: the worker reads only that). Pass `--title <text>` for a short name.'
      ]
    : [
        `- Create each one with \`astera task-create --run ${a.runId} --spec - --account ${workerAccountId ?? '<id>'}\` (the spec on`,
        '  stdin, in full: the worker reads only that). Pass `--title <text>` for a short name.'
      ]
  const accountLines =
    a.coordinator === 'agent'
      ? workerAccountId !== undefined
        ? [
            `- Account: \`--account ${workerAccountId}\`, the only Claude or Codex account you may use;`,
            '  or hand a Task to a registered agent with `astera tasks delegate`. Other accounts are refused.'
          ]
        : [
            '- Agent: a registered agent, never an account (accounts are refused). See which ones you may hand a Task to',
            `  with \`astera agents eligible --run ${a.runId} --role worker --json\` (each by its \`ext_\` id).`
          ]
      : [
          a.accountId !== undefined
            ? `- Account: \`--account ${a.accountId}\`, the one you run on, unless the objective names another;`
            : '- Account: the one you run on, unless the objective names another;',
          '  `astera accounts list --json` lists the rest. One provider per Task: never mix providers inside one Task.'
        ]
  const planSection = planning
    ? [
        'PLAN THIS JOB FIRST',
        'This Job came with an objective and no plan: no Task exists yet. Planning it is your first job.',
        'Break the objective into Tasks, then run them under the same rules as any other plan:',
        ...createLines,
        '- Order them with `--deps \'["<tsk>", ...]\'` (a JSON array of the Task ids it waits for).',
        ...accountLines,
        `- Checks: \`astera run-configs list --job ${a.jobId ?? '<jobId>'} --json\` lists the project's run`,
        '  configurations. When there are any that test the work, pass their ids as `--validate <id,...>`',
        '  so the result is checked. Pass `--review` only when the objective asks for a review.',
        'Keep the plan small and concrete: a few Tasks, each one a piece of work a worker can finish',
        'and report. Do not plan what the objective does not ask for.',
        'A Gate needs a Task. If you must ask the person something before any Task exists, create the',
        'first Task (for example the investigation) and open the Gate on it;',
        'never ask only in your own terminal, where nobody outside the app can see it.'
      ]
    : [
        'THE PLAN IS ALREADY MADE',
        'The Tasks, their dependencies, their accounts and their validation settings were set before',
        'you joined. Run them as they stand. Do not create Tasks, do not rewrite their specs, and do not',
        'reassign their accounts. If the plan looks wrong to you,',
        'or the Tasks plainly do not cover the objective (a coordinator before you may have been stopped',
        'part-way through planning), open a Gate saying so instead of editing around it.'
      ]
  return [
    planning
      ? 'You are the coordinator for one Job in Astera. It was started with an objective and no Tasks.'
      : 'You are the coordinator for one Job in Astera. Its Tasks were laid out before you joined.',
    'Nothing else is driving it: the app starts no workers for this Run, and no other agent is',
    'reading its mail. Getting these Tasks done by workers, and answering the workers you start, is your job.',
    // Review fix round 1, I1: the session runs in job.cwd, the person's own checkout, with permissions
    // bypassed; only this sentence keeps the coordinator from doing the work there itself.
    'You plan and place; you do not change files.',
    "Your session runs in the project folder itself, not this Run's worktree.",
    'Read files to plan, but every edit, build or commit is done by a worker, through a Task.',
    '',
    'THE RUN',
    `- id: ${a.runId}`,
    `- objective: ${a.objective}`,
    `- tasks already defined: ${a.taskCount}`,
    `- concurrency limit: ${a.concurrency}`,
    '',
    'START HERE',
    'Run `astera help` and read the reference before your first command.',
    '',
    'TAKE STOCK BEFORE YOU START ANYTHING',
    'You may be joining this Run part-way through: a person can restart a coordinator from the Jobs',
    'list, and the one before you may have left workers running. Four questions, in this order:',
    `- \`astera tasks list --run ${a.runId} --json\` — what is completed, ready, dispatched or blocked.`,
    '- For every Task that says `dispatched`: `astera dispatch-show --task <tsk> --json`. An open',
    '  dispatch means a worker outlived your predecessor and is still working — leave it alone and',
    '  wait for its report. A closed one with no outcome means that attempt died; that Task needs a',
    '  new worker (`worker-start --retry-of <dsp>`), not a duplicate.',
    '- `astera check --json` — mail already waiting. **Answer it before starting new work**: a worker',
    '  that asked a question is stopped until you reply, and no amount of new dispatching moves it.',
    '- `astera questions list --status open --json` — what a person still owes you. Those Tasks are blocked',
    '  and will not move until the answer arrives; do not try to start them.',
    'On a Run that has only just been created all four come back nearly empty, and that is the answer.',
    '',
    ...planSection,
    '',
    'ACCOUNTS COME FROM THE TASK',
    'Each Task carries `accountIds`, in order. Start its worker on the first one.',
    'The first account decides which CLI runs the Task — pass its provider as `--agent`.',
    'The rest of the list is where a usage limit moves the worker to,',
    'so never mix providers inside one Task.',
    '',
    `CONCURRENCY IS ${a.concurrency}`,
    `Never let more than ${a.concurrency} dispatch(es) be open in this Run at once. Count the open`,
    'ones before you start another. `worker-start` rejects the call that would exceed the limit, and',
    'a rejection costs you a turn.',
    '',
    'WHERE WORKERS RUN',
    sequential
      ? '- This Run is sequential (limit 1): omit `--worktree`. Every worker runs in this Run\'s own worktree, one after another.'
      : `- This Run is parallel (limit ${a.concurrency}): pass \`--worktree new --name <short-name>\`. Each worker gets its own worktree.`,
    '- Why: merging the work back requires a clean tree, so parallel workers must not share one',
    '  folder — they would overwrite each other. `worker-start` rejects that combination.',
    ...(sequential
      ? []
      : [
          '- A new worktree starts from the work its Task depends on: the commits of its `--deps` are in it.',
          '- When two of them conflict, `worker-start` answers 409 `START_CONFLICT` with the files and the command for one',
          '  Task that merges them. Make that Task, even when the Tasks were laid out before you, and start the waiting Task',
          '  again once it is completed.'
        ]),
    ...(a.computers
      ? computersSection(
          a.computers,
          planning
            ? [
                `- Put a Task on one with \`astera task-create --run ${a.runId} --spec - --on <name> --account <id>\`: \`--on <name>\` with`,
                '  accounts and `--validate` run configurations of that computer, from this list. `--review` has it reviewed there.'
              ]
            : null,
          '`worker-start`',
          `- \`astera jobs computers --job ${a.jobId ?? '<jobId>'} --json\` says how they are now.`
        )
      : []),
    ...(a.convergence
      ? [
          '',
          'COMPLETION CONVERGENCE IS ON',
          'A Task that carries `--validate` or `--review` is not finished when its worker reports done.',
          'The app runs the checks itself, and when one fails it sends the failure back to the same',
          'worker and reruns them; a review that finds a blocking issue gets the same treatment. You',
          'will see this as a status message that says "repair k of N" — that is the app working, not a',
          'dropped report. While a Task is converging (its status reads `validating`, `reviewing`, or',
          '`dispatched` again with a repair running), do not start a worker for it — `worker-start`',
          'refuses it — and do not `worker-release` its Dispatch — the app refuses that too, 409, until',
          'the repair ends. Do not `task-update` it either: nothing stops that call from succeeding, but',
          'it would move the Task out from under a repair the app still thinks is running. When the Task',
          'converges you get a status message and it reaches `completed`. When it exhausts its budget, a',
          'Gate opens with `retry-once` / `mark-failed` — a person answers that one, not you.'
        ]
      : []),
    ...(a.githubLifecycle
      ? [
          '',
          'GITHUB LIFECYCLE IS ON',
          'Once every Task of this Run is completed, Astera adds one more Task, "GitHub 전달", and carries',
          'the Run through GitHub itself: it folds every Task worktree into the Run branch, runs the checks,',
          'pushes, opens a draft pull request, waits for CI, repairs what fails and has the pull request',
          'reviewed. While that Task is open `task-create` is refused (409) on this Run: the pull request is',
          'what your Tasks made. The Run completes when the pull request is merge-ready; merging stays a',
          "person's action. You need not do anything for it, and you must not push or open the pull request",
          'yourself.'
        ]
      : []),
    '',
    'YOU ARE THE INBOX',
    '`astera check --wait --json` blocks until a worker reports, asks or escalates. Keep calling it.',
    '**If you end your turn, nothing reaches you** and this Job stops until the app nudges you,',
    'which costs a round trip. Answer a question with `astera reply --id <msg> --body -`, and decide',
    'it yourself whenever the Task spec and the objective above already answer it — that is what a',
    'coordinator is for.',
    '',
    'WHEN A PERSON IS ACTUALLY NEEDED',
    '`astera gate-create --task <tsk> --question -` opens a Gate and the person answers it in the',
    'app. A Gate cannot be created for a Task that has an open dispatch — if that worker must not',
    'carry on, stop it first with `worker-stop`.'
  ].join('\n')
}
