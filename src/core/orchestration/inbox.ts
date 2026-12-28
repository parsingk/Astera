// 앱이 스스로 돌리는 Run 의 받은편지함 판정. 순수하고 부수 효과가 없다 — schedule.ts 의
// slotsToFill 과 같은 이유로 그렇다(이 슬라이스에서 기계가 검사할 수 있는 유일한 부분이고,
// 매다는 자리는 main 의 배선이라 테스트가 없다).
import { isAcpSessionId } from '../acpSessions/ids'
import { resultStatusOf } from './collabResult'
import { unheard } from './remotePlacement'
import type { OrchState } from './state'
import { RESULT_OUTCOMES, newId, resultKeyOf, type Dispatch, type JobRun, type Message, type ResultOutcome, type Task } from './types'

/** 코디네이터가 없는 Run 에서 워커의 `ask` 에 돌려주는 답. **고정 문구다.**
 *
 *  **왜 앱이 답하는가.** `ask` 는 부드리기다 — 워커는 답이 올 때까지 멈춰 서 있다. 그리고 프로토콜
 *  상 그 답을 줄 사람은 코디네이터인데, **그 Run 에 코디네이터가 없을 때가 있다.** 그래서 예전에는
 *  그 질문이 아무도 읽지 않는 채 쌓이고 워커는 누가 죽일 때까지 기다렸다 — 실측(2026-08-28): 한 줄
 *  스크립트를 고치는 Task 의 워커가 "이 설계를 승인해 달라"고 물은 뒤 1분 넘게 서 있다가 사람이
 *  탭을 닫아 `exitCode=1`, `No worker_done was received` 로 끝났다.
 *
 *  **코디네이터가 붙은 뒤에도 이 그물은 남는다.** 없는 순간이 세 가지 있다: 사이드바에서 코디네이터
 *  계정을 비워 둔 Run(그때는 앱이 직접 돌린다), 세션이 사라져 되띄우기가 그친 Run
 *  (`coordinatorFailures` 가 한계에 닿았다), 그리고 되띄우는 사이의 짧은 창.
 *
 *  **밖에서 모는 세션이 살아 있는 Run 은 보지 않는다**(2026-10-13). 스킬로 `run-create` 를 부른 세션이
 *  `check --wait` 로 이 받은편지함을 읽고 있었는데, 그 세션은 `coordinatorSessionId` 에 없다 — 그 칸은
 *  Astera 가 띄운 코디네이터의 것이다. 그래서 질문을 저장하는 그 커밋에서 9ms 만에 이 문구가 나가
 *  그 세션이 답할 틈이 없었다. 그 세션은 `externalCoordinatorSessionId` 에 적히고, 살아 있는지는 판정하는
 *  순간에 묻는다 — 대화창 세션의 종료는 이 층에 오지 않으므로 종료로 칸을 지우는 방식은 맞지 않는다.
 *
 *  **사람에게 올리지 않는 이유.** `question` 은 프로토콜상 "코디네이터여, 정해 달라"이고 그 질문의
 *  대부분은 spec 이 이미 답해 둔 것이다(위 실측이 그 사례다 — 물은 것이 "1을 2로 바꿔도 되나"였고
 *  spec 이 "2를 출력하라"였다). 그것을 사람에게 올리면 밤새 돌려두는 이 모드의 전제가 깨진다.
 *  진짜로 사람이 필요한 것은 `escalation`·`decision_gate` 이고 그 둘은 부드리기가 없다.
 *
 *  **영어인 이유.** 워커가 읽는 문구다 — spec 파일(coordinator.ts 의 buildSpecFile)과 재개 지시문
 *  (resumeSection.ts)이 영어인 것과 같은 자리이고, 화면 문구가 아니므로 i18n 을 타지 않는다. */
export const NO_COORDINATOR_ANSWER =
  'There is no coordinator reading this Run’s inbox right now, so nobody is going to weigh in. Decide within the ' +
  'scope your spec already sets and carry on. If you genuinely cannot proceed, say so with ' +
  '`astera send --type escalation` and stop there; that one reaches a person.'

/** 답을 기다리며 멈춰 있는 워커의 질문들. 답할 코디네이터가 없는 Run 의 것만 낸다.
 *
 *  **Run 필터는 "답할 코디네이터가 없다" 하나다** — Astera 가 띄운 코디네이터도, 살아 있는 바깥 코디네이터도
 *  없다. 예전에는 `autoDispatch` 로 물었다 — 코디네이터
 *  세션이라는 개념이 아직 없었고, 앱이 돌리는 Run 이 곧 코디네이터 없는 Run 이었다. 이제는 그 둘이
 *  같지 않다: 코디네이터에게 넘긴 Run 은 `autoDispatch` 가 꺼져 있고(한 Run 에 운전자는 하나),
 *  그 Run 의 질문은 앱이 답해서는 안 된다 — 코디네이터가 답할 것이다.
 *
 *  시작 게이트(`pendingStart`)와 일시 중지(`paused`), 예약 템플릿을 따로 보지 않는 이유: 그 세
 *  상태에서는 도는 워커가 없고, 아래 열린-Dispatch 검사가 이미 그것을 걸러낸다.
 *
 *  **이미 답한 질문은 내지 않는다.** 그래서 되풀이가 없다 — 답이 실리면(applyReply) 다음 바퀴에
 *  이 판정에 걸리지 않는다.
 *
 *  **"답이 있다" 의 기준을 `ask` 쪽 폴링에서 그대로 가져온다** — `answered` 이고 `answerBody` 가
 *  빈 문자열이 **아닐** 때만 답이다(server.ts 의 probe: "a real answerBody can never be the empty
 *  string"). 빈 답은 Dispatch 가 끝날 때 settlePendingQuestions 가 남기는 정리 표시일 뿐이다.
 *  `!answered` 만 보면 기다리는 쪽과 답을 세는 쪽의 판단이 갈리고, 그 틈에서 워커는 영원히 선다:
 *  손으로 고친 파일에 `{answered:true, answerBody:''}` 와 열린 Dispatch 가 함께 있으면 `ask` 는
 *  계속 기다리는데 이 판정은 답한 것으로 읽는다. 이 파일은 프로세스보다 오래 산다. */
export function unattendedQuestions(s: OrchState, isAlive: (sessionId: string) => boolean, nowMs: number): string[] {
  const unattendedRuns = new Map(
    s.runs
      .filter(
        (r) =>
          r.coordinatorSessionId === undefined &&
          (r.externalCoordinatorSessionId === undefined || !isAlive(r.externalCoordinatorSessionId))
      )
      .map((r) => [r.id, r])
  )
  // Work a paired computer handed over: its questions are that computer's to answer, unless it went away (several-remotes
  // design §13)
  const nobodyElse = (m: Message): boolean => {
    const run = unattendedRuns.get(m.runId)
    return run !== undefined && unheard(s, run, m.createdAt, nowMs)
  }
  // An external agent's permission request (Phase 5 A1) waits for the person, so it is never answered for them
  const openDispatchIds = new Set(
    s.dispatches.filter((d) => !d.outcome && !d.endedAt && !d.externalAgent).map((d) => d.id)
  )
  return s.messages
    .filter(
      (m) =>
        m.type === 'question' &&
        // 위 JSDoc — `ask` 의 probe 와 같은 규칙이다
        (m.answerBody ?? '') === '' &&
        nobodyElse(m) &&
        // 워커가 아직 그 답을 기다리고 있어야 한다. Dispatch 가 끝났으면 기다리는 쪽이 없고,
        // `ask` 는 그 경우를 스스로 abandoned 로 빠져나온다(server.ts 의 probe).
        m.dispatchId !== undefined &&
        openDispatchIds.has(m.dispatchId)
    )
    .map((m) => m.id)
}

/** 코디네이터가 잠든 사이 쌓인, **아직 읽지 않은** 상향 메일. 깨울 대상을 낸다.
 *
 *  **왜 깨워야 하는가.** 코디네이터는 LLM 세션이라 턴이 끝나면 멈춘다. `check --wait` 안에 있는
 *  동안만 소식이 닿고, 그 루프를 놓으면 워커가 보고했는데도 아무 일도 일어나지 않는다 — 앱이
 *  코디네이터 없는 Run 에서 겪던 정지가 한 층 위로 옮겨간 것뿐이다. 인수 프롬프트가 루프를 돌라고
 *  말하지만(handover.ts), 말한 것과 지키는 것은 다르다.
 *
 *  **"읽었다" 의 기준은 ack 이다.** `check` 가 배치를 내고 `check --ack` 가 그것을 확인하므로
 *  (Delivery), `ackedAt` 이 붙은 메시지는 코디네이터가 손에 쥔 것이다. 배달만 되고 확인이 안 된
 *  것은 아직 처리 중일 수 있어 `staleMs` 로 유예한다 — 그 유예가 없으면 `check --wait` 안에 있는
 *  코디네이터를 헛되이 찌른다.
 *
 *  **heartbeat 는 세지 않는다.** 그것만으로는 코디네이터가 할 일이 없고, 그것 때문에 깨우면 살아
 *  있는 코디네이터를 주기적으로 두드리게 된다. 나머지는 전부 코디네이터의 행동을 요구한다 —
 *  `worker_done` 은 다음 Task 를, `status` 는 검증 결과를(가이드: 검증이 걸린 Task 는 그 메시지가
 *  올 때까지 정산되지 않는다), `question`·`escalation`·`decision_gate` 는 판단을. */
export function unreadUpwardMail(
  s: OrchState,
  a: { nowMs: number; staleMs: number }
): { runId: string; sessionId: string; messageIds: string[] }[] {
  // The messages grouped by Run once (audit OR-2): filtering every message per Run cost Runs × messages a tick.
  const byRun = new Map<string, string[]>()
  for (const m of s.messages) {
    if (m.type === 'heartbeat' || m.ackedAt !== undefined || Date.parse(m.createdAt) > a.nowMs - a.staleMs) continue
    const ids = byRun.get(m.runId)
    if (ids) ids.push(m.id)
    else byRun.set(m.runId, [m.id])
  }
  const out: { runId: string; sessionId: string; messageIds: string[] }[] = []
  for (const run of s.runs) {
    const sessionId = run.coordinatorSessionId
    if (sessionId === undefined) continue
    // A chat coordinator is sent its news as a turn (chatNews.ts), never an `astera check` line to type
    if (isAcpSessionId(sessionId)) continue
    // Stopped at its account's limit (audit OR-2): it waits for the roll, and an Enter typed now can accept the limit
    // dialog's highlighted choice, the risk rolling keeps away from it.
    if (run.coordinatorStop) continue
    const messageIds = byRun.get(run.id)
    if (messageIds) out.push({ runId: run.id, sessionId, messageIds })
  }
  return out
}

/** The waits before the same unread messages are nudged about again (audit OR-2); the last repeats. */
export const NUDGE_AGAIN_MS = [2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000]

/** What was nudged last per coordinator session: the messages, when, and how many times for these. */
export interface NudgeMemo {
  ids: string
  at: number
  times: number
}

/** The sessions to nudge now, and the memory to keep (audit OR-2). New mail is nudged at once; the same mail again only
 *  after a wait that grows; a session with nothing unread is forgotten. */
export function planNudges<T extends { runId: string; sessionId: string; messageIds: string[] }>(
  mail: T[],
  memo: ReadonlyMap<string, NudgeMemo>,
  now: number
): { due: T[]; memo: Map<string, NudgeMemo> } {
  const next = new Map<string, NudgeMemo>()
  const due: T[] = []
  for (const m of mail) {
    const key = nudgeKey(m)
    const ids = [...m.messageIds].sort().join(',')
    const before = memo.get(key)
    // New mail is a message not nudged about before (final review M3): an ack that leaves fewer is not.
    const known = new Set(before ? before.ids.split(',') : [])
    const fresh = !before || m.messageIds.some((id) => !known.has(id))
    if (fresh) {
      due.push(m)
      next.set(key, { ids, at: now, times: 1 })
      continue
    }
    const wait = NUDGE_AGAIN_MS[Math.min(before.times - 1, NUDGE_AGAIN_MS.length - 1)]
    if (now - before.at >= wait) {
      due.push(m)
      next.set(key, { ids, at: now, times: before.times + 1 })
    } else next.set(key, { ...before, ids })
  }
  return { due, memo: next }
}

/** A nudge's memory is per Run and session (final review M4): one session named by two Runs kept overwriting one. */
export const nudgeKey = (m: { runId: string; sessionId: string }): string => `${m.runId}\u0000${m.sessionId}`

/** What the loop types into a sleeping coordinator for its unread `messageIds` (audit OR-2). Mail that holds a delegated
 *  Task's result (universal agents Task 15) says so and names the command that reads it; any other mail keeps the words
 *  it always had. English for the reason NO_COORDINATOR_ANSWER is: the coordinator was handed over in English. */
export function nudgeTextOf(s: OrchState, messageIds: readonly string[]): string {
  const n = messageIds.length
  const ids = new Set(messageIds)
  if (!s.messages.some((m) => ids.has(m.id) && isResultMessage(s, m)))
    return `Your Run has ${n} unread message(s). Run \`astera check --json\`, handle them, ack the batch, then go back to \`astera check --wait\`.`
  return (
    `A delegated task has a result. Your Run has ${n} unread message(s). Run \`astera check --json\`, read each result ` +
    'with the `astera tasks result` command its message ends with, handle the rest, ack the batch, then go back to ' +
    '`astera check --wait`.'
  )
}

// ---- A delegated Task's result, told to its coordinator (universal agents Task 15) ----
//
// **One place every terminal path passes through.** A Task reaches its outcome by a worker's report, a check, a review,
// a Gate's answer, a cancel or its confirmation seen later, through a command or an app's put. Each of those lands at one
// of the Host's two commit points, and the app's mirror stamps its own puts the same way (src/main/ipc.ts), so the
// message is built there, from the state the commit makes, never by the paths themselves: a path added later is told
// too. The load runs it on its restart cleanup as well (store.ts), and since the stamp reads the state, not the step to
// it, an outcome some write made without it is told at the next commit.
//
// **Once per (task, revision, outcome).** The Task keeps what was told (Task.resultsDelivered); a commit keeps what the
// state before it told even when the writer's copy lacks it (an app mirror that had not heard of it), so a repeated save,
// a reload or a restart never tells it twice. A reading that changes later (an unconfirmed cancel confirmed, a blocked
// Task completed after its question was answered) is another outcome and is told too.
//
// **The message is the Host's own words.** A `status` (the app telling an outcome it holds, as validation verdicts are),
// with no Dispatch: the subject names the Task, its revision and the outcome, the body the Task's title on one line, a
// blocked Task's open question, and last the command that reads the result. The worker's report is untrusted text and
// never goes into it.

/** The subject of a result message, and how isResultMessage reads one. */
export const resultSubjectOf = (taskId: string, revision: number, outcome: ResultOutcome): string =>
  `task ${taskId} revision ${revision}: ${outcome}`
const RESULT_SUBJECT = new RegExp(`^task (\\S+) revision ([1-9]\\d*): (${RESULT_OUTCOMES.join('|')})$`)
/** The command a result message ends with, which reads the whole result. */
const resultCommandOf = (taskId: string, revision: number): string => `astera tasks result --task ${taskId} --revision ${revision}`
/** A title as a result message carries it: one line, at most this long. */
const RESULT_TITLE_MAX = 200

/** `text` on one line of at most `max` characters, never cut inside a surrogate pair. */
export function titleLine(text: string, max: number = RESULT_TITLE_MAX): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
  let cut = flat.slice(0, max)
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
  return cut.trim()
}

/** What a result message's subject says (resultSubjectOf read back), or null for any other subject. */
export function resultOf(m: Pick<Message, 'subject'>): { taskId: string; revision: number; outcome: string } | null {
  const hit = RESULT_SUBJECT.exec(m.subject)
  return hit === null ? null : { taskId: hit[1], revision: Number(hit[2]), outcome: hit[3] }
}

/** Whether Task `task` is where `tasks result` can read an outcome: otherwise it says running or unknown for it, unless
 *  it carries a cancel. Asked first, so a running Task costs nothing more. */
const mayHaveOutcome = (task: Task): boolean =>
  task.status === 'completed' || task.status === 'failed' || task.status === 'blocked' || task.cancelled !== undefined

/** What delegated Task `task`'s current revision came to, by the status decision `tasks result` makes (resultStatusOf),
 *  or null while it has nothing to tell: `succeeded`, `failed`, `blocked`, `cancelled` (a cancel before the revision's
 *  first attempt too), and `unknown` for a cancel not confirmed yet. Any other `unknown` is a Task still on its way
 *  (validating, reviewing, an attempt that ended unproven), and `running` is running. `own` is the Task's Dispatches. */
function resultOutcomeOf(task: Task, own: readonly Dispatch[]): { revision: number; outcome: ResultOutcome } | null {
  const r = resultStatusOf(task, own)
  if (r === null) return null
  if (r.status === 'running') return null
  if (r.status === 'unknown' && !(task.cancelled !== undefined && !task.cancelled.confirmed)) return null
  return { revision: r.revision, outcome: r.status }
}

/** The message that tells Task `task`'s coordinator what its `revision` came to. */
function resultMessage(s: OrchState, task: Task, runId: string, revision: number, outcome: ResultOutcome, now: string): Message {
  const title = titleLine(task.title)
  const gate = outcome === 'blocked' ? s.gates.filter((g) => g.taskId === task.id && g.status === 'open').at(-1) : undefined
  const lines = [...(title !== '' ? [title] : []), ...(gate ? [`open question: ${gate.id}`] : []), resultCommandOf(task.id, revision)]
  return {
    id: newId('msg'),
    runId,
    type: 'status',
    taskId: task.id,
    subject: resultSubjectOf(task.id, revision, outcome),
    body: lines.join('\n'),
    answered: false,
    createdAt: now
  }
}

/** `next` with a result message in its Run's inbox for each delegated Task whose current revision came to an outcome
 *  not told yet, and each such Task's record of what was told (Task.resultsDelivered), what `prev` told kept. The same
 *  state back when nothing moved. Pure and idempotent: a state it made comes back as it is. The Host runs every commit
 *  through it, a command's and an accepted `state-put` alike (host/orch.ts), and main runs its own writes through it
 *  before they go (its mirror's stamp). */
export function stampResultMessages(prev: OrchState, next: OrchState, now: string): OrchState {
  let prevTasks: Map<string, Task> | null = null
  let runs: Map<string, JobRun> | null = null
  let dispatches: Map<string, Dispatch[]> | null = null
  let tasks: Task[] | null = null
  const added: Message[] = []
  for (let i = 0; i < next.tasks.length; i++) {
    const task = next.tasks[i]
    if (task.delegation === undefined || task.runId === undefined) continue
    prevTasks ??= new Map(prev.tasks.map((t) => [t.id, t]))
    // What the writer's copy says was told, and what the state before it said: a copy that lacks it tells nothing again
    const keys = [...(task.resultsDelivered ?? [])]
    for (const k of prevTasks.get(task.id)?.resultsDelivered ?? []) if (!keys.includes(k)) keys.push(k)
    runs ??= new Map(next.runs.map((r) => [r.id, r]))
    const run = runs.get(task.runId)
    let reading: { revision: number; outcome: ResultOutcome } | null = null
    if (run !== undefined && mayHaveOutcome(task)) {
      if (dispatches === null) {
        dispatches = new Map()
        for (const d of next.dispatches) {
          const l = dispatches.get(d.taskId)
          if (l) l.push(d)
          else dispatches.set(d.taskId, [d])
        }
      }
      reading = resultOutcomeOf(task, dispatches.get(task.id) ?? [])
    }
    const key = reading !== null ? resultKeyOf(reading.revision, reading.outcome) : null
    const fresh = key !== null && !keys.includes(key)
    if (fresh) keys.push(key)
    if (!fresh && keys.length === (task.resultsDelivered?.length ?? 0)) continue
    tasks ??= [...next.tasks]
    tasks[i] = { ...task, resultsDelivered: keys }
    if (fresh && reading !== null) added.push(resultMessage(next, task, task.runId, reading.revision, reading.outcome, now))
  }
  if (tasks === null) return next
  return { ...next, tasks, ...(added.length > 0 ? { messages: [...next.messages, ...added] } : {}) }
}

/** Whether `m` is a result message the Host told (stampResultMessages): a `status` with no Dispatch (a worker's always
 *  names its own) whose subject names its Task, a delegated one, and a revision and outcome that Task's record says were
 *  told. A status a session wrote in the same words is not, unless the Host told that very outcome too. */
export function isResultMessage(s: OrchState, m: Message): boolean {
  if (m.type !== 'status' || m.dispatchId !== undefined || m.taskId === undefined) return false
  const hit = RESULT_SUBJECT.exec(m.subject)
  if (hit === null || hit[1] !== m.taskId) return false
  const task = s.tasks.find((t) => t.id === m.taskId)
  return task?.delegation !== undefined && (task.resultsDelivered ?? []).includes(`${hit[2]}:${hit[3]}`)
}
