// Run 하나의 이벤트 스트림. view.ts 와 같은 층이고 같은 이유로 여기 있다 — 렌더러에는 테스트가
// 없으므로(vitest 가 environment: 'node' 로 돈다) 화면이 필요한 판정은 전부 이 층에 있어야 한다.
//
// **저장하는 것이 없다.** Run·Task·Dispatch·Message·Gate 가 이미 자기 시각을 들고 있으므로
// 이벤트는 그것들의 파생이다. 명시적인 이벤트 로그를 두면 그것을 쓰는 규율에 기대게 되고, 빠뜨린
// 자리는 화면에서 조용히 사라진다.
//
// view.ts 와 달리 node: 모듈을 끌고 오지 않지만, 그래도 tsconfig.web.json 에 넣지 않는다 —
// 렌더러는 이미 접힌 값(JobEvent[])만 IPC 로 받는다.
import type { JobEvent, JobEventKind } from '../types'
import type { GitHubLogKind } from '../github/lifecycle'
import { isLifecycleTask } from './lifecycleTask'
import { jobOf, type OrchState } from './state'
import type { Dispatch, MessageType } from './types'
import { modelLineOf } from '../modelProfiles/types'

/** 같은 시각을 가진 이벤트들의 두 번째 정렬 기준. 한 번의 쓰기가 여러 레코드에 같은 now 를 찍으므로
 *  (applyValidationResult 는 Task 를 옮기면서 메시지를 밀어 넣는다) 시각만으로는 순서가 정해지지
 *  않고, 테스트가 결정적일 수 없다. 순서는 "먼저 있었을 법한 것"으로 골랐다. */
const KIND_RANK: Record<JobEventKind, number> = {
  'run-created': 0,
  'task-created': 1,
  'dispatch-started': 2,
  message: 3,
  'gate-opened': 4,
  'gate-resolved': 5,
  'limit-hit': 6,
  resumed: 7,
  'runtime-lost': 8,
  recovery: 9,
  // A move is why the attempt after it began, and a result is there before the report that names it
  'remote-moved': 1.5,
  'remote-fetched': 2.5,
  'remote-lost': 8,
  'remote-back': 9,
  // The GitHub steps share one rank: one write can record several, and their log order (the padded seq in sourceId)
  // is the order they happened in
  'github-pr-bound': 10,
  'github-pr-created': 10,
  'github-pushed': 10,
  'github-ci-started': 10,
  'github-ci-failed': 10,
  'github-ci-rerun': 10,
  'github-ci-passed': 10,
  'github-merge-ready': 10,
  'github-invalidated': 10,
  'github-source-changed': 10
}

/** A GitHub log entry's timeline line (G7b, design §5.5), or null for none. `head-changed` is not a line: Astera's own
 *  push moves the head too, and a commit Astera did not push is asked about (github-external-head) and shown in the
 *  Run's GitHub block. */
const GITHUB_LINE: Record<GitHubLogKind, JobEventKind | null> = {
  'pr-bound': 'github-pr-bound',
  'pr-created': 'github-pr-created',
  pushed: 'github-pushed',
  'ci-started': 'github-ci-started',
  'ci-failed': 'github-ci-failed',
  'ci-rerun': 'github-ci-rerun',
  'ci-passed': 'github-ci-passed',
  'merge-ready': 'github-merge-ready',
  invalidated: 'github-invalidated',
  'source-changed': 'github-source-changed',
  'head-changed': null
}

/** 타임라인에서 빼는 메시지 종류.
 *
 *  heartbeat: 사람이 읽을 이벤트가 아니다. 그리고 세면 eventCount 가 계속 올라 사이드바 푸시가
 *  끊이지 않는다 — sameSnapshot 이 막아 주던 것을 이 필드가 다시 열어 버린다.
 *
 *  decision_gate: createGate 가 Gate 레코드와 **함께** 만드는 사본이다(state.ts). 둘을 다 세면
 *  같은 질문이 두 줄로 나온다. Gate 쪽을 택하는 이유는 그쪽에만 resolvedAt 과 resolution 이 있어
 *  해제까지 그릴 수 있어서다. */
const SKIP: ReadonlySet<MessageType> = new Set<MessageType>(['heartbeat', 'decision_gate'])

/** 여러 줄짜리 값의 한 줄 요약. state.ts 가 질문의 subject 를 만들 때와 같은 규칙이다 */
const firstLine = (s: string): string => s.split('\n')[0].slice(0, 120)

/** 정렬하지 않은 이벤트들. timelineFor 와 eventCountFor 가 같은 선택 규칙을 쓰게 하는 자리다 —
 *  규칙을 두 곳에 두면 개수와 목록이 갈라지고, 그 어긋남은 "푸시가 안 온다"로만 드러난다. */
function collect(
  state: OrchState,
  runId: string,
  isKnownSession: (sessionId: string) => boolean
): JobEvent[] {
  const run = state.runs.find((r) => r.id === runId)
  if (!run) return []
  const tasks = state.tasks.filter((t) => t.runId === runId)
  const titleOf = new Map(tasks.map((t) => [t.id, t.title]))
  // One map rather than a search of every Dispatch per message (performance audit M1)
  const dispatchById = new Map<string, Dispatch>()
  for (const d of state.dispatches) if (!dispatchById.has(d.id)) dispatchById.set(d.id, d)
  const events: JobEvent[] = [
    { at: run.createdAt, kind: 'run-created', sourceId: run.id, summary: jobOf(state, run)?.objective ?? '' }
  ]
  for (const t of tasks) {
    events.push({
      at: t.createdAt,
      kind: 'task-created',
      sourceId: t.id,
      taskId: t.id,
      taskTitle: t.title,
      summary: t.title
    })
  }
  // Dispatch 는 runId 를 갖지 않는다 — 이 Run 의 Task 를 통해 고른다
  const own = new Set(tasks.map((t) => t.id))
  /** The attempt before it at each Task's work, for a move from one computer to another */
  const before = new Map<string, Dispatch>()
  for (const d of state.dispatches) {
    if (!own.has(d.taskId)) continue
    const from = before.get(d.taskId)
    if (!d.review) before.set(d.taskId, d)
    for (const e of remoteLines(d, from)) events.push({ ...e, taskId: d.taskId, taskTitle: titleOf.get(d.taskId) })
    events.push({
      at: d.startedAt,
      kind: 'dispatch-started',
      sourceId: d.id,
      taskId: d.taskId,
      taskTitle: titleOf.get(d.taskId),
      // 외부 검토자의 검토는 provider 가 구현자의 것이라 이름 대신 검토자를 싣는다
      // An external agent's work (Phase 5 A1) has a placeholder provider too
      summary: d.externalReviewer ? d.externalReviewer.name : d.externalAgent ? d.externalAgent.name || d.externalAgent.id : d.provider,
      ...(d.externalReviewer ? { externalReviewer: d.externalReviewer } : d.externalAgent ? { externalAgent: d.externalAgent } : { provider: d.provider }),
      ...(d.remote ? { computer: d.remote.computer, ...(d.remote.sentCommits !== undefined ? { commits: d.remote.sentCommits } : {}) } : {}),
      ...(d.retryOf ? { retry: true } : {}),
      ...(d.review ? { review: true } : {}),
      // 설계 §3(V2). `review` 와 나란히, 같은 이유로 — 자동 수정이 도는 Task 는 구현 하나에 수리
      // 여럿의 dispatch-started 를 내고, 구별하지 않으면 타임라인이 "같은 Task 를 네 번 시작했다"
      // 로만 읽힌다. `Dispatch.repair` 는 이미 저장돼 있었고 파생만 안 하고 있었다.
      ...(d.repair ? { repair: d.repair } : {}),
      // The model an external attempt or review ran on (model profiles design 3.7), from the binding its start recorded
      ...(d.modelBinding ? { model: modelLineOf(d.modelBinding) } : {}),
      ...(isKnownSession(d.sessionId) ? { sessionId: d.sessionId } : {})
    })
    // 정지와 재개를 한 항목에 담는 Dispatch.resumes(ResumeEntry)를 이벤트 둘로 편다 — 화면은
    // 정지 한 줄과(닫혔으면) 재개 한 줄을 따로 그린다. sourceId 는 종류 안에서만 유일하면 되므로
    // (JobEvent.sourceId) 이력 색인을 그대로 붙인다. 계정 라벨은 core 가 모르므로 summary 에는
    // id 만 싣고, 사람이 읽을 문구는 렌더러가 만든다.
    for (const [i, e] of (d.resumes ?? []).entries()) {
      events.push({
        at: e.stoppedAt,
        kind: 'limit-hit',
        sourceId: `${d.id}:${i}`,
        taskId: d.taskId,
        taskTitle: titleOf.get(d.taskId),
        summary: e.fromAccountId
      })
      if (e.resumedAt !== undefined) {
        events.push({
          at: e.resumedAt,
          kind: 'resumed',
          sourceId: `${d.id}:${i}`,
          taskId: d.taskId,
          taskTitle: titleOf.get(d.taskId),
          summary: e.toAccountId ?? e.fromAccountId
        })
      }
    }
  }
  for (const m of state.messages) {
    if (m.runId !== runId || SKIP.has(m.type)) continue
    // 메시지가 가리키는 Dispatch 의 세션 — 그 워커의 탭으로 가는 길이다
    const d = m.dispatchId ? dispatchById.get(m.dispatchId) : undefined
    events.push({
      at: m.createdAt,
      kind: 'message',
      sourceId: m.id,
      messageType: m.type,
      taskId: m.taskId,
      taskTitle: m.taskId ? titleOf.get(m.taskId) : undefined,
      summary: m.subject,
      ...(m.body ? { body: m.body } : {}),
      ...(m.outcome ? { outcome: m.outcome } : {}),
      ...(d && isKnownSession(d.sessionId) ? { sessionId: d.sessionId } : {})
    })
  }
  for (const g of state.gates) {
    if (g.runId !== runId) continue
    events.push({
      at: g.createdAt,
      kind: 'gate-opened',
      sourceId: g.id,
      taskId: g.taskId,
      taskTitle: titleOf.get(g.taskId),
      summary: firstLine(g.question),
      body: g.question
    })
    // resolveGate 는 메시지를 남기지 않는다(state.ts) — 이 이벤트가 해제의 유일한 기록이다
    if (g.resolvedAt) {
      events.push({
        at: g.resolvedAt,
        kind: 'gate-resolved',
        sourceId: g.id,
        taskId: g.taskId,
        taskTitle: titleOf.get(g.taskId),
        summary: g.resolution ? firstLine(g.resolution) : '',
        ...(g.resolution ? { body: g.resolution } : {})
      })
    }
  }
  // The GitHub steps, each with the lifecycle Task of its round: the latest one made at or before it (final review M9),
  // so the rounds before a reconverge stay with their own Task; none before the first (a pull request found earlier)
  const rounds = tasks.filter(isLifecycleTask).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  for (const e of run.githubState?.log ?? []) {
    const kind = GITHUB_LINE[e.kind]
    if (kind === null) continue
    const lifecycle = rounds.filter((r) => r.createdAt <= e.at).at(-1)
    const facts = {
      ...(e.sha !== undefined ? { sha: e.sha } : {}),
      ...(e.check !== undefined ? { check: e.check } : {}),
      ...(e.class !== undefined ? { class: e.class } : {}),
      ...(e.pr !== undefined ? { pr: e.pr } : {}),
      ...(e.reason !== undefined ? { reason: e.reason } : {})
    }
    events.push({
      at: e.at,
      kind,
      sourceId: `${run.id}:github:${String(e.seq).padStart(6, '0')}`,
      ...(lifecycle ? { taskId: lifecycle.id, taskTitle: lifecycle.title } : {}),
      // A CI failure's check with its class beside it, as the GitHub block names it (acceptance fixes Task 4)
      summary:
        e.check !== undefined
          ? e.class !== undefined
            ? `${e.check} (${e.class})`
            : e.check
          : e.pr !== undefined
            ? `#${e.pr}`
            : (e.reason ?? (e.sha ? e.sha.slice(0, 7) : '')),
      ...(Object.keys(facts).length > 0 ? { github: facts } : {})
    })
  }
  return events
}

/** The timeline's order: time, then KIND_RANK, then sourceId. Exported so rows from elsewhere (the
 *  journal's, Host journal J7) sort by the same rule as the derived ones. */
export const byTimeline = (a: JobEvent, b: JobEvent): number =>
  a.at.localeCompare(b.at) || KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.sourceId.localeCompare(b.sourceId)

/** Run 하나의 이벤트, 시각 오름차순. 모달이 열릴 때만 불린다(orch.runDetail). */
export function timelineFor(
  state: OrchState,
  runId: string,
  isKnownSession: (sessionId: string) => boolean
): JobEvent[] {
  return collect(state, runId, isKnownSession).sort(byTimeline)
}

/** timelineFor with rows from elsewhere (the journal's, J7) merged in by the same order. */
export function timelineWith(
  state: OrchState,
  runId: string,
  isKnownSession: (sessionId: string) => boolean,
  extra: readonly JobEvent[]
): JobEvent[] {
  return [...collect(state, runId, isKnownSession), ...extra].sort(byTimeline)
}

/** 이벤트 개수. snapshotFor 가 매 쓰기마다 부르므로 정렬을 건너뛴다.
 *
 *  세기 위해 객체를 만드는 것은 낭비지만, 선택 규칙을 두 곳에 두는 것보다 낫다 — 개수와 목록이
 *  갈라지면 증상은 "질문이 도착해도 사이드바가 갱신되지 않는다"뿐이고 원인을 찾을 단서가 없다.
 *  세션 판정은 개수에 영향이 없으므로 아무것도 모른다고 넘긴다. */
export function eventCountFor(state: OrchState, runId: string): number {
  return eventCountsOf(state).get(runId) ?? 0
}

/** An attempt's lines about another computer (several-remotes design §17): the Task was moved there from `before`, the
 *  attempt before it, that computer stopped answering and answered again, and its commits came back. */
function remoteLines(d: Dispatch, before: Dispatch | undefined): JobEvent[] {
  const lines: JobEvent[] = []
  // Only a move changes the computer; a later revision's first attempt follows one that is not superseded
  if (!d.review && before && before.remote?.runtimeId !== d.remote?.runtimeId)
    lines.push({
      at: d.startedAt,
      kind: 'remote-moved',
      sourceId: d.id,
      summary: '',
      moved: { ...(before.remote ? { from: before.remote.computer } : {}), ...(d.remote ? { to: d.remote.computer } : {}) }
    })
  if (!d.remote) return lines
  const { computer, breaks = [], breaksDropped = 0, result } = d.remote
  const of = { summary: computer, computer }
  for (const [i, b] of breaks.entries()) {
    const sourceId = `${d.id}:${breaksDropped + i}`
    lines.push({ at: b.at, kind: 'remote-lost', sourceId, ...of })
    if (b.backAt !== undefined) lines.push({ at: b.backAt, kind: 'remote-back', sourceId, ...of })
  }
  if (result?.commits !== undefined && d.endedAt)
    lines.push({ at: d.endedAt, kind: 'remote-fetched', sourceId: d.id, ...of, commits: result.commits })
  return lines
}

/** Every Run's event count, in one pass over the state (performance audit M1): the Jobs sidebar fold asks it for every
 *  row on every commit, and `collect` per Run walked every list once per row.
 *
 *  **This is the second copy of collect's selection rule**, which the comment above warns about; a test holds the two
 *  together (timeline.test.ts, `eventCountsOf`: every Run's count is its timeline's length, plus the GitHub lines its
 *  full log dropped). A change to what collect emits changes this too: one run-created per Run, one per Task of the Run,
 *  per Dispatch of those Tasks one plus one per stop and one per resume and its remoteLines, one per message of the Run that is not in SKIP,
 *  per Gate one plus one if resolved, one per GitHub log entry that is a line, and the lines the full log dropped (G7b). */
export function eventCountsOf(state: OrchState): Map<string, number> {
  const counts = new Map<string, number>()
  for (const r of state.runs) counts.set(r.id, 1)
  const add = (runId: string, n: number): void => {
    const c = counts.get(runId)
    if (c !== undefined) counts.set(runId, c + n)
  }
  // A Task id names the Runs whose Task it is (one, unless a hand-edited file repeats an id)
  const runsOfTask = new Map<string, string[]>()
  for (const t of state.tasks) {
    if (t.runId === undefined || !counts.has(t.runId)) continue
    add(t.runId, 1)
    const runs = runsOfTask.get(t.id)
    if (runs === undefined) runsOfTask.set(t.id, [t.runId])
    else if (!runs.includes(t.runId)) runs.push(t.runId)
  }
  const before = new Map<string, Dispatch>()
  for (const d of state.dispatches) {
    const runs = runsOfTask.get(d.taskId)
    if (runs === undefined) continue
    // Its lines about another computer, with both lines of each break it no longer keeps
    let n = 1 + remoteLines(d, before.get(d.taskId)).length + 2 * (d.remote?.breaksDropped ?? 0)
    if (!d.review) before.set(d.taskId, d)
    for (const e of d.resumes ?? []) n += e.resumedAt !== undefined ? 2 : 1
    for (const runId of runs) add(runId, n)
  }
  for (const m of state.messages) if (!SKIP.has(m.type)) add(m.runId, 1)
  for (const g of state.gates) add(g.runId, g.resolvedAt ? 2 : 1)
  // One per GitHub log entry that is a timeline line (G7b), and the lines the full log dropped (final review I3): runs
  // follow waits for this count to pass what it printed, so it never falls back
  for (const r of state.runs)
    if (r.githubState) add(r.id, r.githubState.log.filter((e) => GITHUB_LINE[e.kind] !== null).length + (r.githubState.droppedLines ?? 0))
  return counts
}
