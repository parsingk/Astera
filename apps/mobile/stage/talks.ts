// The sessions of a made-up computer and what was said in them, written as Claude writes its transcripts. What a Host knows
// from elsewhere (a chat's cards, a limit, Codex) is put over its answers in stage.ts.
import { appendFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import type { HostSession } from '../../../src/core/orchestration/command'

const MIN = 60_000
const iso = (ms: number): string => new Date(Date.now() - ms).toISOString()
type Rec = Record<string, unknown>
/** A tool: its name, what it was given, and how it ended; without an end it runs. */
type Did = [name: string, input: Rec, end?: string | { bad: string }]
type Said = { me: string } | { ai: (string | Did)[] }

let n = 0
export function lines(said: Said[], from: number, step: number): string[] {
  return said.flatMap((s, i) => {
    const timestamp = iso(Math.max(0, from - i * step))
    if ('me' in s) return [JSON.stringify({ type: 'user', uuid: `u${++n}`, timestamp, message: { role: 'user', content: s.me } })]
    return s.ai.flatMap((x) => {
      const id = `t${++n}`
      const content = typeof x === 'string' ? [{ type: 'text', text: x }] : [{ type: 'tool_use', id, name: x[0], input: x[1] }]
      const made = [{ type: 'assistant', uuid: `a${n}`, timestamp, message: { id: `m${n}`, role: 'assistant', content } }] as Rec[]
      if (typeof x !== 'string' && x[2] !== undefined) {
        const bad = typeof x[2] === 'object'
        made.push({ type: 'user', uuid: `r${n}`, timestamp, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: typeof x[2] === 'object' ? x[2].bad : x[2], ...(bad ? { is_error: true } : {}) }] } })
      }
      return made.map((m) => JSON.stringify(m))
    })
  })
}

const read = (p: string): Did => ['Read', { file_path: `D:\\shop-api\\${p}` }, '1\timport …']
const edit = (p: string): Did => ['Edit', { file_path: `D:\\shop-api\\${p}`, old_string: 'a', new_string: 'b' }, 'ok']
const run = (command: string, end?: string | { bad: string }): Did => ['Bash', { command }, end]

const CANCEL: Said[] = [
  { me: '주문 조회 API의 오류 응답부터 한 형식으로 맞춰 줘.' },
  { ai: [read('src/orders/get.ts'), edit('src/orders/get.ts'), edit('src/orders/list.ts'), edit('src/errors.ts'), '조회 API의 오류 응답을 `code`와 `message` 두 값으로 맞췄습니다.'] },
  { me: '취소 API도 같은 오류 형식으로 바꿔 줘. 기존 테스트는 그대로 통과해야 해.' },
  {
    ai: [
      '취소 API가 쓰는 오류 코드는 5개입니다. 이미 있는 형식에 맞추고, 화면에서 쓰는 코드 이름은 그대로 두겠습니다.',
      ...['cancel.ts', 'cancel.test.ts', 'refund.ts', 'types.ts', 'routes.ts', 'errors.ts'].map((f) => read(`src/orders/${f}`)),
      ...['cancel.ts', 'refund.ts', 'types.ts', 'errors.ts'].map((f) => edit(`src/orders/${f}`)),
      '이미 배송된 주문을 취소하면 `400` 대신 `409`를 돌려주도록 고쳤습니다. 지금 테스트를 돌리고 있습니다.',
      run('npm test')
    ]
  }
]
const SHAPES: Said[] = [
  { me: '여러 모양을 한 번에 보여 줘' },
  {
    ai: [
      '# 큰 제목\n\n본문은 **굵게**, *기울여*, ~~지운 글~~, `짧은 코드`, 그리고 `src/orders/services/cancellation/partial-refund.service.ts` 같은 긴 경로도 있습니다. [공식 문서](https://docs.example.com/guide)를 보세요. [여기는 눌러도 열리지 않습니다](javascript:alert(1)).\n\n## 할 일\n\n- [x] 오류 형식 정하기\n- [ ] 취소 API에 적용\n\n1. 첫 번째 단계입니다. 줄이 길어지면 번호 아래로 들어가지 않고 글 아래에 맞춰집니다.\n2. 두 번째 단계\n   - 안쪽 항목\n     - 더 안쪽 항목\n\n> 인용한 글입니다. 두 줄이 넘어가면 왼쪽 선이 함께 길어집니다.\n\n```ts\nexport function toError(e: ApiError) {\n  return { error: { code: e.code ?? \'UNKNOWN\', message: e.message } }\n}\n```\n\n| 상태 | 뜻 | 건수 |\n|---|---|--:|\n| `400` | 잘못된 요청 | 12 |\n| `409` | 이미 배송됨 | 3 |\n\n---\n\n![구조 그림](https://example.com/a.png)\n\n<script>alert(1)</script>',
      ['mcp__jira__search', { query: 'SHOP-12' }, 'ok'], run('npm run lint', { bad: 'exit 1\nsrc/a.ts:3 no-unused-vars' }),
      '```\n' + Array.from({ length: 460 }, (_, i) => `${i + 1}번째 줄 const value${i} = ${i}`).join('\n') + '\n```'
    ]
  },
  { me: '아주 긴 글을 붙여 넣은 경우입니다. '.repeat(60) },
  { ai: ['네, 읽었습니다.'] }
]
const DEPLOY: Said[] = [
  { me: '이 저장소의 배포 순서를 정리해 줘' },
  { ai: [read('docs/deploy.md'), '세 단계로 배포합니다.\n\n1. `npm run build`\n2. `npm run package`\n3. `npm run deploy`\n\n자세한 설명은 docs/deploy.md에 있습니다.'] },
  { me: '배포 스크립트에서 위험한 곳을 찾아 줘' },
  { ai: [read('scripts/deploy.sh'), '고칠 곳은 두 군데입니다.\n\n1. 빌드가 실패해도 다음 단계로 넘어갑니다.\n2. 이전 버전으로 되돌리는 명령이 없습니다.\n\n어느 것부터 고칠까요?'] }
]
const LOGS: Said[] = [
  { me: '로그 폴더가 얼마나 큰지 봐 줘' },
  { ai: [run('du -sh logs/*', '1.1G'), 'logs 폴더는 2.4 GB입니다.\n\n```\n2026-10   1.1 GB\n2026-11   0.8 GB\n2026-12   0.5 GB\n```\n\n대부분 30일이 지난 파일입니다.'] },
  { me: '30일이 지난 로그를 지워 줘' },
  { ai: [run('find logs -mtime +30 -delete', ''), '로그 214개를 지웠습니다.\n38개가 남아 있습니다.'] }
]
const MIGRATE: Said[] = [{ me: '개발 DB에 결제 테이블을 옮겨 줘' }, { ai: [read('migrations/014_payment.sql'), '옮길 테이블은 세 개입니다. 먼저 개발 DB에서 실행해 보겠습니다.', run('npm run migrate -- --env dev')] }]
const VIDEO: Said[] = [{ me: '상품 소개 영상을 30초로 만들어 줘' }, { ai: ['장면 네 개로 나눴습니다. 음악을 정하면 바로 이어서 만들겠습니다.'] }]
const FILMED: Said[] = [
  { me: '소개 영상을 렌더해 줘' },
  { ai: [run('npm run render', 'ok'), '영상을 다 만들었습니다.\n\n- 완성본: `out/intro-final.mp4`\n- 짧은 영상: [intro-teaser.mp4](out/intro-teaser.mp4)\n\n표지는 out/cover.jpg에 저장했습니다. 편집용 원본은 `master.mov`입니다.'] },
  { me: '다른 표지도 있어?' },
  { ai: ['`cover-2.jpg`는 아직 만들지 않았습니다.'] }
]
const LONG: Said[] = Array.from({ length: 500 }, (_, i): Said[] => [
  { me: `${i + 1}번째 부탁입니다. 이 부분도 확인해 주세요.` },
  { ai: [read(`src/part${i}.ts`), run(`npm test -- part${i}`, 'ok'), `${i + 1}번째 답입니다. **part${i}**에서 고칠 곳을 ${(i % 4) + 1}개 찾았습니다.\n\n${'- 확인한 항목입니다\n'.repeat((i % 4) + 1)}`] }
]).flat()

export interface Talk { row: HostSession; over: Rec; facts?: Rec; file?: string }
type Base = Pick<HostSession, 'id' | 'kind' | 'title'> & { said?: Said[]; from: number; /** When it last went on. */ to?: number; project: string; state?: 'working' | 'waiting' | 'unknown'; alive?: boolean; provider?: string; agent?: { id: string; name: string }; over?: Rec; facts?: Rec }

export function talks(name: string, dir: string, projects: Record<string, string>, folderOf: (id: string) => string): Talk[] {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const ask = (at: number, needs: string): Rec => ({ needs, askedAt: iso(at) })
  const all: Base[] = [
    { id: 'ses_0_2_1', kind: 'chat', title: '취소 API에 적용', said: CANCEL, from: 9 * MIN, project: 'shop', state: 'working' },
    { id: 's_db', kind: 'chat', title: '결제 모듈 DB 이전', said: MIGRATE, from: 6 * MIN, project: 'shop', over: ask(2 * MIN, 'permission'), facts: { prompt: 'permission', requests: [{ id: 'r1', kind: 'approval', about: { tool: 'Bash', lines: ['npm run migrate -- --env dev'] }, decisions: ['accept', 'decline'] }] } },
    { id: 's_video', kind: 'chat', title: '상품 소개 영상', said: VIDEO, from: 12 * MIN, project: 'video', over: ask(9 * MIN, 'answer'), facts: { prompt: 'question', requests: [{ id: 'r2', kind: 'question', form: { questions: [{ question: '배경 음악을 무엇으로 할까요?', options: [{ label: '잔잔한 피아노' }, { label: '경쾌한 신시사이저' }, { label: '음악 없이' }] }] } }] } },
    { id: 's_deploy', kind: 'terminal', title: '배포 스크립트 점검', said: DEPLOY, from: 41 * MIN, project: 'shop', facts: { model: 'Opus 5.6' } },
    { id: 's_logs', kind: 'terminal', title: '로그 정리', said: LOGS, from: 184 * MIN, project: 'shop', provider: 'codex', alive: false },
    { id: 's_limit', kind: 'chat', title: '상품 후기 요약', said: VIDEO, from: 63 * MIN, project: 'shop', over: { limit: { resetsAt: iso(-3 * 60 * MIN) } } },
    { id: 's_shapes', kind: 'chat', title: '여러 모양', said: SHAPES, from: 80 * MIN, project: 'admin' },
    { id: 's_shapes_term', kind: 'terminal', title: '여러 모양 터미널', said: SHAPES, from: 81 * MIN, project: 'admin' },
    { id: 's_long', kind: 'chat', title: '긴 대화', said: LONG, from: 1_000 * MIN, project: 'admin' },
    { id: 's_open', kind: 'chat', title: '배포 순서 정리', said: DEPLOY, from: 50 * MIN, project: 'shop', agent: { id: 'ext_opencode', name: 'OpenCode' } },
    { id: 's_company', kind: 'terminal', title: '배포 문서 정리', from: 5 * MIN, project: 'shop', state: 'working', agent: { id: 'company', name: '사내 에이전트' } },
    { id: 's_new', kind: 'chat', title: null, from: MIN, project: 'shop' }
  ]
  const films: Base[] = (['chat', 'terminal'] as const).map((kind) => ({ id: `s_films_${kind}`, kind, title: '소개 영상 렌더', said: FILMED, from: 30 * MIN, project: 'video' }))
  const many: Base[] = Array.from({ length: 300 }, (_, i) => ({ ...all[i % all.length], id: `m_${i}`, title: `${all[i % all.length].title ?? '세션'} ${i + 1}`, said: undefined }))
  return (name === 'none' ? [] : name === 'many' ? many : name === 'few' ? all.slice(3, 5) : name === 'all' ? [...all, ...films] : all).map((b): Talk => {
    const file = b.said && `${dir}/${b.id}.jsonl`
    if (file) {
      const to = b.to ?? (b.state === 'working' ? 0.2 * MIN : b.from - 2 * MIN)
      writeFileSync(file, `${lines(b.said!, b.from, (b.from - to) / Math.max(1, b.said!.length - 1)).join('\n')}\n`)
      const at = new Date(Date.now() - to)
      utimesSync(file, at, at)
    }
    const row = { id: b.id, kind: 'terminal', title: b.title, accountId: 'acc_claude', cwd: folderOf(projects[b.project] ?? Object.values(projects)[0]), alive: b.alive ?? true, state: b.state ?? 'waiting', provider: b.agent ? undefined : 'claude', sources: { status: 'hook', prompt: 'hook', usage: 'none', conversation: 'transcript' }, ...(b.agent ? { agent: b.agent } : {}) } as unknown as HostSession
    return { row, file, over: { kind: b.kind, ...(b.provider ? { provider: b.provider } : {}), ...b.over }, facts: b.facts }
  })
}
/** A chat this phone started. */
export function begun(dir: string, id: string, folder: string, prompt: string, by: { account?: string; agent?: { id: string; name: string } }): Talk {
  const file = `${dir}/${id}.jsonl`
  writeFileSync(file, `${lines([{ me: prompt }], 0, 0).join('\n')}\n`)
  const row = { id, kind: 'terminal', title: folder.split(/[\\/]/).at(-1)!, accountId: 'acc_claude', cwd: folder, alive: true, state: 'working', provider: by.agent ? undefined : 'claude' } as unknown as HostSession
  return { row, file, over: { kind: 'chat', ...(by.account === 'a2' ? { provider: 'codex' } : {}), ...(by.agent ? { agent: by.agent } : {}) } }
}
const LONG_COMMAND = [
  'docker compose -f deploy/compose.dev.yml run --rm -e NODE_ENV=development -e DATABASE_URL=postgres://dev@db:5432/shop api npm run migrate -- --env dev --from 20261201 --to 20261230 --allow-drop-column orders.legacy_state --backup /var/backups/shop-dev.sql \\',
  '  && docker compose -f deploy/compose.dev.yml run --rm api npm run seed -- --only products,orders'
].join('\n')
const permission = (id: string, lines: string[], tool = 'Bash', decisions = ['accept', 'acceptForSession', 'decline']): Rec => ({ prompt: 'permission', requests: [{ id, kind: 'approval', about: { tool, lines }, decisions }] })
/** What a session can be made to ask. */
export const CARDS: Record<string, Rec> = {
  short: permission('r10', ['npm run migrate -- --env dev', '개발용 DB에 새 결제 표를 만듭니다. 운영 DB는 건드리지 않습니다.']),
  long: permission('r11', [LONG_COMMAND, '개발용 DB에 새 결제 표를 만듭니다.']),
  edit: permission('r12', ['src/payment/refund.ts', '- return refund(order)', '+ return once(order.key, () => refund(order))'], 'Edit'),
  many: {
    prompt: 'question',
    requests: [{
      id: 'r13', kind: 'question',
      form: {
        questions: [
          { header: '음악', question: '배경 음악을 무엇으로 할까요?', options: [{ label: '잔잔한 피아노 (추천)', description: '상품 설명이 잘 들립니다' }, { label: '경쾌한 신시사이저', description: '짧은 광고에 어울립니다' }, { label: '음악 없이' }], multiSelect: false },
          { header: '자막', question: '자막은 어느 언어로 넣을까요?', options: [{ label: '한국어' }, { label: '영어' }, { label: '일본어' }], multiSelect: true }
        ]
      }
    }]
  },
  codex: { prompt: 'permission', asking: { tool: 'Bash', command: 'find logs -mtime +30 -delete', about: '30일이 지난 로그를 지웁니다' } }
}
export const goOn = (t: Talk, said: Said[]): void => appendFileSync(t.file!, `${lines(said, 0, 0).join('\n')}\n`)
