import { describe, it, expect } from 'vitest'
import { camel, parseArgs } from './cliArgs'

describe('camel', () => {
  it('kebab-case를 camelCase로 바꾼다', () => {
    expect(camel('task-id')).toBe('taskId')
    expect(camel('dispatch-id')).toBe('dispatchId')
    expect(camel('files-modified')).toBe('filesModified')
    expect(camel('timeout-ms')).toBe('timeoutMs')
    expect(camel('retry-of')).toBe('retryOf')
  })
  it('단어 하나는 그대로 둔다', () => {
    expect(camel('json')).toBe('json')
  })
})

describe('parseArgs', () => {
  it('명령과 문자열 플래그를 읽는다', () => {
    const r = parseArgs(['run-create', '--objective', '인증 리팩터', '--json'])
    expect(r).toMatchObject({ cmd: 'run-create', json: true })
    expect((r as { args: Record<string, unknown> }).args.objective).toBe('인증 리팩터')
  })

  // 값이 아니라 모드다 — args 에 둘어가면 앱에게 보내는 인자가 된다
  it('--quiet 은 모드지 인자가 아니다', () => {
    const r = parseArgs(['jobs', 'list', '--quiet'])
    expect(r).toMatchObject({ cmd: 'jobs-list', quiet: true })
    expect((r as { args: Record<string, unknown> }).args.quiet).toBeUndefined()
  })
  // 모드지 인자가 아니다 — args 에 들어가면 앱에게 보내는 인자가 되고, 뒤의 토큰을 값으로 먹는다
  it('--no-keepalive 도 모드다', () => {
    const r = parseArgs(['runs', 'wait', '--no-keepalive', '--id', 'run_1'])
    expect(r).toMatchObject({ cmd: 'runs-wait', noKeepalive: true })
    const args = (r as { args: Record<string, unknown> }).args
    expect(args.noKeepalive).toBeUndefined()
    expect(args.id).toBe('run_1')
  })
  it('주지 않으면 켜져 있다 — 기다리는 동안 아무 말도 없는 것이 고쳐야 할 쪽이다', () => {
    expect(parseArgs(['runs', 'wait', '--id', 'run_1'])).toMatchObject({ noKeepalive: false })
  })
  it('값이 없는 플래그는 true다', () => {
    const r = parseArgs(['check', '--wait', '--json']) as { args: Record<string, unknown> }
    expect(r.args.wait).toBe(true)
  })
  it('--timeout-ms를 숫자로 바꾼다', () => {
    const r = parseArgs(['ask', '--timeout-ms', '600000']) as { args: Record<string, unknown> }
    expect(r.args.timeoutMs).toBe(600000)
  })
  it('--limit도 숫자로 바꾼다', () => {
    const r = parseArgs(['inbox', '--limit', '10']) as { args: Record<string, unknown> }
    expect(r.args.limit).toBe(10)
  })
  // The Host's boundedInt wants a number for these three, so a string left by the parser was always refused (PoC-A finding 2)
  it('--lines, --skip-lines and --offset of tasks-output and tasks-check-output are numbers too', () => {
    const out = parseArgs(['tasks-output', '--id', 'tsk_1', '--lines', '50', '--skip-lines', '10']) as { args: Record<string, unknown> }
    expect(out.args).toMatchObject({ id: 'tsk_1', lines: 50, skipLines: 10 })
    const check = parseArgs(['tasks-check-output', '--id', 'tsk_1', '--offset', '4000', '--limit', '100']) as { args: Record<string, unknown> }
    expect(check.args).toMatchObject({ offset: 4000, limit: 100 })
    expect((parseArgs(['tasks-output', '--id', 'tsk_1', '--revision', '1']) as { args: Record<string, unknown> }).args).toMatchObject({ revision: 1 })
    expect(parseArgs(['tasks-output', '--id', 'tsk_1', '--lines', 'many'])).toEqual({ error: '--lines must be a number' })
  })
  it('값이 - 인 플래그는 stdin 대상으로 표시한다', () => {
    const r = parseArgs(['task-create', '--spec', '-']) as { wantsStdin: string[] }
    expect(r.wantsStdin).toEqual(['spec'])
    // Security audit SEC-6: a pairing string off the command line, where other users of the machine can read it.
    expect(parseArgs(['runtimes', 'add', '--pair', '-'])).toMatchObject({ cmd: 'runtimes-add', wantsStdin: ['pair'] })
    // `tasks delegate --objective -`, as its usage line says: run.ts's applyStdin fills it from standard input
    expect(parseArgs(['tasks', 'delegate', '--run', 'r', '--objective', '-', '--agent', 'acc1'])).toMatchObject({
      cmd: 'tasks-delegate',
      wantsStdin: ['objective'],
      args: { run: 'r', agent: 'acc1' }
    })
  })
  // Remote governance design §10.2, ruling C4: the Runtime is --id, as `runtimes remove` takes it, and expect's ids are
  // comma lists
  it('runtimes get, ping and expect parse, with the runtime as --id and --add and --remove', () => {
    expect(parseArgs(['runtimes', 'get', '--id', 'Office'])).toMatchObject({ cmd: 'runtimes-get', args: { id: 'Office' } })
    expect(parseArgs(['runtimes', 'ping', '--id', 'rt_a'])).toMatchObject({ cmd: 'runtimes-ping', args: { id: 'rt_a' } })
    expect(parseArgs(['runtimes', 'expect', '--id', 'rt_a', '--add', 'skill-a,mcp-x', '--remove', 'cmd-b'])).toMatchObject({
      cmd: 'runtimes-expect',
      args: { id: 'rt_a', add: 'skill-a,mcp-x', remove: 'cmd-b' }
    })
  })
  // Plugin runtime design P6: install approves with --yes or names the grant.
  it('reads plugins install with its path and its approval', () => {
    expect(parseArgs(['plugins', 'install', '--path', 'my-plugin', '--yes'])).toMatchObject({ cmd: 'plugins-install', args: { path: 'my-plugin', yes: true } })
    expect(parseArgs(['plugins', 'install', '--path', 'p', '--grant', 'jobs.read,jobs.create'])).toMatchObject({ args: { grant: 'jobs.read,jobs.create' } })
    for (const verb of ['list', 'get', 'enable', 'disable', 'remove', 'logs', 'doctor', 'settings', 'configure']) expect(parseArgs(['plugins', verb])).toMatchObject({ cmd: `plugins-${verb}` })
    // Plugins 2c: settings are set and unset one flag each, as many as given.
    expect(parseArgs(['plugins', 'configure', '--id', 'x', '--set', 'a=1', '--set', 'b=two', '--unset', 'c'])).toMatchObject({
      args: { id: 'x', set: ['a=1', 'b=two'], unset: ['c'] }
    })
    expect(parseArgs(['plugins', 'logs', '--id', 'x', '--lines', '20'])).toMatchObject({ cmd: 'plugins-logs', args: { id: 'x', lines: '20' } })
    // Phase 2 gate: the audit log, of every plugin or one
    expect(parseArgs(['plugins', 'audit'])).toMatchObject({ cmd: 'plugins-audit', args: {} })
    expect(parseArgs(['plugins', 'audit', '--id', 'gone', '--lines', '5'])).toMatchObject({ cmd: 'plugins-audit', args: { id: 'gone', lines: '5' } })
  })
  it('files chunk takes --offset and --length as numbers, files watch --dirs as a JSON array', () => {
    const chunk = parseArgs(['files-chunk', '--root', 'p1', '--path', 'a.log', '--offset', '4096', '--length', '1024']) as { args: Record<string, unknown> }
    expect(chunk.args).toMatchObject({ offset: 4096, length: 1024 })
    const watch = parseArgs(['files-watch', '--root', 'p1', '--watch', 'w', '--dirs', '[{"path":"","stamp":null}]', '--files', '[]', '--wait', '25000']) as { args: Record<string, unknown> }
    expect(watch.args).toMatchObject({ dirs: [{ path: '', stamp: null }], files: [], wait: 25000 })
  })
  it('--deps는 JSON 배열로 파싱한다', () => {
    const r = parseArgs(['task-create', '--deps', '["tsk_1","tsk_2"]']) as {
      args: Record<string, unknown>
    }
    expect(r.args.deps).toEqual(['tsk_1', 'tsk_2'])
  })
  it('--options는 gate-create에서 JSON 배열, ask에서 CSV다', () => {
    const gate = parseArgs(['gate-create', '--options', '["yes","no"]']) as {
      args: Record<string, unknown>
    }
    expect(gate.args.options).toEqual(['yes', 'no'])
    const ask = parseArgs(['ask', '--options', 'a,b']) as { args: Record<string, unknown> }
    expect(ask.args.options).toBe('a,b')
  })
  it('명령이 없으면 에러다', () => {
    expect(parseArgs([])).toMatchObject({ error: expect.stringContaining('command') })
  })
  it('플래그로 시작하면 에러다', () => {
    expect(parseArgs(['--json'])).toMatchObject({ error: expect.any(String) })
  })
  it('깨진 --deps JSON은 에러다', () => {
    expect(parseArgs(['task-create', '--deps', '[broken'])).toMatchObject({
      error: expect.stringContaining('deps')
    })
  })
  it('--limit이 빈 문자열이면 에러다', () => {
    expect(parseArgs(['inbox', '--limit', ''])).toMatchObject({
      error: expect.stringContaining('limit')
    })
  })
  it('--limit이 공백만 있으면 에러다', () => {
    expect(parseArgs(['inbox', '--limit', '   '])).toMatchObject({
      error: expect.stringContaining('limit')
    })
  })
  it('--timeout-ms가 빈 문자열이면 에러다', () => {
    expect(parseArgs(['ask', '--timeout-ms', ''])).toMatchObject({
      error: expect.stringContaining('timeout-ms')
    })
  })
})

describe('반복되는 플래그', () => {
  it('--check 는 여러 번 와서 배열이 된다', () => {
    const r = parseArgs(['session-task-complete', '--check', 'tests=passed', '--check', 'build=skipped'])
    expect(r).toMatchObject({ args: { check: ['tests=passed', 'build=skipped'] } })
  })

  it('한 번만 와도 배열이다 — 부르는 쪽이 두 모양을 다루지 않게', () => {
    const r = parseArgs(['session-task-complete', '--check', 'tests=passed'])
    expect(r).toMatchObject({ args: { check: ['tests=passed'] } })
  })

  it('반복 목록에 없는 플래그는 마지막 값이 이긴다 — 지금 동작 그대로다', () => {
    const r = parseArgs(['send', '--text', 'a', '--text', 'b'])
    expect(r).toMatchObject({ args: { text: 'b' } })
  })
  it('browser js is one command, browser-js, and reads its script from stdin by default', () => {
    const r = parseArgs(['browser', 'js'])
    expect(r).toMatchObject({ cmd: 'browser-js', wantsStdin: ['script'] })
  })
  it('browser js --script - asks for stdin once, not twice', () => {
    const r = parseArgs(['browser', 'js', '--script', '-'])
    expect(r).toMatchObject({ cmd: 'browser-js', wantsStdin: ['script'] })
  })
  it('browser js --file reads no stdin', () => {
    const r = parseArgs(['browser', 'js', '--file', 'check.js']) as { cmd: string; args: Record<string, unknown>; wantsStdin: string[] }
    expect(r.cmd).toBe('browser-js')
    expect(r.args.file).toBe('check.js')
    expect(r.wantsStdin).toEqual([])
  })
  it('browser js --file and --script together is an error', () => {
    expect(parseArgs(['browser', 'js', '--file', 'check.js', '--script', '-'])).toEqual({
      error: 'browser js takes one script: --file or --script, not both'
    })
  })
  it('browser help is browser-help', () => {
    expect(parseArgs(['browser', 'help'])).toMatchObject({ cmd: 'browser-help', wantsStdin: [] })
  })
  it('browser alone names its subcommands', () => {
    expect(parseArgs(['browser'])).toEqual({ error: 'browser needs a subcommand: js or help' })
  })
  it('browser with an unknown subcommand is refused', () => {
    expect(parseArgs(['browser', 'fly'])).toEqual({ error: 'unknown browser subcommand: fly (expected js or help)' })
  })
  it('app js is one command, app-js, and reads its script from stdin by default', () => {
    expect(parseArgs(['app', 'js'])).toMatchObject({ cmd: 'app-js', wantsStdin: ['script'] })
    expect(parseArgs(['app', 'js', '--script', '-'])).toMatchObject({ cmd: 'app-js', wantsStdin: ['script'] })
    const r = parseArgs(['app', 'js', '--file', 'check.js']) as { cmd: string; args: Record<string, unknown>; wantsStdin: string[] }
    expect(r).toMatchObject({ cmd: 'app-js', args: { file: 'check.js' }, wantsStdin: [] })
  })
  it('app js takes one script', () => {
    expect(parseArgs(['app', 'js', '--file', 'a.js', '--script', 'log(1)'])).toEqual({ error: 'app js takes one script: --file or --script, not both' })
  })
  it('app help is app-help; app alone and an unknown verb name the subcommands', () => {
    expect(parseArgs(['app', 'help'])).toMatchObject({ cmd: 'app-help', wantsStdin: [] })
    expect(parseArgs(['app'])).toEqual({ error: 'app needs a subcommand: js or help' })
    expect(parseArgs(['app', 'run'])).toEqual({ error: 'unknown app subcommand: run (expected js or help)' })
  })
})

describe('공개 표면 — 두 낱말 명령', () => {
  it('명사와 동사를 한 토큰으로 잇는다', () => {
    expect(parseArgs(['jobs', 'list'])).toMatchObject({ cmd: 'jobs-list' })
    expect(parseArgs(['jobs', 'get', '--id', 'job_1'])).toMatchObject({
      cmd: 'jobs-get',
      args: { id: 'job_1' }
    })
  })

  it('host 의 세 동사를 읽는다', () => {
    expect(parseArgs(['host', 'status'])).toMatchObject({ cmd: 'host-status' })
    expect(parseArgs(['host', 'start'])).toMatchObject({ cmd: 'host-start' })
    expect(parseArgs(['host', 'stop'])).toMatchObject({ cmd: 'host-stop' })
  })

  it('읽기 표면의 다섯 명사를 전부 잇는다', () => {
    expect(parseArgs(['projects', 'list'])).toMatchObject({ cmd: 'projects-list' })
    expect(parseArgs(['projects', 'find', '--path', 'D:/p'])).toMatchObject({
      cmd: 'projects-find',
      args: { path: 'D:/p' }
    })
    expect(parseArgs(['runs', 'list', '--job', 'job_1'])).toMatchObject({
      cmd: 'runs-list',
      args: { job: 'job_1' }
    })
    expect(parseArgs(['runs', 'get', '--id', 'run_1'])).toMatchObject({ cmd: 'runs-get' })
    expect(parseArgs(['questions', 'get', '--id', 'gate_1'])).toMatchObject({
      cmd: 'questions-get'
    })
    expect(parseArgs(['jobs', 'wait', '--id', 'job_1'])).toMatchObject({ cmd: 'jobs-wait' })
    expect(parseArgs(['jobs', 'run', '--id', 'job_1'])).toMatchObject({ cmd: 'jobs-run' })
    expect(parseArgs(['runs', 'wait', '--id', 'run_1'])).toMatchObject({ cmd: 'runs-wait' })
    expect(parseArgs(['runs', 'stop', '--id', 'run_1'])).toMatchObject({ cmd: 'runs-stop' })
    expect(parseArgs(['runs', 'resume', '--id', 'run_1'])).toMatchObject({ cmd: 'runs-resume' })
    expect(parseArgs(['questions', 'answer', '--id', 'g', '--answer', 'A'])).toMatchObject({
      cmd: 'questions-answer',
      args: { id: 'g', answer: 'A' }
    })
  })

  it('동사가 없으면 무엇을 칠 수 있는지 말한다', () => {
    expect(parseArgs(['projects'])).toEqual({ error: 'projects needs one of: list, get, find, add' })
    expect(parseArgs(['jobs'])).toEqual({ error: 'jobs needs one of: list, get, wait, run, create, create-from-source, computers' })
  })

  it('모르는 동사는 거절하고 목록을 보여 준다', () => {
    expect(parseArgs(['jobs', 'fly'])).toEqual({
      error: 'unknown jobs subcommand: fly (expected list, get, wait, run, create, create-from-source, computers)'
    })
  })

  // 플래그가 동사 자리에 오면 동사를 안 준 것이다 — `--json` 을 동사로 읽으면 엉뚱한 오류가 난다
  it('플래그를 동사로 읽지 않는다', () => {
    expect(parseArgs(['tasks', '--json'])).toEqual({
      error: 'tasks needs one of: list, add, delegate, result, revise, move, review, cancel, dispatch, repair, recheck, findings, dismiss, undismiss'
    })
  })

  // Phase 3 Part 1: a person's repair request, findings named one flag each
  it('reads tasks repair with its task, each finding named, and a dry run', () => {
    expect(parseArgs(['tasks', 'repair', '--task', 't1', '--finding', 'check:t1:aaaaaaaaaaaa', '--finding', 'review:t1:bbbbbbbbbbbb', '--dry-run'])).toMatchObject({
      cmd: 'tasks-repair',
      args: { task: 't1', finding: ['check:t1:aaaaaaaaaaaa', 'review:t1:bbbbbbbbbbbb'], dryRun: true }
    })
    expect(parseArgs(['tasks', 'repair', '--task', 't1'])).toMatchObject({ cmd: 'tasks-repair', args: { task: 't1' } })
  })

  it('reads tasks recheck with its task', () => {
    expect(parseArgs(['tasks', 'recheck', '--task', 't1'])).toMatchObject({ cmd: 'tasks-recheck', args: { task: 't1' } })
  })

  it('phase C 의 세 동사', () => {
    expect(parseArgs(['jobs', 'create', '--objective', 'o'])).toMatchObject({
      cmd: 'jobs-create',
      args: { objective: 'o' }
    })
    expect(parseArgs(['tasks', 'add', '--job', 'job_1', '--deps', '["tsk_1"]'])).toMatchObject({
      cmd: 'tasks-add',
      args: { job: 'job_1', deps: ['tsk_1'] }
    })
    expect(parseArgs(['accounts', 'list', '--agent', 'codex'])).toMatchObject({
      cmd: 'accounts-list',
      args: { agent: 'codex' }
    })
  })

  // **가이드가 가르치는 `astera accounts --json` 은 그대로 돈다.** 명사가 된 뒤에도 동사 없는
  // `accounts` 는 세션 전용 명령 그 자체다 — 가이드를 고쳐 쓰지 않아도 된다.
  it('동사 없는 accounts 는 옛 한 낱말 명령이다', () => {
    expect(parseArgs(['accounts'])).toMatchObject({ cmd: 'accounts' })
    expect(parseArgs(['accounts', '--json'])).toMatchObject({ cmd: 'accounts', json: true })
    expect(parseArgs(['accounts', '--agent', 'claude'])).toMatchObject({
      cmd: 'accounts',
      args: { agent: 'claude' }
    })
    expect(parseArgs(['accounts', 'fly'])).toEqual({
      error: 'unknown accounts subcommand: fly (expected list, add, remove)'
    })
  })

  // phase D. `run-configs` 도 accounts 처럼 가이드가 동사 없이 가르치는 세션 명령이다.
  it('run-configs list 는 공개 명령이고, 동사 없는 run-configs 는 옛 세션 명령이다', () => {
    expect(parseArgs(['run-configs', 'list', '--job', 'job_1'])).toMatchObject({
      cmd: 'run-configs-list',
      args: { job: 'job_1' }
    })
    expect(parseArgs(['run-configs'])).toMatchObject({ cmd: 'run-configs' })
    expect(parseArgs(['run-configs', '--json'])).toMatchObject({ cmd: 'run-configs', json: true })
    expect(parseArgs(['run-configs', 'fly'])).toEqual({
      error: 'unknown run-configs subcommand: fly (expected list)'
    })
  })

  // skills 는 동사가 있어야 한다 — 동사 없는 옛 명령이 없으므로 BARE_NOUNS 가 아니다.
  it('skills list 와 skills install', () => {
    expect(parseArgs(['skills', 'list'])).toMatchObject({ cmd: 'skills-list', args: {} })
    expect(parseArgs(['skills', 'install', '--account', 'acc_1'])).toMatchObject({
      cmd: 'skills-install',
      args: { account: 'acc_1' }
    })
    expect(parseArgs(['skills'])).toEqual({ error: 'skills needs one of: list, install' })
  })

  // sessions 도 동사가 있어야 한다. `--no-enter` 는 다른 플래그처럼 camelCase 로 온다.
  it('sessions list, read, send, create, cancel, option, stop', () => {
    expect(parseArgs(['sessions', 'list'])).toMatchObject({ cmd: 'sessions-list', args: {} })
    expect(parseArgs(['sessions', 'read', '--id', 's1', '--lines', '50'])).toMatchObject({
      cmd: 'sessions-read',
      args: { id: 's1', lines: '50' }
    })
    expect(parseArgs(['sessions', 'send', '--id', 's1', '--text', 'echo hi', '--no-enter'])).toMatchObject({
      cmd: 'sessions-send',
      args: { id: 's1', text: 'echo hi', noEnter: true }
    })
    expect(parseArgs(['sessions', 'create', '--account', 'a', '--cwd', '.', '--roll-accounts', 'a,b'])).toMatchObject({
      cmd: 'sessions-create',
      args: { account: 'a', cwd: '.', rollAccounts: 'a,b' }
    })
    // S5 Task 9: an ACP agent session, started with --agent, its turn cancelled, an option set and the session stopped
    expect(parseArgs(['sessions', 'create', '--agent', 'ext_0000abcd', '--cwd', '.'])).toMatchObject({
      cmd: 'sessions-create',
      args: { agent: 'ext_0000abcd', cwd: '.' }
    })
    expect(parseArgs(['sessions', 'list', '--acp'])).toMatchObject({ cmd: 'sessions-list', args: { acp: true } })
    expect(parseArgs(['sessions', 'cancel', '--id', 'acp_0123456789ab'])).toMatchObject({ cmd: 'sessions-cancel', args: { id: 'acp_0123456789ab' } })
    expect(parseArgs(['sessions', 'option', '--id', 'acp_0123456789ab', '--config', 'mode', '--value', 'code'])).toMatchObject({
      cmd: 'sessions-option',
      args: { id: 'acp_0123456789ab', config: 'mode', value: 'code' }
    })
    expect(parseArgs(['sessions', 'stop', '--id', 'acp_0123456789ab'])).toMatchObject({ cmd: 'sessions-stop', args: { id: 'acp_0123456789ab' } })
    // Flags only: the id is never a loose word
    expect(parseArgs(['sessions', 'stop', 'acp_0123456789ab'])).toEqual({ error: 'unexpected argument: acp_0123456789ab' })
    expect(parseArgs(['sessions'])).toEqual({ error: 'sessions needs one of: list, read, send, create, cancel, option, stop, resume' })
    // S5 Task 10: resume, natively or from the record with --checkpoint (a switch)
    expect(parseArgs(['sessions', 'resume', '--id', 'acp_0123456789ab'])).toMatchObject({ cmd: 'sessions-resume', args: { id: 'acp_0123456789ab' } })
    expect(parseArgs(['sessions', 'resume', '--id', 'acp_0123456789ab', '--checkpoint'])).toMatchObject({
      cmd: 'sessions-resume',
      args: { id: 'acp_0123456789ab', checkpoint: true }
    })
  })

  // 코디네이터 전용 명령은 한 낱말 그대로다 — 개명이 가이드 재작성만 사고 아무것도 주지 않는다
  it('한 낱말 명령은 그대로 지나간다', () => {
    expect(parseArgs(['worker-start', '--task', 'tsk_1'])).toMatchObject({ cmd: 'worker-start' })
    expect(parseArgs(['task-create', '--spec', 's'])).toMatchObject({ cmd: 'task-create' })
  })
})

describe('없어진 이름', () => {
  // **별칭이 아니다 — 명령은 돌지 않는다.** 대신 무엇을 치면 되는지 말한다. 옛 이름을 쓰던 것은
  // 매번 astera help 를 읽고 시작하는 에이전트이고, 그쪽은 이 한 줄로 스스로 고친다.
  it('대신 칠 이름을 말한다', () => {
    expect(parseArgs(['run-list'])).toEqual({
      error: 'run-list was renamed to `jobs list` (astera help)'
    })
    expect(parseArgs(['gate-list', '--status', 'open'])).toEqual({
      error: 'gate-list was renamed to `questions list` (astera help)'
    })
  })

  it('옛 이름은 실행되지 않는다 — 인자를 붙여도 같다', () => {
    const r = parseArgs(['run-show', '--id', 'run_1'])
    expect('error' in r).toBe(true)
  })

  // 두 표 다 맨 객체라 Object.prototype 의 이름에 무언가를 답한다. 막기 전에는
  // `constructor` 가 "function Object() {…} 로 개명됐다" 는 문장을 받았고, RENAMED 를 지나면
  // NOUNS 쪽에서 verbs.join 이 함수 위에서 터졌다. 모르는 명령은 모르는 명령으로 지나가야 한다.
  it('Object.prototype 의 이름을 표에 있는 것으로 읽지 않는다', () => {
    expect(parseArgs(['constructor'])).toMatchObject({ cmd: 'constructor' })
    expect(parseArgs(['toString', '--json'])).toMatchObject({ cmd: 'toString', json: true })
    expect(parseArgs(['hasOwnProperty'])).toMatchObject({ cmd: 'hasOwnProperty' })
  })

  // 아직 공개 동사가 없는 명령은 표에 없다 — 안내가 404 를 가리키면 오타와 구별되지 않는다
  it('공개 이름이 아직 없는 명령은 그대로 돈다', () => {
    expect(parseArgs(['run-start', '--run', 'run_1'])).toMatchObject({ cmd: 'run-start' })
    expect(parseArgs(['gate-resolve', '--id', 'g1'])).toMatchObject({ cmd: 'gate-resolve' })
  })
})

describe('parseArgs — --verbose and the globals before the command', () => {
  it('--verbose is a mode, not an argument, after the command', () => {
    const r = parseArgs(['jobs', 'list', '--verbose'])
    expect(r).toMatchObject({ cmd: 'jobs-list', verbose: true })
    expect((r as { args: Record<string, unknown> }).args.verbose).toBeUndefined()
  })

  it('it is off unless given', () => {
    expect(parseArgs(['jobs', 'list'])).toMatchObject({ verbose: false })
  })

  it('the mode flags may also come before the command', () => {
    const r = parseArgs(['--verbose', '--human', 'jobs', 'list'])
    expect(r).toMatchObject({ cmd: 'jobs-list', verbose: true, human: true })
  })

  it('any other flag before the command is still refused', () => {
    expect(parseArgs(['--id', 'x', 'jobs', 'list'])).toEqual({ error: 'expected a command, got flag: --id' })
    expect(parseArgs(['--verbose'])).toEqual({ error: 'a command is required (try: help)' })
  })
})

describe('parseArgs — the global --project, before the command', () => {
  it('is read before the command and kept out of args', () => {
    const r = parseArgs(['--project', '/work/p', 'jobs', 'list'])
    expect(r).toMatchObject({ cmd: 'jobs-list', project: '/work/p' })
    expect((r as { args: Record<string, unknown> }).args.project).toBeUndefined()
  })

  it("after the command it is that command's own flag, in args", () => {
    const r = parseArgs(['jobs', 'list', '--project', '/work/q'])
    expect(r).toMatchObject({ cmd: 'jobs-list', args: { project: '/work/q' } })
    expect((r as { project?: string }).project).toBeUndefined()
  })

  it('needs a value', () => {
    expect(parseArgs(['--project', 'jobs'])).toEqual({ error: 'a command is required (try: help)' })
    expect(parseArgs(['--project', '--verbose', 'jobs', 'list'])).toEqual({ error: '--project needs a path' })
    expect(parseArgs(['--project'])).toEqual({ error: '--project needs a path' })
  })
})

// Remote runtime design §2.8: `--runtime <id|name>` joins the leading flags, before the command only.
describe('parseArgs — the global --runtime, before the command', () => {
  it('is read before the command and kept out of args', () => {
    const r = parseArgs(['--runtime', 'rt_a', 'jobs', 'list'])
    expect(r).toMatchObject({ cmd: 'jobs-list', runtime: 'rt_a' })
    expect((r as { args: Record<string, unknown> }).args.runtime).toBeUndefined()
  })
  it('sits with the other leading flags in any order', () => {
    expect(parseArgs(['--verbose', '--runtime', 'office pc', '--project', '/p', 'jobs', 'list'])).toMatchObject({ cmd: 'jobs-list', runtime: 'office pc', project: '/p', verbose: true })
  })
  it('needs a value', () => {
    expect(parseArgs(['--runtime'])).toEqual({ error: '--runtime needs a runtime id or name' })
    expect(parseArgs(['--runtime', '--json', 'jobs', 'list'])).toEqual({ error: '--runtime needs a runtime id or name' })
  })
})

// Plugin Phase 4 J21: the job-source commands, the wire named as the CLI spells them (plan 4b R1)
describe('parseArgs — the job-source commands', () => {
  it('parses them into their wire names', () => {
    expect(parseArgs(['sources', 'list'])).toMatchObject({ cmd: 'sources-list', args: {} })
    // Plugin agent tools design §2
    expect(parseArgs(['plugins', 'tools'])).toMatchObject({ cmd: 'plugins-tools' })
    expect(parseArgs(['plugins', 'call', '--plugin', 'db', '--tool', 'query', '--input', '{"sql":"select 1"}', '--call-id', 'c1'])).toMatchObject({
      cmd: 'plugins-call',
      args: { plugin: 'db', tool: 'query', input: '{"sql":"select 1"}', callId: 'c1' }
    })
    expect(parseArgs(['sources', 'items', '--source', 'github', '--project', 'proj_1', '--query', 'login', '--cursor', '2'])).toMatchObject({
      cmd: 'sources-items',
      args: { source: 'github', project: 'proj_1', query: 'login', cursor: '2' }
    })
    expect(parseArgs(['sources', 'show', '--source', 'astera-linear-source', '--item', 'ENG-1'])).toMatchObject({
      cmd: 'sources-show',
      args: { source: 'astera-linear-source', item: 'ENG-1' }
    })
    expect(parseArgs(['jobs', 'create-from-source', '--source', 'github', '--item', '12', '--project', 'proj_1', '--coordinator-account', 'acc_1'])).toMatchObject({
      cmd: 'jobs-create-from-source',
      args: { source: 'github', item: '12', project: 'proj_1', coordinatorAccount: 'acc_1' }
    })
    expect(parseArgs(['sources'])).toEqual({ error: 'sources needs one of: list, items, show' })
  })
})

// Observe mode design §12: the parser takes one verb, so the rule edits are verbs of their own, named as the Host names them
describe('parseArgs — audit and policies', () => {
  it('parses them into the Host command names', () => {
    expect(parseArgs(['audit', 'list', '--decision', 'would-deny', '--action', 'git.*', '--limit', '50', '--before-id', 'au_1'])).toMatchObject({
      cmd: 'audit-list',
      args: { decision: 'would-deny', action: 'git.*', limit: 50, beforeId: 'au_1' }
    })
    expect(parseArgs(['audit', 'summary', '--agent-profile', 'Reviewer'])).toMatchObject({ cmd: 'audit-summary', args: { agentProfile: 'Reviewer' } })
    expect(parseArgs(['policies', 'set-mode', '--mode', 'observe'])).toMatchObject({ cmd: 'policies-set-mode', args: { mode: 'observe' } })
    expect(parseArgs(['policies', 'rules-add', '--effect', 'deny', '--action', 'mcp.call', '--at', '0'])).toMatchObject({
      cmd: 'policies-rules-add',
      args: { effect: 'deny', action: 'mcp.call', at: '0' }
    })
    expect(parseArgs(['policies', 'rules-edit', '--id', 'ar_1', '--clear-scope'])).toMatchObject({ cmd: 'policies-rules-edit', args: { id: 'ar_1', clearScope: true } })
    for (const verb of ['show', 'set-otherwise', 'rules-remove', 'rules-move', 'rules-reset']) expect(parseArgs(['policies', verb])).toMatchObject({ cmd: `policies-${verb}` })
    expect(parseArgs(['audit'])).toEqual({ error: 'audit needs one of: list, summary' })
    // Two words for a rule edit are refused with the verbs there are
    expect(parseArgs(['policies', 'rules', 'add'])).toMatchObject({ error: expect.stringContaining('rules-add') })
  })
})

// The findings (lifecycle design §7, planning ruling 1): one verb each, the finding's key the one word that is not a flag
describe('parseArgs — agent-profiles audit', () => {
  it('agent-profiles audit, audit-ignore and audit-unignore parse, with the key positional and --note, --all, --json', () => {
    expect(parseArgs(['agent-profiles', 'audit'])).toMatchObject({ cmd: 'agent-profiles-audit', args: {}, json: false })
    expect(parseArgs(['agent-profiles', 'audit', '--all', '--json'])).toMatchObject({ cmd: 'agent-profiles-audit', args: { all: true }, json: true })
    expect(parseArgs(['agent-profiles', 'audit-ignore', 'stale-runtime:rt_old', '--note', 'the lab is shut'])).toMatchObject({
      cmd: 'agent-profiles-audit-ignore',
      args: { key: 'stale-runtime:rt_old', note: 'the lab is shut' }
    })
    // The key may come after the flags too
    expect(parseArgs(['agent-profiles', 'audit-ignore', '--note', 'n', 'unused-profile:ap_1'])).toMatchObject({ args: { key: 'unused-profile:ap_1', note: 'n' } })
    expect(parseArgs(['agent-profiles', 'audit-unignore', 'over-broad-profile:ap_1:mcp:m1', '--json'])).toMatchObject({
      cmd: 'agent-profiles-audit-unignore',
      args: { key: 'over-broad-profile:ap_1:mcp:m1' },
      json: true
    })
  })

  it('takes one key, and none on the commands that have no key', () => {
    expect(parseArgs(['agent-profiles', 'audit-ignore', 'a', 'b'])).toEqual({ error: 'unexpected argument: b' })
    expect(parseArgs(['agent-profiles', 'audit', 'a'])).toEqual({ error: 'unexpected argument: a' })
    expect(parseArgs(['agent-profiles', 'list', 'a'])).toEqual({ error: 'unexpected argument: a' })
    // A key given as a flag besides the word is two keys
    expect(parseArgs(['agent-profiles', 'audit-ignore', 'a', '--key', 'b'])).toEqual({ error: 'agent-profiles audit-ignore takes the key once: as the word after the command' })
  })
})

// The Credentials list (credentials design §7): read from the CLI, changed in the app
describe('parseArgs — credentials', () => {
  it('parses list, show and doctor into the Host command names', () => {
    expect(parseArgs(['credentials', 'list'])).toMatchObject({ cmd: 'credentials-list' })
    expect(parseArgs(['credentials', 'show', '--id', 'Cloud keys'])).toMatchObject({ cmd: 'credentials-show', args: { id: 'Cloud keys' } })
    expect(parseArgs(['credentials', 'doctor'])).toMatchObject({ cmd: 'credentials-doctor' })
    expect(parseArgs(['credentials', 'register'])).toHaveProperty('error')
  })
})

describe('--flag=value', () => {
  it('reads --objective="Fix sum test" as the flag and its value', () => {
    expect(parseArgs(['run-create', '--objective=Fix sum test', '--cwd', '.'])).toMatchObject({ args: { objective: 'Fix sum test', cwd: '.' } })
  })

  it('splits at the first =', () => {
    expect(parseArgs(['run-create', '--objective=a=b'])).toMatchObject({ args: { objective: 'a=b' } })
  })

  it('reads a two-word command with inline values like the spaced form', () => {
    const inline = parseArgs(['tasks', 'review', '--run=run_1', '--reviewer=acct', '--revision=2'])
    const spaced = parseArgs(['tasks', 'review', '--run', 'run_1', '--reviewer', 'acct', '--revision', '2'])
    expect(inline).toMatchObject({ cmd: 'tasks-review', args: { run: 'run_1', reviewer: 'acct' } })
    expect(inline).toEqual(spaced)
  })

  it('reads a number inline, with the same error', () => {
    expect(parseArgs(['ask', '--timeout-ms=600000'])).toMatchObject({ args: { timeoutMs: 600000 } })
    expect(parseArgs(['ask', '--timeout-ms=soon'])).toEqual({ error: '--timeout-ms must be a number' })
  })

  it('sends - to stdin', () => {
    const r = parseArgs(['sessions', 'send', '--id=s1', '--text=-'])
    expect(r).toMatchObject({ wantsStdin: ['text'] })
    expect((r as { args: Record<string, unknown> }).args).not.toHaveProperty('text')
  })

  it('takes an empty inline value as given', () => {
    expect(parseArgs(['sessions', 'send', '--id', 's1', '--text='])).toMatchObject({ args: { text: '' } })
  })

  it('takes an inline value that starts with -- as given', () => {
    expect(parseArgs(['sessions', 'send', '--id', 's1', '--text=--x'])).toMatchObject({ args: { text: '--x' } })
  })

  it('does not eat the next token', () => {
    expect(parseArgs(['check', '--run=run_1', '--wait'])).toMatchObject({ args: { run: 'run_1', wait: true } })
  })

  it('appends a repeatable flag given twice inline', () => {
    expect(parseArgs(['check', '--check=a', '--check=b'])).toMatchObject({ args: { check: ['a', 'b'] } })
  })

  it('gives jobs computers the text of its --set, which is said once', () => {
    expect(parseArgs(['jobs', 'computers', '--job', 'job_1', '--set', 'here,build-box'])).toMatchObject({ cmd: 'jobs-computers', args: { set: 'here,build-box' } })
    expect(parseArgs(['plugins', 'configure', '--id', 'p', '--set', 'a=1'])).toMatchObject({ args: { set: ['a=1'] } })
  })

  it('reads an inline JSON array, with the same error', () => {
    expect(parseArgs(['task-create', '--deps=["a"]'])).toMatchObject({ args: { deps: ['a'] } })
    expect(parseArgs(['task-create', '--deps=x'])).toEqual({ error: '--deps must be a JSON array' })
  })

  it('refuses a value on a mode flag', () => {
    expect(parseArgs(['jobs', 'list', '--json=true'])).toEqual({ error: '--json takes no value' })
    expect(parseArgs(['--json=1', 'jobs', 'list'])).toEqual({ error: '--json takes no value' })
  })

  it('refuses --=x', () => {
    expect(parseArgs(['jobs', 'list', '--=x'])).toEqual({ error: 'unexpected argument: --=x' })
  })

  it('reads the leading --project= and --runtime=', () => {
    expect(parseArgs(['--project=/work/p', 'jobs', 'list'])).toMatchObject({ project: '/work/p', cmd: 'jobs-list' })
    expect(parseArgs(['--project=', 'jobs', 'list'])).toEqual({ error: '--project needs a path' })
    expect(parseArgs(['--runtime=rt1', 'jobs', 'list'])).toMatchObject({ runtime: 'rt1', cmd: 'jobs-list' })
    expect(parseArgs(['--runtime=', 'jobs', 'list'])).toEqual({ error: '--runtime needs a runtime id or name' })
  })

  it('gives equal results for the spaced and the inline form', () => {
    expect(parseArgs(['run-create', '--objective=X', '--cwd=F:\\p'])).toEqual(parseArgs(['run-create', '--objective', 'X', '--cwd', 'F:\\p']))
  })
})

describe('parseArgs: --help takes no value', () => {
  it('refuses --help=<anything> instead of running the command', () => {
    expect(parseArgs(['jobs', 'list', '--help=1'])).toEqual({ error: '--help takes no value' })
  })
})
