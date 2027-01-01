// Two computers for looking at the app and for its proof: real Gateways over made-up Jobs and sessions, so that no agent runs
// and no name of this PC is on a picture. `index.mjs` starts it with a folder and a port, and tells it what to do on that
// port of 127.0.0.1; the computers are at the two after it.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { startTestHost, type TestHost, type TestSessions } from '../../../src/host/placements/testHost'
import { loadOrCreateIdentity } from '../../../src/core/remote/identity'
import type { PhoneGrant } from '../../../src/core/remote/phoneGrant'
import { openSecretStore } from '../../../src/core/secrets/secretStore'
import { addResults, CHECKS, commit, FILMS, git, RESULTS } from './results'
import { HAPPENED, scene, type Happened, type Scene } from './scenes'
import { begun, CARDS, goOn, talks, type Talk } from './talks'

const cleanups: Array<() => Promise<void> | void> = []
interface Computer { h: TestHost; sessions: TestSessions; projects: Record<string, string>; talks: Map<string, Talk>; dir: string; /** How the next change goes wrong. */ lose?: string; media?: string; /** What it says of what happened on it, where that is not what did. */ happens?: string }
const computers: Computer[] = []

mkdirSync(process.argv[2], { recursive: true })
// git tells of real paths alone, and a Mac's temporary folder is behind a link
const HOME = realpathSync(process.argv[2])
const PORT = Number(process.argv[3])

const windowOf = (usedPercent: number) => ({ usedPercent, resetsAt: null })
const USAGE: { id: string; name: string; provider: string; session: ReturnType<typeof windowOf> | null; weekly: ReturnType<typeof windowOf> | null; readAt: string | null }[] = [
  { id: 'a1', name: 'Claude 업무용', provider: 'claude', session: windowOf(36), weekly: windowOf(62), readAt: new Date().toISOString() },
  { id: 'a2', name: 'Codex 개인', provider: 'codex', session: windowOf(91), weekly: windowOf(40), readAt: new Date().toISOString() },
  { id: 'a3', name: 'Claude 예비', provider: 'claude', session: null, weekly: null, readAt: null }
]
const COPILOT = { id: 'ext_0000c0de', agentId: 'github-copilot-cli', name: 'Copilot', mark: 'copilot', state: 'ready' }
const AWAY = { status: 503, body: { error: 'build-box does not answer now', code: 'RUNTIME_OFFLINE', on: 'build-box' } }
async function computer(name: string, port: number, folders: Record<string, string>): Promise<void> {
  const all = new Map<string, Talk>()
  const sessions: TestSessions = { rows: [], typed: [], transcript: (id) => all.get(id)?.file }
  // The same each time, so that the phone stays paired
  const at = { profileDir: `${HOME}/${port}/profile`, home: `${HOME}/${port}/home` }
  if (!existsSync(at.profileDir)) {
    for (const d of [at.profileDir, at.home]) mkdirSync(d, { recursive: true })
    // They work what is sent back, and nothing of them is started: testHost.ts writes that down
    writeFileSync(`${at.profileDir}/accounts.json`, JSON.stringify({ accounts: (['claude', 'codex'] as const).map((provider) => ({ id: `acc_${provider}`, label: provider, configDir: `${at.home}/cfg/${provider}`, color: '#888', createdAt: new Date().toISOString(), provider })) }))
    for (const [provider, file] of [['claude', '.credentials.json'], ['codex', 'auth.json']]) {
      mkdirSync(`${at.home}/cfg/${provider}`, { recursive: true })
      writeFileSync(`${at.home}/cfg/${provider}/${file}`, '{}')
    }
    writeFileSync(`${at.profileDir}/app-settings.json`, '{"orchAlwaysOnMigrated":true}')
  }
  rmSync(`${at.profileDir}/orch`, { recursive: true, force: true })
  // Its events are named for the boot: a phone that knew those of the last one takes none of these for them
  const h = await startTestHost({ name, version: '1.6.0', events: true, bootId: randomUUID().replaceAll('-', ''), gateway: { port }, sessions, at }, cleanups)
  h.lets.listen = ['192.0.2.10']
  const call = h.orch.call
  h.orch.call = async (req, ...rest) => {
    const lose = CHANGES.has(req.cmd) ? me.lose : undefined
    if (lose) delete me.lose
    if (lose === 'enter') return { status: 409, body: { error: 'a menu came up meanwhile', code: 'SESSION_TEXT_LEFT', reason: 'prompt' } }
    if (lose && lose !== 'time') {
      setTimeout(() => void h.plug(), 2_500)
      if (lose !== 'answer') {
        if (lose === 'boot') h.lets.boot = `b_${Date.now()}`
        await h.unplug()
        return { status: 503, body: { error: 'the network went before it came' } }
      }
    }
    const r = await answer(req, rest)
    if (lose === 'answer') await h.unplug()
    if (lose === 'time') await new Promise((r) => setTimeout(r, 8_000))
    return r
  }
  const answer = async (req: Parameters<typeof call>[0], rest: unknown[]): Promise<{ status: number; body: unknown }> => {
    const r = (await call(req, ...(rest as []))) as { status: number; body: unknown }
    if (req.cmd === 'sessions-send' && r.status === 200) hear(all.get(String(req.args.id))!, String(req.args.text))
    // The same of a chat's turn
    if (req.cmd === 'sessions-cancel' && r.status === 400) return stopped(all.get(String(req.args.id))!)
    // Its chats are terminals to the Host, which refuses this as the last thing: whoever may not answer was told before
    if (req.cmd === 'sessions-answer' && r.status === 400 && String((r.body as { error?: unknown }).error).endsWith('is for chat sessions')) return answered(all.get(String(req.args.id))!, String(req.args.request), req.args.answer as never)
    // No account and no agent of these is one the Host could start: whoever may not start one was told before
    if (req.cmd === 'sessions-create' && r.status !== 200 && r.status !== 403) return start(String(req.args.project), req.args)
    // Whoever may not see or change it was told before
    if (req.cmd === 'sessions-models' && r.status === 400) return modelsOf(all.get(String(req.args.id))!)
    if (req.cmd === 'sessions-model' && r.status === 400) return pick(all.get(String(req.args.id))!, req.args)
    if (req.cmd === 'accounts-models' && r.status !== 200 && r.status !== 403) return { status: 200, body: { ...MODELS[req.args.account === 'a2' ? 'codex' : 'claude'] } }
    if (req.cmd === 'agents-list') return { status: 200, body: port === PORT + 1 ? [COPILOT] : [] }
    if (r.status !== 200 && req.cmd !== 'runtime-overview' && req.cmd !== 'accounts-usage') return r
    r.status = 200
    const of = (row: Record<string, unknown>): Record<string, unknown> => ({ ...row, ...all.get(String(row.id))?.over })
    // The sessions made up here are none its pty registry knows
    if (req.cmd === 'jobs-get') {
      const job = r.body as { tasks?: { id: string }[] }
      return { ...r, body: { ...job, tasks: job.tasks?.map((t) => { const id = `${t.id.replace('task', 'ses')}_1`; return all.has(id) ? { ...t, sessionId: id } : t }) } }
    }
    if (req.cmd === 'sessions-list') return { ...r, body: (r.body as Record<string, unknown>[]).map(of) }
    if (req.cmd === 'activity-list' && me.happens === 'older') return { status: 501, body: { error: 'this Host does not answer activity-list', code: 'NOT_OFFERED' } }
    if (req.cmd === 'activity-list' && me.happens === 'nothing') return { ...r, body: { rows: [] } }
    if (req.cmd === 'activity-list')
      return {
        ...r,
        body: {
          rows: (r.body as { rows: Record<string, unknown>[] }).rows.map((x) => {
            if (!x.session) return x
            const session = of(x.session as Record<string, unknown>)
            return { ...x, session, ...((x.what === 'asks' && session.needs) || (x.what === 'limit' && session.limit) ? { stands: 'open' } : {}) }
          })
        }
      }
    if (req.cmd === 'runtime-overview') return { ...r, body: { ...(r.body as object), platform: 'win32', cpu: { percent: 42, cores: 16 }, memory: { total: 100, available: 32 }, disk: { free: 13, total: 100, where: 'projects' } } }
    if (req.cmd === 'tasks-media') {
      const media = r.body as { files: { rel: string }[]; total: number }
      const files = media.files.map((f) => ({ ...f, facts: FILMS[f.rel]?.facts }))
      if (files.length === 0) return r
      if (me.media === 'offline') return AWAY
      if (me.media === 'older') return { status: 501, body: { error: 'build-box needs a newer Astera', code: 'NOT_OFFERED', on: 'build-box' } }
      return { ...r, body: { ...media, files, ...(me.media === 'many' ? { total: 34 } : me.media === 'left' ? { left: 3 } : {}) } }
    }
    if (req.cmd === 'sessions-media' && r.status === 200) return { ...r, body: { ...(r.body as object), facts: FILMS[(r.body as { rel: string }).rel]?.facts } }
    if (req.cmd === 'tasks-media-chunk' || req.cmd === 'sessions-media-chunk') {
      if (me.media === 'slow') await new Promise((r) => setTimeout(r, 1_500))
      if (me.media === 'away') return AWAY
      if (me.media === 'changed') return { status: 409, body: { error: 'the file is another one now', code: 'FILE_REPLACED' } }
      if (me.media === 'gone') return { status: 404, body: { error: 'no such file', code: 'FILE_NOT_FOUND' } }
    }
    if (req.cmd === 'accounts-usage') return { ...r, body: { accounts: port === PORT + 1 ? USAGE : [] } }
    if (req.cmd === 'sessions-facts') return { ...r, body: { ...(r.body as object), ...all.get(String(req.args.id))?.facts } }
    return r
  }
  let made = 0
  const start = (project: string, args: Record<string, unknown>): { status: number; body: unknown } => {
    const folder = h.state().projects.find((p) => p.id === project)
    if (!folder) return { status: 404, body: { error: `unknown project: ${project}` } }
    const t = begun(`${HOME}/${port}/talks`, `s_begun_${++made}`, folder.path, String(args.prompt), { account: args.account as string | undefined, ...(args.agent ? { agent: { id: COPILOT.id, name: COPILOT.name } } : {}) })
    all.set(t.row.id, t)
    sessions.rows.push(t.row)
    setTimeout(() => {
      goOn(t, [{ ai: ['먼저 관련 파일부터 읽어 보겠습니다.', ['Read', { file_path: 'src/cart/view.tsx' }, 'ok'], '품절된 상품이 있으면 장바구니 위에 안내 문구를 보이게 했습니다.'] }])
      t.row.state = 'waiting'
    }, 6_000)
    return { status: 200, body: { id: t.row.id, kind: 'chat' } }
  }
  const projects: Record<string, string> = {}
  await h.orch.ready()
  for (const [key, title] of Object.entries(folders)) {
    const dir = `${at.home}/${title}`
    if (!existsSync(dir)) {
      mkdirSync(dir)
      git(dir, 'init', '-q', '-b', 'main')
      commit(dir, { 'README.md': `# ${title}\n` }, 'first')
    }
    const known = (): string | undefined => h.state().projects.find((p) => p.name === title)?.id
    if (!known()) await h.ok('projects-add', { path: dir })
    projects[key] = known()!
  }
  writeFileSync(`${at.profileDir}/run-configs.json`, JSON.stringify(Object.fromEntries(h.state().projects.map((p) => [p.path, CHECKS]))))
  const me: Computer = { h, sessions, projects, talks: all, dir: `${HOME}/${port}/talks` }
  computers.push(me)
}

/** What `lose` is of. */
const CHANGES = new Set(['sessions-send', 'sessions-answer', 'questions-answer', 'sessions-cancel', 'sessions-create', 'jobs-run', 'runs-stop', 'runs-resume', 'tasks-revise', 'tasks-recheck', 'sessions-model'])

/** An event of its own, as the Host makes them of what its agents do. */
function happened(c: Computer, type: Happened[1], of: Happened[2], payload: Happened[3] = {}, minutes = 0): void {
  c.h.lets.at = new Date(Date.now() - minutes * 60_000).toISOString()
  const at = 'job' in of ? { jobId: `job_${of.job}`, runId: `run_${of.job}`, projectId: c.h.state().jobs.find((j) => j.id === `job_${of.job}`)?.projectId } : { sessionId: of.session, projectId: c.h.state().projects.find((p) => p.path === (c.talks.get(of.session)?.row.cwd ?? c.h.state().dispatches.find((d) => d.sessionId === of.session)?.cwd))?.id }
  c.h.events!.recorded([{ type, ...at, payload: 'job' in of ? { id: at.runId, ...payload } : { session: { id: of.session }, ...payload } }])
  delete c.h.lets.at
}
/** Its turn is at its end, and it asks nothing. */
function rests(t: Talk): void {
  t.row.state = 'waiting'
  happened(computers.find((c) => c.talks.has(t.row.id))!, 'session.turn_ended', { session: t.row.id })
}

/** A message is in its conversation, and answered after a while. */
function hear(t: Talk, text: string): void {
  t.file ??= `${computers.find((c) => c.talks.has(t.row.id))!.dir}/${t.row.id}.jsonl`
  goOn(t, [{ me: text }])
  t.row.state = 'working'
  setTimeout(() => {
    if (t.row.state !== 'working') return
    goOn(t, [{ ai: ['네, 그렇게 바꾸겠습니다. 관련 테스트도 함께 고치겠습니다.'] }])
    rests(t)
  }, 8_000)
}
function stopped(t: Talk): { status: number; body: unknown } {
  const ran = t.row.state === 'working'
  t.row.state = 'waiting'
  return { status: 200, body: { outcome: ran ? 'confirmed' : 'not-running' } }
}

/** Its card is answered once, and the session goes on for a moment. */
function answered(t: Talk, request: string, answer: { kind: string; decision?: string }): { status: number; body: unknown } {
  const asked = (t.facts?.requests as { id: string }[] | undefined)?.some((r) => r.id === request)
  if (!asked) return { status: 409, body: { error: `no open request: ${request}`, reason: 'not-open' } }
  quiet(t)
  t.row.state = 'working'
  setTimeout(() => {
    goOn(t, [{ ai: [answer.decision === 'decline' ? '알겠습니다. 실행하지 않고 다른 방법을 찾겠습니다.' : answer.kind === 'question' ? '답해 주신 대로 이어서 만들겠습니다.' : '명령이 끝났습니다. 이어서 테스트를 돌리겠습니다.'] }])
    t.row.state = 'waiting'
  }, 4_000)
  return { status: 200, body: { answered: true } }
}
/** What each account's agent offers. The first is refused when it is picked, as one a plan does not include. */
const LEVELS = ['low', 'medium', 'high', 'xhigh']
const MODELS = {
  claude: { model: 'opus', effort: 'high', models: [{ id: 'fable', name: 'Fable 5.2', efforts: LEVELS }, { id: 'opus', name: 'Opus 5.6', default: true, efforts: LEVELS }, { id: 'sonnet', name: 'Sonnet 5.6', efforts: LEVELS }, { id: 'haiku', name: 'Haiku 5.5' }] },
  // One that brings every model it knows of, and says nothing of how hard they think
  other: { model: 'open/coder-7b', effort: null, models: Array.from({ length: 16 }, (_, i) => ({ id: `open/coder-${7 * (i + 1)}b`, name: `open/coder-${7 * (i + 1)}b` })) },
  codex: { model: 'gpt-5.6-sol', effort: 'medium', models: [{ id: 'gpt-5.6-sol', name: 'GPT-5.6-Sol', default: true, efforts: LEVELS }, { id: 'gpt-5.5', name: 'GPT-5.5', efforts: LEVELS }] }
}
const REFUSED = 'fable'
const picked = new WeakMap<Talk, { model: string; effort?: string }>()
function modelsOf(t: Talk): { status: number; body: unknown } {
  const list = MODELS[t.row.agent || t.over.agent ? 'other' : t.row.provider === 'codex' || t.over.provider === 'codex' ? 'codex' : 'claude']
  return { status: 200, body: { ...list, ...picked.get(t) } }
}
function pick(t: Talk, { model, effort }: { model?: unknown; effort?: unknown }): { status: number; body: unknown } {
  if (model === REFUSED) return { status: 409, body: { error: 'the agent did not take this model' } }
  picked.set(t, { model: String(model), effort: effort as string | undefined })
  return modelsOf(t)
}
/** It asks nothing any more. */
function quiet(t: Talk): void {
  delete t.facts
  for (const k of ['needs', 'askedAt', 'limit']) delete t.over[k]
}

const COMMANDS: Record<string, (c: Computer, q: Record<string, string>) => unknown> = {
  scene: async (c, q) => {
    const made: Scene = scene(q.name, c.projects, (id) => c.h.state().projects.find((p) => p.id === id)!.path)
    const pathOf = (id: string): string => c.h.state().projects.find((p) => p.id === id)!.path
    if (q.name === 'all') {
      const made = pathOf(c.projects.video)
      mkdirSync(`${made}/out`, { recursive: true })
      for (const [rel, f] of Object.entries(FILMS)) if (!existsSync(`${made}/${rel}`)) f.make(`${made}/${rel}`)
    }
    if (q.name === 'all') addResults({ ...made.state, projects: [] }, RESULTS, c.projects, pathOf, `${c.dir}/../results`)
    // Its events come from commands alone: the lists are read again by the pull, or within a minute
    Object.assign(c.h.state(), made.state)
    c.talks.clear()
    for (const t of talks(q.name, c.dir, c.projects, (id) => c.h.state().projects.find((p) => p.id === id)!.path)) c.talks.set(t.row.id, t)
    c.sessions.rows = [...c.talks.values()].map((t) => t.row)
    if (q.name === 'all') for (const [minutes, type, of, payload] of HAPPENED) happened(c, type, of, payload, minutes)
    return { jobs: made.state.jobs.length, sessions: c.talks.size }
  },
  // One more turn of a session: `me`, `ai`, or `run` a command; `n` of them, `every` so many ms
  say: async (c, q) => {
    const t = c.talks.get(q.id)!
    const one = (i: number): void => goOn(t, [q.me ? { me: q.me } : { ai: [q.run ? ['Bash', { command: q.run }, 'ok'] : `${q.ai}${q.n ? ` ${i + 1}` : ''}`] }])
    one(0)
    for (let i = 1; i < Number(q.n ?? 1); i++) setTimeout(one, i * Number(q.every ?? 1000), i)
  },
  is: (c, q) => {
    const t = c.talks.get(q.id)!
    if (q.state) t.row.state = q.state as typeof t.row.state
    if (q.alive) t.row.alive = q.alive === 'yes'
    if (q.clear) quiet(t)
  },
  // `what` of an event, to a `job` by its number or a `session`
  tell: (c, q) => happened(c, q.what as Happened[1], q.session ? { session: q.session } : { job: Number(q.job) }, q.prompt ? { prompt: q.prompt } : {}),
  // One of `CARDS`, asked by a session
  ask: (c, q) => {
    const t = c.talks.get(q.id)!
    t.facts = CARDS[q.card]
    t.row.state = 'waiting'
    t.row.alive = true
    Object.assign(t.over, { needs: t.facts.prompt === 'permission' ? 'permission' : 'answer', askedAt: new Date().toISOString() })
    happened(c, 'session.input_needed', { session: q.id }, { prompt: t.facts.prompt })
  },
  // The next change: its `answer` never comes, the `text` itself never came, or that and the computer started again (`boot`);
  // or it takes its `time`, or is typed without its `enter`
  lose: (c, q) => void (c.lose = q.what),
  // The files of a result from now on: offline | older | many | left, and a piece of one: slow | away | changed | gone
  media: (c, q) => void (c.media = q.are),
  // What happened, from now on: nothing | older, which is a computer that cannot say
  happens: (c, q) => void (c.happens = q.is),
  /** One of `FILMS`, as it is on this computer. */
  made: (c, q) => ({ sha256: createHash('sha256').update(readFileSync(`${c.h.state().projects.find((p) => p.id === c.projects.video)!.path}/${q.file}`)).digest('hex') }),
  // The checks that run now end, one after another, each with the next of `codes`
  checked: async (c, q) => {
    for (const code of q.codes.split(',')) {
      for (const end = Date.now() + 10_000; c.h.checks() === 0; await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) throw new Error('no check runs')
      c.h.endCheck(Number(code))
      await new Promise((r) => setTimeout(r, 100))
    }
  },
  // What was sent back last is done, with what its agent says of it
  reported: async (c, q) => {
    for (const end = Date.now() + 10_000; c.h.starts.length === 0; await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) throw new Error('nothing was begun')
    return c.h.reports(c.h.starts.at(-1)!, 'succeeded', q.body)
  },
  // How often a text was typed and entered
  typed: (c, q) => c.sessions.typed.filter((t) => t === q.text).length,
  // How much of an account is used up, in percent
  used: (_, q) => void Object.assign(USAGE[Number(q.account)], { session: windowOf(Number(q.n)), readAt: new Date().toISOString() }),
  offer: (c) => c.h.qr(),
  offered: (c, q) => c.h.phones!.offerState(q.id),
  accept: (c, q) => c.h.phones!.answer({ id: q.id, digits: q.digits, accept: true, grant: grantOf(c, q) }),
  grant: (c, q) => c.h.ok('phones-set', { id: c.h.phones!.list().at(-1)!.id, grant: grantOf(c, q) }),
  revoke: (c) => c.h.ok('phones-revoke', { id: c.h.phones!.list().at(-1)!.id }),
  phones: (c) => c.h.phones!.list().map(({ name, connected }) => ({ name, connected })),
  // A key and its certificate as a computer has them, for a server that is none (proof/drive.mjs)
  identity: async () => {
    const { keyPem, certPem, spkiSha256 } = await loadOrCreateIdentity(await openSecretStore({ dir: `${HOME}/desk`, profileDir: HOME }), { displayName: 'desk' })
    return { keyPem, certPem, spkiSha256 }
  },
  unplug: (c) => c.h.unplug(),
  plug: (c) => c.h.plug(),
  on: (c, q) => {
    c.h.lets.phones = q.is !== 'no'
    if (!c.h.lets.phones) c.h.closeConns(c.h.phones!.closeAll(), 'PHONE_OFF')
  }
}
const grantOf = (c: Computer, q: Record<string, string>): PhoneGrant => ({
  actions: (q.allow ? q.allow.split(',') : []) as PhoneGrant['actions'],
  projects: (q.projects ? q.projects.split(',') : Object.keys(c.projects)).map((k) => c.projects[k]),
  namesOnly: q.names === 'yes'
})

await computer('작업실 PC', PORT + 1, { shop: 'shop-api', video: 'product-video', admin: 'admin-web' })
await computer('노트북', PORT + 2, { shop: 'shop-api', docs: 'team-docs' })
http
  .createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x')
    const { on = '0', ...q } = Object.fromEntries(url.searchParams)
    let out: unknown
    try {
      const command = url.pathname.slice(1)
      out = command in COMMANDS ? await COMMANDS[command](computers[Number(on)], q) : { error: 'no such command' }
    } catch (e) {
      out = { error: String(e) }
    }
    // Whoever asks may be busy with a phone for longer than an idle connection is kept, and would write into a closed one
    res.setHeader('connection', 'close').end(JSON.stringify(out ?? null))
  })
  .listen(PORT, '127.0.0.1', () => console.log('ready'))
const end = async (): Promise<void> => {
  for (const c of cleanups.splice(0).reverse()) await c()
  process.exit(0)
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, end)
COMMANDS.end = () => void setTimeout(end, 50)
