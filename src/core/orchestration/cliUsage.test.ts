import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { BROWSER_VERBS, NOUNS, OPERANDS, camel, parseArgs, verbsOf } from './cliArgs'
import { GLOBAL_FLAGS, USAGE, documentedCommands, spelledCommand, unknownFlagError, usageFor, type PublicCommand } from './cliUsage'
import { agentContext, sessionUsage } from './cliAgentContext'
import { exitCodeFor } from './cliOutput'
import { PHONES_RELEASED } from '../remote/phonesReleased'

/** 사람이 치는 모양(`jobs wait`)이 아니라 표의 키(`jobs-wait`). */
const commandsFromNouns = (): string[] =>
  Object.entries(NOUNS).flatMap(([noun, verbs]) => verbs.map((verb) => `${noun}-${verb}`))

describe('cliUsage — 표는 공개 표면과 정확히 같다', () => {
  // 컴파일러가 이미 같은 것을 잡는다(USAGE 는 NOUNS 에서 파생한 키 타입의 Record 다). 이 테스트는
  // 그 타입이 나중에 넓혀졌을 때를 위한 두 번째 증인이다 — 타입이 `Record<string, …>` 로 풀리면
  // 컴파일은 조용해지지만 이 단언은 깨진다.
  it('NOUNS 의 모든 noun/verb 와 단독 명령이 각각 하나씩, 그 밖은 없다', () => {
    const expected = [
      ...commandsFromNouns(),
      ...BROWSER_VERBS.map((v) => `browser-${v}`),
      'version',
      'status',
      'help',
      'agent-context'
    ].sort()
    expect(Object.keys(USAGE).sort()).toEqual(expected)
  })

  it('모든 항목에 한 줄 요약이 있다', () => {
    for (const [cmd, entry] of Object.entries(USAGE)) {
      expect(entry.summary, `${cmd} 의 요약이 비어 있다`).not.toBe('')
      expect(entry.summary, `${cmd} 의 요약이 여러 줄이다`).not.toContain('\n')
    }
  })
})

describe('cliUsage — 세 층', () => {
  it('--help 이 없으면 아무것도 아니다', () => {
    expect(usageFor(['jobs', 'list'])).toBeNull()
    expect(usageFor(['help'])).toBeNull()
    expect(usageFor([])).toBeNull()
  })

  it('astera --help / -h 는 모든 공개 명령을 한 줄씩 낸다', () => {
    for (const argv of [['--help'], ['-h']]) {
      const r = usageFor(argv)
      expect(r).not.toBeNull()
      const text = (r as { text: string }).text
      // `agent-context` 는 대시가 있지만 한 낱말이다 — 쪼개어 찍으면 없는 명령을 가르치게 된다. 동사에도
      // 대시가 들 수 있다(`jobs create-from-source`): 가르는 것은 spelledCommand 다.
      for (const cmd of documentedCommands()) expect(text).toContain(spelledCommand(cmd))
    }
  })

  // 명사와 동사를 가르는 대시와, 이름 안의 대시를 가른다. 쪼개어 찍으면 `astera agent context`
  // 라는 없는 명령이 사용법에 실리고, 그 줄은 파서에서 `agent` 로 떨어진다.
  // phase D. 명사 자체에 대시가 있다 — `run-configs list` 는 `run configs-list` 가 아니다.
  it('대시가 든 명사의 동사는 명사가 끝나는 대시에서 가른다', () => {
    expect(spelledCommand('run-configs-list')).toBe('run-configs list')
    expect(spelledCommand('run-configs')).toBe('run-configs')
    expect(spelledCommand('run-worktree-set')).toBe('run-worktree-set')
    const text = (usageFor(['run-configs', 'list', '--help']) as { text: string }).text
    expect(text).toContain('astera run-configs list --job <jobId>')
  })

  it('spelledCommand: app js 와 app help', () => {
    expect(spelledCommand('app-js')).toBe('app js')
    expect(spelledCommand('app-help')).toBe('app help')
  })

  it('한 낱말짜리 명령은 대시를 쪼개지 않는다', () => {
    const text = (usageFor(['agent-context', '--help']) as { text: string }).text
    expect(text).toContain('astera agent-context')
    expect(text).not.toContain('astera agent context')
  })

  it('astera <noun> --help 는 그 noun 의 동사만 낸다', () => {
    const text = (usageFor(['jobs', '--help']) as { text: string }).text
    for (const verb of NOUNS.jobs) expect(text).toContain(verb)
    // 다른 noun 의 것이 섞이지 않는다 — 이 층이 있는 이유가 좁히는 것이다
    expect(text).not.toContain('resume')
  })

  it('astera <noun> <verb> --help 는 그 명령의 플래그를 낸다', () => {
    const text = (usageFor(['jobs', 'wait', '--help']) as { text: string }).text
    expect(text).toContain('astera jobs wait --id <jobId> [--timeout-ms <ms>]')
    expect(text).toContain('required')
  })

  it('명령 뒤에 플래그가 더 있어도 --help 가 이긴다 — 명령을 돌리지 않는다', () => {
    expect(usageFor(['jobs', 'list', '--quiet', '--help'])).toEqual({
      text: expect.stringContaining('astera jobs list')
    })
  })

  it('명령 앞의 전역 모드 플래그는 건너뛰고 그 명령의 사용법을 낸다', () => {
    expect(usageFor(['--verbose', 'jobs', 'list', '--help'])).toEqual({
      text: expect.stringContaining('astera jobs list')
    })
    expect(usageFor(['--verbose', '--help'])).toEqual({ text: expect.stringContaining('commands:') })
  })

  it('루트 사용법은 --verbose 를 말한다', () => {
    expect((usageFor(['--help']) as { text: string }).text).toContain('--verbose')
  })

  it('browser 의 두 하위 명령도 같은 세 층이다', () => {
    const noun = (usageFor(['browser', '--help']) as { text: string }).text
    expect(noun).toContain('js')
    expect(noun).toContain('help')
    const js = (usageFor(['browser', 'js', '--help']) as { text: string }).text
    expect(js).toContain('astera browser js')
    expect(js).toContain('--file <path>')
  })

  it('단독 명령도 제 사용법이 있다', () => {
    expect((usageFor(['version', '--help']) as { text: string }).text).toContain('astera version')
    expect((usageFor(['status', '--help']) as { text: string }).text).toContain('astera status')
    // `astera help` 자신은 그대로 가이드를 찍는다(run.ts). 여기서 답하는 것은 `--help` 를 붙인 쪽뿐이다
    expect((usageFor(['help', '--help']) as { text: string }).text).toContain('astera help')
  })

  it('모르는 동사와 공개 표면 밖의 명령은 사용법이 아니라 안내다', () => {
    expect(usageFor(['jobs', 'bogus', '--help'])).toEqual({
      error: expect.stringContaining('unknown jobs subcommand: bogus')
    })
    expect(usageFor(['worker-start', '--help'])).toEqual({
      error: expect.stringContaining('no usage for worker-start')
    })
    expect(usageFor(['bogus-cmd', '--help'], sessionUsage)).toEqual({
      error: expect.stringContaining('no usage for bogus-cmd')
    })
  })

  // S4+S5 tidy: `host stop` refusals send a person to `worker-release`, and `--help` on it said
  // "no usage". A session-only command answers with the entry `agent-context` prints for it.
  it('세션 전용 명령도 --help 에 agent-context 와 같은 사용법을 준다', () => {
    const release = (usageFor(['worker-release', '--help'], sessionUsage) as { text: string }).text
    expect(release).toContain('astera worker-release --dispatch <dispatchId>')
    expect(release).toContain("close a finished worker's session")
    expect(release).toContain('astera help')
    const stop = (usageFor(['worker-stop', '-h'], sessionUsage) as { text: string }).text
    expect(stop).toContain('astera worker-stop --dispatch <dispatchId>')
    // A session command spelled like a noun (`accounts`) keeps the noun's level, as before.
    for (const c of agentContext().commands.filter((x) => !x.public && verbsOf(x.name) === undefined)) {
      const got = usageFor([c.name, '--help'], sessionUsage)
      expect(got, c.name).toEqual({ text: expect.stringContaining(c.usage) })
    }
  })

  // 옛 이름을 들고 오는 것은 사람이 아니라 매번 `astera help` 를 읽고 시작하는 에이전트이고
  // (cliArgs 의 RENAMED), 그쪽이야말로 자기가 기억하는 이름에 --help 를 붙일 쪽이다.
  // parseArgs 앞에서 답하는 바람에 그 힌트를 주는 자리를 한 번 잃었다.
  it('개명된 옛 이름에는 사용법이 없다고 하지 않고 새 이름을 알려 준다', () => {
    expect(usageFor(['run-list', '--help'])).toEqual({
      error: 'run-list was renamed to `jobs list` (try: astera jobs list --help)'
    })
  })

  // Object.prototype 의 이름들. 막지 않으면 verbsOf 가 함수를 돌려주고 verbs.map 에서 죽는다 —
  // 종료 코드 2 가 아니라 처리되지 않은 예외가 된다.
  it('constructor·toString 같은 이름도 조용히 2로 끝난다', () => {
    for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(usageFor([name, '--help'], sessionUsage), name).toEqual({
        error: expect.stringContaining(`no usage for ${name}`)
      })
    }
  })
})

// Remote short resources design §5.5
describe('runtime limits', () => {
  it('is a runtime command with its three flags, and says who it is for and what zero means', () => {
    expect(NOUNS.runtime).toContain('limits')
    const u = USAGE['runtime-limits']
    expect(u.flags?.map((f) => [f.name, f.value])).toEqual([
      ['job-workers', '<n>'],
      ['free-disk', '<gb>'],
      ['free-memory', '<percent>']
    ])
    expect(u.summary).toBe('show or change what this Runtime keeps free and how many Job work agents it runs at once')
    expect(u.detail).toContain('1 to 32')
    expect(u.detail).toContain('0 to 1000')
    expect(u.detail).toContain('0 to 50')
    expect(u.detail).toMatch(/0 never waits/)
    expect(u.detail).toMatch(/only while other computers may connect/)
  })
  it('parses each flag as a number, and with none, and refuses a flag it does not take', () => {
    expect(parseArgs(['runtime', 'limits', '--job-workers', '4', '--free-disk=10', '--free-memory', '0'])).toMatchObject({
      cmd: 'runtime-limits',
      args: { jobWorkers: 4, freeDisk: 10, freeMemory: 0 }
    })
    expect(parseArgs(['runtime', 'limits'])).toMatchObject({ cmd: 'runtime-limits', args: {} })
    expect(parseArgs(['runtime', 'limits', '--job-workers', 'many'])).toEqual({ error: '--job-workers must be a number' })
    expect(unknownFlagError('runtime-limits', ['--free-disk', '10'])).toBeNull()
    expect(unknownFlagError('runtime-limits', ['--free-cpu', '10'])).not.toBeNull()
    expect(spelledCommand('runtime-limits')).toBe('runtime limits')
  })
})

// Remote status design §7.10
describe('runtime shutdown', () => {
  it('runtime update and runtime restore take the flags their help lists', () => {
    expect(parseArgs(['runtime', 'update', '--now'])).toMatchObject({ cmd: 'runtime-update', args: { now: true } })
    expect(parseArgs(['runtime', 'update', '--cancel'])).toMatchObject({ cmd: 'runtime-update', args: { cancel: true } })
    expect(parseArgs(['runtime', 'restore'])).toMatchObject({ cmd: 'runtime-restore', args: {} })
    expect(parseArgs(['runtime', 'restore', '--copy', '2026-12-26-0410'])).toMatchObject({ cmd: 'runtime-restore', args: { copy: '2026-12-26-0410' } })
    expect(unknownFlagError('runtime-update', ['--force'])).not.toBeNull()
    expect(unknownFlagError('runtime-restore', ['--id', 'x'])).not.toBeNull()
  })

  // Remote logs and diagnosis design §5.8
  it('runtime logs and runtime diagnose take the flags their help lists', () => {
    expect(NOUNS.runtime).toEqual(expect.arrayContaining(['logs', 'diagnose']))
    expect(parseArgs(['runtime', 'logs', '--name', 'gateway', '--lines', '50'])).toMatchObject({ cmd: 'runtime-logs', args: { name: 'gateway', lines: 50 } })
    expect(parseArgs(['runtime', 'logs', '--list', '--json'])).toMatchObject({ cmd: 'runtime-logs', json: true, args: { list: true } })
    expect(parseArgs(['runtime', 'logs', '--follow'])).toMatchObject({ args: { follow: true } })
    expect(parseArgs(['runtime', 'logs', '--name', 'plugin:@lee+notes', '--page', '--before', '12.0a1b2c3d4e5f:99', '--json'])).toMatchObject({ args: { name: 'plugin:@lee+notes', page: true, before: '12.0a1b2c3d4e5f:99' } })
    expect(parseArgs(['runtime', 'diagnose', '--all-logs', '--out', 'a.zip'])).toMatchObject({ cmd: 'runtime-diagnose', args: { allLogs: true, out: 'a.zip' } })
    expect(parseArgs(['runtime', 'diagnose', '--stdout', '--json'])).toMatchObject({ args: { stdout: true } })
    expect(unknownFlagError('runtime-logs', ['--path', '/etc/passwd'])).not.toBeNull()
    expect(unknownFlagError('runtime-diagnose', ['--name', 'x'])).not.toBeNull()
  })

  it('is a runtime command with --force, and says what it leaves and what brings it back', () => {
    expect(NOUNS.runtime).toContain('shutdown')
    const u = USAGE['runtime-shutdown']
    expect(u.flags?.map((f) => f.name)).toEqual(['force'])
    expect(u.summary).toBe('turn this Runtime off until `astera runtime start`: the Host leaves and nothing connects')
    expect(u.detail).toContain('--force')
    expect(u.detail).toContain('astera runtime start')
  })
  it('parses with and without --force, and refuses a flag it does not take', () => {
    expect(parseArgs(['runtime', 'shutdown', '--force'])).toMatchObject({ cmd: 'runtime-shutdown', args: { force: true } })
    expect(parseArgs(['runtime', 'shutdown'])).toMatchObject({ cmd: 'runtime-shutdown', args: {} })
    expect(unknownFlagError('runtime-shutdown', ['--force'])).toBeNull()
    expect(unknownFlagError('runtime-shutdown', ['--now'])).not.toBeNull()
    expect(spelledCommand('runtime-shutdown')).toBe('runtime shutdown')
  })
})

// 텍스트 가드 — docs/cli.md 의 `## Command reference` 블록. ipcConvergenceWiring.test.ts 와 같은
// 부류다: 두 글이 같은 것을 말하는지는 이 저장소의 어떤 유닛 테스트도 확인하지 못하고, 사람이 읽고
// 행동하는 것은 문서 쪽이다.
//
// **비교하는 것은 명령의 집합과 각 명령의 플래그다** — 이름, 값을 받는가, 필수인가. 문구와
// 자리표시자 이름(`<jobId>` 대 `<jobId | runId>`)은 비교하지 않는다. 둘은 읽는 사람이 다르고,
// 그것까지 묶으면 옳은 문서를 고쳤다는 이유로 테스트가 깨진다.
const docPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../docs/cli.md'
)

interface DocFlag {
  name: string
  takesValue: boolean
  required: boolean
}

/** `## Command reference` 아래 **첫** 울타리 블록. 표지가 없으면 조용히 빈 것을 비교하는 대신
 *  여기서 던진다. */
function commandReferenceBlock(text: string): string {
  const heading = text.indexOf('\n## Command reference')
  if (heading < 0) throw new Error('docs/cli.md has no `## Command reference` heading')
  const open = text.indexOf('```text', heading)
  if (open < 0) throw new Error('no ```text block under `## Command reference` in docs/cli.md')
  const start = open + '```text\n'.length
  const close = text.indexOf('```', start)
  if (close < 0) throw new Error('the command reference block in docs/cli.md is never closed')
  return text.slice(start, close)
}

/** 한 줄의 플래그들. 대괄호 깊이가 필수와 선택을 가른다 — `[--job <jobId>]` 는 선택이다. */
function flagsIn(spec: string): DocFlag[] {
  const out: DocFlag[] = []
  let depth = 0
  const re = /\[|\]|--([a-z][a-z-]*)(\s+<[^>]*>)?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(spec)) !== null) {
    if (m[0] === '[') depth++
    else if (m[0] === ']') depth--
    else out.push({ name: m[1], takesValue: typeof m[2] === 'string', required: depth === 0 })
  }
  return out
}

/**
 * 한 줄에서 명령들과 그 플래그를.
 *
 * **동사 자리에서만 `|` 를 가른다.** `astera host status | start | stop` 은 세 명령이고,
 * `--id <jobId | runId>` 의 `|` 는 자리표시자 안이라 명령이 아니다. 그래서 noun 뒤에서
 * `동사 (| 동사)*` 만 읽고 거기서 멈춘다 — 그 뒤는 전부 플래그이거나 설명이다.
 */
function commandsInLine(line: string): { commands: string[]; flags: DocFlag[] } {
  const tok = line.trim().split(/\s+/)
  if (tok[0] !== 'astera') throw new Error(`not a command line: ${line}`)
  const noun = tok[1]
  const verbs: readonly string[] | undefined =
    noun === 'browser' ? BROWSER_VERBS : (NOUNS as Record<string, readonly string[] | undefined>)[noun]
  if (verbs === undefined)
    return { commands: [noun], flags: flagsIn(tok.slice(2).join(' ')) }
  let i = 2
  const picked: string[] = []
  for (;;) {
    const verb = tok[i]
    if (verb === undefined || !verbs.includes(verb))
      throw new Error(`docs/cli.md: \`${line.trim()}\` — ${String(verb)} is not a verb of ${noun}`)
    picked.push(verb)
    i++
    if (tok[i] !== '|') break
    i++
  }
  return { commands: picked.map((v) => `${noun}-${v}`), flags: flagsIn(tok.slice(i).join(' ')) }
}

const byName = (a: DocFlag, b: DocFlag): number => a.name.localeCompare(b.name)

const flagsOf = (cmd: PublicCommand): DocFlag[] =>
  (USAGE[cmd].flags ?? [])
    .map((f) => ({ name: f.name, takesValue: f.value !== undefined, required: f.required === true }))
    .sort(byName)

// **전역 플래그는 표에 없다** — `USAGE` 는 명령마다의 플래그이고 `--json`·`--quiet` 같은 것은 어느
// 명령의 것도 아니다. 그래서 위의 명령 가드가 이것들을 보지 못하고, 그 사이로 `--no-keepalive` 가
// 스키마에만 있고 사용법에도 문서에도 없는 상태로 살 수 있었다. 여기서 그 자리 둘을 마저 못 박는다.
//
// **무엇을 못 박지 않는지도 적어 둔다:** 문구다. 문서가 이 플래그를 *어떻게* 설명하는지, 기다림의
// 줄이 어떤 모양인지는 아무것도 지키지 않는다 — 두 글은 읽는 사람이 다르고, 문구까지 묶으면 옳은
// 문서를 고쳤다는 이유로 테스트가 깨진다(이 파일의 명령 가드가 자리표시자를 비교하지 않는 것과
// 같은 판단이다).
// ext list 의 도움말은 그 명령이 답하는 공유 플러그인 필드의 이름을 다 말한다(Codex plugin sharing 최종 리뷰 D3).
// 문구가 아니라 필드 이름만 본다.
describe('cliUsage — ext list 도움말은 답하는 플러그인 필드를 말한다', () => {
  it('claudePlugins 옆에 codexPluginAccounts 와 codexPluginAccountsError 도 있다', () => {
    const detail = USAGE['ext-list'].detail ?? ''
    for (const field of ['claudePlugins', 'claudePluginsError', 'codexPluginAccounts', 'codexPluginAccountsError']) expect(detail, field).toContain(`\`${field}\``)
  })
})

describe('cliUsage — 전역 플래그는 사용법과 문서에도 있다', () => {
  const globals = agentContext().globalFlags.map((f) => f.name)
  const doc = readFileSync(docPath, 'utf8')

  it('스키마가 적은 전역 플래그는 문서에 이름이 있다', () => {
    for (const name of globals) expect(doc, name).toContain(`--${name}`)
  })

  // 루트 사용법은 `--json` 을 이름으로 부르지 않는다("output is JSON") — 그래서 전부를 돌지 않고,
  // 출력 모양을 고르는 플래그들만 본다.
  it('출력을 고르는 플래그는 루트 사용법에도 있다', () => {
    const root = (usageFor(['--help']) as { text: string }).text
    for (const name of ['human', 'quiet', 'no-keepalive']) {
      expect(globals, name).toContain(name)
      expect(root, name).toContain(`--${name}`)
    }
  })
})

// Hermes Agent (spec 2026-12-19): it opens in a terminal too, asking there before dangerous commands only, and its
// terminal is handed no Astera session, so it cannot coordinate a Run from there
describe('cliUsage — sessions create --kind terminal and Hermes', () => {
  it('names Hermes Agent among the agents that open in a terminal, and says what its terminal asks and cannot do', () => {
    const d = USAGE['sessions-create'].detail ?? ''
    expect(d).toContain('Pi, DeepSeek Harness, Hermes Agent and OpenCode open in a terminal')
    expect(d).toContain('Hermes Agent opens in its own TUI, which asks before dangerous commands only')
  })
})

// Model profiles (Task 5): `sessions create --model-profile <id|name>` starts an OpenCode agent session on a model profile
describe('cliUsage — sessions create --model-profile', () => {
  it('takes a value, is not required, and the usage says what it refuses', () => {
    expect(USAGE['sessions-create'].flags).toContainEqual(expect.objectContaining({ name: 'model-profile', value: '<id|name>' }))
    expect(USAGE['sessions-create'].flags?.find((f) => f.name === 'model-profile')?.required).not.toBe(true)
    for (const code of ['MODEL_PROFILE_UNKNOWN', 'MODEL_PROFILE_ARCHIVED', 'MODEL_PROFILE_UNSUPPORTED', 'MODEL_PROFILE_CHECK_FAILED', 'MODEL_PROFILE_NOT_ALLOWED'])
      expect(USAGE['sessions-create'].detail, code).toContain(code)
  })
})

// Model profiles design 3.7: `jobs create`, `tasks add` and `tasks delegate` name a model profile for OpenCode work, and
// `tasks add` and `tasks delegate` one for an OpenCode reviewer; each takes a value, none is required, and the usage says
// what it refuses
describe('cliUsage — the model profile flags of Jobs and Tasks', () => {
  const flag = (cmd: PublicCommand, name: string) => USAGE[cmd].flags?.find((f) => f.name === name)
  it('takes a value and is not required', () => {
    const named: Array<[PublicCommand, string]> = [
      ['jobs-create', 'model-profile'],
      ['tasks-add', 'model-profile'],
      ['tasks-add', 'reviewer-model-profile'],
      ['tasks-delegate', 'model-profile'],
      ['tasks-delegate', 'reviewer-model-profile']
    ]
    for (const [cmd, name] of named) {
      expect(flag(cmd, name)?.value, `${cmd} --${name}`).toBe('<id|name>')
      expect(flag(cmd, name)?.required, `${cmd} --${name}`).not.toBe(true)
    }
    for (const cmd of ['jobs-create', 'tasks-add', 'tasks-delegate'] as const)
      for (const code of ['MODEL_PROFILE_UNKNOWN', 'MODEL_PROFILE_ARCHIVED', 'MODEL_PROFILE_UNSUPPORTED', 'MODEL_PROFILE_NOT_ALLOWED'])
        expect(USAGE[cmd].detail, `${cmd} ${code}`).toContain(code)
  })
  it('tasks review says it keeps the model profile for the same agent and drops it for another', () => {
    expect(USAGE['tasks-review'].detail).toContain('model profile')
  })
  // Final review M5 (ruling 27): behaviour unchanged. A reviewer chosen with `tasks review --reviewer` runs on OpenCode's own
  // settings unless the task names a reviewer profile; Settings' reviewer profile applies only when Settings pick the reviewer
  it("tasks review says a chosen reviewer takes no Settings' reviewer profile, in the docs and the usage", () => {
    const flat = readFileSync(docPath, 'utf8').replace(/\s+/g, ' ')
    const said = "A reviewer chosen with `tasks review --reviewer` runs on OpenCode's own settings unless the task names a reviewer profile for it"
    expect(flat).toContain(said)
    expect(flat).toContain('the model profile picked under Settings › Reviewer applies only when Settings choose the reviewer, even when you name the same agent')
    expect(USAGE['tasks-review'].detail).toContain(said)
  })
})

// Model profiles design 3.11: `tasks add` and `tasks delegate` may require the Task's reviews to be by a different model
// than its work; a bare flag, not required, whose usage says what it refuses and why. `tasks review` says the model word
describe('cliUsage — --require-different-model', () => {
  const flag = (cmd: PublicCommand, name: string) => USAGE[cmd].flags?.find((f) => f.name === name)
  it('is a bare flag of tasks add and tasks delegate, not required, and says the refusal', () => {
    for (const cmd of ['tasks-add', 'tasks-delegate'] as const) {
      expect(flag(cmd, 'require-different-model'), cmd).toBeDefined()
      expect(flag(cmd, 'require-different-model')?.value, cmd).toBeUndefined()
      expect(flag(cmd, 'require-different-model')?.required, cmd).not.toBe(true)
      expect(USAGE[cmd].detail, cmd).toContain('the reviewer runs the same model as the work, or its model is unknown')
    }
    expect(unknownFlagError('tasks-add', ['--run', 'r', '--spec', 's', '--require-different-model'])).toBeNull()
    expect(unknownFlagError('tasks-add', ['--require-different-model=yes'])).toContain('takes no value')
  })
  // The person's ruling 26: the human line says the model word only when the work or the reviewer runs on a model profile
  it('docs/cli.md says the human line names the model only when a model profile is in the review', () => {
    const flat = readFileSync(docPath, 'utf8').replace(/\s+/g, ' ')
    expect(flat).toContain('The human output puts it beside the label when the work or the reviewer runs on a model profile: `reviewer ext_0a1b2c3d (cross-agent, different-model)`')
    expect(flat).toContain('a review where neither does (Claude Code and Codex accounts) prints the label alone, `reviewer acc_x1 (cross-agent)`')
  })
  it('tasks review says the model word beside the label', () => {
    for (const word of ['same-model', 'different-model', 'model-unknown']) expect(USAGE['tasks-review'].detail, word).toContain(word)
  })
})

// Task 12 real run, check 5: `sessions read` carries an OpenCode session's `modelUsage`, and the usage and docs say so.
// `sessions facts` is no command, only the Host route the app's status bar reads: the docs name what a person sees there
// (the model OpenCode reports, and the tokens) and never a `sessions facts` to run. `tasks result` names each attempt's
// model (design 3.7)
describe('cliUsage and docs/cli.md — model usage and each attempt’s model', () => {
  const doc = readFileSync(docPath, 'utf8')
  const flat = doc.replace(/\s+/g, ' ')
  it('says sessions read carries modelUsage, and names no sessions facts command', () => {
    expect(USAGE['sessions-read'].detail).toContain('`modelUsage`')
    expect(flat).toContain('`sessions read` of an OpenCode chat or terminal carries `modelUsage`')
    expect(doc).not.toMatch(/sessions facts/)
    expect(flat).toContain("Astera's status bar shows the model OpenCode says the session runs on now")
  })
  // Ruling 29: a chat reopened on its model profile is set to the profile's model, and one whose agent cannot take it is
  // refused with its own code, in the usage and in docs/cli.md alike
  it('sessions resume says a reopened chat answers on its profile’s model, and names MODEL_PROFILE_NOT_SELECTABLE', () => {
    const detail = USAGE['sessions-resume'].detail ?? ''
    for (const said of ['MODEL_PROFILE_NOT_SELECTABLE', 'no-model-option', 'model-not-offered', 'refused', "set to the profile's model", 'no prompt is sent']) {
      expect(detail, said).toContain(said)
      expect(flat, said).toContain(said)
    }
    expect(flat).toContain('a model picked in the chat before is not kept')
  })
  it('tasks result names the attempt’s model profile, and unknown only without one', () => {
    for (const field of ['`modelProfileId`', '`modelProfileName`']) {
      expect(USAGE['tasks-result'].detail, field).toContain(field)
      expect(flat, field).toContain(field)
    }
    expect(flat).toContain('an attempt on no model profile has `modelProviderId` `unknown`')
  })
})

// Agents screen final fix F4: a probe's result is what the agent list and `agents list` show as the last Test
describe('cliUsage and docs/cli.md — agents doctor --probe keeps its result', () => {
  it('says --probe keeps the result as the registration’s lastCheck, in the usage and in docs/cli.md alike', () => {
    const flat = readFileSync(docPath, 'utf8').replace(/\s+/g, ' ')
    const said = "keeps that result as the registration's `lastCheck`"
    expect(USAGE['agents-doctor'].detail).toContain(said)
    expect(flat).toContain(`It also ${said}`)
    for (const text of [USAGE['agents-doctor'].detail ?? '', flat]) expect(text).toContain('a refusal is not kept')
  })
})

describe('cliUsage — docs/cli.md 의 명령 목록과 같다', () => {
  const lines = commandReferenceBlock(readFileSync(docPath, 'utf8'))
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('astera '))
  const parsed = lines.map(commandsInLine)

  it('문서가 적은 명령과 표의 명령이 같다', () => {
    const documented = parsed.flatMap((p) => p.commands).sort()
    expect(documented).toEqual(documentedCommands().sort())
  })

  it('명령마다 플래그가 같다 — 이름, 값을 받는가, 필수인가', () => {
    for (const { commands, flags } of parsed) {
      for (const cmd of commands) {
        expect(USAGE[cmd as PublicCommand], `${cmd} is in docs/cli.md but not in USAGE`).toBeDefined()
        expect([...flags].sort(byName), `flags of \`${cmd.replace('-', ' ')}\``).toEqual(
          flagsOf(cmd as PublicCommand)
        )
      }
    }
  })
})

// 텍스트 가드 — `astera help` 가 내는 가이드(resources/skills/orchestration-guide.md). 위의 가드가
// docs/cli.md 에 하는 일을 에이전트가 읽는 쪽에 한다. 에이전트는 가이드의 줄을 그대로 친다.
//
// **둘을 본다.** 하나, 에이전트에게 알려야 하는 공개 명령이 가이드의 명령 줄에 있다 — 가이드가
// 그것들을 한 번도 적지 않은 채로 phase C·D 가 나갔고, 에이전트는 모르는 명령을 쓰지 않는다. 둘,
// 가이드의 울타리 블록에서 `astera <공개 명사>` 로 시작하는 줄은 실제로 가르는 명령이고, 그 명령이
// 받는 플래그만 쓴다. 세션 전용 명령(`task-create` 등)의 플래그는 어디에도 선언되어 있지 않아
// 여기서도 보지 않는다(cliAgentContext.ts 의 "standing risk").
//
// 줄 하나만 읽는다: `\` 로 이어지는 다음 줄의 플래그는 보지 않고, `<<` 와 `#` 부터는 셸의 것이다.
const guidePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../resources/skills/orchestration-guide.md'
)

/** 따옴표를 벗기는 정도의 셸 낱말 가르기. 가이드의 줄은 확장할 것이 없는 줄이다. */
function shellWords(line: string): string[] {
  const out: string[] = []
  const re = /'([^']*)'|"([^"]*)"|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(line)) !== null) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

/** 울타리 블록 안에서 `astera ` 로 시작하는 줄, 셸이 읽는 꼬리(`<<`, `#`, 이어짐 `\`)를 뗀 것. */
function guideCommandLines(text: string): string[] {
  const out: string[] = []
  let fenced = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      fenced = !fenced
      continue
    }
    if (!fenced || !line.startsWith('astera ')) continue
    out.push(line.replace(/\s(<<|#).*$/, '').replace(/\s\\$/, '').trim())
  }
  return out
}

describe('orchestration-guide — 에이전트에게 공개 명령을 가르친다', () => {
  const lines = guideCommandLines(readFileSync(guidePath, 'utf8'))
  const globals = new Set(agentContext().globalFlags.map((f) => camel(f.name)))
  /** 가이드의 줄 중 공개 명사로 시작하는 것을 파싱한 결과. 동사 없는 옛 세션 명령(`accounts --json`)은
   *  USAGE 에 없으므로 `usage` 가 비어 있다. */
  const publicLines = lines
    .map((line) => ({ line, words: shellWords(line).slice(1) }))
    .filter(({ words }) => words[0] === 'browser' || verbsOf(words[0]) !== undefined)
    .map(({ line, words }) => ({ line, parsed: parseArgs(words) }))

  it('에이전트가 쓸 공개 명령이 가이드의 명령 줄에 있다', () => {
    const shown = new Set(publicLines.flatMap(({ parsed }) => ('cmd' in parsed ? [parsed.cmd] : [])))
    for (const cmd of [
      'jobs-create',
      'tasks-add',
      'accounts-list',
      'run-configs-list',
      'sessions-list',
      'sessions-read',
      'sessions-send',
      'skills-list',
      'skills-install',
      'higgsfield-list',
      'higgsfield-use',
      'requests-show',
      'plugins-tools',
      'plugins-call'
    ])
      expect(shown.has(cmd), `\`astera ${cmd.replace(/-(?=[a-z]+$)/, ' ')}\` is on no command line of the guide`).toBe(true)
  })

  it('공개 명사로 시작하는 줄은 가르는 명령이고, 그 명령의 플래그만 쓴다', () => {
    expect(publicLines.length).toBeGreaterThan(0)
    for (const { line, parsed } of publicLines) {
      if ('error' in parsed) throw new Error(`guide: \`${line}\` — ${parsed.error}`)
      const usage = USAGE[parsed.cmd as PublicCommand] as (typeof USAGE)[PublicCommand] | undefined
      if (usage === undefined) continue // 동사 없는 세션 명령 — 공개 표의 것이 아니다
      const known = new Set((usage.flags ?? []).map((f) => camel(f.name)))
      for (const key of [...Object.keys(parsed.args), ...parsed.wantsStdin])
        expect(known.has(key) || globals.has(key), `guide: \`${line}\` — --${key} is not a flag of ${parsed.cmd}`).toBe(
          true
        )
    }
  })
})

// 감사 #59 — 공개 명령은 제가 선언하지 않은 플래그를 거절한다. `runs wait --timeout 30m` 이 기본 한
// 시간을 조용히 기다리고, `jobs list --project` 가 전부를 돌려주던 것이 그 결함이다.
describe('unknownFlagError — 공개 명령은 모르는 플래그를 거절한다', () => {
  const check = (line: string): string | null => {
    const argv = line.split(' ')
    const parsed = parseArgs(argv)
    if ('error' in parsed) throw new Error(`${line}: ${parsed.error}`)
    return unknownFlagError(parsed.cmd, argv)
  }

  it('refuses an inline value on a flag that takes no value, and accepts the bare flag and a declared value flag', () => {
    expect(check('tasks repair --task tsk_1 --dry-run=true')).toContain('--dry-run takes no value')
    expect(check('tasks repair --task tsk_1 --dry-run')).toBeNull()
    expect(check('tasks repair --task=tsk_1 --dry-run')).toBeNull()
  })

  it('reads --name=value as the flag --name: a declared one passes, an unknown one is named without its value', () => {
    expect(check('runs wait --id=run_1 --timeout-ms=600000')).toBeNull()
    const err = check('runs wait --id=run_1 --nope=1')
    expect(err).toContain('does not take --nope:')
    expect(err).not.toContain('--nope=1')
  })

  it('선언하지 않은 플래그는 그 이름과 그 명령이 받는 플래그를 말한다', () => {
    const err = check('runs wait --id run_1 --timeout 30m')
    expect(err).toContain('--timeout')
    expect(err).toContain('--id')
    expect(err).toContain('--timeout-ms')
    expect(err).toContain('runs wait')
  })

  it('감사가 실행으로 본 무시 사례가 전부 거절된다', () => {
    for (const line of [
      'tasks list --project p_x',
      'runs get --id run_1 --project /work/p',
      'runs get --id run_1 --follow',
      'status --no-color',
      'host stop --force'
    ])
      expect(check(line), line).not.toBeNull()
  })

  // The list filters of this batch (CLI spec §14, §16, §19), added on purpose. The values are the
  // command layer's to judge (commandListFilters.test.ts); here only that the flags are declared.
  it('목록 필터는 이제 선언된 플래그다', () => {
    for (const line of [
      'jobs list --project /work/p --status running',
      'sessions list --provider claude --status alive',
      'questions list --run run_1 --status open',
      'runs list --project /work/p --job job_1',
      'sessions list --project /work/p'
    ])
      expect(check(line), line).toBeNull()
  })

  it('플래그가 없는 명령은 그렇다고 말한다', () => {
    expect(check('projects list --project p_x')).toContain('takes no flags of its own')
  })

  // The global --project goes before the command. What unknownFlagError sees is the line from the
  // command on (run.ts), so a leading one never reaches it; after the command it is the command's own.
  it('명령 앞의 --project 는 명령의 플래그 검사에 닿지 않는다', () => {
    const argv = ['--project', '/work/p', 'runs', 'get', '--id', 'run_1']
    const parsed = parseArgs(argv)
    if ('error' in parsed) throw new Error(parsed.error)
    expect(unknownFlagError(parsed.cmd, argv.slice(2))).toBeNull()
  })

  it('전역 플래그는 어느 공개 명령에서든 받는다', () => {
    expect(check('jobs list --json --request-id r1 --no-keepalive')).toBeNull()
    expect(check('jobs list --human')).toBeNull()
    expect(check('jobs list --verbose')).toBeNull()
    expect(check('runs wait --id run_1 --quiet --timeout-ms 5')).toBeNull()
  })

  it('파서가 허용하는 전역 플래그는 agent-context 가 적는 것과 같다', () => {
    expect([...GLOBAL_FLAGS].sort()).toEqual(agentContext().globalFlags.map((f) => f.name).sort())
  })

  it('help 와 browser help 의 --skills-dir 는 표에 없어도 받는다', () => {
    expect(check('help --skills-dir /x')).toBeNull()
    expect(check('browser help --skills-dir /x')).toBeNull()
    expect(check('version --skills-dir /x')).not.toBeNull()
  })

  it('세션 전용 명령은 예전처럼 너그럽다 — 가이드와 옛 세션이 더 붙여 보낸다', () => {
    expect(check('worker-start --task t --agent claude --account a --whatever 1')).toBeNull()
    expect(check('accounts --json --bogus')).toBeNull()
    expect(check('run-configs --json --bogus')).toBeNull()
  })

  it('stdin 으로 받는 플래그도 선언된 것만 받는다', () => {
    expect(check('tasks add --job j --account a --spec -')).toBeNull()
    expect(check('tasks add --job j --account a --body -')).toContain('--body')
  })

  // Universal agents Task 18: a Task names its own reviewer when it is added, as `tasks review --reviewer` names one
  it('tasks add takes --reviewer, one account id or one external agent id', () => {
    expect(check('tasks add --run r --account a --spec s --review --reviewer ext_0a1b2c3d')).toBeNull()
    const about = (USAGE['tasks-add'].flags ?? []).find((f) => f.name === 'reviewer')
    expect(about?.value).toBe('<accountId|ext_id>')
    expect(about?.about).toContain('`agents eligible --role reviewer`')
  })

  // S5 Task 9: an ACP agent session, by flags only (OPERANDS untouched)
  it('sessions create takes --agent, and cancel, option and stop take the session by --id', () => {
    expect(check('sessions create --agent ext_0000abcd --cwd . --title t --prompt hi --unattended hold')).toBeNull()
    expect(check('sessions list --acp')).toBeNull()
    expect(check('sessions cancel --id acp_0123456789ab')).toBeNull()
    expect(check('sessions option --id acp_0123456789ab --config mode --value code')).toBeNull()
    expect(check('sessions stop --id acp_0123456789ab')).toBeNull()
    expect(check('sessions stop --id acp_0123456789ab --force')).toMatch(/does not take --force/)
    for (const cmd of ['sessions-cancel', 'sessions-option', 'sessions-stop'] as const) expect(OPERANDS[cmd], cmd).toBeUndefined()
    expect((USAGE['sessions-option'].flags ?? []).filter((f) => f.required).map((f) => f.name)).toEqual(['id', 'config', 'value'])
  })

  // S5 Task 10: an ACP agent session resumed natively, or restarted from its record with --checkpoint
  it('sessions resume takes the session by --id and --checkpoint as a switch', () => {
    expect(check('sessions resume --id acp_0123456789ab')).toBeNull()
    expect(check('sessions resume --id acp_0123456789ab --checkpoint')).toBeNull()
    expect(check('sessions resume --id acp_0123456789ab --force')).toMatch(/does not take --force/)
    expect(OPERANDS['sessions-resume']).toBeUndefined()
    const flags = USAGE['sessions-resume'].flags ?? []
    expect(flags.map((f) => [f.name, f.required === true, f.value ?? null])).toEqual([
      ['id', true, '<sessionId>'],
      ['checkpoint', false, null],
      // Model profiles, Task 7: a switch, the person's acceptance of a model profile that changed
      ['accept-model-change', false, null]
    ])
    expect(USAGE['sessions-resume'].detail).toContain('--checkpoint')
    expect(USAGE['sessions-resume'].detail).toContain('MODEL_PROFILE_CHANGED')
    expect(USAGE['sessions-resume'].detail).toContain('--accept-model-change')
  })

  // S5b Task 7: an agent's own terminal (Antigravity, OpenCode), started with --agent --kind terminal
  it('sessions create --agent takes --kind terminal, and each agent session command says what it does to one', () => {
    expect(check('sessions create --agent ext_0000a9a9 --kind terminal --cwd . --title t')).toBeNull()
    const create = USAGE['sessions-create'].detail ?? ''
    expect(create).not.toMatch(/--roll-accounts and --kind terminal are refused/)
    expect(create).toMatch(/--kind terminal/)
    expect(create).toMatch(/Antigravity/)
    expect(create).toMatch(/OpenCode/)
    for (const cmd of ['sessions-list', 'sessions-read', 'sessions-send', 'sessions-stop', 'sessions-resume', 'sessions-cancel', 'sessions-option'] as const)
      expect(USAGE[cmd].detail, cmd).toMatch(/terminal agent session/)
  })
})

// 문서·가이드·스킬이 가르치는 줄이 전부 이 파서와 위의 검사를 지난다. 에이전트와 사람은 이 줄들을
// 그대로 친다.
const skillsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../resources/skills')

/** 셸이 읽는 모양의 낱말들. 따옴표 안이 아닌 `|`·`)`·`;`·`&`·`#`·`<`·줄 이음 `\` 에서 멈춘다 —
 *  그 뒤는 셸의 것이다. 자리표시자 `<…>` 는 먼저 한 낱말로 바꾼다(`<same agent>` 는 값 하나다). */
function shellLine(text: string): string[] {
  const s = text.replace(/<[^<>]*>/g, 'X')
  const words: string[] = []
  let cur = ''
  let has = false
  let q: '"' | "'" | null = null
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (q !== null) {
      if (c === q) q = null
      else if (q === '"' && c === '\\' && i + 1 < s.length) cur += s[++i]
      else cur += c
      continue
    }
    if (c === '"' || c === "'") {
      q = c
      has = true
      continue
    }
    if ('|);&#<\\`'.includes(c)) break
    if (/\s/.test(c)) {
      if (has) words.push(cur)
      cur = ''
      has = false
      continue
    }
    cur += c
    has = true
  }
  if (has && q === null) words.push(cur)
  return words
}

/** 한 문서가 보여 주는 `astera …` 줄들: bash·무표지 울타리 블록의 것과, 인라인 코드의 것.
 *  `text`·`json` 블록은 뺀다 — 앞의 것은 명령 표(대괄호가 선택을 뜻한다, 위의 가드가 본다)이고 뒤의
 *  것은 봉투 안의 문자열이다. */
function documentedLines(text: string): string[] {
  const out: string[] = []
  let fence: string | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      fence = fence === null ? line.slice(3).trim() : null
      continue
    }
    if (fence !== null) {
      if (fence === 'text' || fence === 'json') continue
      for (const m of line.matchAll(/(?:^|[\s($])astera\s+(.*)$/g)) out.push(m[1])
      continue
    }
    for (const m of line.matchAll(/`astera ([^`]+)`/g)) out.push(m[1])
  }
  return out
}

describe('문서가 보여 주는 명령 줄은 전부 파서와 플래그 검사를 지난다', () => {
  const sources = [
    docPath,
    ...readdirSync(skillsDir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => path.join(skillsDir, f))
  ]
  const lines = sources.flatMap((file) =>
    documentedLines(readFileSync(file, 'utf8')).map((line) => ({ file: path.basename(file), line }))
  )

  it('줄을 찾았다', () => {
    expect(lines.length).toBeGreaterThan(50)
  })

  it('모르는 플래그가 없고, 파서가 거절하는 줄은 동사 없는 명사뿐이다', () => {
    for (const { file, line } of lines) {
      const argv = shellLine(line)
      // `astera <noun> <verb> --help` 처럼 명령 자리부터 자리표시자인 줄은 명령이 아니라 모양이다.
      if (argv.length === 0 || argv[0].startsWith('-') || argv[0] === 'X') continue
      // run.ts 가 하듯 세션 전용 명령의 표를 넘긴다.
      if (usageFor(argv) !== null) {
        expect(usageFor(argv, sessionUsage), `${file}: astera ${line}`).not.toHaveProperty('error')
        continue
      }
      const parsed = parseArgs(argv)
      if ('error' in parsed) {
        // `astera jobs` 는 문서가 일부러 보여 주는 것이다: 그 명사의 동사 목록으로 거절된다.
        expect(argv.length === 1 && verbsOf(argv[0]) !== undefined, `${file}: astera ${line} — ${parsed.error}`).toBe(true)
        continue
      }
      expect(unknownFlagError(parsed.cmd, argv), `${file}: astera ${line}`).toBeNull()
    }
  })
})

describe('--runtime is a leading flag only (remote runtime design §2.8)', () => {
  it('after the command it is refused as a flag the command does not take', () => {
    expect(unknownFlagError('jobs-list', ['jobs', 'list', '--runtime', 'rt_a'])).toMatch(/does not take --runtime/)
  })
})

// Plugin Phase 4 J21: the job-source commands are public, with their own flags
describe('cliUsage — the job-source commands', () => {
  it('refuses a flag they do not take, naming the ones they do', () => {
    expect(unknownFlagError('sources-show', ['sources', 'show', '--source', 's', '--id', 'x'])).toMatch(
      /^sources show does not take --id: its flags are --source, --item, --project,/
    )
    expect(unknownFlagError('jobs-create-from-source', ['jobs', 'create-from-source', '--objective', 'x'])).toMatch(
      /^jobs create-from-source does not take --objective/
    )
    expect(unknownFlagError('sources-items', ['sources', 'items', '--source', 's', '--query', 'q', '--cursor', 'c', '--project', 'p'])).toBeNull()
  })

  // A verb with a dash in it (create-from-source) is spelled as two words, as one without is
  it('spells a verb with a dash as the second word', () => {
    expect(spelledCommand('jobs-create-from-source')).toBe('jobs create-from-source')
    expect(spelledCommand('run-configs-list')).toBe('run-configs list')
    expect(spelledCommand('sources-show')).toBe('sources show')
    const help = usageFor(['jobs', 'create-from-source', '--help'])
    expect(help !== null && 'text' in help && help.text).toMatch(/^astera jobs create-from-source --source <sourceId> --item <itemId> --project <projectId>/)
  })
})

// The 4b review's M3 and M9: the Job sources section of docs/cli.md, as a script and a person at a shell read it
describe('docs/cli.md — Job sources', () => {
  const doc = readFileSync(docPath, 'utf8')
  const at = doc.indexOf('\n### Job sources\n')
  const sec = doc.slice(at, doc.indexOf('\n## ', at + 1))
  it('speaks the codes and exit codes a script sees, not the Host’s statuses', () => {
    expect(at).toBeGreaterThan(0)
    expect(sec).not.toMatch(/\b(400|403|404|409|502|503|504)\b/)
    for (const code of ['INVALID_ARGUMENTS', 'PERMISSION_DENIED', 'NOT_FOUND', 'CONFLICT', 'FAILED'] as const)
      expect(sec, code).toContain(`\`${code}\` (exit ${exitCodeFor(code)})`)
    for (const cmd of ['sources-items', 'sources-show', 'jobs-create-from-source'] as const)
      expect(USAGE[cmd].detail ?? '', cmd).not.toMatch(/\b(400|403|404|409|502|503|504)\b/)
  })
  it('gives examples a person can copy: each line is a command the CLI takes, its note two spaces off', () => {
    const block = sec.slice(sec.indexOf('```text\n') + 8, sec.indexOf('\n```', sec.indexOf('```text\n')))
    const lines = block.split('\n').filter((l) => l.startsWith('astera '))
    expect(lines.length).toBeGreaterThan(3)
    for (const line of lines) {
      const argv = line.split(/\s{2,}/)[0].trim().split(' ').slice(1)
      const parsed = parseArgs(argv)
      expect('error' in parsed ? parsed.error : null, line).toBeNull()
      if (!('error' in parsed)) expect(unknownFlagError(parsed.cmd, argv), line).toBeNull()
    }
  })
})

// Plugin Phase 5 C6, C13: the usage says a check list takes plugin:<id>, and what a plugin's check carries
describe('cliUsage — completion check plugins', () => {
  it('names plugin:<id> beside the run configurations, and the fields a plugin check carries', () => {
    const validate = (USAGE['tasks-add'].flags ?? []).find((f) => f.name === 'validate')?.about ?? ''
    expect(validate).toContain('`plugin:<id>`')
    expect(validate).toContain('`plugins list`')
    const detail = USAGE['runs-checks'].detail ?? ''
    for (const f of ['`plugin:<id>`', '`summary`', '`diagnostics`', '`diagnosticsTotal`', '`externalUrl`', '`error`']) expect(detail, f).toContain(f)
    // 5b final review M12: the list shows what each plugin offers, and says so
    expect(USAGE['plugins-list'].summary).toContain('what they offer')
    expect(readFileSync(docPath, 'utf8')).toMatch(/astera plugins list +what is installed, its status, what it was granted and what it offers/)
  })

  // A coordinator plans Tasks with --validate and meets the question a check that could not be made opens (C9, C11)
  it('the coordinator guide says a plugin check is added only when the person named it, and its question is theirs', () => {
    const guide = readFileSync(guidePath, 'utf8').replace(/\s+/g, ' ')
    expect(guide).toContain('`plugin:<id>`')
    expect(guide).toMatch(/plugin:<id>`[^.]*only when the person named/)
    expect(guide).toMatch(/Do not resolve a `check-unavailable` Gate yourself/)
    expect(guide).toContain('`options: ["retry", "skip-check", "mark-failed"]`')
  })

  // GitHub lifecycle G3b2: going on without CI, or bringing outside commits in, is the person's to choose
  it('the coordinator guide says a GitHub question is the person’s', () => {
    const guide = readFileSync(guidePath, 'utf8').replace(/\s+/g, ' ')
    expect(guide).toMatch(/Do not resolve a GitHub Gate \(`kind: "github-\*"`\) yourself/)
    expect(guide).toContain('`no-ci`')
  })
})

// The Credentials list is changed in the app only (credentials design §4): the CLI's help says where
describe('usage — credentials', () => {
  it('says changes are made in the Astera app', () => {
    for (const cmd of ['credentials-list', 'credentials-show', 'credentials-doctor'] as const) expect(USAGE[cmd].summary.length, cmd).toBeGreaterThan(0)
    expect(USAGE['credentials-list'].detail).toMatch(/changed only in the Astera app/)
  })
})

// Final review M7: policies show names all three modes
describe('policies show', () => {
  it('names all three modes', () => {
    expect(USAGE['policies-show'].detail).toContain('`mode` is compatibility (nothing is observed), observe or enforce')
  })
})

// Sandbox design §6, Task 5 fix round 1: the switch starts every session of the profile in its CLI's sandbox, terminal and
// chat since Task 6 and Claude's since Task 7 (deny rules only on Windows), and a chain keeps the sandbox state it started
// with whatever the switch says later
describe('agent-profiles --sandbox', () => {
  it('says which sessions the switch starts in the sandbox, and that a chain keeps the state it started with', () => {
    const flag = (cmd: 'agent-profiles-create' | 'agent-profiles-update') => USAGE[cmd].flags?.find((f) => f.name === 'sandbox')
    for (const cmd of ['agent-profiles-create', 'agent-profiles-update'] as const) {
      expect(flag(cmd)?.about, cmd).toContain("its sessions, terminal and chat, in their CLI's own sandbox")
      expect(flag(cmd)?.about, cmd).toContain('Claude Code on Windows runs its shell in Codex')
    }
    expect(USAGE['agent-profiles-create'].detail).toContain("--sandbox on starts its sessions, terminal and chat, in their CLI's own sandbox (Codex's, or Claude Code's on macOS and Linux")
    expect(USAGE['agent-profiles-create'].detail).toContain('Windows')
    expect(USAGE['agent-profiles-update'].detail).toContain('keeps the sandbox state it started with')
  })
})

// Lifecycle design §7, planning ruling 1: a finding's key is the one word after `audit-ignore` and `audit-unignore`. The
// usage line and agent-context name it, and only the commands the parser takes a word for have one.
describe('usage — the word after the command', () => {
  it('prints the key in the usage line and in agent-context', () => {
    const help = usageFor(['agent-profiles', 'audit-ignore', '--help'])
    expect(help !== null && 'text' in help && help.text).toMatch(/^astera agent-profiles audit-ignore <key> \[--note <text>\]\n/)
    const unignore = agentContext().commands.find((c) => c.name === 'agent-profiles-audit-unignore')
    expect(unignore).toMatchObject({ usage: 'astera agent-profiles audit-unignore <key>', operand: { name: 'key' } })
    expect(agentContext().commands.find((c) => c.name === 'agent-profiles-audit')).not.toHaveProperty('operand')
  })

  it('the commands with one are exactly the ones the parser takes one for, under the same name', () => {
    const withOne = Object.entries(USAGE).flatMap(([cmd, u]) => (u.operand ? [[cmd, u.operand.name]] : []))
    expect(withOne.sort()).toEqual(Object.entries(OPERANDS).sort())
  })

  it('answers --help after the key, and refuses a second word', () => {
    expect(usageFor(['agent-profiles', 'audit-ignore', 'stale-runtime:rt_1', '--help'])).toHaveProperty('text')
    expect(usageFor(['agent-profiles', 'audit', 'x', '--help'])).toEqual({ error: 'unexpected argument: x' })
  })

  it('agent-profiles audit says it changes nothing and an agent session may read it', () => {
    expect(USAGE['agent-profiles-audit'].detail).toContain('changes nothing')
    expect(USAGE['agent-profiles-audit'].detail).toContain('An agent session may read it')
    expect(USAGE['agent-profiles-audit-ignore'].detail).toContain('refused with 5')
  })
})

// The headless runtime's blocked ending (design §4) is an 8 like the other three a person answers: the help of the two
// waits names it, as docs/cli.md does.
describe('the waits name the blocked ending', () => {
  it('runs wait and jobs wait say a session waiting on its own screen for a person ends them', () => {
    for (const k of ['runs-wait', 'jobs-wait'] as const) expect(USAGE[k].detail, k).toMatch(/its own screen for a person \(8/)
  })
})

// Managed SSH design §3: `runtimes add --ssh` and its four flags
describe('cliUsage — runtimes add --ssh', () => {
  it('takes --ssh with --host-key, --remote-command, --start and --full-control, and says it opens no port', () => {
    expect(
      unknownFlagError('runtimes-add', ['--ssh', 'build-box', '--host-key', 'SHA256:abc', '--remote-command', '/opt/a', '--start', '--full-control', '--name', 'x', '--replace'])
    ).toBeNull()
    expect(unknownFlagError('runtimes-add', ['--start=yes'])).toContain('takes no value')
    expect(USAGE['runtimes-add'].detail).toContain('--ssh')
    expect(USAGE['runtimes-add'].detail).toContain('no port')
  })
})

// Remote status design §7.8
describe('runtimes disconnect and reconnect', () => {
  it('are runtimes commands taking the Runtime as --id, and say what each leaves', () => {
    expect(NOUNS.runtimes).toEqual(['add', 'list', 'remove', 'get', 'ping', 'expect', 'disconnect', 'reconnect'])
    for (const verb of ['disconnect', 'reconnect'] as const) {
      const u = USAGE[`runtimes-${verb}`]
      expect(u.flags?.map((f) => f.name), verb).toEqual(['id'])
      expect(u.flags?.[0].required, verb).toBe(true)
      expect(parseArgs(['runtimes', verb, '--id', 'Office']), verb).toMatchObject({ cmd: `runtimes-${verb}`, args: { id: 'Office' } })
      expect(unknownFlagError(`runtimes-${verb}`, ['--id', 'x']), verb).toBeNull()
      expect(unknownFlagError(`runtimes-${verb}`, ['--force']), verb).not.toBeNull()
      expect(spelledCommand(`runtimes-${verb}`), verb).toBe(`runtimes ${verb}`)
    }
    expect(USAGE['runtimes-disconnect'].summary).toBe('stop this machine reaching a paired Runtime until `runtimes reconnect`; nothing on the Runtime stops')
    expect(USAGE['runtimes-reconnect'].summary).toBe('let this machine reach a Runtime it was disconnected from again')
    expect(USAGE['runtimes-disconnect'].detail).toContain('RUNTIME_DISCONNECTED')
    expect(USAGE['runtimes-disconnect'].detail).toContain('agent session')
  })
})

// Mobile M1 design §5: the phones commands work, and nothing in a release names them before the phone app is out
describe('the phones commands before the phone app is out', () => {
  const textOf = (r: ReturnType<typeof usageFor>): string => (r === null ? '' : 'text' in r ? r.text : r.error)
  it('are in the help only where they are shown', () => {
    expect(textOf(usageFor(['--help'], sessionUsage, false))).not.toContain('phones')
    expect(textOf(usageFor(['--help'], sessionUsage, true))).toContain('phones pair')
    expect(textOf(usageFor(['phones', '--help'], sessionUsage, true))).toContain('approve')
    expect(textOf(usageFor(['phones', 'approve', '--help'], sessionUsage, true))).toMatch(/^astera phones approve <digits> --project/)
    for (const words of [['phones'], ['phones', 'pair'], ['phones', 'approve', '482190']])
      expect(usageFor([...words, '--help'], sessionUsage, false)).toEqual({ error: expect.stringContaining('not out yet') })
  })
  it('are in agent-context and docs/cli.md with the release, and not before', () => {
    const hidden = documentedCommands().filter((c) => c.startsWith('phones-')).length === 0
    expect(hidden).toBe(!PHONES_RELEASED)
    expect(agentContext().commands.some((c) => c.name.startsWith('phones-'))).toBe(PHONES_RELEASED)
  })
})
