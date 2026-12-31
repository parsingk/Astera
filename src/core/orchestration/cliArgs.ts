// Argument parser for the astera CLI.
// The parser lives in core and the CLI (src/cli/) imports it — a single source of truth. A second
// copy would drift.

export interface ParsedArgs {
  cmd: string
  args: Record<string, unknown>
  /** Flags whose value was '-'. The caller reads stdin and fills them in */
  wantsStdin: string[]
  json: boolean
  /** `--human` — 칸을 맞춘 표(공개 CLI 설계 §6). 기본이 아니라 켜는 것인 이유는
   *  run.ts 의 outputMode 에 있다 — 이 CLI 는 TTY 를 볼 수 없다. */
  human: boolean
  /** `--quiet` — ids only, one per line. */
  quiet: boolean
  /** `--no-keepalive` — nothing on stderr while a waiting command waits (cliKeepalive.ts).
   *
   *  **It is its own flag rather than a reading of `--quiet`.** The two shape different channels:
   *  `--quiet` decides what stdout carries, and a script that asked for ids on stdout has said
   *  nothing about whether it wants to be told that a one-hour wait is still alive. Folding them
   *  together would also leave no way to ask for one without the other. */
  noKeepalive: boolean
  /** `--verbose`: diagnostics on stderr (cliVerbose.ts). A mode of this process, like the four above,
   *  so it never reaches `args`, which go on the wire. */
  verbose: boolean
  /** The global `--project <path>`, given **before** the command: a default project for the commands
   *  that take one (`jobs list`, `runs list`, `sessions list`). After the command, `--project` is that
   *  command's own flag and lands in `args`, where it wins over this. Absent when not given. */
  project?: string
  /** The global `--runtime <id|name>` (remote runtime design §2.8), before the command only: the paired Runtime this
   *  command is sent to instead of this machine's Host. Absent when not given. */
  runtime?: string
}

/**
 * The mode flags that may also come **before** the command: `astera --verbose jobs list`. They are
 * modes of this process rather than arguments of a command, so where they sit on the line changes
 * nothing; after the command they are read exactly the same way. Any other flag before the command
 * is still refused, because it could only belong to a command that has not been named yet.
 */
const LEADING_MODES = new Set(['json', 'human', 'quiet', 'noKeepalive', 'verbose'])

/** The flags before the command, and where the command starts. `--project <path>` is the one leading
 *  flag with a value: before the command it is the global default (`ParsedArgs.project`), which is the
 *  only way to tell it from a command's own `--project`, spelled the same. */
export function leadingGlobals(
  argv: readonly string[]
): { modes: Set<string>; project?: string; runtime?: string; start: number } | { error: string } {
  const modes = new Set<string>()
  let project: string | undefined
  let runtime: string | undefined
  let i = 0
  while (i < argv.length && argv[i].startsWith('-')) {
    // `--name=value` is the flag `--name` with its value inline (the first `=` splits it).
    const eq = argv[i].startsWith('--') ? argv[i].indexOf('=') : -1
    const name = eq > 2 ? argv[i].slice(0, eq) : argv[i]
    const inline = eq > 2 ? argv[i].slice(eq + 1) : undefined
    const key = camel(name.replace(/^--?/, ''))
    if (name === '--runtime') {
      const value = inline ?? argv[i + 1]
      if (value === undefined || (inline === undefined && value.startsWith('--')) || value === '') return { error: '--runtime needs a runtime id or name' }
      runtime = value
      i += inline === undefined ? 2 : 1
      continue
    }
    if (name === '--project') {
      const value = inline ?? argv[i + 1]
      if (value === undefined || (inline === undefined && value.startsWith('--')) || value === '') return { error: '--project needs a path' }
      project = value
      i += inline === undefined ? 2 : 1
      continue
    }
    if (!name.startsWith('--') || !LEADING_MODES.has(key)) return { error: `expected a command, got flag: ${argv[i]}` }
    if (inline !== undefined) return { error: `${name} takes no value` }
    modes.add(key)
    i++
  }
  return { modes, ...(project === undefined ? {} : { project }), ...(runtime === undefined ? {} : { runtime }), start: i }
}

export const camel = (flag: string): string =>
  flag.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())

/** Flags to interpret as numbers */
const NUMERIC = new Set(['timeoutMs', 'limit'])
/** Flags that are numbers for one command only. command.ts's boundedInt takes nothing but a number, so the CLI's string
 *  for these was always refused (PoC-A finding 2). Not global: `lines` of `sessions read` and `plugins logs` goes on as the
 *  string those handlers already accept and their callers already see. */
const NUMERIC_OF: Readonly<Record<string, ReadonlySet<string>>> = {
  'tasks-output': new Set(['lines', 'skipLines', 'revision']),
  'tasks-check-output': new Set(['offset']),
  // Server file operations design: a piece of a file, and how long a watch waits
  'files-chunk': new Set(['offset', 'length']),
  'files-watch': new Set(['wait']),
  // Server terminal design 1.1: a server shell's size
  'terminals-open': new Set(['cols', 'rows']),
  'terminals-resize': new Set(['cols', 'rows']),
  // Remote short resources design §5.5: what a Runtime keeps free
  'runtime-limits': new Set(['jobWorkers', 'freeDisk', 'freeMemory']),
  // Remote logs and diagnosis design §5.8: how many of a log's last lines
  'runtime-logs': new Set(['lines']),
  // Remote update design §5.5: the process a start waits for
  'host-start': new Set(['after'])
}
/** Flags to interpret as JSON arrays. ask's --options is CSV, so it is not here */
const JSON_ARRAY = new Set(['deps', 'dirs', 'files'])
/** Flags that may appear more than once and always arrive as an array. Everything else keeps the
 *  last value, which is what every existing caller expects. */
const REPEATABLE = new Set(['check', 'set', 'unset', 'finding', 'acceptance'])

/** `astera browser <sub>`. Exported because cliUsage.ts prints usage for both of them, and a second
 *  copy of the list would drift from this one. */
export const BROWSER_VERBS = ['js', 'help'] as const

const BROWSER_SUBCOMMANDS = new Set<string>(BROWSER_VERBS)

/** `astera app <sub>`: the agent app workspace (agent workspace design). Session commands, like the
 *  coordinator's (W2: no public surface), so they are not in NOUNS and not in USAGE. */
export const APP_VERBS = ['js', 'help'] as const

const APP_SUBCOMMANDS = new Set<string>(APP_VERBS)

/**
 * 두 낱말로 치는 명령들 — `astera jobs list`. **공개 표면은 전부 이 모양이다**(공개 CLI 설계 §5).
 *
 * 서버가 보는 것은 여전히 한 토큰(`jobs-list`)이다. 사람이 읽는 모양과 전선 위의 이름을 가른
 * 것은 `browser js` 가 이미 하던 일이고, 그 관례를 넓혔을 뿐이다.
 *
 * 코디네이터 전용 명령(worker-start, send, check, ask, gate-create, task-create…)은 여기 없다. 앱
 * 밖에서 치는 사람이 없으므로 개명이 가이드 재작성만 사고 아무것도 주지 않는다.
 *
 * **표면은 자란다.** 여기 적힌 것은 지금 앱이 답할 수 있는 것뿐이다 — `runs cancel` 은
 * 모델에 "취소된 회차" 가 없어서 그것을 먼저 정해야 하고, 그 뒤의 쓰기 동사들도 각자 구현되는
 * 단계에서 들어온다. 없는 동사를 미리 적어 두면 사람이 친 것이 "모르는 명령"(501)으로
 * 떨어진다 — 아직 안 만들어졌을 뿐인데 앱과 CLI 의 버전이 갈렸다고 말하는 셈이다.
 *
 * **`as const`, and exported.** cliUsage.ts derives the key type of its usage table from this
 * object, so a verb added here stops that file compiling until its usage text exists — the same
 * trick cliPublic.ts plays on the public field allowlist.
 */
export const NOUNS = {
  host: ['start', 'status', 'stop'],
  // `add` registers a folder of this machine (remote runtime N5): the Host answers it for local callers only.
  projects: ['list', 'get', 'find', 'add'],
  // A registered project's files and its uncommitted git changes (remote files design), answered where the project lives:
  // by the local Host, or by a Runtime with --runtime.
  files: ['list', 'read', 'write', 'search', 'find', 'changes', 'diff', 'image', 'mkdir', 'rename', 'rm', 'history', 'restore', 'watch', 'chunk'],
  // Server terminal design 1.1: a shell on a paired server, for a person at that computer with full control (--runtime)
  terminals: ['open', 'list', 'input', 'resize', 'close'],
  // Server Git writes (design Part 2): a project's Git on a paired server, the writes for a person with full control
  git: ['status', 'diff', 'amend-info', 'stage', 'unstage', 'discard', 'commit', 'fetch', 'pull', 'push'],
  // `jobs create` 와 `tasks add` 는 phase C 다 — 앞의 것은 run-create 를 `--auto` 로, 뒤의 것은
  // task-create 를 부른다(command.ts). 코디네이터가 쓰는 두 이름은 그대로 남는다.
  // `create-from-source` (plugin Phase 4 J21) is answered before handleCommand's switch, with the `sources` commands.
  // `computers` (several-remotes design §16): which computers its tasks may run on, read, or changed by a person with --set
  jobs: ['list', 'get', 'wait', 'run', 'create', 'create-from-source', 'computers'],
  runs: ['list', 'get', 'wait', 'follow', 'stop', 'resume', 'checks', 'reconverge', 'delete'],
  tasks: ['list', 'add', 'delegate', 'result', 'revise', 'move', 'review', 'cancel', 'dispatch', 'repair', 'recheck', 'findings', 'dismiss', 'undismiss'],
  // The paired computers with what each offers a Job of this project (several-remotes design §16)
  computers: ['list'],
  questions: ['list', 'get', 'answer'],
  // `jobs create --coordinator-account` 와 `tasks add --account` 에 넣을 id 가 여기서 나온다.
  // 동사 없는 `accounts` 는 가이드가 가르치는 세션 명령 그대로다(BARE_NOUNS).
  // `add` 와 `remove` 는 CLI 프로세스가 답한다(headless runtime design §3, cli/accountsEdit.ts): 앱이 돌지 않는 Runtime 의
  // 계정 폴더를 등록한다. `list` 는 그대로 Host 가 답한다.
  accounts: ['list', 'add', 'remove'],
  // `tasks add --validate` 에 넣을 id 가 여기서 나온다(phase D). 동사 없는 `run-configs` 는 가이드가
  // 가르치는 세션 명령 그대로다(BARE_NOUNS) — 그쪽은 가장 최근 회차의 것이고 이쪽은 --job 의 것이다.
  'run-configs': ['list'],
  // **CLI 프로세스 안에서 답한다 — Host 도 앱도 없이**(run.ts, `help` 와 같은 자리). 프로필의
  // accounts.json 과 app-settings.json 을 읽고 계정의 설정 폴더에 스킬 파일을 심는다(cli/skills.ts).
  skills: ['list', 'install'],
  // **Answered in the CLI process** (higgsfield accounts design §3): reads <profile>/higgsfield; the agent runs `use` only after the person picked an account.
  higgsfield: ['list', 'use'],
  // **Answered in the CLI process** (Agent Control Plane release 1 design §4.6): reads the profile's shared extension
  // registry and puts its skills, commands and agents into every account itself (cli/extensions.ts), no Host.
  ext: ['list', 'sync'],
  // `capabilities` is **answered in the CLI process** (Phase 5 A1): what each kind of worker can do, from the provider
  // contract (core/providers/capabilities.ts), no Host. `list`, `inspect` and `doctor` are **answered by the Host**
  // (universal agents Task 6, host/agents.ts): the catalog's agents with their accounts and registrations; doctor asks an
  // agent's program its version, and its `--probe` is a person's. `eligible` (Task 9) is the same Host's read of who may
  // take which role in a Run, and `matrix` (Task 19) every coordinator and worker pair over those entries.
  agents: ['capabilities', 'list', 'inspect', 'doctor', 'eligible', 'matrix'],
  // **Answered by the Host** (Agent Profiles design §6), like `sessions`: its `agent-profiles-*` commands, which the CLI
  // reaches through cli/agentProfiles.ts (a name resolved to the id first, MCP server names to their ids). Changes are
  // refused to an agent's shell, as `ext sync` and the extension changes are. `audit` is the findings (lifecycle design
  // §7, host/findings/commands.ts), and its ignore edits are verbs of their own, as the rule edits of `policies` are
  // (planning ruling 1); the finding's key is the word after them (OPERANDS).
  'agent-profiles': ['list', 'show', 'create', 'update', 'archive', 'restore', 'delete', 'audit', 'audit-ignore', 'audit-unignore'],
  // **Answered by the Host**, like `agent-profiles`: the model profiles an OpenCode session can run on, read through
  // cli/modelProfiles.ts. They are changed in the app only.
  'model-profiles': ['list', 'show'],
  // **Answered by the Host** (observe mode design §12), like `agent-profiles`: the records observe mode kept, read with the
  // decision the rules in force give each (host/audit/auditCommands.ts), through cli/audit.ts. An agent's shell is
  // refused even these reads.
  audit: ['list', 'summary'],
  // **Answered by the Host** (observe mode design §7, §12): the observe switch and the rules (host/audit/policyCommands.ts),
  // through cli/audit.ts. This parser takes one verb, so each rule edit is a verb of its own, as `jobs create-from-source`
  // is, named as the Host names it. Changes are refused to an agent's shell; `show` is not.
  policies: ['show', 'set-mode', 'set-otherwise', 'rules-add', 'rules-edit', 'rules-remove', 'rules-move', 'rules-reset'],
  // **Answered by the Host** (credentials design §7): the Credentials list, read here and changed in the app only
  // (host/credentials/commands.ts). An agent's shell may read it.
  credentials: ['list', 'show', 'doctor'],
  // **Host 가 제 레지스트리로 답한다 — 앱이 닫혀 있어도**(host/sessions.ts). pty 를 쥔 것이 Host 다.
  // id 는 앱의 세션 id(`ASTERA_SESSION`)이다. 대화 세션도 읽고 친다(phase D) — 치기는 앱이 열려 있으면 앱이 한다.
  // S5 Task 9: an ACP agent session (`create --agent`) is the Host's too; its turn is cancelled, an option set and the
  // session stopped by `--id`, answered by the Host's remote session changes (host/remoteSessions.ts). S5 Task 10: one
  // that lost its agent is resumed there too, or restarted from its record with --checkpoint.
  sessions: ['list', 'read', 'send', 'create', 'cancel', 'option', 'stop', 'resume'],
  // **Host 가 답한다 — 앱이 닫혀 있어도**(chat takeover §3.5). 대화 세션이 기다리는 권한 질문을 보고
  // 답한다. 답은 그 세션의 쓰는 쪽(Host 또는 앱)이 한다(host/orchDeps.ts 의 HOST_CHATS).
  chats: ['pending', 'answer'],
  // **요청 영수증**(request receipts design §8). 여기 있는 것은 공개 표면이어서가 아니라 —
  // 답하는 것은 명령 층이 아니라 Host 다(host/orch.ts) — 이 모양이 그것을 `USAGE` 와
  // `docs/cli.md` 에 함께 적히게 만들기 때문이다. `--request-id` 는 반대로 여기 없다: 그것은
  // 한 명령의 동사가 아니라 모든 명령이 받는 전역 플래그이고, 그 자리는 cliAgentContext 의
  // `globalFlags` 다(설계 §3 — 명령 목록을 손으로 들고 있으면 빠뜨린 명령이 조용히 무시한다).
  requests: ['show'],
  // **Answered by the CLI itself, for an MCP client to launch** (MCP design §4, cli/mcp/server.ts):
  // stdout carries the MCP protocol, and each tool is one Host command over one long-lived link.
  // `status` says whether that would work here, and starts nothing (cli/mcp/status.ts).
  mcp: ['serve', 'status'],
  // **Remote Runtime on this machine** (remote runtime design §2.9, plan ruling P1): answered in the CLI process,
  // which writes remote-runtime.json and the identity and asks the Host only what it holds (cli/runtime/commands.ts).
  runtime: ['start', 'stop', 'shutdown', 'status', 'limits', 'update', 'restore', 'logs', 'diagnose', 'serve', 'pair', 'clients', 'revoke'],
  // **The paired phones of this machine** (Mobile M1 design §11, cli/phones.ts). Named by nothing until the phone app is out
  // (core/remote/phonesReleased.ts).
  phones: ['on', 'off', 'status', 'pair', 'approve', 'set', 'revoke'],
  // **The paired Runtimes of this machine** (remote runtime design §4.4): answered in the CLI process from
  // <profile>/runtimes (cli/runtimes.ts). `add` pairs, `remove` forgets without revoking. `get` and `ping` ask the
  // Runtime itself, and `expect` edits what this machine expects there (remote governance design §10.2).
  runtimes: ['add', 'list', 'remove', 'get', 'ping', 'expect', 'disconnect', 'reconnect'],
  // **A Runtime the app never ran** (headless runtime design §2): answered in the CLI process from the profile's
  // app-settings.json (cli/settings.ts). `set` is refused while the app is attached and in an agent session.
  settings: ['get', 'set'],
  // **Answered by the Host's plugin manager** (plugin runtime design P5): this machine's app and CLI install, list and
  // switch plugins. `install` asks the Host to inspect the folder first and needs --yes or --grant (cli/plugins.ts).
  // `validate`, `init` and `pack` are the plugin author's, answered in the CLI process without a Host (cli/pluginDev.ts);
  // `dev` installs as the folder changes, a Host call each time (cli/pluginDevWatch.ts); `test` runs it against a fake
  // Host in this process (cli/pluginTest.ts).
  plugins: [
    'install',
    'list',
    'get',
    'enable',
    'disable',
    'remove',
    'logs',
    'audit',
    'doctor',
    'settings',
    'configure',
    'validate',
    'init',
    'pack',
    'dev',
    'test',
    // Phase 4: the signed catalog, Safe Mode, and the registry's author and maintainer tools
    'catalog',
    'catalog-configure',
    'catalog-install',
    // PE-D part 2b: going back to an older catalog version, and updating by itself
    'rollback',
    'auto-update',
    // PE-E part 1: what is being installed, and a person's cancel of it
    'progress',
    'cancel',
    'safe-mode',
    'publish',
    'registry-validate',
    'registry-sign',
    'registry-keygen',
    // PE-C: the official catalog's key list and the signing run's stamp
    'registry-keys-sign',
    'registry-stamp',
    // PE-E part 2: the verified snapshot astera.run is built from
    'registry-snapshot',
    // PE-B part 1: what a plugin's panels were allowed, and taking one back
    'grants',
    // PE-B part 4: the plugin authoring guide this Astera ships, and its SDK reference; answered in the CLI process with
    // no Host, as `help` is
    'guide',
    // Plugin agent tools design §2: the tools the running plugins offer agents, and a call of one; answered by the Host
    // before handleCommand's switch (src/core/orchestration/commandPluginTools.ts)
    'tools',
    'call'
  ],
  // **The job sources** (plugin Phase 4 J21): GitHub issues and the job-source plugins, a page of a source's items, one
  // item read whole. Answered by the Host before handleCommand's switch (src/core/orchestration/commandSources.ts).
  sources: ['list', 'items', 'show']
} as const

/** The commands that take one word that is not a flag, and the argument it is sent as: a finding's key, which a person
 *  copies from `agent-profiles audit` (lifecycle design §7). Every other command takes flags only, and a loose word is
 *  refused as before. cliUsage.ts prints it in the usage line, and cliUsage.test.ts holds the two to the same names. */
export const OPERANDS: Readonly<Record<string, string>> = {
  'agent-profiles-audit-ignore': 'key',
  'agent-profiles-audit-unignore': 'key',
  'plugins-init': 'name',
  'phones-approve': 'digits'
}

/** The argument `cmd` takes as its one loose word, or undefined. Guarded like `verbsOf`: the name is whatever was typed. */
export const operandOf = (cmd: string): string | undefined => (Object.hasOwn(OPERANDS, cmd) ? OPERANDS[cmd] : undefined)

/** 명사이면서 동사 없이도 명령인 이름. `accounts` 는 공개 명사가 되기 전부터 세션 명령이었고
 *  가이드가 `astera accounts --json` 으로 가르친다 — 동사 자리가 비었거나 플래그면 그 한 낱말
 *  명령으로 지나간다. 모르는 동사는 여전히 거절한다. `run-configs` 도 같다(`run-configs --json`). */
const BARE_NOUNS = new Set(['accounts', 'run-configs'])

/** The same table, keyed by a word the person typed rather than by one of the literal keys above.
 *
 *  **`Object.hasOwn`, not a plain lookup.** The key is whatever the person typed, and a plain object
 *  answers `constructor`, `toString` and `valueOf` with something inherited from `Object.prototype`.
 *  Unguarded, `astera constructor` reached `verbs.join(...)` on a function and died with a TypeError
 *  instead of exiting 2. The same reason guards `RENAMED` below. */
export const verbsOf = (noun: string): readonly string[] | undefined =>
  Object.hasOwn(NOUNS, noun) ? (NOUNS as Record<string, readonly string[]>)[noun] : undefined

/**
 * 없어진 이름과 그것을 대신하는 이름.
 *
 * **아직 없는 이름을 가리키지 않는다.** 여기 적을 수 있는 것은 새 이름이 실제로 도는 것뿐이다 —
 * "jobs run 으로 바뀌었다" 고 말해 놓고 그것이 모르는 명령이면 안내가 아니라 거짓말이다.
 *
 * **별칭이 아니다 — 명령은 돌지 않는다.** 대신 무엇을 치면 되는지 말한다. 옛 이름을 쓰던 것은
 * 사람이 아니라 매번 `astera help` 를 읽고 시작하는 에이전트이고(handover.ts), 그쪽은 이 한 줄로
 * 스스로 고친다. 별칭을 두면 가이드를 끝까지 읽는 에이전트의 머릿속에 어휘가 둘 남는다.
 */
export const RENAMED: Record<string, string> = {
  'run-list': 'jobs list',
  'run-show': 'jobs get',
  'task-list': 'tasks list',
  'gate-list': 'questions list'
}

/** The new name for an old one, or `undefined`. **Both readers go through this**, because the fact
 *  has to be the same in both places even though the sentence built from it is not: `parseArgs`
 *  points at the guide, and the usage path points at that command's own `--help`.
 *
 *  Guarded the same way `verbsOf` is: `RENAMED['constructor']` is a function, and unguarded it told
 *  the person that `constructor` had been renamed to `function Object() { … }`. */
export const renamedTo = (cmd: string): string | undefined =>
  Object.hasOwn(RENAMED, cmd) ? RENAMED[cmd] : undefined

export function parseArgs(all: string[]): ParsedArgs | { error: string } {
  const lead = leadingGlobals(all)
  if ('error' in lead) return lead
  const argv = all.slice(lead.start)
  if (argv.length === 0) return { error: 'a command is required (try: help)' }
  let cmd = argv[0]
  // The browser is the one two-word command: `astera browser js`, `astera browser help`. Joined here
  // into `browser-js` / `browser-help` so the server and the tests see one token, like every other
  // command. The rest of the line parses as flags from the third word on.
  let first = 1
  const renamed = renamedTo(cmd)
  if (renamed !== undefined) return { error: `${cmd} was renamed to \`${renamed}\` (astera help)` }
  const verbs = verbsOf(cmd)
  if (cmd === 'browser') {
    const sub = argv[1]
    if (sub === undefined || sub.startsWith('-')) return { error: 'browser needs a subcommand: js or help' }
    if (!BROWSER_SUBCOMMANDS.has(sub)) return { error: `unknown browser subcommand: ${sub} (expected js or help)` }
    cmd = `browser-${sub}`
    first = 2
  } else if (cmd === 'app') {
    const sub = argv[1]
    if (sub === undefined || sub.startsWith('-')) return { error: 'app needs a subcommand: js or help' }
    if (!APP_SUBCOMMANDS.has(sub)) return { error: `unknown app subcommand: ${sub} (expected js or help)` }
    cmd = `app-${sub}`
    first = 2
  } else if (verbs !== undefined && !(BARE_NOUNS.has(cmd) && (argv[1] === undefined || argv[1].startsWith('-')))) {
    const sub = argv[1]
    if (sub === undefined || sub.startsWith('-'))
      return { error: `${cmd} needs one of: ${verbs.join(', ')}` }
    if (!verbs.includes(sub))
      return { error: `unknown ${cmd} subcommand: ${sub} (expected ${verbs.join(', ')})` }
    cmd = `${cmd}-${sub}`
    first = 2
  }

  const args: Record<string, unknown> = {}
  const wantsStdin: string[] = []
  let json = lead.modes.has('json')
  let human = lead.modes.has('human')
  let quiet = lead.modes.has('quiet')
  let noKeepalive = lead.modes.has('noKeepalive')
  let verbose = lead.modes.has('verbose')

  const operand = operandOf(cmd)
  /** The loose word, for a command that takes one: kept apart until the flags are read, so a flag of the same name is
   *  caught rather than let one silently win. */
  let word: string | undefined
  for (let i = first; i < argv.length; i++) {
    const tok = argv[i]
    if (!tok.startsWith('--')) {
      if (operand === undefined || word !== undefined) return { error: `unexpected argument: ${tok}` }
      word = tok
      continue
    }
    // `--name=value`: split at the first `=`; the value is taken as given and the next token is left alone.
    const eq = tok.indexOf('=')
    if (eq === 2) return { error: `unexpected argument: ${tok}` }
    const flag = eq === -1 ? tok.slice(2) : tok.slice(2, eq)
    const inline = eq === -1 ? undefined : tok.slice(eq + 1)
    const key = camel(flag)
    const next = inline ?? argv[i + 1]
    const hasValue = next !== undefined && (inline !== undefined || !next.startsWith('--'))
    if (inline !== undefined && (LEADING_MODES.has(key) || key === 'help')) return { error: `--${flag} takes no value` }
    if (key === 'json') {
      json = true
      continue
    }
    if (key === 'human') {
      human = true
      continue
    }
    if (key === 'quiet') {
      quiet = true
      continue
    }
    // Read here rather than left in `args` for the same reason the three above are: it is a mode of
    // this process, not an argument to any command, and everything in `args` goes on the wire.
    if (key === 'noKeepalive') {
      noKeepalive = true
      continue
    }
    if (key === 'verbose') {
      verbose = true
      continue
    }
    if (!hasValue) {
      args[key] = true
      continue
    }
    if (inline === undefined) i++
    if (next === '-') {
      wantsStdin.push(key)
      continue
    }
    if (NUMERIC.has(key) || NUMERIC_OF[cmd]?.has(key)) {
      // ECMAScript ToNumber turns an empty or whitespace string into 0, so check for that explicitly
      if (next.trim() === '' || !Number.isFinite(Number(next)))
        return { error: `--${flag} must be a number` }
      args[key] = Number(next)
      continue
    }
    // gate-create's --options is a JSON array, ask's --options is CSV — the bracket tells them apart. git's --paths is a
    // JSON array, or the word all
    if (JSON_ARRAY.has(key) || ((key === 'options' || key === 'paths') && next.trimStart().startsWith('['))) {
      try {
        const parsed: unknown = JSON.parse(next)
        if (!Array.isArray(parsed)) throw new Error('not an array')
        args[key] = parsed
      } catch {
        return { error: `--${flag} must be a JSON array` }
      }
      continue
    }
    // The --set of `jobs computers` is one list, said once
    if (REPEATABLE.has(key) && cmd !== 'jobs-computers') {
      const prev = args[key]
      args[key] = Array.isArray(prev) ? [...prev, next] : [next]
      continue
    }
    args[key] = next
  }
  if (operand !== undefined && word !== undefined) {
    if (Object.hasOwn(args, operand)) return { error: `${argv.slice(0, first).join(' ')} takes the ${operand} once: as the word after the command` }
    args[operand] = word
  }
  if (cmd === 'browser-js' || cmd === 'app-js') {
    const spoken = cmd === 'browser-js' ? 'browser js' : 'app js'
    const hasFile = args.file !== undefined || wantsStdin.includes('file')
    const hasScript = args.script !== undefined || wantsStdin.includes('script')
    if (hasFile && hasScript) return { error: `${spoken} takes one script: --file or --script, not both` }
    // `astera browser js <<'EOF' … EOF` — the script is the whole of stdin, with no flag to say so.
    // Only when neither --script nor --file was given; `--script -` already asked.
    if (!hasScript && !hasFile) wantsStdin.push('script')
  }
  return { cmd, args, wantsStdin, json, human, quiet, noKeepalive, verbose, ...(lead.project === undefined ? {} : { project: lead.project }), ...(lead.runtime === undefined ? {} : { runtime: lead.runtime }) }
}
