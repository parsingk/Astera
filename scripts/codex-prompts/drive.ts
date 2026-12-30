// See README.md. What starts Codex, hears it, tells its state and types into it here is what a Host does it with.
import { Terminal } from '@xterm/headless'
import { spawn } from 'node-pty'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blockedReasonOf } from '../../src/core/orchestration/blockedScreen'
import { phoneSendRefusal } from '../../src/core/orchestration/command'
import { tailLines } from '../../src/core/rolling/tailLines'
import { codexAskOf } from '../../src/core/sessions/codexAsk'
import { createCodexTurns, type CodexTurn } from '../../src/core/sessions/codexTurn'
import { buildCodexCommand } from '../../src/core/sessions/commands'
import { ptyDriver, SessionAsks } from '../../src/core/sessions/sessionDriver'
import { StatusLineManager } from '../../src/core/sessions/statusline'
import { COMMAND, startModel } from './model'

const ID = 'prompts'
const LONGEST_MS = 20_000
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const is = (ok: unknown, what: string): void => {
  if (!ok) throw new Error(what)
}

const root = await mkdtemp(join(tmpdir(), 'codex prompts '))
const [home, work] = [join(root, 'home'), join(root, 'work')]
await mkdir(home)
await mkdir(work)
const model = await startModel()
await writeFile(
  join(home, 'config.toml'),
  `model = "local"
model_provider = "local"
approval_policy = "on-request"
sandbox_mode = "read-only"
[analytics]
enabled = false
[model_providers.local]
name = "local"
base_url = "http://127.0.0.1:${model.port}/v1"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
[projects.'${work}']
trust_level = "trusted"
`
)
const scripts = new StatusLineManager(join(root, 'profile'), 'node')
await scripts.ensureFiles()
const hooks = scripts.codexHookArgs({ enforce: false, asks: true })
is(hooks?.length, 'there is no hook to start it with')

const command = buildCodexCommand(process.platform, undefined, () => true)({ initialPrompt: 'hello', extraArgs: hooks! } as never)
// Nobody's account, nothing of the session this may run in, and no way out but to the model above
const env = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !/^(ASTERA_|CLAUDE|CODEX|ANTHROPIC|OPENAI)/i.test(k))) as Record<string, string>
Object.assign(env, { CODEX_HOME: home, ASTERA_HOOK_OUT: scripts.hookOutOf(ID), HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost', TERM: 'xterm-256color' })
const pty = spawn(command.file, command.args as string[], { cwd: work, cols: 120, rows: 40, env })

const term = new Terminal({ cols: 120, rows: 40, allowProposedApi: true })
const screen = (): string[] => Array.from({ length: 40 }, (_, i) => term.buffer.active.getLine(term.buffer.active.viewportY + i)?.translateToString(true) ?? '')
let rollout: string | null = null
let [readAt, wroteAt] = [0, 0]
let over = false
const turns = createCodexTurns({
  rolloutOf: () => rollout,
  onScreen: () => {
    const reason = blockedReasonOf('codex', screen())
    return reason && (reason === 'approval' ? 'permission' : 'question')
  }
})
const write = (data: string): void => {
  wroteAt = Date.now()
  pty.write(data)
}
pty.onData((d) => {
  readAt = Date.now()
  turns.heard(ID, d)
  term.write(d)
})
term.onData((d) => pty.write(d))
pty.onExit(() => (over = true))

const now = (): Promise<CodexTurn> => turns.turnOf(ID, wroteAt || null)
const driver = ptyDriver({
  write: (_id, data) => write(data),
  lastOutputAt: () => readAt,
  asks: async () => {
    const turn = await now()
    return turn.state === 'waiting' && turn.prompt !== null
  }
})
const until = async (what: string, ok: () => unknown): Promise<void> => {
  for (const end = Date.now() + LONGEST_MS; !(await ok()); await sleep(100)) {
    is(!over, `Codex ended before ${what}`)
    is(Date.now() < end, `waited for ${what}; it is ${JSON.stringify(await now())}`)
  }
}
const turn = (state: CodexTurn['state'], prompt: CodexTurn['prompt'] = null): Promise<void> =>
  until(`${state} ${prompt ?? ''}`, async () => {
    const t = await now()
    return t.state === state && t.prompt === prompt
  })
const heard = (text: string): number => model.heard.filter((h) => h.text.includes(text)).length
const phoneSays = async (): Promise<unknown> => (phoneSendRefusal({ alive: true, ...(await now()) } as never, ID)?.body as { reason?: string } | undefined)?.reason ?? 'goes'
/** A text goes in, reaches the model once, and is answered. */
const reply = async (text: string): Promise<void> => {
  await driver.deliver(ID, text)
  await until(`"${text}" at the model`, () => heard(text) === 1)
  await turn('waiting')
}
/** A text is held back from what is on the screen, and nothing of it is typed. */
const held = async (): Promise<void> => {
  const before = readAt
  const e = await driver.deliver(ID, 'HELDBACK').then(() => null, (x: unknown) => x)
  is(e instanceof SessionAsks && !e.typed, `a text was not held back: ${String(e)}`)
  is((await phoneSays()) === 'prompt', `a phone's message is let through: ${String(await phoneSays())}`)
  await sleep(300)
  is(!screen().join('\n').includes('HELDBACK') && heard('HELDBACK') === 0, `it was typed, output ${readAt - before} ms after`)
}

const cases: [string, () => Promise<void>][] = [
  ['asks', async () => {
    await driver.deliver(ID, 'ASKME one')
    await turn('waiting', 'permission')
    await held()
    const since = turns.askedSince(ID)
    is(since !== null, 'it did not say when it began to ask')
    let ask = null as ReturnType<typeof codexAskOf>
    await until('what it asks', async () => (ask = codexAskOf((await tailLines(scripts.hookOutOf(ID))) ?? [], since!)))
    is(ask!.command === COMMAND, `it asks for ${ask!.command}`)
    is(!existsSync(join(work, 'made.txt')), 'the command ran before it was allowed')
  }],
  ['is allowed', async () => {
    write('\r')
    await turn('waiting')
    is(existsSync(join(work, 'made.txt')), 'the command did not run')
    await rm(join(work, 'made.txt'))
    await reply('after the first')
  }],
  ['is denied', async () => {
    await driver.deliver(ID, 'ASKME two')
    await turn('waiting', 'permission')
    write('\x1b')
    await turn('waiting')
    is(!existsSync(join(work, 'made.txt')), 'the command ran')
    await reply('after the second')
  }],
  ['is interrupted', async () => {
    await driver.deliver(ID, 'SLOWME')
    await until('the model to be asked', () => heard('SLOWME') === 1)
    is((await phoneSays()) === 'working', 'a phone may write into a turn')
    write('\x1b')
    await turn('waiting')
    await reply('after the stop')
  }],
  ['is near a limit', async () => {
    await driver.deliver(ID, 'LIMITME')
    await until('the model to be asked', () => heard('LIMITME') === 1)
    await turn('waiting')
    // The menu that offers another model would open now
    await sleep(1_500)
    is((await phoneSays()) === 'goes', `a phone's message is kept back: ${String(await phoneSays())}`)
    await reply('after the limit')
    is(model.heard.every((h) => h.model === 'local'), 'the model was changed')
  }],
  ['shows a plan', async () => {
    write('\x1b[Z')
    await sleep(500)
    await driver.deliver(ID, 'PLANME')
    await until('the model to be asked', () => heard('PLANME') === 1)
    await turn('waiting', 'question')
    await held()
    write('\x1b')
    await sleep(500)
    write('\x1b[Z')
    await sleep(500)
    await reply('after the plan')
  }],
  ['fails', async () => {
    await driver.deliver(ID, 'BADME')
    await until('the model to be asked', () => heard('BADME') === 1)
    await turn('unknown')
    is((await phoneSays()) === 'unknown', 'a phone may write after a turn that failed')
    await reply('after the failure')
  }],
  ['has heard each text once', async () => {
    const all = ['hello', 'ASKME one', 'after the first', 'ASKME two', 'after the second', 'SLOWME', 'after the stop', 'LIMITME', 'after the limit', 'PLANME', 'after the plan', 'BADME', 'after the failure']
    // Codex asks for a title of its own, too
    const texts = model.heard.map((h) => h.text).filter((t) => !t.startsWith('Generate a concise'))
    is(JSON.stringify(texts) === JSON.stringify(all), `it heard ${JSON.stringify(texts)}`)
  }]
]

let ok = 0
try {
  await until('its rollout', async () => (rollout = (await readdir(home, { recursive: true })).filter((f) => /rollout-.*\.jsonl$/.test(f)).map((f) => join(home, f))[0] ?? null))
  await turn('waiting')
  for (const [name, run] of cases) {
    await run()
    console.log(`held: Codex ${name}`)
    ok++
  }
} catch (e) {
  console.log(`FAILED: ${cases[ok]?.[0] ?? 'the start'}: ${(e as Error).message}\n${screen().filter((l) => l.trim() !== '').join('\n')}`)
}
for (let i = 0; i < 2 && !over; i++) {
  pty.write('\x03')
  await sleep(800)
}
if (!over) pty.kill()
model.end()
await sleep(1_000)
await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch((e: Error) => console.log(`left behind: ${root} (${e.message})`))
console.log(`${ok} held`)
process.exit(ok === cases.length ? 0 : 1)
