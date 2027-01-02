// The Jobs and sessions of a made-up computer, each state once, at times counted back from now.
import { permissionText } from '../../../src/core/orchestration/exec/permissionText'
import type { HostSession } from '../../../src/core/orchestration/command'
import type { OrchState } from '../../../src/core/orchestration/state'
import type { EventType } from '../../../src/core/publicContract'

export interface Scene { state: Omit<OrchState, 'projects'>; sessions: HostSession[] }
type Rec = Record<string, unknown>
const MIN = 60_000
const HOUR = 60 * MIN
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString()

interface Work {
  title: string
  status: string
  who?: 'claude' | 'codex' | { id: string; name: string }
  from?: number
  to?: number
  tries?: number
  checks?: string[]
  ask?: { text: string; options?: string[]; at: number }
  allow?: { text: string; at: number }
  resets?: number
  /** Its last attempt was stopped with the run. */
  stopped?: true
  added?: true
}
interface Made { title: string; about?: string; project: string; from: number; to?: number; over?: Rec; run?: Rec | null; tasks: Work[] }

const claude = 'claude' as const
const codex = 'codex' as const
const SHOP: Made[] = [
  {
    title: '환불 API 멱등 키', about: '같은 환불 요청이 두 번 와도 한 번만 처리하도록 멱등 키를 넣습니다. 이미 처리한 요청에는 처음의 응답을 그대로 돌려줍니다.', project: 'shop', from: 41 * MIN,
    tasks: [
      { title: '지금 흐름 정리', status: 'completed', who: claude, from: 41 * MIN, to: 34 * MIN },
      { title: '멱등 키 저장소 만들기', status: 'completed', who: codex, from: 34 * MIN, to: 16 * MIN, tries: 2, checks: ['passed', 'passed'] },
      { title: '취소 API에 적용', status: 'dispatched', who: claude, from: 12 * MIN },
      { title: '검토', status: 'pending' }
    ]
  },
  { title: '결제 오류 로그 정리', project: 'shop', from: 26 * MIN, tasks: [{ title: '로그 모으기', status: 'dispatched', who: { id: 'ext_goose', name: 'Goose' }, from: 9 * MIN, allow: { text: 'npm run db:reset -- --env staging', at: 3 * MIN } }] },
  { title: '상품 상세 화면 개편', project: 'admin', from: 95 * MIN, tasks: [{ title: '시안 고르기', status: 'blocked', who: claude, from: 60 * MIN, to: 20 * MIN, ask: { text: '모바일에서 옵션을 아래쪽 시트로 보일까요, 화면 안에 펼칠까요?', options: ['아래쪽 시트', '화면 안에 펼치기', '둘 다 만들어 비교'], at: 18 * MIN } }] },
  { title: '소개 영상 자막', project: 'video', from: 3 * HOUR, tasks: [{ title: '자막 파일 만들기', status: 'dispatched', who: codex, from: 2 * HOUR, resets: -2 * HOUR }, { title: '싱크 맞추기', status: 'pending' }] },
  { title: '검색 결과 정렬', project: 'shop', from: 7 * MIN, tasks: [{ title: '정렬 기준 바꾸기', status: 'validating', who: codex, from: 7 * MIN, to: 2 * MIN }, { title: 'E2E 추가', status: 'pending' }] },
  { title: '관리자 권한 분리', project: 'admin', from: 5 * HOUR, run: { paused: true }, tasks: [{ title: '역할 표 만들기', status: 'completed', who: claude, from: 5 * HOUR, to: 4 * HOUR }, { title: '화면에 적용', status: 'dispatched', who: codex, from: 40 * MIN, to: 12 * MIN, stopped: true }, { title: '테스트 추가', status: 'pending' }] },
  { title: '매일 의존성 점검', project: 'shop', from: 3 * HOUR, over: { schedule: { kind: 'daily', time: '09:00' } }, run: null, tasks: [{ title: '낡은 패키지 찾기', status: 'ready' }] },
  { title: '번역 파일 나누기', project: 'admin', from: 8 * HOUR, over: { pendingStart: true }, run: null, tasks: [{ title: '파일 나누기', status: 'ready' }] },
  { title: '장바구니 수량 버그', project: 'shop', from: 3 * HOUR, to: 100 * MIN, tasks: [{ title: '원인 찾고 고치기', status: 'completed', who: claude, from: 3 * HOUR, to: 100 * MIN, checks: Array(9).fill('passed') }, { title: 'Create the pull request and pass CI', status: 'completed', who: claude, from: 100 * MIN, to: 100 * MIN, added: true }] },
  { title: '썸네일 새로 만들기', project: 'admin', from: 4 * HOUR, to: 150 * MIN, tasks: [{ title: '크기 맞추기', status: 'failed', who: codex, from: 4 * HOUR, to: 150 * MIN, tries: 3, checks: ['passed', 'failed', 'passed'] }] },
  { title: '로그인 화면 문구', project: 'shop', from: 30 * HOUR, to: 28 * HOUR, tasks: [{ title: '문구 고치기', status: 'completed', who: { id: 'ext_opencode', name: 'OpenCode' }, from: 30 * HOUR, to: 28 * HOUR }] }
]
const ODD: Made[] = [
  { title: '아주 긴 제목입니다. '.repeat(14), about: '아주 긴 설명입니다. 줄이 많이 이어지면 접어 두고 펼쳐 볼 수 있어야 합니다. '.repeat(14), project: 'shop', from: 5 * MIN, tasks: [{ title: '역시 아주 긴 Task 제목입니다. '.repeat(9), status: 'dispatched', who: { id: 'ext_long', name: '이름이아주아주긴플러그인에이전트입니다'.repeat(2) }, from: 4 * MIN }] },
  { title: '줄바꿈이\t있는   제목 👩‍💻🇰🇷 이모지까지', project: 'shop', from: 6 * MIN, tasks: [{ title: '👩‍💻', status: 'dispatched', who: claude, from: 5 * MIN }] },
  { title: 'إصلاح واجهة الدفع 2.0 في المتجر', about: 'مراجعة شاشة الدفع وإصلاح الأخطاء', project: 'admin', from: 8 * MIN, tasks: [{ title: 'مراجعة الشاشة', status: 'dispatched', who: codex, from: 7 * MIN }] },
  { title: '\u202E뒤집힌 제목\u202C 뒤의 글', project: 'admin', from: 9 * MIN, tasks: [{ title: 't', status: 'completed', who: codex, from: 8 * MIN, to: -3 * HOUR }] },
  { title: '내일 시작했다는 Job', project: 'shop', from: -26 * HOUR, tasks: [{ title: '미래의 Task', status: 'dispatched', who: claude, from: -26 * HOUR }] },
  { title: 'Task가 없는 Job', project: 'shop', from: 10 * MIN, tasks: [] },
  { title: 'Task가 많은 Job', project: 'shop', from: 50 * MIN, tasks: Array.from({ length: 24 }, (_, i): Work => ({ title: `${i + 1}번째 Task`, status: i < 9 ? 'completed' : i === 9 ? 'reviewing' : 'pending', ...(i < 10 ? { who: codex, from: (50 - i) * MIN } : {}), ...(i < 9 ? { to: (49 - i) * MIN } : {}) })) }
]
const many = (n: number): Made[] => Array.from({ length: n }, (_, i) => ({ ...SHOP[i % SHOP.length], title: `${SHOP[i % SHOP.length].title} ${i + 1}` }))

function state(jobs: Made[], projects: Record<string, string>, folderOf: (id: string) => string): OrchState {
  const s = { jobs: [], runs: [], tasks: [], dispatches: [], messages: [], deliveries: [], gates: [], placements: [], owedStops: [], silentRemotes: [] } as Record<string, Rec[]>
  jobs.forEach((j, n) => {
    const projectId = projects[j.project] ?? Object.values(projects)[0]
    const cwd = folderOf(projectId)
    const [job, run] = [`job_${n}`, `run_${n}`]
    s.jobs.push({ id: job, objective: j.about ? `${j.title}\n${j.about}` : j.title, cwd, projectId, createdAt: ago(j.from), ...j.over })
    if (j.run !== null) s.runs.push({ id: run, jobId: job, ordinal: 1, createdAt: ago(j.from), ...(j.to !== undefined ? { endedAt: ago(j.to) } : {}), ...j.run })
    j.tasks.forEach((t, i) => {
      const task = `task_${n}_${i}`
      const at = ago(t.from ?? j.from)
      s.tasks.push({
        id: task, ...(j.run === null ? { jobId: job } : { runId: run }), title: t.title, spec: t.title, deps: i > 0 ? [`task_${n}_${i - 1}`] : [], status: t.status, consecutiveFailures: t.status === 'failed' ? 3 : 0, createdAt: ago(j.from), updatedAt: at,
        ...(t.checks ? { checks: t.checks.map((status, k) => ({ configId: `c${k}`, name: `검사 ${k + 1}`, status, startedAt: at, endedAt: at })) } : {}),
        ...(t.added ? { lifecycle: 'github' } : {})
      })
      const tries = t.who ? (t.tries ?? 1) : 0
      for (let k = 1; k <= tries; k++) {
        const over = k < tries || t.to !== undefined
        s.dispatches.push({
          id: `disp_${n}_${i}_${k}`, taskId: task, provider: typeof t.who === 'string' ? t.who : 'external', accountId: 'acc_claude', sessionId: `ses_${n}_${i}_${k}`, cwd, specPath: `${cwd}/s.md`, startedAt: at, workerState: 'ready', retained: false,
          ...(typeof t.who === 'object' ? { externalAgent: t.who } : {}),
          ...(over ? { endedAt: ago(t.to ?? t.from!), ...(t.stopped && k === tries ? { closedBy: 'stop', workerState: 'stopped' } : { outcome: k < tries || t.status === 'failed' ? 'failed' : 'succeeded' }) } : {}),
          ...(t.status === 'reviewing' ? { review: true } : {}),
          ...(t.resets !== undefined ? { resumes: [{ stoppedAt: at, reason: 'waiting', resetsAt: ago(t.resets), fromAccountId: 'acc_claude' }] } : {})
        })
      }
      if (t.ask) s.gates.push({ id: `gate_${n}_${i}`, runId: run, taskId: task, question: t.ask.text, options: t.ask.options, status: 'open', createdAt: ago(t.ask.at) })
      if (t.allow) s.messages.push({ id: `msg_${n}_${i}`, runId: run, type: 'question', taskId: task, dispatchId: `disp_${n}_${i}_1`, subject: '권한', body: permissionText('ko', typeof t.who === 'object' ? t.who.name : 'Goose', { title: t.allow.text, kind: 'execute' }), options: ['허용', '거부'], answered: false, createdAt: ago(t.allow.at) })
    })
  })
  return s as unknown as OrchState
}

/** What happened on it: how long ago, what, and to which Job or session. */
export type Happened = [minutes: number, type: EventType, of: { job: number } | { session: string }, payload?: Rec]
const DAY = 24 * 60
export const HAPPENED: Happened[] = [
  [3 * DAY + 90, 'run.completed', { job: 10 }],
  [DAY + 300, 'session.account_switched', { session: 's_open' }],
  [DAY + 220, 'session.limit_waiting', { session: 's_shapes' }],
  [DAY + 60, 'session.input_needed', { session: 's_long' }, { prompt: 'question' }],
  [232, 'session.input_needed', { session: 's_logs' }, { prompt: 'permission' }],
  [150, 'run.failed', { job: 9 }],
  [100, 'run.completed', { job: 8 }],
  [63, 'session.limit_waiting', { session: 's_limit' }],
  [20, 'question.created', { job: 2 }, { id: 'gate_2_0' }],
  [9, 'session.input_needed', { session: 's_video' }, { prompt: 'question' }],
  [3, 'session.input_needed', { session: 'ses_1_0_1' }, { prompt: 'permission' }],
  [2, 'session.input_needed', { session: 's_db' }, { prompt: 'permission' }]
]

const SCENES: Record<string, Made[]> = { all: SHOP, odd: ODD, none: [], many: many(500), few: SHOP.slice(8, 10) }
export function scene(name: string, projects: Record<string, string>, folderOf: (id: string) => string): Scene {
  const { projects: _, ...made } = state(SCENES[name] ?? [], projects, folderOf)
  return { state: made, sessions: [] }
}
