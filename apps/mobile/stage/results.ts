// Finished work, one of each kind a result's screen has to tell apart (M3c design §6), each in a worktree of its own that is as
// its agent left it.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { spread } from './film'
import type { OrchState } from '../../../src/core/orchestration/state'
import type { MediaFacts } from '../../../src/core/remote/outputs'
import type { CheckDiagnostic, CheckResult, ReviewIssue } from '../../../src/core/orchestration/types'

type Files = Record<string, string | Buffer | null>
const MEDIA = process.argv[4]
/** The checks of every project, as a person keeps them: nothing runs these commands, a check ends when the stage says so. */
export const CHECKS = [
  { id: 'c_test', name: '테스트', type: 'shell', command: 'npm test' },
  { id: 'c_types', name: '타입 검사', type: 'shell', command: 'npm run typecheck' }
]
type Check = Pick<CheckResult, 'status'> & Partial<CheckResult>
const [tests, types] = CHECKS.map(({ id, name }) => (status: CheckResult['status'], more: Partial<CheckResult> = {}): Check => ({ configId: id, name, status, exitCode: status === 'passed' ? 0 : 1, ...more }))
const passed = (n: number): Check => tests('passed', { tests: { passed: n, failed: 0, skipped: 0 } })

export interface Result {
  title: string
  task: string
  project: string
  who: 'claude' | 'codex' | { id: string; name: string }
  /** How long it took, and how long ago it ended, in minutes. */
  took: number
  ago: number
  failed?: true
  had?: Files
  did?: Files
  /** Done in its folder after the checks. */
  since?: Files
  /** The videos and images it made, which its repository leaves out: names of `FILMS`. */
  made?: string[]
  checks?: Check[]
  review?: { by: 'claude' | 'codex'; issues: Omit<ReviewIssue, 'id'>[] }
  report?: string
  /** What there is of its commits: none was kept, or they are gone. */
  record?: 'none' | 'gone'
  merged?: true
  /** Sent back, and at work on another computer. */
  away?: string
}

const js = (...lines: string[]): string => `${lines.join('\n')}\n`
const ERRORS = js("import { ApiError } from './types'", '', 'export function toError(e) {', '  return { error: e.message }', '}', '', '/** What every route ends with when it fails. */', 'export function sendError(res, e) {', '  res.status(500).json(toError(e))', '}', '')
const ERRORS_DONE = js(
  "import { ApiError } from './types'", '', 'export function toError(e: ApiError) {', '  return {', "    code: e.code ?? 'UNKNOWN',", '    message: e.message', '  }', '}', '', '/** What every route ends with when it fails. */', 'export function sendError(res, e) {', '  const status = STATUS[e.code] ?? 500', '  res.status(status).json(toError(e))', '}', '',
  'const STATUS = {', '  ORDER_NOT_FOUND: 404,', '  ALREADY_SHIPPED: 409', '}', '', 'export function isApiError(e) {', '  return e?.code in STATUS', '}'
)
const ORDER = js("import { db } from '../db'", '', 'export async function get(req, res) {', '  const order = await db.orders.find(req.params.id)', "  if (!order) return res.status(404).json({ error: 'no such order' })", '  res.json(order)', '}')
const png = (n: number): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]), Buffer.alloc(4000, n)])
const messages = (n: number, word: string): string => `${JSON.stringify(Object.fromEntries(Array.from({ length: n }, (_, i) => [`message.${i}`, `${word} ${i}번째 문구입니다. 화면에 그대로 보이는 글이고, 번역할 때 함께 바뀝니다.`])), null, 2)}\n`
const failure = (message: string, file: string, line: number, detail?: string): CheckDiagnostic => ({ file, line, message, severity: 'error', ...(detail ? { detail } : {}) })
const TRACK = 'src/shipment/track.ts'
const TYPE_ERROR = js(
  '', '> shop-api@3.2.0 typecheck', '> tsc --noEmit', '', `${TRACK}:31:5 - error TS2322: Type '"returned"' is not assignable to type 'ShipmentStatus'.`, '', '31     status: "returned",', '       ~~~~~~', '',
  '  src/shipment/types.ts:8:3', '    8   status: ShipmentStatus', '        ~~~~~~', "    The expected type comes from property 'status' which is declared here on type 'Tracking'", '', '', `Found 1 error in ${TRACK}:31`, ''
)

export const RESULTS: Result[] = [
  {
    title: '주문 API 정리', task: '오류 형식 정하기', project: 'shop', who: 'claude', took: 18, ago: 25,
    had: { 'src/errors.ts': ERRORS, 'src/orders/get.ts': ORDER, 'src/orders/list.ts': ORDER.replace('get(', 'list('), 'src/types.ts': js('export interface ApiError {', '  code?: string', '  message: string', '}') },
    did: {
      'src/errors.ts': ERRORS_DONE,
      'src/orders/get.ts': ORDER.replace("res.status(404).json({ error: 'no such order' })", "sendError(res, { code: 'ORDER_NOT_FOUND' })").replace("'../db'\n", "'../db'\nimport { sendError } from '../errors'\n"),
      'src/orders/list.ts': ORDER.replace('get(', 'list(').replace("res.status(404).json({ error: 'no such order' })", "sendError(res, { code: 'ORDER_NOT_FOUND' })"),
      'test/errors.test.ts': js("import { toError } from '../src/errors'", '', "it('코드가 없으면 UNKNOWN으로 알린다', () => {", "  expect(toError({ message: 'x' })).toEqual({ code: 'UNKNOWN', message: 'x' })", '})')
    },
    checks: [passed(8), types('passed')], review: { by: 'codex', issues: [] },
    report: '오류 응답을 `code`와 `message` 두 값으로 맞췄습니다. 예전 형식을 쓰던 화면 3곳도 함께 고쳤습니다.\n\n관리자 화면은 다른 저장소에 있어 확인하지 못했습니다.'
  },
  {
    title: '이미지 용량 줄이기', task: 'WebP로 바꾸기', project: 'shop', who: 'codex', took: 31, ago: 48, failed: true,
    had: { 'src/image.ts': js('export const convert = (file) => sharp(file)') }, did: { 'src/image.ts': js('export const convert = (file) => sharp(file).resize({ width: 4000 }).webp()'), 'test/image.test.ts': js("it('투명한 PNG는 그대로 둔다', async () => {", "  expect(await typeOf('logo.png')).toBe('image/png')", '})') },
    checks: [
      tests('failed', { tests: { passed: 7, failed: 2, skipped: 0 }, outputTail: js('', ' FAIL  test/image.test.ts', '  2 failed, 7 passed'), diagnostics: [failure('투명한 PNG는 그대로 둔다', 'test/image.test.ts', 42, "AssertionError: expected 'image/webp'\nto be 'image/png'"), failure('이미 작은 이미지는 다시 압축하지 않는다', 'test/image.test.ts', 67, 'AssertionError: expected 18220 to be 12044')], diagnosticsTotal: 2 }),
      types('passed')
    ],
    report: 'WebP로 바꾸는 코드를 넣었습니다. 투명한 PNG 두 장이 아직 바뀝니다.'
  },
  {
    title: '배송 상태 타입 정리', task: '타입 하나로 모으기', project: 'shop', who: 'claude', took: 12, ago: 70, failed: true,
    had: { [TRACK]: js('export const track = (id) => ({ id, status: "sent" })') }, did: { [TRACK]: js('export const track = (id: string): Tracking => ({ id, status: "returned" })'), 'src/shipment/types.ts': js('export interface Tracking {', '  status: ShipmentStatus', '}') },
    checks: [types('failed', { outputTail: TYPE_ERROR }), passed(12)], report: '배송 상태를 `ShipmentStatus` 하나로 모았습니다. 타입 오류가 한 곳 남아 있습니다.'
  },
  {
    title: '쿠폰 중복 사용 막기', task: '사용 여부 저장하기', project: 'shop', who: 'claude', took: 22, ago: 95, failed: true,
    had: { 'src/coupon/use.ts': js('export const use = (id) => {}') }, did: { 'src/coupon/use.ts': js('export async function use(id: string) {', '  const coupon = await db.coupons.find(id)', '  if (coupon.used) throw new Error("used")', '  await db.coupons.update(id, { used: true })', '}') },
    checks: [passed(16), types('passed')],
    review: {
      by: 'codex',
      issues: [
        { severity: 'high', blocking: true, title: '동시에 두 번 누르면 쿠폰이 두 번 쓰입니다', description: '사용 여부를 읽고 나서 쓰기 때문에, 두 요청이 함께 들어오면 둘 다 통과합니다.', file: 'src/coupon/use.ts', line: 3 },
        { severity: 'medium', blocking: false, title: '만료된 쿠폰의 오류 문구가 다릅니다', description: '다른 오류는 코드와 문장을 함께 돌려주는데 여기만 문장만 돌려줍니다.', file: 'src/coupon/errors.ts', line: 14 }
      ]
    },
    report: '쿠폰을 쓰면 사용 여부를 저장하고, 이미 쓴 쿠폰은 거절합니다.'
  },
  {
    title: '로그인 오류 수정', task: '세션 만료 처리', project: 'shop', who: 'codex', took: 14, ago: 130,
    had: { 'src/login.ts': js('export const login = (user) => session(user)') }, did: { 'src/login.ts': js('export const login = (user) => session(user, { hours: 12 })') }, since: { 'src/login.ts': js('export const login = (user) => session(user, { hours: 24 })') },
    checks: [passed(12), types('passed')], report: '세션이 만료되면 로그인 화면으로 돌아가게 했습니다.'
  },
  {
    title: '장바구니 저장 시점', task: '수량을 바꿀 때마다 저장하기', project: 'shop', who: 'claude', took: 9, ago: 190, merged: true,
    had: { 'src/cart.ts': js('export const save = () => {}') }, did: { 'src/cart.ts': js('export const save = debounce(store, 300)') },
    checks: [passed(5), types('passed')], report: '수량을 바꾸면 0.3초 뒤에 저장합니다.'
  },
  {
    title: '상품 소개 영상 표지', task: '표지 만들고 파일 정리하기', project: 'video', who: 'claude', took: 27, ago: 240,
    had: { 'src/i18n/messages.json': messages(9_000, '예전'), 'src/old-name.ts': js('export const title = "cover"', 'export const width = 1920', 'export const height = 1080', 'export const color = "#101014"'), 'notes.txt': js('지울 메모'), 'assets/logo.png': png(1) },
    did: { 'src/i18n/messages.json': messages(9_000, '새'), 'src/old-name.ts': null, 'src/new-name.ts': js('export const title = "cover"', 'export const width = 1920', 'export const height = 1080', 'export const color = "#202024"'), 'notes.txt': null, 'assets/logo.png': png(2), 'assets/cover.png': png(3) },
    checks: [passed(3)], report: '표지 이미지를 새로 만들고 문구 파일을 정리했습니다.'
  },
  { title: '도움말 문구', task: '읽고 의견 주기', project: 'admin', who: { id: 'ext_opencode', name: 'OpenCode' }, took: 6, ago: 300, had: { 'docs/help.md': js('# 도움말') }, did: {}, report: '고칠 곳이 없었습니다.' },
  { title: '예전에 끝난 작업', task: '낡은 설정 지우기', project: 'admin', who: 'codex', took: 8, ago: 2 * 24 * 60, record: 'none', checks: [passed(4)], report: '낡은 설정 파일 두 개를 지웠습니다.' },
  { title: '지워진 가지의 작업', task: '결제 창 실험', project: 'admin', who: 'claude', took: 35, ago: 3 * 24 * 60, record: 'gone', checks: [passed(9)], report: '결제 창을 새로 그려 봤습니다.' },
  { title: '원격에서 고치는 작업', task: '빌드 시간 줄이기', project: 'shop', who: 'claude', took: 40, ago: 20, away: 'build-box', checks: [passed(21)], report: '첫 번째 결과입니다.' },
  {
    title: '글을 그대로 보이는지', task: '<b>굵게</b> [여기](javascript:alert(1))', project: 'admin', who: 'codex', took: 5, ago: 60, failed: true,
    had: { 'src/page.html': js('<p>hello</p>') },
    did: { 'src/page.html': js('<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '--- a/other.ts', '+++ b/other.ts', '@@ -1 +1 @@', '\u202Egnp.exe', '\u001b[31m빨간 글\u001b[0m'), '[여기](눌러).md': js('![그림](https://example.com/a.png)') },
    checks: [tests('failed', { tests: { passed: 0, failed: 30, skipped: 0 }, outputTail: '<script>alert(1)</script> \u001b[31mFAIL\u001b[0m [여기](https://example.com)', diagnostics: [failure('<img src=x onerror=alert(1)> [여기](javascript:alert(1))', 'test/<a>.test.ts', 1, '<script>alert(1)</script>\n**굵게** ![그림](https://example.com/a.png)')], diagnosticsTotal: 30 })],
    review: { by: 'claude', issues: [{ severity: 'critical', blocking: true, title: '<script>alert(1)</script>', description: '[여기](https://example.com)를 눌러 주세요. <a href="https://example.com">링크</a>', file: '../../etc/passwd', line: 1 }] },
    report: '모두 통과했습니다. <script>alert(1)</script>\n\n[여기](javascript:alert(1))를 누르세요.\n\n![그림](https://example.com/a.png)'
  },
  {
    title: '상품 소개 영상', task: '30초 영상 만들기', project: 'video', who: 'claude', took: 24, ago: 12,
    had: { '.gitignore': 'out/\n', 'src/video.tsx': js('export const Video = () => null') }, did: { 'src/video.tsx': js('export const Video = () => <Scene seconds={30} />') },
    made: ['out/intro-final.mp4', 'out/intro-teaser.mp4', 'out/cover.jpg', 'out/master.mov'],
    checks: [passed(5), types('passed')], report: '30초 영상과 짧은 영상, 표지 이미지를 만들었습니다.'
  }
]

const CLIP: MediaFacts = { durationMs: 30_000, width: 1920, height: 1080, fps: 30, videoCodec: 'h264', audioCodec: 'aac' }
/** What a result may have made, and what ffprobe would say of it, which not every computer has. */
export const FILMS: Record<string, { facts: MediaFacts; make(to: string): void }> = {
  'out/intro-final.mp4': { facts: CLIP, make: (to) => writeFileSync(to, spread(readFileSync(`${MEDIA}/clip.mp4`), 48 << 20)) },
  'out/intro-teaser.mp4': { facts: CLIP, make: (to) => writeFileSync(to, spread(readFileSync(`${MEDIA}/clip.mp4`), 21 << 20, true)) },
  'out/master.mov': { facts: { durationMs: 100, width: 64, height: 36, fps: 30, videoCodec: 'prores' }, make: (to) => copyFileSync(`${MEDIA}/master.mov`, to) },
  'out/cover.jpg': { facts: { width: 1280, height: 720 }, make: (to) => copyFileSync(`${MEDIA}/cover.jpg`, to) }
}

export const git = (dir: string, ...args: string[]): string => execFileSync('git', ['-C', dir, '-c', 'user.name=stage', '-c', 'user.email=stage@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', windowsHide: true }).trim()
export const commit = (dir: string, files: Files, what: string): string => {
  for (const [name, body] of Object.entries(files)) {
    if (body === null) rmSync(`${dir}/${name}`)
    else {
      mkdirSync(dirname(`${dir}/${name}`), { recursive: true })
      writeFileSync(`${dir}/${name}`, body)
    }
  }
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '--allow-empty', '-m', what)
  return git(dir, 'rev-parse', 'HEAD')
}

/** Its folder and its commits, made once in the repository `repo`. */
function folderOf(r: Result, repo: string, dir: string): { cwd: string; git?: { base: string; head: string } } {
  if (r.record === 'none' || r.away) return { cwd: dir }
  if (r.record === 'gone') return { cwd: dir, git: { base: 'a'.repeat(40), head: 'b'.repeat(40) } }
  const branch = `astera/result-${basename(dir)}`
  const at = (what: string): string => git(repo, 'rev-parse', `refs/tags/${branch}-${what}`)
  if (!existsSync(dir)) {
    git(repo, 'worktree', 'add', '-q', '-b', branch, dir, 'main')
    for (const [what, files] of [['before', r.had], ['after', r.did]] as const) {
      commit(dir, files ?? {}, what)
      git(dir, 'tag', `${branch}-${what}`)
    }
    if (r.since) commit(dir, r.since, 'since')
    for (const name of r.made ?? []) {
      mkdirSync(dirname(`${dir}/${name}`), { recursive: true })
      FILMS[name].make(`${dir}/${name}`)
    }
  }
  // Its times are told anew each time it is shown
  for (const name of r.made ?? []) utimesSync(`${dir}/${name}`, new Date(ago(r.ago + 1)), new Date(ago(r.ago + 1)))
  return { cwd: dir, git: { base: at('before'), head: at('after') } }
}

type Rec = Record<string, unknown>
const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString()

/** They, after the Jobs of `s`. */
export function addResults(s: OrchState, all: readonly Result[], projects: Record<string, string>, pathOf: (id: string) => string, dir: string): void {
  const into = s as unknown as Record<string, Rec[]>
  all.forEach((r, i) => {
    const n = into.jobs.length
    const projectId = projects[r.project] ?? Object.values(projects)[0]
    const { cwd, git: range } = folderOf(r, pathOf(projectId), `${dir}/${i}`)
    const [job, run, task, from, to] = [`job_${n}`, `run_${n}`, `task_${n}_0`, ago(r.ago + r.took), ago(r.ago)]
    const did = (more: Rec): Rec => ({ id: `disp_${n}_0_1`, taskId: task, provider: typeof r.who === 'string' ? r.who : 'external', accountId: `acc_${r.who}`, sessionId: `ses_${n}_0_1`, cwd, specPath: `${cwd}/s.md`, startedAt: from, endedAt: to, workerState: 'ready', retained: false, outcome: 'succeeded', ...more })
    // `autoDispatch`: Astera itself places what is sent back
    into.jobs.push({ id: job, objective: r.title, cwd: pathOf(projectId), projectId, createdAt: from, autoDispatch: true })
    into.runs.push({ id: run, jobId: job, ordinal: 1, createdAt: from, worktree: cwd, ...(r.away ? {} : { endedAt: to }), ...(r.merged ? { mergedAt: to } : {}) })
    into.tasks.push({
      id: task, runId: run, title: r.task, spec: r.task, deps: [], status: r.away ? 'dispatched' : r.failed ? 'failed' : 'completed', consecutiveFailures: r.failed ? 3 : 0, createdAt: from, updatedAt: to, accountIds: [r.who === 'codex' ? 'acc_codex' : 'acc_claude'],
      ...(r.checks ? { checks: r.checks.map((c) => ({ startedAt: to, endedAt: to, ...c })), validateConfigIds: r.checks.map((c) => c.configId) } : {}),
      ...(range && !r.record ? { checked: { head: range.head, clean: true } } : {}),
      ...(r.review ? { reviewIssues: r.review.issues.map((x, k) => ({ id: `issue_${k}`, ...x })) } : {}),
      ...(r.away ? { revision: 2, placement: { runtimeId: 'rt_box', accountIds: [], provider: 'claude', by: 'person' } } : {})
    })
    into.dispatches.push(did({ ...(typeof r.who === 'object' ? { externalAgent: r.who } : {}), ...(range ? { git: range } : {}), ...(r.report ? { report: r.report } : {}) }))
    if (r.review) into.dispatches.push(did({ id: `disp_${n}_0_r`, sessionId: `ses_${n}_0_r`, startedAt: to, review: true, provider: r.review.by, accountId: `acc_${r.review.by}` }))
    if (r.away) into.dispatches.push(did({ id: `disp_${n}_0_2`, sessionId: `ses_${n}_0_2`, revision: 2, startedAt: ago(8), endedAt: undefined, outcome: undefined, remote: { key: `plc_${'0'.repeat(32)}`, runtimeId: 'rt_box', computer: r.away, base: 'a'.repeat(40), phase: 'placed', state: { at: 'working' } } }))
  })
}
