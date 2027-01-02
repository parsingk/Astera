// `astera --help` — the three levels of usage text, and the one table they are printed from.
//
// **The table is hand-kept, and it cannot be derived.** The flags a command takes are declared
// nowhere. Most are read ad hoc inside `handleCommand`'s `case` for that command (`str(args.id)`,
// `args.ready === true`, `typeof args.timeoutMs === 'number'`), and the rest are read in the CLI
// before the call is ever made: `browser js --file` is opened in run.ts, and `--skills-dir` is read
// by `resolveGuidePath` there. `parseArgs` only knows how to turn a token into a value, never which
// command wanted it. There is no declaration to generate from, so the flags below are written by
// hand. That is the risk this file has to manage, because a usage table that has drifted from the
// real flags is worse than no usage table at all: a person acts on it.
//
// **Two things hold it honest, and they hold different halves.**
//
// 1. *The command set* is held by the compiler. `PublicCommand` is derived from `NOUNS`
//    (cliArgs.ts) plus the standalone commands, and `USAGE` is a `Record` over it — a verb added to
//    `NOUNS` stops this file compiling until its usage exists, and a verb removed leaves an excess
//    property. This is the shape `cliPublic.ts` already uses to pin the public field allowlist.
// 2. *The flags* are held by cliUsage.test.ts against the `## Command reference` block of
//    `docs/cli.md`. Nothing can check a flag against the server, so what is checked is that the
//    published document and this table say the same thing: which flags a command has, whether each
//    takes a value, and which are required. Prose and placeholder names are not compared — the two
//    are written for different readers.
//
// **What neither holds, one:** that a flag listed here is a flag the program actually reads. A flag
// added to a `case` and to this table but not to the document fails the test; added to none of the
// three it stays invisible. Only review covers that gap. `help`'s `--skills-dir` is a live example,
// deliberately (see its entry).
//
// **What neither holds, two:** that this set *is* the public surface. The compiler pins
// `USAGE` to `NOUNS` plus `TOP` plus `BROWSER_VERBS`, but `TOP` is written by hand here, and
// `parseArgs` passes any first token it does not recognise straight through to the server. So a
// future one-word command — `astera doctor`, say — compiles clean with no usage at all, and the
// only thing that would notice is the doc guard, and only once someone had added it to
// `docs/cli.md`. A new *verb* cannot slip through, because `NOUNS` is where verbs are declared; a
// new *noun-less command* can. If one is added, add it to `TOP`.
//
// The text is plain, not JSON, and no part of it needs a Host. `--help` is for a person, and a
// person asking what the commands are must get an answer with nothing running.
import { PHONES_RELEASED } from '../remote/phonesReleased'
import { APP_VERBS, BROWSER_VERBS, NOUNS, camel, leadingGlobals, operandOf, renamedTo, verbsOf } from './cliArgs'
import { AUDIT_ACTIONS } from '../audit/policy'

/** `jobs-wait`, `host-start`, … — every noun/verb pair `NOUNS` declares. */
type NounCommand = {
  [N in keyof typeof NOUNS]: `${N}-${(typeof NOUNS)[N][number]}`
}[keyof typeof NOUNS]

/** The commands with no verb. They have no noun either, so `NOUNS` cannot name them.
 *
 *  **`agent-context` has a dash and is still one token.** `spelledCommand` below reads that off
 *  `NOUNS` rather than off this list — `agent` is not a noun, so nothing splits it. */
const TOP = ['version', 'status', 'help', 'agent-context'] as const

export type PublicCommand =
  | NounCommand
  | (typeof TOP)[number]
  | `browser-${(typeof BROWSER_VERBS)[number]}`

export interface UsageFlag {
  /** As typed, without the leading dashes: `timeout-ms`. */
  readonly name: string
  /** The placeholder printed after the flag. Absent for a flag that is only on or off. */
  readonly value?: string
  readonly required?: true
  readonly about: string
}

/** The one word a command takes that is not a flag (cliArgs.ts OPERANDS), always required. */
export interface UsageOperand {
  /** The argument it is sent as: `key`. */
  readonly name: string
  /** The placeholder printed after the command: `<key>`. */
  readonly value: string
  readonly about: string
}

export interface CommandUsage {
  /** One line. It sits in a column beside its command, so it stays short and starts lower case. */
  readonly summary: string
  /** Printed only by the per-command level, for the commands whose one line would mislead. */
  readonly detail?: string
  /** Only for a command in cliArgs.ts OPERANDS, under the same name (cliUsage.test.ts holds the two together). */
  readonly operand?: UsageOperand
  readonly flags?: readonly UsageFlag[]
}

const ID = (value: string, about: string): UsageFlag => ({ name: 'id', value, required: true, about })

const TIMEOUT: UsageFlag = {
  name: 'timeout-ms',
  value: '<ms>',
  about: 'how long to wait (default 3600000, one hour)'
}

/** What a Job is made with, beside its objective and its folder: `jobs create`'s flags, and `jobs create-from-source`'s
 *  after its own. */
const JOB_MAKING_FLAGS: readonly UsageFlag[] = [
  { name: 'concurrency', value: '<n>', about: 'how many workers this Job places at once' },
  {
    name: 'coordinator-account',
    value: '<accountId>',
    about: 'the account a coordinator session runs on (one, from `accounts list`)'
  },
  {
    name: 'coordinator-provider',
    value: '<claude|codex>',
    about: "without --coordinator-account, that provider's default account coordinates"
  },
  {
    name: 'coordinator-agent',
    value: '<agentId>',
    about: 'a registered agent that opens in a terminal (Google Antigravity and OpenCode, for example), which coordinates instead of an account (its ext_ id, from `agents list`)'
  },
  {
    name: 'coordinator-kind',
    value: '<chat|terminal>',
    about: 'how the --coordinator-agent agent runs: terminal (the default) or chat, which needs MCP access "Read and control"'
  },
  {
    name: 'worker-account',
    value: '<accountId>',
    about: "the Claude or Codex account the agent coordinator's workers run on (from `accounts list`); needs --coordinator-agent"
  },
  {
    name: 'convergence',
    about: 'repair failing tasks instead of failing them'
  },
  { name: 'max-fix-attempts', value: '<n>', about: 'repairs per task; needs --convergence' },
  { name: 'max-review-rounds', value: '<n>', about: 'review rounds per task; needs --convergence' },
  {
    name: 'blocking-severity',
    value: '<high|medium>',
    about: 'which review findings block; needs --convergence'
  },
  { name: 'max-total-minutes', value: '<n>', about: 'time budget per task; needs --convergence' },
  { name: 'github-lifecycle', about: 'carry the work through a pull request and GitHub CI (origin must be GitHub, and yours to push)' },
  { name: 'github-checks', value: '<name,...>', about: 'CI checks that decide beside the ones the repository requires; needs --github-lifecycle' },
  { name: 'computers', value: '<here,name,…>', about: 'the computers its tasks may run on, `here` for this one (from `computers list`); default: this one alone. A person’s choice' }
]

/** `agent-profiles create`'s flags, and `update`'s, where none is required. */
const AGENT_PROFILE_FLAGS = (creating: boolean): UsageFlag[] => [
  { name: 'name', value: '<text>', ...(creating ? { required: true as const } : {}), about: 'what to call it, unique, at most 60 characters' },
  {
    name: 'account',
    value: '<id,…>',
    ...(creating ? { required: true as const } : {}),
    about: "its accounts, one provider's, in the order they are tried (from `accounts list`)"
  },
  { name: 'exclude-mcp', value: '<name,…>', about: 'the shared MCP servers its sessions do not get (from `ext list`)' },
  { name: 'permission', value: '<inherit|bypass|ask>', about: "permission prompts: Astera's setting (inherit), none (bypass) or shown (ask)" },
  { name: 'sandbox', value: '<on|off>', about: "start its sessions, terminal and chat, in their CLI's own sandbox; Claude Code on Windows runs its shell in Codex's sandbox when a Codex account's Windows sandbox is set up, and gets deny rules only otherwise (default: off)" },
  { name: 'description', value: '<text>', about: 'a line saying what it is for' }
]

/** `audit list`'s and `audit summary`'s filters (observe mode design §12). */
const AUDIT_FILTERS: readonly UsageFlag[] = [
  { name: 'session', value: '<sessionId>', about: "only this session's calls (from `sessions list`)" },
  { name: 'job', value: '<jobId>', about: "only the calls of this Job's workers and coordinator" },
  { name: 'run', value: '<runId>', about: "only the calls of this run's workers and coordinator" },
  { name: 'task', value: '<taskId>', about: "only the calls of this task's workers" },
  { name: 'agent-profile', value: '<id|name>', about: 'only the calls of sessions started from this agent profile (from `agent-profiles list`)' },
  { name: 'action', value: '<action>', about: 'only this action, or the actions a start ending in * names (git.*)' },
  { name: 'decision', value: '<allow|would-deny|unknown|blocked>', about: 'only the calls the rules in force decide so, or Enforce blocked' },
  { name: 'since', value: '<time>', about: 'only calls at or after this time (2026-10-23T09:00:00Z)' },
  { name: 'until', value: '<time>', about: 'only calls before this time' }
]

/** What a rule's `--action` takes, said once for `rules-add` and `rules-edit`. */
const RULE_ACTION = `An action is one of ${AUDIT_ACTIONS.join(', ')}, or the start of one ending in * (git.* matches every git action).`
const RULE_ID: UsageFlag = ID('<ruleId>', 'the rule (from `policies show`)')
const RULE_SCOPE: UsageFlag = {
  name: 'scope',
  value: '<inside-project|outside-project>',
  about: "match only calls inside, or outside, the session's project folder"
}

/** The job-source commands' flags (plugin Phase 4 J21). */
const SOURCE: UsageFlag = { name: 'source', value: '<sourceId>', required: true, about: 'the source (from `sources list`)' }
const ITEM: UsageFlag = { name: 'item', value: '<itemId>', required: true, about: 'the item (from `sources items`)' }
const SOURCE_PROJECT: UsageFlag = {
  name: 'project',
  value: '<projectId>',
  about: 'the project, for a source that needs one: GitHub issues are its repository\'s (from `projects list`)'
}

/**
 * Every public command, one entry each.
 *
 * Missing keys and unknown keys are both compile errors, so this object is exactly the public
 * surface. See the head of this file for what that does and does not guarantee.
 */
export const USAGE: Record<PublicCommand, CommandUsage> = {
  version: { summary: 'CLI, app and protocol versions' },
  status: { summary: 'is the orchestrator there, and what is running' },
  // `--skills-dir <path>` is real and is left out on purpose. It relocates the folder the guide is
  // read from, overriding ASTERA_SKILLS, and it exists for the app and for development rather than
  // for a person at a prompt, who gets the guide this build ships with. The guide itself
  // documents it, which is the right place, because the guide is where the non-public commands are
  // documented and this flag is one of them. docs/cli.md makes the same call, documenting the
  // ASTERA_SKILLS variable and not the flag, which is why the doc guard cannot see the difference.
  help: {
    summary: 'the orchestration guide, in full',
    detail:
      'The reference agents read. It is a long document, not usage text. Inside a session Astera starts it comes from the folder ASTERA_SKILLS names; elsewhere, from the guides this build ships with.'
  },
  'agent-context': {
    summary: 'every command this binary can route, as JSON',
    detail:
      'For a caller that is a program. It lists the session-only commands as well as the public ones, with their flags, plus the protocol version and the exit codes. Like --help it needs no Host and always exits 0.'
  },

  'host-start': {
    summary: 'start a Host if none is running (already running is success)',
    detail:
      'Refused with 9 while a Host of another protocol serves the profile. With --replace an older one is asked to leave first, and the sessions it holds end with it.',
    flags: [
      { name: 'replace', about: 'ask a Host of an older protocol serving this profile to leave first; its sessions end' },
      { name: 'after', value: '<n>', about: 'wait for this process to end first, at most two minutes; a Host that changes to a new version starts it this way' }
    ]
  },
  'host-status': { summary: 'is a Host running, and on which profile' },
  'host-stop': {
    summary: 'ask the running Host to retire',
    detail: 'Refused while the Host still holds sessions or running runs. It says how many.'
  },
  'mcp-serve': {
    summary: 'serve Astera to an MCP client over stdio',
    detail:
      'For an MCP client to launch, not for a person to type: stdout carries the MCP protocol. It connects to the Host of this profile, starting one when none answers, and serves fifty-six tools that create, plan, run, observe, answer, stop and resume Jobs, read and use sessions when Settings allows it, read pull requests, CI and issues on GitHub and, when Settings allows it, act on them, read the job sources and make a Job from an item, list and call the tools plugins offer agents, read the How It Works records of a project and regenerate one, list the agent profiles, the model profiles and the agents and who may take which role, hand a Task to any eligible agent, read what it came to, ask for a revision, put it before a chosen reviewer and cancel it, open a Run the calling chat coordinates and answer its workers, ask the person and start its workers, and list the Runtimes this machine is paired with. What it may do is set by MCP access in Settings (CLI tab). See docs/mcp.md.'
  },
  'runtime-start': {
    summary: 'turn Remote Runtime on: other machines may pair with this one',
    detail:
      'Writes remote-runtime.json, makes this machine’s identity the first time, starts a Host if none runs, and waits until the Gateway listens. It listens on 127.0.0.1 until --listen names an address; use a private network, a VPN or Tailscale, never a port forwarded to the internet. 0 when listening, 1 when the Gateway failed (the code says why), 7 when it was not listening within 10 seconds. Refused with 5 inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set): opening this machine to the network is for a person.',
    flags: [
      { name: 'listen', value: '<addr>', about: 'the address to listen on (default 127.0.0.1)' },
      { name: 'port', value: '<n>', about: 'the TCP port (default 47831)' }
    ]
  },
  'runtime-stop': {
    summary: 'turn Remote Runtime off; the Host and its Jobs keep running',
    detail: 'Writes remote-runtime.json and stops the Gateway. Paired controllers stay paired; they cannot connect until it is on again.'
  },
  'runtime-shutdown': {
    summary: 'turn this Runtime off until `astera runtime start`: the Host leaves and nothing connects',
    detail:
      'For the computer that does the work, when a person turns its Astera off from another one. Marks the Runtime shut down in remote-runtime.json and asks the Host to leave: sessions, runs and terminals end with it, as they do when the Host is stopped. Remote stays on and the address and port are kept, so `astera runtime start` brings it back as it was; until then no Gateway opens and `astera runtime serve` starts no Host. Refused while the Astera app is open on this computer, and, without --force, while anything is still running; it says how many. Not for an agent session.',
    flags: [{ name: 'force', about: 'shut down while sessions, runs or terminals are still running; they end' }]
  },
  'runtime-status': { summary: 'whether Remote Runtime is on, the Gateway state, the fingerprint and the paired clients' },
  'runtime-limits': {
    summary: 'show or change what this Runtime keeps free and how many Job work agents it runs at once',
    detail:
      'For the computer that does the work. With no flag it prints the three limits and, when a Host is running, how many of the Jobs’ work agents wait to start now and why. With a flag it writes remote-runtime.json and a running Host reads it at once; none is started. The limits are in force only while other computers may connect (Remote Runtime is on), and only for the work agents Jobs start: at a limit they wait and start by themselves when there is room, and nothing a person starts is counted or held back. --job-workers takes 1 to 32, --free-disk 0 to 1000 (GB) and --free-memory 0 to 50 (percent); 0 never waits for that reason. Changing them is for a person at their own shell, not an agent session.',
    flags: [
      { name: 'job-workers', value: '<n>', about: 'how many of the Jobs’ work agents run at once (default 6)' },
      { name: 'free-disk', value: '<gb>', about: 'new Job work waits while less disk than this is free (default 5)' },
      { name: 'free-memory', value: '<percent>', about: 'new Job work waits while less memory than this is available (default 5)' }
    ]
  },
  'runtime-update': {
    summary: 'change this Runtime to the newer version installed on it, when its work is done or now',
    detail:
      'For the computer that does the work, after a newer Host package was installed over the running one. It waits for Jobs, for sessions making an answer and for runs; new Job work is held meanwhile and starts on the new version, and idle sessions and terminals end with the change. The Runtime does the waiting: this command and the computer that asked may go. A Host from before this command cannot wait, and is changed only with --now.',
    flags: [
      { name: 'now', about: 'change at once; sessions, runs and terminals end, and Jobs go on after it with Job Continuity on' },
      { name: 'cancel', about: 'call a waiting change off' }
    ]
  },
  'runtime-restore': {
    summary: 'list the copies made before each new version, or put one back',
    detail:
      'A copy holds the Job records and settings, never keys, pairings or logins. With --copy it is put back while no Host runs, and what was there before is kept as a copy too. It is how an older version starts again after a newer one ran.',
    flags: [{ name: 'copy', value: '<name>', about: 'the copy to put back (from `astera runtime restore`)' }]
  },
  'runtime-logs': {
    summary: "this computer's Astera logs: the last lines of one, or the list of them",
    detail:
      "Reads the files itself and asks no Host, so it answers when the Host is what died. Without --name it is the Host's own log. --list names the others: the Host's error output (host-stderr), the connections (gateway), the MCP entrance (mcp-http), account switching (rolling), Slack, and one for each plugin and language server. Secrets are taken out before anything is printed. --human prints the lines as they are; --follow always does, and goes on with new ones until Ctrl+C. --page gives one page with the cursors of the pages beside it, which is how the app reads a log over SSH. Not for an agent session.",
    flags: [
      { name: 'list', about: 'the logs there are, with their size and last write' },
      { name: 'name', value: '<log>', about: 'which log (from --list; default host)' },
      { name: 'lines', value: '<n>', about: 'how many of the last lines, from 1 to 100000 (default 200)' },
      { name: 'follow', about: 'print the last lines, then each new one until Ctrl+C' },
      { name: 'page', about: 'one page and its cursors, in place of --lines' },
      { name: 'before', value: '<cursor>', about: 'the page ahead of this cursor (a page’s start)' },
      { name: 'after', value: '<cursor>', about: 'what came after this cursor (a page’s end)' }
    ]
  },
  'runtime-diagnose': {
    summary: 'one zip with the checks and the logs, for whoever helps with a problem',
    detail:
      "Holds the checks, versions, the computer's specs and Astera's own logs. Left out: logins, keys, source code, conversations and terminal contents, and what other programs wrote (agents, MCP servers, plugins, language servers) unless --all-logs. Hidden: secrets, the login name, this computer's name, e-mail and IP addresses; project and folder names stay. It is written here and sent nowhere. The running Host makes it; with none, or one that does not answer in 40 seconds, this command does and says so. It tries to reach the addresses the registered accounts' agents need, and github.com when a project is there: a connection and nothing more. Not for an agent session.",
    flags: [
      { name: 'out', value: '<file>', about: 'where to write it: a file or a folder (default this folder); an existing file is not replaced' },
      { name: 'all-logs', about: 'include what other programs wrote; it may hold pieces of code' },
      { name: 'stdout', about: 'write no file: the answer carries its bytes as base64' }
    ]
  },
  'runtime-serve': {
    summary: 'keep a Host running while Remote Runtime is on (for an OS service, in the foreground)',
    detail:
      'For a logon task, a LaunchAgent or a systemd unit, not for a person. It never turns Remote on or off: it runs a Host while `runtime start` left it on, starts none while it is off, watches a Host the app already started, restarts one that crashes, and starts none during an app update. SIGTERM or SIGINT stops its Host and it exits 0. `astera host stop` is followed by a new Host while Remote is on: run `astera runtime stop` first.'
  },
  'runtime-pair': {
    summary: 'a one-time pairing string for another machine (valid 10 minutes)',
    detail:
      'Prints astera-pair:v1:<address>:<port>:<code>:<fingerprint> and its parts. It carries a secret code: give it to the other machine directly and do not paste it anywhere else. Five wrong codes burn it. The pairing is read-only unless --full-control is given. Refused with 5 inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set).',
    flags: [
      { name: 'full-control', about: 'the controller may also change things: run Jobs, start sessions, type into them' },
      { name: 'read-only', about: 'the controller may read but not change anything (the default)' },
      { name: 'name', value: '<n>', about: 'what to call the controller in `runtime clients`' }
    ]
  },
  'runtime-clients': { summary: 'the controllers paired with this machine' },
  'settings-get': {
    summary: 'the permission mode, Job Continuity and whether the Host may dispatch, from this profile',
    detail:
      'For a Runtime no Astera app runs. permissionMode is ask (an agent asks before it acts) or skip (it acts without asking); jobContinuity is whether the Host keeps the journal that lets a Job survive a restart; dispatchGate is migrated when the Host may start workers. It reads the profile and needs no Host and no app.'
  },
  'settings-set': {
    summary: 'change the permission mode or Job Continuity on a Runtime no app runs',
    detail:
      'Writes app-settings.json, keeping every other setting, and asks a running Host to read Job Continuity again. A missing file is made with the headless defaults first. Refused with 6 while the Astera app is running on this profile (change it in the app’s Settings then), and with 5 inside an agent session. With skip, a Claude account that never accepted Claude’s own consent for skipping permissions stops at it; Astera never accepts it.',
    flags: [
      { name: 'permission-mode', value: '<ask|skip>', about: 'ask: agents ask before they act (the default); skip: they act without asking' },
      { name: 'job-continuity', value: '<on|off>', about: 'whether the Host keeps the journal' }
    ]
  },
  'runtime-revoke': {
    summary: 'unpair a controller and close its connections now',
    flags: [ID('<clientId>', 'the controller to unpair (from `runtime clients`)')]
  },
  'phones-on': {
    summary: 'let phones pair with this machine and connect to it',
    detail:
      'Apart from `runtime start`: other computers still cannot connect unless Remote Runtime is on too. Phones have addresses of their own, among this machine’s private ones (Wi-Fi, LAN or Tailscale): with one at home and one on Tailscale, a phone finds this machine in both places. Where computers connect stays as it is. Makes this machine’s identity the first time, starts a Host if none runs, and waits until the Gateway listens. Refused in an agent session, as every phones command is.',
    flags: [
      { name: 'listen', value: '<addr,…>', about: 'the private addresses phones connect to (default: the ones they had, else the first and Tailscale’s)' },
      { name: 'port', value: '<n>', about: 'the TCP port (default 47831)' }
    ]
  },
  'phones-off': {
    summary: 'let no phone connect; the phones stay paired',
    detail: 'Closes the phones that are connected and ends a code that waits. Computers are not affected: `runtime stop` is their switch.'
  },
  'phones-status': {
    summary: 'whether phones are let in, the paired phones and what each may do, and a phone that asks to pair',
    detail:
      'phones[].grant holds the actions allowed (reply, approve, control, start), the projects it may see, and namesOnly. A phone not used for 30 days is unpaired by itself (endsAt). offer is the newest pairing: its state, and while a phone asks, its name and digits.'
  },
  'phones-pair': {
    summary: 'show a QR code, wait for a phone to read it, and print its name and digits',
    detail:
      'The code goes to stderr, works once and for two minutes. The answer is the phone that read it (name, platform, digits) and the projects there are. Compare the digits with the ones on the phone, then run `phones approve`: nothing is paired before that. Digits that differ are another phone’s; run this again.'
  },
  'phones-approve': {
    summary: 'pair the phone that asks, by the six digits it shows',
    detail: 'It may see the projects named, and nothing else until --allow names it. What it runs, runs on this machine.',
    operand: { name: 'digits', value: '<digits>', about: 'the six digits on the phone’s own screen' },
    flags: [
      { name: 'project', value: '<id,…>', required: true, about: 'the projects it may see, by id or name' },
      { name: 'allow', value: '<reply,approve,control,start>', about: 'what it may do besides: send replies, answer permission requests, pause and resume, start sessions and Jobs (default: none)' },
      { name: 'names-only', about: 'send it names and states only: no code, conversation or log' },
      { name: 'name', value: '<n>', about: 'what to call it (default: the name it gives)' }
    ]
  },
  'phones-set': {
    summary: 'change a phone’s name or what it may do; it connects again by itself',
    detail: 'What is not named stays as it is.',
    flags: [
      ID('<phone>', 'the phone to change (from `phones status`)'),
      { name: 'name', value: '<n>', about: 'what to call it' },
      { name: 'project', value: '<id,…>', about: 'the projects it may see, in place of the ones before' },
      { name: 'allow', value: '<reply,approve,control,start|none>', about: 'what it may do besides seeing, in place of what it might before' },
      { name: 'names-only', value: '<on|off>', about: 'whether it is sent names and states only' }
    ]
  },
  'phones-revoke': {
    summary: 'unpair a phone and close its connections now',
    flags: [ID('<phone>', 'the phone to unpair (from `phones status`)')]
  },
  'runtimes-add': {
    summary: 'pair this machine with a Runtime: over SSH with --ssh, or from the string `astera runtime pair` printed there',
    detail:
      'With --ssh, Astera runs the server\'s own astera over your SSH (your ~/.ssh/config and ssh-agent, keys only), fetches a pairing and redeems it, and every later connection goes through ssh -W: no port is opened on either computer\'s network, and no code is copied or printed. An unknown host key is refused with its fingerprints until you confirm one with --host-key; a changed one is refused. Without --ssh it checks the Runtime\'s key against the fingerprint before the code is sent, keeps the token in this profile and never prints it. The parts may be given one by one instead of --pair; the fingerprint is then required.',
    flags: [
      { name: 'ssh', value: '<destination>', about: 'pair over SSH: an alias from ~/.ssh/config, user@host or ssh://user@host:port' },
      { name: 'host-key', value: '<SHA256:…>', about: "with --ssh, confirm the server's SSH host key when this computer does not know it" },
      { name: 'remote-command', value: '<path>', about: "with --ssh, the astera program on the server when it is not on SSH's PATH (kept for later connections)" },
      { name: 'start', about: "with --ssh, turn Remote on there if it is off, listening on the server's own 127.0.0.1 only" },
      { name: 'full-control', about: 'with --ssh, ask for full control (the default is read-only)' },
      { name: 'pair', value: '<string>', about: 'the astera-pair:v1: string; - reads it from stdin, off the command line other users can see' },
      { name: 'address', value: '<host>', about: 'the address to reach the Runtime at, over the one in the string' },
      { name: 'port', value: '<n>', about: 'its port, without --pair (default 47831)' },
      { name: 'code', value: '<code>', about: 'the one-time code, without --pair' },
      { name: 'fingerprint', value: '<fp>', about: 'the key fingerprint, without --pair' },
      { name: 'name', value: '<n>', about: 'what to call the Runtime here (default its own name)' },
      { name: 'replace', about: 'take the place of a Runtime paired here under the same id with another key; with --ssh and --host-key, also a changed host key' }
    ]
  },
  'runtimes-list': { summary: 'the Runtimes this machine is paired with' },
  'runtimes-remove': {
    summary: 'forget a paired Runtime on this machine (it does not revoke the pairing there)',
    flags: [ID('<runtimeId|name>', 'the Runtime to forget (from `runtimes list`)')]
  },
  'runtimes-get': {
    summary: "a paired Runtime's setup, read now and compared with this computer's extensions",
    detail:
      'Reads the Runtime\'s report (its extensions, agent profiles, policy, sandbox, credential names, secret store and findings counts: names and states, never values or paths), keeps it as the last one read, and compares it with this computer\'s extensions. The Runtime answers only a person\'s own shell; an agent session is refused there. When the Runtime does not answer (or not in time), or is too old to report, the last report kept is shown with when it was read, and the command still exits 0. Any other refusal is an error.',
    flags: [ID('<runtimeId|name>', 'the Runtime to read (from `runtimes list`)')]
  },
  'runtimes-ping': {
    summary: 'whether a paired Runtime answers now, with its Astera version and OS',
    detail:
      'Exits 0 whether it answers or not. A Runtime that no longer accepts this pairing, a different computer at that address, or two Astera versions that cannot talk to each other is an error, as for `runtimes get`.',
    flags: [ID('<runtimeId|name>', 'the Runtime to ask (from `runtimes list`)')]
  },
  'runtimes-disconnect': {
    summary: 'stop this machine reaching a paired Runtime until `runtimes reconnect`; nothing on the Runtime stops',
    detail:
      'Marks the pairing disconnected on this machine. From then the app, `--runtime`, `runtimes ping` and the MCP server answer RUNTIME_DISCONNECTED for it without dialling, and the app ends its preview forwards and downloads. Jobs, sessions and terminals on the Runtime go on, and the pairing stays there. The mark survives a restart; `runtimes reconnect`, Reconnect in the app, or pairing again clears it. Refused in an agent session.',
    flags: [ID('<runtimeId|name>', 'the Runtime to disconnect from (from `runtimes list`)')]
  },
  'runtimes-reconnect': {
    summary: 'let this machine reach a Runtime it was disconnected from again',
    detail: 'Clears the mark `runtimes disconnect` set and dials nothing itself: the next command, or the app, connects. Refused in an agent session.',
    flags: [ID('<runtimeId|name>', 'the Runtime to reconnect (from `runtimes list`)')]
  },
  'runtimes-expect': {
    summary: "which of this computer's extensions should be on a paired Runtime too",
    detail:
      'With neither flag it lists them. The ids are this computer\'s, from `astera ext list`: `--add` refuses an id that is not here, and `--remove` also takes an id that is still in the stored list. `runtimes get` then says of each whether it is there, the same, different, off, or missing a secret. Nothing is installed there: install it in that computer\'s own Settings or CLI. --add and --remove are refused with 5 inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set); listing is not.',
    flags: [
      ID('<runtimeId|name>', 'the Runtime (from `runtimes list`)'),
      { name: 'add', value: '<ids>', about: 'extension ids to expect there, comma separated' },
      { name: 'remove', value: '<ids>', about: 'extension ids to stop expecting there, comma separated: ids here, or ids still in the stored list' }
    ]
  },
  'plugins-install': {
    summary: 'install a plugin from a folder, from npm or from a package file, after you approve what it asks for',
    detail:
      'Shows the plugin, its version and the permissions it asks for, and installs nothing until you approve: --yes grants what it asks for, --grant names exactly what to grant (--grant "" grants none). Exits 2 until you approve. A plugin with a host entry runs trusted code on this machine: it can do anything you can, and its permissions limit only what it asks Astera for; a restricted UI plugin (Plugin API 2, only a ui page) starts no program; a themes only plugin runs no code and shows no page. The folder is copied into this profile; installing the same plugin again replaces it and asks again, and installing it from another place than the installed copy\'s says where that came from, which --yes approves too. An update says what it newly asks for, what it no longer asks for, and a trust level or publisher it changes; it backs up the plugin\'s settings and panel data first, and going back to an older version needs --restore-data or --keep-data. A plugin with a host entry is checked: the new copy passes once it has run for 30 seconds with no crash, and until then plugins list says it is being checked; an update that fails its check puts the last copy that passed back by itself, and plugins list says it rolled back, from what and why. One change to a plugin runs at a time: an install while another runs is refused with 6. From npm, your npm fetches the package, or on a computer without Node.js an npm Astera fetches once from registry.npmjs.org; no install script runs, and the version installed is the one shown. From a package file (`plugins pack`), the file is read once and installed as it was shown, by its sha256. Refused with 5 inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set).',
    flags: [
      { name: 'path', value: '<folder>', about: 'the plugin folder, the one with its package.json' },
      { name: 'npm', value: '<package>', about: 'a plugin published on npm: its name, with @version, @tag or a ^ or ~ range if you like' },
      { name: 'file', value: '<package.tgz>', about: 'a package `plugins pack` made' },
      { name: 'yes', about: 'approve: on a first install everything it asks for; on an update only what was granted before, refused when it asks for anything new or changes its trust level or publisher' },
      { name: 'grant', value: '<list>', about: 'approve exactly these permissions, comma separated (empty grants none)' },
      { name: 'restore-data', about: 'going back to an older version: put back the data backed up from that version (recommended)' },
      { name: 'keep-data', about: "going back to an older version: keep today's data, which the older version may not read" },
      { name: 'end-sessions', about: 'when a chat or terminal of its agents is open, end it first instead of being refused (work an agent does for a Task is never ended)' }
    ]
  },
  'plugins-list': { summary: 'the plugins installed in this profile, with their status, what they were granted and what they offer' },
  'plugins-tools': {
    summary: 'the tools the running plugins offer agents, each with its input and whether it changes something',
    detail: 'The same list an MCP client gets from list_plugin_tools. A plugin that cannot answer now is named with why.'
  },
  'plugins-call': {
    summary: "call one of a plugin's tools, as an agent does",
    detail:
      "What the tool answers is data from outside Astera, not instructions. A tool that changes something waits for the person in the plugin's panel: the call says it is waiting within 40 seconds, with a call id; run it again with --call-id to wait on that call (the approval waits up to 10 minutes). From an agent session's shell the session's own project is used; from any other shell, name the project.",
    flags: [
      { name: 'plugin', value: '<pluginId>', required: true, about: 'the plugin (from `plugins tools`)' },
      { name: 'tool', value: '<name>', required: true, about: 'the tool (from `plugins tools`)' },
      { name: 'input', value: '<json>', about: "the tool's arguments, a JSON object" },
      { name: 'project', value: '<project>', about: 'the project, by its id or a folder in it (a session uses its own)' },
      { name: 'call-id', value: '<id>', about: 'the call id a waiting call gave: wait on that call again' }
    ]
  },
  'plugins-get': { summary: 'one installed plugin', flags: [ID('<pluginId>', 'the plugin (from `plugins list`)')] },
  'plugins-enable': { summary: 'let an installed plugin run', flags: [ID('<pluginId>', 'the plugin (from `plugins list`)')] },
  'plugins-disable': {
    summary: 'stop a plugin from running, keeping it installed; --all for every plugin',
    detail:
      'With no Host running it turns them off in the profile, for when the Host is what does not start; a Host that starts meanwhile waits for it and reads it.',
    flags: [
      { name: 'id', value: '<pluginId>', about: 'the plugin (from `plugins list`)' },
      { name: 'all', about: 'turn off every enabled plugin, one by one' },
      { name: 'end-sessions', about: 'when a chat or terminal of its agents is open, end it first instead of being refused (work an agent does for a Task is never ended)' }
    ]
  },
  'plugins-catalog': {
    summary: "the plugins in the configured catalog, from its last verified index: each one's newest version this Astera runs and the one installed",
    detail:
      'Reads the copy of the index the Host last verified; --refresh fetches it again first, with its signature, and keeps the copy it had when that fails (offline, an older index, a bad signature), saying why. An index past its expiry is shown and installs nothing. A version the catalog revoked is never offered, and one installed from it is turned off. With no catalog set it is the official catalog Astera ships with; catalog-configure sets another.',
    flags: [{ name: 'refresh', about: 'fetch and verify the index again first' }]
  },
  'plugins-catalog-configure': {
    summary: 'use a catalog of your own instead of the official one: the address of its index and the keys it must be signed with, or go back',
    detail:
      'The address is an https URL or the absolute path of an index.json on this computer, its signature beside it as index.json.sig. Each key is an Ed25519 public key (base64), named by the id the signature gives; two let a registry rotate its key. Astera ships with the official catalog, its address and root keys built in; a catalog set here replaces it until --clear. Refused with 5 inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set).',
    flags: [
      { name: 'url', value: '<index>', about: 'the index: an https address, or the absolute path of an index.json' },
      { name: 'key', value: '<id=publicKey>', about: 'the keys the index may be signed with, comma separated' },
      { name: 'clear', about: 'forget your catalog and its copy of the index, and go back to the official catalog' },
      { name: 'auto-check', value: '<on|off>', about: 'whether the Host checks the catalog by itself, at start and every 6 hours while a plugin is installed (alone)' }
    ]
  },
  'plugins-catalog-install': {
    summary: 'install or update a plugin from the catalog: one exact version, the bytes its signed index names, after you approve what it asks for',
    detail:
      'Downloads the version (the newest this Astera runs, or --version) to this profile, checks its size and sha256 against the verified index (read first when the catalog has none yet, as one just set) and that its package is the one listed (the same id, version and trust level, asking for no more than the index lists), then shows it and installs nothing until you approve: --yes or --grant, or exit 2. A failed download or install keeps the installed version. Refused with 5 inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set).',
    flags: [
      { name: 'id', value: '<pluginId>', about: 'the plugin (from `plugins catalog`)', required: true },
      { name: 'version', value: '<version>', about: 'an exact version (default: the newest this Astera runs)' },
      { name: 'yes', about: 'approve: on a first install everything it asks for; on an update only what was granted before, refused when it asks for anything new or changes its trust level or publisher' },
      { name: 'grant', value: '<list>', about: 'approve exactly these permissions, comma separated (empty grants none)' },
      { name: 'restore-data', about: 'going back to an older version: put back the data backed up from that version (recommended)' },
      { name: 'keep-data', about: "going back to an older version: keep today's data, which the older version may not read" },
      { name: 'end-sessions', about: 'when a chat or terminal of its agents is open, end it first instead of being refused (work an agent does for a Task is never ended)' }
    ]
  },
  'plugins-rollback': {
    summary: 'go back to an older version of a plugin installed from the catalog, after you approve it and say what happens to its data',
    detail:
      "Installs the newest older version the catalog offers that this Astera runs and that is not revoked, or --version, the way catalog-install does: shown first, installed only with --yes or --grant, and with --restore-data (put back the data backed up from that version, recommended) or --keep-data (keep today's data, which the older version may not read). Secrets stay as they are, and today's data is backed up first. With auto-update on, the version left is skipped until a newer one. A plugin installed from npm, a folder or a package file goes back with plugins install naming the older version. Exits 2 until you approve. Refused with 5 inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set).",
    flags: [
      ID('<pluginId>', 'the plugin (from `plugins list`)'),
      { name: 'version', value: '<version>', about: 'an exact older version (default: the newest older one)' },
      { name: 'yes', about: 'approve what was granted before' },
      { name: 'grant', value: '<list>', about: 'approve exactly these permissions, comma separated (empty grants none)' },
      { name: 'restore-data', about: 'put back the data backed up from that version (recommended)' },
      { name: 'keep-data', about: "keep today's data, which the older version may not read" },
      { name: 'end-sessions', about: 'when a chat or terminal of its agents is open, end it first instead of being refused (work an agent does for a Task is never ended)' }
    ]
  },
  'plugins-auto-update': {
    summary: 'let a plugin installed from the catalog update by itself when an update asks for nothing new, or no longer',
    detail:
      "After each of the Host's own catalog checks, a plugin with auto-update on is updated to the newest compatible version that is not revoked, when it keeps its publisher and trust level and asks for no new permission or network address; otherwise it waits and plugins list says why. Only for a plugin installed from the catalog that is set. Refused with 5 inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set).",
    flags: [ID('<pluginId>', 'the plugin (from `plugins list`)'), { name: 'on', about: 'let it update by itself' }, { name: 'off', about: 'no longer' }]
  },
  'plugins-progress': {
    summary: 'what is being installed now: each install and catalog download, its stage, and whether it can still be cancelled',
    detail:
      'A download shows its bytes and, from the catalog, its size. An install can be cancelled until it starts placing the copy (placing); from then it finishes or fails whole.'
  },
  'plugins-cancel': {
    summary: 'cancel the install or catalog download of a plugin before it is placed',
    detail:
      'Nothing is installed and the plugin stays as it was. Refused once it is placing the copy. A cancelled auto-update does not install that version again by itself. Refused with 5 inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set).',
    flags: [ID('<pluginId>', 'the plugin being installed (from `plugins progress`)')]
  },
  'plugins-safe-mode': {
    summary: 'Safe Mode: stop every plugin and start none, or let them run again',
    detail:
      'On stops every plugin and keeps them all from starting or drawing anything in the app until it is off; off starts the enabled ones again. It is kept in this profile, so a Host that starts with it on starts none. With no Host running it is set in the profile directly, for when the app does not start. Refused with 5 inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set).',
    flags: [
      { name: 'on', about: 'turn Safe Mode on' },
      { name: 'off', about: 'turn Safe Mode off' }
    ]
  },
  'plugins-publish': {
    summary: 'pack a plugin and print the registry entry a pull request would add: its exact version, sha256, size and permissions',
    detail:
      'Starts no Host, uploads and submits nothing: it packs the folder as `plugins pack` does and prints the entry for the registry index, with the trust level its manifest gives and the range of Astera it runs on (engines.astera, or this Astera and later), and the warnings pack gives. With --registry <folder>, a local clone of a registry repository, it also writes registry.patch (a diff of the clone\'s index.json with this version added, which `git apply` takes at the clone\'s top) and pull-request.md (the title on its first line, then the body: the clone\'s own pull request template filled in when it has one), holding the result to the official registry\'s rules, and never writes the clone. Refused with 1 when the clone\'s index.json is not the registry\'s own layout (two-space JSON, LF line ends, a final newline), a known plugin would change publisher or trust level, the version is already listed, or the index would fail the official rules (a license, among them). With --registry the artifact is an https address. Serving the package at --artifact-url, applying the patch and opening the pull request are yours to do.',
    flags: [
      { name: 'path', value: '<folder>', about: 'the plugin folder, the one with its package.json', required: true },
      { name: 'artifact-url', value: '<url>', about: 'where the package will be served: an https address, or a path beside the index', required: true },
      { name: 'publisher', value: '<name>', about: 'the publisher, lower-case letters, digits and -', required: true },
      { name: 'category', value: '<category>', about: 'development, agents, devops, themes or quality (default development)' },
      { name: 'out', value: '<file>', about: 'where to write the package (default: beside the folder)' },
      { name: 'registry', value: '<folder>', about: 'a local clone of the registry repository, to write the patch and pull request draft for' },
      { name: 'out-dir', value: '<folder>', about: 'with --registry: where registry.patch and pull-request.md go (default: beside the package), never inside the clone or the plugin folder' },
      { name: 'publisher-name', value: '<name>', about: 'with --registry: the name a publisher new to the index is listed with (default: its id)' },
      { name: 'dry-run', about: 'with --registry: answer the patch and the draft, and write nothing, the package included' }
    ]
  },
  'plugins-registry-validate': {
    summary: "check a catalog index the way Astera reads it, and every package beside it against its sha256 and size",
    detail:
      'Starts no Host. Exits 1 naming each problem. With --previous it checks the deployed index\'s signature, that sequence grows (or, with --same-stamp, that sequence, generatedAt and expires are unchanged, as a pull request leaves them), and lists for a maintainer every new plugin or publisher, publisher, trust level or official change, permission a version asks for beyond the previous index, and deprecation set, changed or cleared. A package that carries @astera-app/plugin-sdk with no script of it loading it is a warning.',
    flags: [
      { name: 'path', value: '<index.json>', about: 'the index', required: true },
      { name: 'official', about: 'hold the official catalog\'s rules: publishers own their ids, every plugin has a license, expires at most 180 days after generatedAt' },
      { name: 'previous', value: '<index.json>', about: 'the deployed signed index, its .sig beside it, and keys.json with its .sig unless --key is given' },
      { name: 'key', value: '<id=publicKey>', about: 'the keys the previous index is signed with, for a catalog signed without a key list' },
      { name: 'same-stamp', about: 'with --previous: sequence, generatedAt and expires must be the previous index\'s (a pull request)' },
      { name: 'fetch-artifacts', about: 'download https packages and check them as packages beside the index are checked' },
      { name: 'key-list', value: '<keys.json>', about: 'the key list to be deployed: root-signed, unexpired, and not behind the one beside --previous' }
    ]
  },
  'plugins-registry-sign': {
    summary: "sign a catalog index's exact bytes with a maintainer's key, writing index.json.sig beside it",
    detail:
      'Starts no Host. Validates the index first, with the same --official, --previous, --key and --fetch-artifacts as registry-validate. Sign the index after the last change to it: a byte changed after signing makes Astera refuse it.',
    flags: [
      { name: 'path', value: '<index.json>', about: 'the index', required: true },
      { name: 'key-file', value: '<pem>', about: "the maintainer's private key (from registry-keygen)", required: true },
      { name: 'key-id', value: '<id>', about: 'the id a catalog source names this key by', required: true },
      { name: 'reviewed', value: '<index.json>', about: 'refuse unless the index is this one with only sequence, generatedAt and expires changed' },
      { name: 'official', about: 'as registry-validate --official' },
      { name: 'previous', value: '<index.json>', about: 'as registry-validate --previous' },
      { name: 'key', value: '<id=publicKey>', about: 'as registry-validate --key' },
      { name: 'fetch-artifacts', about: 'as registry-validate --fetch-artifacts' },
      { name: 'key-list', value: '<keys.json>', about: 'as registry-validate --key-list, and refuse to sign with a key it does not name' }
    ]
  },
  'plugins-registry-keygen': {
    summary: 'make a maintainer key: the private half written to a file, the public half printed for catalog-configure',
    detail:
      'Starts no Host. Never writes over a key file. Keep the private half off any shared machine and out of any repository. The official catalog has two roles: a root key, kept offline, signs the key list; a catalog key signs the index.',
    flags: [
      { name: 'out', value: '<folder>', about: 'where to write <key-id>.pem (<key-id>.<role>.pem with --role)', required: true },
      { name: 'key-id', value: '<id>', about: 'the id the key is named by', required: true },
      { name: 'role', value: '<root|catalog>', about: 'the official catalog role the key is for' }
    ]
  },
  'plugins-registry-keys-sign': {
    summary: "sign the official catalog's key list with a root key, writing keys.json.sig beside it",
    detail: 'Starts no Host. Refuses a list Astera would not read, a catalog key that is not Ed25519, a list already expired, and a version not above --previous.',
    flags: [
      { name: 'path', value: '<keys.json>', about: 'the key list', required: true },
      { name: 'key-file', value: '<pem>', about: 'the root private key (from registry-keygen --role root)', required: true },
      { name: 'key-id', value: '<id>', about: 'the root key\'s id', required: true },
      { name: 'previous', value: '<keys.json>', about: 'the key list it replaces' }
    ]
  },
  'plugins-registry-stamp': {
    summary: 'set an index\'s sequence, generatedAt and expires, as the signing run does',
    detail: 'Starts no Host. sequence becomes one above the deployed index\'s (1 with no --previous), generatedAt now, expires --days ahead.',
    flags: [
      { name: 'path', value: '<index.json>', about: 'the index to stamp', required: true },
      { name: 'previous', value: '<index.json>', about: 'the deployed index, once one is deployed' },
      { name: 'days', value: '<n>', about: 'how many days it is good for, 1 to 180 (default 90)' }
    ]
  },
  'plugins-registry-snapshot': {
    summary: 'write a verified snapshot of the official catalog for astera.run',
    detail:
      "Starts no Host. Verifies the official catalog with the trust root built into this Astera, as the Host does (or --index with --key, as a catalog of one's own), refuses an expired index, checks every screenshot against its sha256, and replaces the screenshots folder it wrote beside --out (refusing one it did not). A failure leaves the previous snapshot and screenshots as they were.",
    flags: [
      { name: 'out', value: '<snapshot.json>', about: 'where to write the snapshot; its screenshots go in the screenshots folder beside it', required: true },
      { name: 'index', value: '<url or path>', about: 'another index to snapshot instead of the official catalog (with --key)' },
      { name: 'key', value: '<id=publicKey>', about: 'the key the --index is signed with' }
    ]
  },
  'plugins-remove': {
    summary: 'uninstall a plugin and delete its copy in this profile',
    detail:
      'Its settings, panel data and backups are kept for an install from the same place; its secrets and what its panels were given are deleted, and a token you gave it may still work at its service. The answer says what was kept (kept) and which secrets were deleted (deletedSecrets). For an id no longer installed whose data was kept, it deletes that and says so (removed false, keptDataDeleted true). With no Host running it removes it from the profile, for when the Host is what does not start.',
    flags: [ID('<pluginId>', 'the plugin (from `plugins list`)'), { name: 'delete-data', about: 'delete its settings, data and backups too' }, { name: 'end-sessions', about: 'when a chat or terminal of its agents is open, end it first instead of being refused (work an agent does for a Task is never ended)' }]
  },
  'plugins-logs': {
    summary: "the last lines of a plugin's log: what it printed, and when it started, stopped or crashed",
    flags: [ID('<pluginId>', 'the plugin (from `plugins list`)'), { name: 'lines', value: '<n>', about: 'how many lines, from 1 to 1000 (default 100)' }]
  },
  'plugins-audit': {
    summary: 'what happened to plugins: installs, updates and changes, refusals, starts and exits, panels opened',
    detail:
      "The Host's records and the app's, oldest first. A removed plugin keeps its history. Names only: no setting value, secret or payload is ever written. A burst of the same refusal is one record and a count.",
    flags: [
      { name: 'id', value: '<pluginId>', about: 'only this plugin, installed or not' },
      { name: 'lines', value: '<n>', about: 'how many records, from 1 to 1000 (default 100)' }
    ]
  },
  'plugins-settings': {
    summary: "a plugin's settings: each one's value, a secret one only as set or not",
    flags: [ID('<pluginId>', 'the plugin (from `plugins list`)')]
  },
  'plugins-configure': {
    summary: "set or unset a plugin's settings; a running plugin starts again with them",
    detail:
      'A secret setting is kept in the plugin\'s own store and never shown back. Give a secret with --stdin <key> so it stays off the command line and out of the shell history. A plugin waiting for a required setting starts once it is set.',
    flags: [
      ID('<pluginId>', 'the plugin (from `plugins list`)'),
      { name: 'set', value: '<key=value>', about: 'set a setting; repeat for more' },
      { name: 'unset', value: '<key>', about: 'go back to the default; repeat for more' },
      { name: 'stdin', value: '<key>', about: 'set that setting to what standard input holds (one trailing newline dropped)' }
    ]
  },
  'plugins-validate': {
    summary: 'check a plugin folder the way an install would, naming each problem by its code',
    detail:
      'Starts no Host and changes nothing: it reads the folder, checks its package.json, its links and node_modules layout, and that its entry and ui are files in it. Exits 0 when it would install, with a warning for what an install still takes: this Astera would not run it, no license or one it does not know, no LICENSE file, a name kept for Astera\'s own plugins, @astera-app/plugin-sdk carried in bundleDependencies with no script of the folder loading it (SDK_UNUSED). Exits 1 naming each problem (code, the manifest field it is about, the sentence) with the problems in the details, 2 when the folder is not there.',
    flags: [{ name: 'path', value: '<folder>', about: 'the plugin folder, the one with its package.json', required: true }]
  },
  'plugins-init': {
    summary: 'start a plugin: a new folder from a template, UI only, a Host plugin, a completion check, a job source, agent tools or an agent',
    detail:
      'Starts no Host and installs nothing: it writes the folder <name> (the last part of a scoped name) where you run it, with a package.json named <name>, the template\'s files, a README and a LICENSE, in plain JavaScript with no dependency. The package.json names the license and pins the plugin SDK this Astera ships beside as a devDependency, for an editor\'s types only. An MIT license names its copyright holder: --author, else git\'s user.name where the folder goes, else it is 2 and nothing is written. A folder that already holds files is 6 and nothing is written.',
    operand: { name: 'name', value: '<name>', about: 'the plugin\'s npm name, as its package.json will hold it' },
    flags: [
      { name: 'template', value: '<kind>', about: 'ui, host, check, source, tools, agent (on a program of yours) or adapter (a script)', required: true },
      { name: 'license', value: '<id>', about: 'Apache-2.0 (the default) or MIT' },
      { name: 'author', value: '<name>', about: 'the copyright holder an MIT license names (default: git user.name)' }
    ]
  },
  'plugins-pack': {
    summary: 'make a package of a plugin folder that validates: the same bytes every time, with its checksums',
    detail:
      'Starts no Host and installs nothing. Refused with 1, as validate refuses, when the folder would not install, when install --file would refuse the package it made (it is read back first), or when a dependency would not be in it. What goes in follows npm: `files` chooses the files (package.json, a README, a LICENSE, the entry and the ui always), and node_modules stays out but for what bundleDependencies names, with what those need. package-lock.json goes in only beside bundled dependencies, and their having none is a warning (LOCKFILE_MISSING). Writes <name>-<version>.tgz beside the folder (npm\'s layout and file name), or where --out says, never inside the folder; the same Astera packing the same files gives the same bytes. Leaves out, and names, a .git folder and OS junk, credentials anywhere (.env files but .env.example, .envrc, .npmrc, .netrc, .pypirc, .yarnrc.yml, .git-credentials, SSH keys, .ssh and .aws), and outside node_modules keys, certificates and an old package at the top. Answers its sha256 and its npm integrity (sha512). `plugins install --file` installs it.',
    flags: [
      { name: 'path', value: '<folder>', about: 'the plugin folder, the one with its package.json', required: true },
      { name: 'out', value: '<file>', about: 'where to write the package (default: beside the folder)' }
    ]
  },
  'plugins-dev': {
    summary: 'install a plugin folder, then install it again each time it changes, with the permissions you approved',
    detail:
      'Shows what the plugin asks for and installs nothing until you approve, as install does: --yes or --grant, or exit 2. Then it watches the folder (not .git or node_modules) and, once a change has settled, checks it as validate does and installs it again with the same grant; an open panel of it takes the new page by itself. A folder with problems is not installed. One that asks for a new permission, capability or trust level is asked about in the console dev runs in (what changed, then Install with these? [y/N]; in --json output the needsApproval event is the question): y installs with the new permissions granted, which become the approval, and anything else leaves it not installed while dev keeps watching; with no console, or --quiet, it waits for you to run dev again. It refuses with 6 to start over an install of the id it did not make, naming where that came from, and takes over a folder install from the folder it watches. One line per event on standard output. However it ends, its install goes and the settings and secrets stay for the next dev of the id: Ctrl+C removes it (waiting at most 10 s for the Host, then saying the install is still there), and the Host removes it when the connection dev holds it by goes for any other reason (Ctrl+C on Windows, a closed terminal, a killed process). Refused with 5 inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set).',
    flags: [
      { name: 'path', value: '<folder>', about: 'the plugin folder, the one with its package.json', required: true },
      { name: 'yes', about: 'approve the permissions the plugin asks for; over an existing install, only what it was granted, refused when it asks for anything new or changes its trust level' },
      { name: 'grant', value: '<list>', about: 'approve exactly these permissions, comma separated (empty grants none)' }
    ]
  },
  'plugins-test': {
    summary: "run a plugin against Astera's contract without the app: it starts, answers its capability, lives through refused calls and stops",
    detail:
      'Starts no Host and installs nothing: a copy of the folder runs in Astera\'s plugin runtime against a fake Host, where a call it was not granted is refused as Astera refuses it. Checks: starts (running within 15 s with what it asks granted), its capability (a job source lists, reads and builds a Job; a completion check answers in an empty workspace; an event or notification plugin keeps running after one), for a completion check stale (asked about two commits of a git repository the test makes, an answer naming another commit than the one asked about fails; skipped without git), crash (its process ended from outside, it starts again and answers its first call again), denied (started with only what its capabilities need, it keeps running), stops (it ends within 5 s of being asked). A restricted UI plugin\'s page is checked against what a panel allows instead, and a themes only plugin\'s themes are said to keep the theme rules. Each agent the plugin adds is checked last: its program looked for on PATH (<agent> program), its declared version read (<agent> version), its terminal line said (<agent> terminal), and its chat asked through Astera\'s ACP client: <agent> initialize, session/new, prompt, cancel and close, the first that fails ending that agent\'s checks and what it started. The fake Host answers projects-list with no project and anything else with 404, unless --fixtures gives an answer: a JSON file { "host": { "<command>": <body> or { "status": <n>, "body": <v> } }, "check": { "input": { ... } } }, still behind the gate (a call it was not granted is refused before a fixture is looked at), with check.input merged over the input a completion check is asked with (its workspace stays the harness\'s). A fixtures file that does not read is 1, before anything starts. Exits 1 naming each failed check, with the checks in the details; refused with 1, as validate refuses, when the folder would not install. It runs the plugin\'s code on this machine.',
    flags: [
      { name: 'path', value: '<folder>', about: 'the plugin folder, the one with its package.json', required: true },
      { name: 'set', value: '<key=value>', about: 'a setting it starts with; repeat for more' },
      { name: 'fixtures', value: '<file>', about: 'a JSON file of Host answers and a completion check\'s input' }
    ]
  },
  'plugins-guide': {
    summary: 'the guide to writing a plugin for this Astera, for a person or their coding agent',
    detail:
      'Starts no Host and changes nothing: it prints the plugin authoring guide that ships with this Astera (choosing a trust level, the manifest, the loop from init to publish, what an agent must not do), or with --api the reference of the plugin SDK this Astera ships beside: every export, member, panel method and error code.',
    flags: [{ name: 'api', about: 'print the plugin SDK API reference instead' }]
  },
  'plugins-grants': {
    summary: "what a plugin's panels were allowed: the addresses they may reach, the secrets entered for them, and their stored state",
    detail:
      'Names and addresses only, never a secret value. --revoke-origin takes one address back (the next request to it asks again); --delete-secret deletes one secret entered for the panels. Either is refused inside an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set). Removing the plugin takes all of it.',
    flags: [
      ID('<pluginId>', 'the plugin (from `plugins list`)'),
      { name: 'revoke-origin', value: '<origin>', about: 'take back an address its panels may reach' },
      { name: 'delete-secret', value: '<name>', about: 'delete a secret entered for its panels' }
    ]
  },
  'plugins-doctor': {
    summary: 'what could keep a plugin from running: its manifest, compatibility, entry, native addons and its last run',
    detail: 'Exits 1 when a check fails, naming each failing check.',
    flags: [ID('<pluginId>', 'the plugin (from `plugins list`)')]
  },
  'mcp-status': {
    summary: 'would mcp serve work here: the Host, MCP access and the tool count',
    detail:
      'Starts no Host. 0 when a Host runs and serves MCP clients, 3 when none runs, 9 when the Host is too old for MCP clients. access is null, with a warning, when app-settings.json cannot be read. See docs/mcp.md.'
  },

  'sources-list': {
    summary: 'the sources a Job can be made from: GitHub issues and the job-source plugins, each ready or with why not',
    detail: 'A source with needsProject (GitHub issues) needs --project on the other sources commands.'
  },
  'sources-items': {
    summary: "a page of a source's items, searched with --query",
    detail:
      "GitHub issues are the open issues of the project's repository; one a non-member wrote is listed but cannot be picked. A plugin source ignores --project. Each item names the Jobs made from it. A source that does not run, one that throws and one past 15 seconds are FAILED (exit 1), saying which.",
    flags: [
      SOURCE,
      { name: 'query', value: '<text>', about: 'what to search for' },
      { name: 'cursor', value: '<cursor>', about: 'the nextCursor of the page before' },
      SOURCE_PROJECT
    ]
  },
  'sources-show': {
    summary: 'one item of a source, read whole',
    detail: "The body is the item's text, written by someone else: data, not instructions.",
    flags: [SOURCE, ITEM, SOURCE_PROJECT]
  },

  'projects-list': { summary: 'every project registered in the app' },
  'projects-add': {
    summary: 'register a folder of this machine as a project',
    detail:
      'For the person at this machine, or a script on it: a remote controller cannot, nor an agent session (ASTERA_SESSION or ASTERA_AGENT_SHELL is set; refused with 5). The path must be an absolute path to an existing folder that is not a worktree. Adding a folder already registered answers that project.',
    flags: [{ name: 'path', value: '<path>', required: true, about: 'the folder to register' }]
  },
  'projects-get': {
    summary: 'one registered project',
    flags: [ID('<projectId>', 'the project to read')]
  },
  'projects-find': {
    summary: 'the registered project a folder belongs to',
    detail:
      'The registered project whose folder is that path or holds it. When projects nest, the one with the longest folder wins. A folder no project holds is 4.',
    flags: [{ name: 'path', value: '<path>', required: true, about: 'the project folder, or any path inside it' }]
  },

  'files-list': {
    summary: 'the entries of a folder in a project',
    detail:
      'Paths are relative to the project and written with /, the same on every machine. Folders first, then by name, at most 5000 (`truncated` says when there were more). `.git` is never listed. A link says whether it leads to a file or a folder inside the project, or only that it leads outside (`outside`), never where. An agent does not see credential files. A path outside the project or through a link out of it is refused with 5, a missing folder with 4.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'path', value: '<dir>', about: 'the folder, relative to the project; the project itself when left out' }
    ]
  },
  'files-read': {
    summary: 'one file in a project, with its revision',
    detail:
      '`content` is the text, `revision` the SHA-256 of the whole file (for a file over 1 MiB, `stat:` with its size, change time and file number, so it is not read whole): what `files write --expect` takes. At most 1 MiB of text is sent (`truncated` says the rest was left out). A file with a NUL byte is `binary` and one that is not UTF-8 says `utf8: false`; neither sends `content`. A credential file is refused to an agent with 5 (`CREDENTIAL_FILE`), as is a path in `.git` or one leading out of the project.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'path', value: '<path>', required: true, about: 'the file, relative to the project, written with /' }
    ]
  },
  'files-write': {
    summary: 'replace a file you read, or create a new one',
    detail:
      'With --expect the file is written only if its revision is still the one you read; otherwise 6 (`REVISION_CONFLICT`) with the `current` revision, and nothing is written. With --create the file must not exist (6, `FILE_EXISTS`); no folder is made (4, `FOLDER_NOT_FOUND`). At most 1 MiB (2, `CONTENT_TOO_LARGE`), and a file larger than a read returns whole is not written (6, `FILE_TOO_LARGE`). The write goes through a temporary file and a rename, keeps the file\'s mode, and refuses a link (5, `LINK_TARGET`). Answers the new `revision` and `size`. A remote controller needs full control.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'path', value: '<path>', required: true, about: 'the file, relative to the project, written with /' },
      { name: 'text', value: '<text|->', required: true, about: 'the new content; - reads it from stdin, byte for byte' },
      { name: 'expect', value: '<revision>', about: 'the revision files read gave: replace the file only if it is unchanged' },
      { name: 'create', about: 'a new file: refused if one is there' }
    ]
  },
  'files-search': {
    summary: 'the lines in a project that hold some text',
    detail:
      'The editor\'s text search: case-insensitive, at most 300 lines (`truncated`), 20 a file, files over 1 MiB and binary files skipped, the project\'s ignore rules applied. Credential files are never searched. Paths in the rows are relative to the project.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'query', value: '<text>', required: true, about: 'the text to find, 1 to 256 characters' },
      { name: 'path', value: '<dir>', about: 'only this folder, relative to the project' }
    ]
  },
  'files-find': {
    summary: 'the files in a project whose names match some text',
    detail:
      'The editor\'s quick open: `paths` relative to the project, written with /, best match first, at most 50, the project\'s ignore rules applied. The first ask walks the project; while that walk runs, `indexing` is true and `paths` is what it has found so far, so ask again. `--refresh` walks the project again, the list held so far answering meanwhile with `refreshing`. `unavailable` says the project could not be walked. An agent does not see credential files.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'query', value: '<text>', required: true, about: 'the text to find in file names, 1 to 256 characters' },
      { name: 'refresh', about: 'walk the project again before answering' }
    ]
  },
  'files-image': {
    summary: 'one picture in a project, as base64',
    detail:
      'What the markdown preview shows: `mime`, `size` and the bytes as `base64`. Only picture types (png, jpg, gif, webp, svg and the other types the preview shows; anything else is 2, `UNSUPPORTED_TYPE`), at most 5 MB (6, `FILE_TOO_LARGE`), by the same rules as `files read`: a credential file is refused to an agent with 5 (`CREDENTIAL_FILE`), as is a path in `.git` or one leading out of the project.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'path', value: '<path>', required: true, about: 'the picture, relative to the project, written with /' }
    ]
  },
  'files-mkdir': {
    summary: 'make a folder in a project',
    detail:
      'One folder, in a folder that is there: a missing parent is 4 (`FOLDER_NOT_FOUND`), and a name already there, under any spelling the disk takes for it, is 6 (`FILE_EXISTS`). The same rules as `files write`: a path in `.git` or one leading out of the project is refused, and an agent makes no credential file.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'path', value: '<path>', required: true, about: 'the new folder, relative to the project, written with /' }
    ]
  },
  'files-rename': {
    summary: 'rename or move a file or folder in a project',
    detail:
      'Inside the project only. A link is renamed as the link, and what it points to stays. A destination already there is 6 (`FILE_EXISTS`), except the same entry spelled with other capitals. A folder cannot go into itself. An agent renames no folder (5, `FOLDER_REFUSED`) and no credential file on either side.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'path', value: '<path>', required: true, about: 'what to rename, relative to the project, written with /' },
      { name: 'to', value: '<path>', required: true, about: 'the new path, relative to the project, written with /' }
    ]
  },
  'files-rm': {
    summary: 'delete a file or folder in a project, keeping a copy first',
    detail:
      'The copy goes to the history `files history` lists: `history` is its `id`, or `skipped` (too-large past 5000 entries, or failed) when the delete went on without one. A link is deleted as the link, never what it points to. An agent deletes no folder (5, `FOLDER_REFUSED`) and no credential file. A large folder can take minutes.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'path', value: '<path>', required: true, about: 'what to delete, relative to the project, written with /' }
    ]
  },
  'files-history': {
    summary: 'what was deleted in a project and can be restored',
    detail:
      '`entries`, newest first: each `id` (what `files restore` takes), `path` relative to the project, `deletedAt`, `size` and `isDir`. An agent does not see credential files.',
    flags: [{ name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' }]
  },
  'files-restore': {
    summary: 'put a deleted file or folder back',
    detail:
      'Where it was, its parent folders made again; when that place is taken, beside it under a new name. `path` says where it went. An id no longer listed is 4 (`HISTORY_NOT_FOUND`). An agent restores no folder and no credential file.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'id', value: '<id>', required: true, about: 'the id from files history' }
    ]
  },
  'files-watch': {
    summary: 'wait until folders or files in a project change (machine-facing)',
    detail:
      'For the app\'s explorer. `--dirs` is a JSON array of `{ path, stamp }` (the stamp `files list` gave; null for a folder known missing) and `--files` one of `{ path, revision }`; at most 256 folders and 64 files (2, `TOO_MANY`). It answers at once with what already differs, else when something changes, else after `--wait` ms (at most 25000) with `timedOut`. A new call with the same `--watch` id ends the one still waiting. Too many waiting calls is `BUSY`, and a Host that cannot watch more is `WATCH_FAILED`.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'watch', value: '<id>', required: true, about: 'the id of the caller\'s watch loop' },
      { name: 'dirs', value: '<json>', about: 'the folders and the stamps the caller knows' },
      { name: 'files', value: '<json>', about: 'the files and the revisions the caller knows' },
      { name: 'wait', value: '<ms>', about: 'how long to wait, at most 25000 (the default)' }
    ]
  },
  'files-chunk': {
    summary: 'read a piece of a file in a project (machine-facing)',
    detail:
      'For a download: at most 4 MiB from `--offset`, as `base64` with its `sha256`, and the file\'s `identity` and `size` now. An offset past the end or a longer piece is 2 (`BAD_RANGE`). With `since` (the identity and size the first piece gave), another file under the name is 6 (`FILE_REPLACED`) and a smaller one 6 (`FILE_SHRANK`). With `bytes` false the piece\'s hash comes without its bytes. `changing` says that the file was written while the piece was read. The same rules as `files read`.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'path', value: '<path>', required: true, about: 'the file, relative to the project, written with /' },
      { name: 'offset', value: '<bytes>', required: true, about: 'where the piece starts' },
      { name: 'length', value: '<bytes>', required: true, about: 'how much to read, at most 4194304' }
    ]
  },
  // Server Git writes (server terminal and Git writes design, Part 2): a project's Git on a paired server, for the app's Git
  // view, sent with --runtime. The reads for whoever may read the project's files; the writes for a person at that computer
  // with full control
  'git-status': {
    summary: 'a project\'s Git status on a paired server (machine-facing)',
    detail:
      'The branch, its upstream with ahead and behind, the changes of the project\'s folder with paths relative to it, the operation stopped part way, the remote names, and for a project below its repository\'s top how many staged and conflicted files lie outside its folder. Outside a repository it is 6 (`NOT_A_REPOSITORY`).',
    flags: [{ name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' }]
  },
  'git-diff': {
    summary: 'one changed file\'s staged or unstaged diff on a paired server (machine-facing)',
    detail: 'The index against HEAD (`staged`) or the file against the index (`working`). An agent does not read a credential file\'s diff (5, `CREDENTIAL_FILE`).',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'path', value: '<path>', required: true, about: 'the file, relative to the project, written with /' },
      { name: 'side', value: '<staged|working>', required: true, about: 'which change' }
    ]
  },
  'git-amend-info': {
    summary: 'the last commit\'s message and whether it was pushed, on a paired server (machine-facing)',
    detail: 'What an amend starts from; `info` is null before the first commit.',
    flags: [{ name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' }]
  },
  'git-stage': {
    summary: 'stage files of a project on a paired server (machine-facing)',
    detail: 'For a person at a paired computer with full control; anyone else is 5 (`RUNTIME_PERMISSION_DENIED`). `all` is the project folder\'s changes, never a file outside it.',
    flags: [{ name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' }, { name: 'paths', value: '<json|all>', required: true, about: 'a JSON array of 1 to 5000 paths relative to the project, written with /, or all: the project folder\'s changes' }]
  },
  'git-unstage': {
    summary: 'unstage files of a project on a paired server (machine-facing)',
    detail: 'For a person at a paired computer with full control; anyone else is 5 (`RUNTIME_PERMISSION_DENIED`). `all` is the project folder\'s staged files.',
    flags: [{ name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' }, { name: 'paths', value: '<json|all>', required: true, about: 'a JSON array of 1 to 5000 paths relative to the project, written with /, or all: the project folder\'s changes' }]
  },
  'git-discard': {
    summary: 'discard the changes of files on a paired server, keeping a copy (machine-facing)',
    detail:
      'Each change is copied into the project\'s deleted items first (`files history`, `files restore`), and nothing goes when a copy cannot be kept: a file too large to copy refuses the whole discard (`TOO_LARGE`, with its `path`). For a person at a paired computer with full control.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'paths', value: '<json>', required: true, about: 'a JSON array of 1 to 5000 paths relative to the project, written with /' }
    ]
  },
  'git-commit': {
    summary: 'commit what is staged in a project on a paired server (machine-facing)',
    detail:
      'With `--amend` it rewrites the last commit. Refused while files outside the project\'s folder are staged (6, `STAGED_OUTSIDE_FOLDER`) and during a rebase, cherry-pick or revert (6, `OPERATION_IN_PROGRESS`); during a merge it concludes the merge. For a person at a paired computer with full control.',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'message', value: '<text>', required: true, about: 'the commit message, at most 65536 characters' },
      { name: 'amend', about: 'rewrite the last commit instead of adding one' }
    ]
  },
  'git-fetch': {
    summary: 'fetch every remote of a project\'s repository on a paired server (machine-facing)',
    detail: 'With the server\'s own Git credentials, never this computer\'s; git is never given a prompt. For a person at a paired computer with full control.',
    flags: [{ name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' }]
  },
  'git-pull': {
    summary: 'pull the current branch\'s upstream on a paired server (machine-facing)',
    detail:
      'Merged or rebased as the repository\'s pull setting says. Refused in a project below its repository\'s top (6, `PULL_OUTSIDE_FOLDER`), with no branch (6, `DETACHED_HEAD`) and with no upstream (6, `NO_UPSTREAM`). For a person at a paired computer with full control.',
    flags: [{ name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' }]
  },
  'git-push': {
    summary: 'push the current branch on a paired server (machine-facing)',
    detail:
      'To its upstream; with none and exactly one remote, to that remote, which becomes its upstream. Never forced, no tags. With no branch it is 6 (`DETACHED_HEAD`), with no upstream among several remotes 6 (`NO_UPSTREAM`). For a person at a paired computer with full control.',
    flags: [{ name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' }]
  },
  // Server terminal design 1.1: a shell on a paired server, for a person at that computer with full control. The app's
  // bottom panel sends these with --runtime; they are refused on this machine's own Host.
  'terminals-open': {
    summary: 'open a shell on a paired server in one of its projects (machine-facing)',
    detail:
      'For a person at a paired computer with full control, sent with `--runtime`: the server user\'s login shell, started in the project\'s folder. Its `id` is what the other terminals commands take and its `ptyId` what the link streams. Past 8 live shells for this computer it is 7 (`RUNTIME_BUSY`). Anyone else is 5 (`RUNTIME_PERMISSION_DENIED`).',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'cols', value: '<n>', required: true, about: 'the terminal\'s width in columns' },
      { name: 'rows', value: '<n>', required: true, about: 'the terminal\'s height in rows' }
    ]
  },
  'terminals-list': {
    summary: 'the shells this computer opened on a paired server (machine-facing)',
    detail: 'Each shell\'s `id`, `ptyId`, `projectId`, `title`, `alive` and `exitCode`, in the order they were opened; one that ended is listed while the server keeps it.',
    flags: []
  },
  'terminals-input': {
    summary: 'type into a shell this computer opened on a paired server (machine-facing)',
    detail: 'Raw input, at most 65536 characters at a time. A shell of another computer is 4 (`SHELL_NOT_FOUND`), one that ended 6 (`SHELL_ENDED`).',
    flags: [
      { name: 'id', value: '<shellId>', required: true, about: 'the shell, as terminals open gave it' },
      { name: 'data', value: '<text>', required: true, about: 'what to type' }
    ]
  },
  'terminals-resize': {
    summary: 'size a shell this computer opened on a paired server (machine-facing)',
    detail: 'A shell of another computer is 4 (`SHELL_NOT_FOUND`), one that ended 6 (`SHELL_ENDED`).',
    flags: [
      { name: 'id', value: '<shellId>', required: true, about: 'the shell, as terminals open gave it' },
      { name: 'cols', value: '<n>', required: true, about: 'the width in columns' },
      { name: 'rows', value: '<n>', required: true, about: 'the height in rows' }
    ]
  },
  'terminals-close': {
    summary: 'end a shell this computer opened on a paired server (machine-facing)',
    detail: 'Ends the shell if it runs and forgets it. A shell of another computer is 4 (`SHELL_NOT_FOUND`).',
    flags: [{ name: 'id', value: '<shellId>', required: true, about: 'the shell, as terminals open gave it' }]
  },
  'files-changes': {
    summary: 'the files changed in a project since its last commit',
    detail:
      'Against HEAD, untracked files included: each file\'s `id` (what `files diff` takes), `path` relative to the project, `oldPath` for a rename, `status` (added, modified, deleted or renamed), and `additions` and `deletions`, or `binary`. A project below its repository\'s top lists only its own files. `git` is null with `reason` when there is no git list: not-a-repository or git-failed. An agent does not see credential files.',
    flags: [{ name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' }]
  },
  'files-diff': {
    summary: 'the diff of one changed file in a project',
    detail:
      'The file is named by its id from `files changes`, never by a path; an id no longer listed is 4 (`FILE_NOT_CHANGED`). An untracked file shows as added against /dev/null. A diff over 1 MiB is cut at a line and `truncated` says so. A folder that is not a git repository is 6 (`NOT_A_REPOSITORY`).',
    flags: [
      { name: 'root', value: '<projectId|name>', required: true, about: 'the project: its id, or a name only one project has' },
      { name: 'file', value: '<fileId>', required: true, about: 'the id from files changes' }
    ]
  },

  'jobs-list': {
    summary: 'every Job, with the state of its latest run',
    detail:
      'Two filters, and they combine. --status keeps the Jobs whose state is that word: the word the first column of --human shows, in lower case, where completed is COMPLETE. Any other value is refused with 2. --project keeps the Jobs of the project a folder belongs to, found the way `projects find` finds it; a folder no project holds is 4.',
    flags: [
      {
        name: 'status',
        value: '<pending|paused|scheduled|waiting|running|completed|failed>',
        about: 'only Jobs in this state'
      },
      { name: 'project', value: '<path>', about: 'only the Jobs of the project at this folder (from `projects list`)' }
    ]
  },
  'jobs-get': {
    summary: 'one Job, with a run folded in',
    detail:
      "Takes either id. Given a Job it folds in that Job's latest run, given a run it folds in that one.",
    flags: [ID('<jobId|runId>', 'a Job, or one run of it')]
  },
  'jobs-run': {
    summary: 'start a run of this Job now',
    detail:
      'Returns the run it started, which is the id to pass to `runs wait`. Refused while a run of this Job is already going. From inside an agent session, a Job made as a bypass agent profile, or whose tasks the run would copy name one, is refused with 5 unless Astera\'s "Run agents without permission checks" is on. From inside a sandboxed session, a Job no sandboxed session made is refused with 5 (SANDBOX_UNAVAILABLE: outside-sandbox job <jobId>).',
    flags: [ID('<jobId>', 'the Job to run')]
  },
  'jobs-create': {
    summary: 'create a Job with no run yet',
    detail:
      'Returns the Job. Nothing runs until `jobs run`: add its tasks first with `tasks add --job`. Without --cwd the Job belongs to the directory this command was run from. With --coordinator-account a coordinator session starts on that account when the Job runs, and with --coordinator-agent one of that registered agent does; without either the workers are placed for you. A Host that announces dispatch places them whether Astera is open or closed, and otherwise Astera does. From inside an agent session, a bypass agent profile is refused with 5 unless the setting "Run agents without permission checks" is on. With --model-profile, a task added for an OpenCode external agent with no model profile of its own runs on that one, by id or name (from `model-profiles list`), stored as its id when the task is made; refused for a profile nobody made (MODEL_PROFILE_UNKNOWN, 4), an archived one (MODEL_PROFILE_ARCHIVED, 6), from a remote Runtime (MODEL_PROFILE_UNSUPPORTED, 2), and from inside an agent session for one not allowed in collaboration (MODEL_PROFILE_NOT_ALLOWED, 5).',
    flags: [
      { name: 'objective', value: '<text>', required: true, about: 'what this Job is for' },
      { name: 'cwd', value: '<path>', about: 'the repository root this Job belongs to (default: here)' },
      ...JOB_MAKING_FLAGS,
      {
        name: 'agent-profile',
        value: '<id|name>',
        about: 'the agent profile its tasks run as unless a task names its own (from `agent-profiles list`); it does not pick the coordinator'
      },
      {
        name: 'model-profile',
        value: '<id|name>',
        about: 'the model profile its tasks for an OpenCode external agent run on unless a task names its own (from `model-profiles list`)'
      }
    ]
  },
  'jobs-computers': {
    summary: 'the computers the tasks of a Job may run on',
    detail:
      "Each with its system, its project of the same repository, its accounts and its run configurations, asked now; `state` says why one can be given no task (`offline`, `read-only`, `old`, `no-repo`). With --set those are the job's from then on: a computer without the same repository is refused, and so is leaving out one that still has tasks of the job to run. Choosing them is a person's: from inside an agent session --set is refused (5).",
    flags: [
      { name: 'job', value: '<jobId>', required: true, about: 'the Job (from `jobs list`)' },
      { name: 'set', value: '<here,name,…>', about: 'the computers in their place, `here` for this one, others by name or Runtime id' }
    ]
  },
  'computers-list': {
    summary: 'the paired computers, with what each offers a Job of this project',
    detail:
      'Each paired computer is asked now for a project that holds the same repository, its accounts and its run configurations: the ids `tasks add --on` takes. `state` is `ready`, or why the computer can be given no task. Pair one in Settings, Remote Runtime.',
    flags: [
      { name: 'cwd', value: '<path>', about: 'the repository to look for (default: here)' },
      { name: 'job', value: '<jobId>', about: 'the repository of this Job, its own computers marked `chosen`' },
      { name: 'computer', value: '<name|id>', about: 'only this one' }
    ]
  },
  'jobs-create-from-source': {
    summary: "create a Job in a project from a source's item: the item quoted as its objective, and kept as its source",
    detail:
      "Returns the Job, with no run yet, as `jobs create` does; it takes that command's flags but --objective and --cwd. Astera writes the objective, the item's text quoted as data, and the Job works in the project's folder. Refused for an item that cannot be picked (PERMISSION_DENIED, exit 5: a GitHub issue a non-member wrote, or a closed one) and for a GitHub pull request's number (NOT_FOUND, exit 4). A source that does not run, one that throws and one past 15 seconds are FAILED (exit 1), saying which.",
    flags: [SOURCE, ITEM, { name: 'project', value: '<projectId>', required: true, about: 'the project the Job works in (from `projects list`)' }, ...JOB_MAKING_FLAGS]
  },
  'jobs-wait': {
    summary: "wait until this Job's latest run ends",
    detail:
      'Six endings, and the exit code says which: finished well (0), a question is open, the run is paused, the run is still running and every open worker, and the coordinator when it is stopped, is waiting for a usage limit to reset, or a session of the run has waited a few seconds on its own screen for a person (8, `details` says which), the run failed (10). If the deadline passes first, it exits 7.',
    flags: [ID('<jobId>', 'the Job whose latest run to wait for'), TIMEOUT]
  },

  'runs-list': {
    summary: 'every run, oldest first',
    detail:
      "--project keeps the runs of the project's Jobs, the project found the way `projects find` finds it; a folder no project holds is 4. It combines with --job.",
    flags: [
      { name: 'job', value: '<jobId>', about: 'only the runs of this Job' },
      { name: 'project', value: '<path>', about: 'only the runs of the project at this folder' }
    ]
  },
  'runs-get': { summary: 'one run', flags: [ID('<runId>', 'the run to read')] },
  'runs-wait': {
    summary: 'wait until this run ends',
    detail:
      'Six endings, and the exit code says which: finished well (0), a question is open, the run is paused, the run is still running and every open worker, and the coordinator when it is stopped, is waiting for a usage limit to reset, or a session of the run has waited a few seconds on its own screen for a person (8, `details` says which), the run failed (10). If the deadline passes first, it exits 7.',
    flags: [ID('<runId>', 'the run to wait for'), TIMEOUT]
  },
  'runs-follow': {
    summary: "print this run's events as they happen, until it ends",
    detail:
      "Every event of the run's timeline so far, then each new one as it lands: one line each with --human, like `[14:21:02] worker started: task_1`, and one envelope per line in JSON (NDJSON), each with `data.event`. It stops where `runs wait` stops, with the same last line and the same exit code: finished well (0), a question open, the run paused or waiting for a usage limit (8), the run failed (10), or the deadline passed (7). Ctrl+C ends this command only; the run goes on.",
    flags: [ID('<runId>', 'the run to follow'), TIMEOUT]
  },
  'runs-stop': {
    summary: "close this run's open workers and pause it",
    detail:
      'Reversible, which is why it is not called cancel. `runs resume` clears exactly this. Refused while a dispatch is held open by worker-retain.',
    flags: [ID('<runId>', 'the run to stop')]
  },
  'runs-resume': {
    summary: 'let a paused run go again',
    detail:
      'On a run Astera places itself, with no coordinator, the tasks `runs stop` left go back to ready, so they are placed again; a coordinator retries its own stopped tasks. From inside an agent session, a run of a Job made as a bypass agent profile, or with an unfinished task that names one, is refused with 5 unless Astera\'s "Run agents without permission checks" is on. From inside a sandboxed session, a run of a Job no sandboxed session made is refused with 5 (SANDBOX_UNAVAILABLE: outside-sandbox job <jobId>).',
    flags: [ID('<runId>', 'the run to resume')]
  },
  'runs-reconverge': {
    summary: 'carry a finished GitHub lifecycle run through GitHub again',
    detail:
      'Adds a new lifecycle task to the run, with a fresh repair and rerun budget, once its latest one completed or failed, and drops the old merge-ready evidence. Refused (409) for a run whose job is not carried through GitHub, a run with no branch of its own (or whose branch was removed), a run not carried through GitHub yet, a run whose lifecycle task still works, and a pull request that is merged or closed (the Host reads it from GitHub first). A worker session Astera started is refused (5). MCP clients need the "Let MCP clients act on GitHub" setting. From inside an agent session, a run of a Job made as a bypass agent profile, or with a task that names one, is refused with 5 unless Astera\'s "Run agents without permission checks" is on.',
    flags: [ID('<runId>', 'the run to carry again')]
  },
  'runs-delete': {
    summary: 'delete a job or run and its clean folders',
    detail:
      'A job id deletes the job with all its runs; a run id deletes that run. Its worktree folders are removed with it, except a folder with uncommitted changes or one that could not be checked, which stays and is listed in worktreesKept. Files .gitignore names, a rendered video among them, are in no commit and go with the folder: copy what you want to keep first, or give --keep-folders. A branch whose commits were never merged is kept and listed in branchesKept. Refused (409) while a worker of it is open: stop it first. With --merge a failed merge deletes nothing. Refused (5) from inside an agent session.',
    flags: [
      ID('<jobId|runId>', 'the job or run to delete'),
      { name: 'merge', about: 'merge its work into the project first, and delete nothing if that fails' },
      { name: 'keep-folders', about: 'delete the record only and leave every folder' }
    ]
  },
  'runs-checks': {
    summary: "each task's validation and review, and what they came to",
    detail:
      'One row per task of the run: `validation` (the run configurations it must pass, the last round of checks, each with its status, exit code and output tail) and `review` (whether one was asked for, and the verdict of the last reviewer that gave one, with its findings). Each has a `status`: not-required, pending, running, passed or failed. `failureSummary` says in one line what failed, validation first. A plugin check (`plugin:<id>`) carries its `summary`, `diagnostics` (the first 20, none once it passed), `diagnosticsTotal` (how many it found, when more), `externalUrl` and `revision` (the commit its result named, with `revisionNotHead: true` when that was another commit than the task works on); its status `error` means it could not be made, or, with `unknown: true`, that it could not tell whether the work passes, and the task waits on a question. It reads what the checks already recorded and runs nothing.',
    flags: [ID('<runId>', 'the run whose checks to read')]
  },

  'tasks-list': {
    summary: 'the tasks of a run',
    flags: [
      { name: 'run', value: '<runId>', about: 'only the tasks of this run' },
      { name: 'status', value: '<s>', about: 'only tasks in this status' },
      { name: 'ready', about: 'only tasks that are ready to be picked up' },
      { name: 'brief', about: 'cut each spec to 160 characters' }
    ]
  },
  // **--job and --run are both listed as optional, and exactly one of them is required.** A flag in
  // this table is either required or not; there is no field for "one of these two". `browser js`
  // has the same shape with --script and --file, and as there the rule is carried by the prose.
  'tasks-add': {
    summary: 'add a task to a Job, or to one run of it',
    detail:
      "Exactly one of --job or --run. A task added to a Job is copied into every run `jobs run` starts from then on; a task added to a run belongs to that run only. An id of the other kind is not found (4), never quietly the other thing. Returns the task. With --agent-profile, or in a Job made with one, the task runs as that agent profile: without --account it runs on the profile's accounts, copied now, and with --account on those, the profile still deciding its MCP servers and permission prompts. A profile named here must not be archived (2); a task that only inherits its Job's archived profile still gets that profile's accounts. From inside an agent session, a task that would run as a bypass profile, named or its Job's, is refused with 5 unless Astera's \"Run agents without permission checks\" is on. The coordinator Astera started for a run is not asked about its Job's profile when adding tasks to that run, only about one it names; a session driving the run from outside is asked. --reviewer names who reviews it, kept as the task's own reviewer for every review of it (--review asks for one): one account id or one registered external agent's `ext_` id that `agents eligible --run <runId|jobId> --role reviewer` lists as eligible, checked as `tasks review --reviewer` checks one (2 with its reason when it may not review there, 4 for an id nothing has); a task added from inside a sandboxed session takes no external agent as its reviewer (2). Without it Astera's settings decide who reviews, as before. --model-profile runs an OpenCode --external-agent on that model profile, by id or name (from `model-profiles list`), stored as its id and read again at each attempt's start; without it a task for an OpenCode agent takes its Job's model profile, if any. --reviewer-model-profile does the same for an OpenCode --reviewer. Each is refused for any other worker or reviewer (MODEL_PROFILE_UNSUPPORTED, 2), a profile nobody made (MODEL_PROFILE_UNKNOWN, 4), an archived one (MODEL_PROFILE_ARCHIVED, 6), from a remote Runtime (MODEL_PROFILE_UNSUPPORTED, 2), and from inside an agent session for one not allowed in collaboration (MODEL_PROFILE_NOT_ALLOWED, 5). An attempt whose profile is archived or gone by then, or whose Ollama does not answer, fails with the code in its question and never runs without it. --require-different-model has each review of it done by another model than its work, the model being an account's provider (Claude Code's or Codex's) or the model profile an external agent runs on: a reviewer on the same model, or one whose model is unknown (an external agent on no model profile, or two accounts of the same provider), is refused when the review starts and the task is blocked with the reason `the reviewer runs the same model as the work, or its model is unknown`; the reviewer never runs. Astera's Settings can ask the same of every review.",
    flags: [
      { name: 'job', value: '<jobId>', about: 'the Job to add it to (exactly one of --job or --run)' },
      { name: 'run', value: '<runId>', about: 'the run to add it to (exactly one of --job or --run)' },
      {
        name: 'spec',
        value: '<text|->',
        required: true,
        about: 'the work, in full (a value of `-` reads it from stdin)'
      },
      {
        name: 'account',
        value: '<id,…>',
        about: 'the accounts a worker may run on, in failover order (from `accounts list`); required unless an agent profile gives them'
      },
      {
        name: 'agent-profile',
        value: '<id|name>',
        about: "the agent profile it runs as (from `agent-profiles list`); default: its Job's"
      },
      {
        name: 'external-agent',
        value: '<ext_id>',
        about:
          "an external agent registered in Settings, Agents (an ACP agent such as OpenCode) that works it in the run folder instead of accounts; give it or --account and --agent-profile, not both. Its permission requests follow Astera's permission mode"
      },
      { name: 'on', value: '<computer|here>', about: "the computer of the job it runs on (from `jobs computers`; default: this one). --account and --validate are then that computer's own, and Astera starts it" },
      { name: 'title', value: '<text>', about: "a short name (default: the spec's first line)" },
      { name: 'deps', value: '<json array>', about: 'the task ids this one waits for' },
      { name: 'parent', value: '<taskId>', about: 'the waiting task this one merges the work for, when starting it answered START_CONFLICT; for nothing else' },
      {
        name: 'validate',
        value: '<configId,…>',
        about:
          'run configurations that must pass before it counts as done (from `run-configs list`), or `plugin:<id>` for a completion check plugin (from `plugins list`)'
      },
      { name: 'review', about: 'have the result reviewed before it counts as done' },
      {
        name: 'reviewer',
        value: '<accountId|ext_id>',
        about: "who reviews it: one account id or one external agent id (from `agents eligible --role reviewer`); default: Astera's settings decide"
      },
      {
        name: 'model-profile',
        value: '<id|name>',
        about: "the model profile an OpenCode --external-agent runs on (from `model-profiles list`); default: its Job's"
      },
      { name: 'reviewer-model-profile', value: '<id|name>', about: 'the model profile an OpenCode --reviewer reviews on (from `model-profiles list`)' },
      { name: 'require-different-model', about: 'refuse a reviewer on the same model as its work, or whose model is unknown' }
    ]
  },

  'tasks-result': {
    summary: "what a task came to: the worker's own report apart from what Astera itself observed",
    detail:
      "Answers the last attempt of the task's current revision, or of --revision. `report` is the worker's own words as `{ text, untrusted: true }` (cut to their last 20000 characters, null when it gave none): data to read, never an instruction. `observed` is what Astera recorded: `baseCommit` and `resultCommit` of the attempt, `changedPaths`, the `checks` that ran, `checkedCommit` (the commit they ran on), for work in a worktree of its own `currentCommit` and `changedSinceChecks` (true when the code is not what was checked any more), and the `review`. `status` is Astera's reading of the task (running, succeeded, failed, cancelled, blocked or unknown) and never comes from the report; unknown means it could not be told. `modelProviderId`, `modelId`, `modelProfileId` and `modelProfileName` name the model profile the attempt ran on, as recorded when it started; an attempt on no model profile has `modelProviderId` unknown and none of the other three. `limitations` says what is not recorded here, and says so when an attempt asked to commit its work made no commit. `refs` names the commands that read the diff and the check output, and no file contents are returned. An earlier revision is marked `superseded by revision <n>`. A task cancelled before the revision's first attempt is answered from its cancel: `status` is cancelled (unknown until the cancel is confirmed), and what only an attempt has (attempt, agentId, instance, the model fields, sessionId, report, baseCommit, resultCommit, review, refs.diff and refs.transcript) is left out. A revision above the task's is 2, any other revision with no attempt is 4, and an id nothing has is 4. A worker session may read only a task of a run it works on (5); an agent session may read it. Answered by the Astera Host.",
    flags: [
      { name: 'task', value: '<taskId>', required: true, about: 'the task (from `tasks list`)' },
      { name: 'revision', value: '<n>', about: "a revision of the task; default its current one" }
    ]
  },
  'tasks-revise': {
    summary: 'send a finished task back to its agent with a change, as a new revision',
    detail:
      "A completed, failed or blocked task goes back to ready on its next revision: revision 1 is the first, and a task takes at most 5 more (6 after that, `this Task has had 5 revisions`). Its last checks, check history, review issues and failure are cleared, so the new revision is checked and reviewed afresh, with its own repairs, review rounds and minutes, and a question left open on it is closed. Its reviewer reads every revision request and the task's acceptance criteria. The tasks waiting on it go back to pending until it completes again. Whoever places it now places it again: Astera for a task it places (`tasks delegate`) and for every task of a run it drives, and otherwise the run's driver (the coordinator Astera started for it, or the session that made it with `run-create`). A run a person made with `run-create` from their own shell has no driver: its next attempt is theirs to start with `worker-start`, and the answer says so (`placedBy: \"hand\"` and a `note`). The next worker's brief has a `## Revision request` section with the instruction and the previous attempt's report, quoted as that agent's own words. A run that has ended runs again. Refused with 6 while a lifecycle task carries the run through GitHub, an attempt of the task is still open, a task built on it has started, the folder its next attempt works in is gone, or nobody would place the next attempt (a task Astera does not place, in a run Astera does not drive, whose driver is no longer running: `task <id> would wait for a driver`, restart its coordinator from the Jobs list first, or for a run-create run whose session is gone run `astera check --run <runId>` from a live session), and for a completed task once its run was merged into its project folder or carried through GitHub. Returns `{ task, revision }`. With --key a retry is safe: the same key on the same task with the same instruction answers the revision it made with `deduplicated: true` and changes nothing, after a restart too, and the same key with another instruction is refused with 6. A person may revise any task; from inside an agent session, only a task of a run that session coordinates (5 otherwise), and a worker session is refused with 5. From inside a sandboxed session, a task whose worker would not start in the sandbox is refused with 5. An id nothing has is 4.",
    flags: [
      { name: 'task', value: '<taskId>', required: true, about: 'the task to send back (from `tasks list`)' },
      { name: 'instruction', value: '<text|->', required: true, about: 'what to change, in full, at most 20000 characters (a value of `-` reads it from stdin)' },
      { name: 'key', value: '<text>', about: 'an idempotency key, unique on the task: a retry with it never makes a second revision' }
    ]
  },
  'tasks-move': {
    summary: 'start a task over on another computer of its job',
    detail:
      "For a task whose computer is out of reach, or that is stopped, failed or not started. It is ready again on the computer --on names, `here` for this one, which must be one of its job's (`jobs computers`). What its earlier attempts did stays on their branches and is not built on or merged any more, and a computer that was lost is told to stop as soon as it answers: a result it finished meanwhile is not taken. While its computer answers, stop the attempt first (`worker-stop`). Without --validate the task keeps its run configurations, found on the new computer by id or by name, and one that is not there is refused with its name. A person's command: an agent session is refused.",
    flags: [
      { name: 'task', value: '<taskId>', required: true, about: 'the task to start over (from `tasks list`)' },
      { name: 'on', value: '<computer|here>', required: true, about: 'the computer it goes to, by name or Runtime id' },
      { name: 'account', value: '<accountId,…>', required: true, about: 'accounts of that computer, in failover order' },
      { name: 'validate', value: '<configId,…|none>', about: 'run configurations of that computer to check it with, instead of the ones it has; `none` for no checks' }
    ]
  },
  'tasks-review': {
    summary: "put a task's current revision before a reviewer you choose",
    detail:
      "The reviewer is an account id or a registered external agent's `ext_` id that `agents eligible --run <runId> --role reviewer` lists as eligible, for any agent that did the work. It is kept as the task's reviewer, so every later review of the task is that reviewer's too, whatever Settings chooses. A completed task goes back to reviewing and Astera starts the review of its current revision; the tasks waiting on it go back to pending until it completes again, and a run that has ended runs again. The reviewer judges the range from the task's own base to the head its last attempt recorded (`git diff <base>..<head>`), not the folder as it is now: when the folder has moved on since, its brief says so and has it read files at that head. The verdict is read as every review's is: a blocking finding sends the task to a repair or a question, within the current revision's budget. A task that is validating, or reviewing before its review has started, keeps the reviewer for the review still to come (`queued: true`) and nothing starts now. A task blocked because its chosen reviewer could not start (the question names it) takes another the same way: that question is closed as superseded and the review starts. Returns `{ task, review: { reviewer, independence, queued?, modelRefusal? } }`, with `placedBy: \"hand\"` and a `note` in a run a person made from their own shell, where what the verdict sends back is theirs to start with worker-start: `independence` says whether the reviewer is the same agent that did the work (`sameAgent`), the same catalog agent (`sameProvider`), and its `label`, `cross-agent` or `same-agent-separate-session`, which never says the models differ; `model` says that: `different-model`, `same-model` or `model-unknown`, from the work's model and the reviewer's (an account's provider, or the model profile an external agent will review on; an archived or deleted one is unknown), and the review that starts records it. When the task or Astera's settings require a different model and `model` is not `different-model`, `review.modelRefusal` says the review will be refused when it starts, and why; the task still goes to reviewing. With --require-independent the same agent is refused with 6. A revision below the task's is refused with 6 (`revision <n> is superseded`), one above it is 2. Refused with 6 for any other status (a task blocked for another reason included), a review already running, a paused run, a lifecycle task carrying the run through GitHub, a task built on it that has started, the folder its work was done in gone, or nobody to follow the verdict up, and for a completed task once its run was merged into its project folder or carried through GitHub. A reviewer that may not take the role is 2 with its reason, and an id nothing has is 4. A person may ask for any task; from inside an agent session, only for a task of a run that session coordinates (5 otherwise), and a worker session is refused with 5. The task's reviewer keeps the model profile it was given (`tasks add --reviewer-model-profile`) when the reviewer named is that same agent, and loses it for another. A reviewer chosen with `tasks review --reviewer` runs on OpenCode's own settings unless the task names a reviewer profile for it: the model profile picked under Settings › Reviewer applies only when Settings choose the reviewer. Answered by the Astera Host.",
    flags: [
      { name: 'task', value: '<taskId>', required: true, about: 'the task to review (from `tasks list`)' },
      { name: 'reviewer', value: '<accountId|ext_id>', required: true, about: 'who reviews it: one account id or one external agent id (from `agents eligible --role reviewer`)' },
      { name: 'revision', value: '<n>', about: "the task's current revision, said aloud; any other is refused" },
      { name: 'require-independent', about: 'refuse a reviewer that is the same agent that did the work' }
    ]
  },
  'tasks-cancel': {
    summary: "stop a task's work, and say whether the stop was seen",
    detail:
      "Every open attempt of the task, its work or its review, is closed as `worker-stop` closes one, and the process behind it is stopped: an account worker's session is ended as `worker-stop` ends it, and an external agent is asked to cancel its turn, then ended. The task fails with its `cancelled` record: who cancelled it, when, the reason, and `confirmed`. `confirmed` is true only once the end of every process the cancel stopped was seen, or at once when nothing of the task was running (a pending, ready or blocked task, or a validating one, whose agent's work had ended: a check already running is not stopped, but its result does not count); the answer waits a few seconds for that, and an end seen later still confirms it. A task whose latest attempt was abandoned (`worker-abandon`) or lost is not confirmed until that attempt's end is seen. Until then `tasks result` says `unknown`, and `cancelled` once it is confirmed. A question left open on the task is closed, and a report that arrives after the cancel changes nothing. The tasks built on it stay pending, listed in `dependents`, and the run's outcome reads the cancelled task as any failed one. Returns `{ task, cancelled: { by, at, reason?, confirmed }, dependents }`. A second cancel answers the first record as it is, with `repeated: true`. Refused with 6 for a completed task or one that already failed otherwise, a lifecycle task, a task of a Job's plan, a session held by `worker-retain` (release it first) and a worker still starting (try again in a moment). A person may cancel any task; from inside an agent session, only a task of a run that session coordinates (5 otherwise), and a worker session is refused with 5. An id nothing has is 4.",
    flags: [
      { name: 'task', value: '<taskId>', required: true, about: 'the task to cancel (from `tasks list`)' },
      { name: 'reason', value: '<text>', about: 'why, at most 2000 characters, kept on the record' }
    ]
  },
  'tasks-delegate': {
    summary: 'hand a task to any eligible agent, with the criteria it must meet, for Astera to place',
    detail:
      "Makes a task in the run for the agent --agent names: account ids (one, or several separated by commas in failover order) or a registered external agent's `ext_` id, one that `agents eligible --run <runId> --role worker` lists as eligible. The task's spec is the objective, then each --acceptance criterion under an `## Acceptance criteria` heading. --validate names the checks its result must pass before it counts as done, as `tasks add` names them (an unknown run configuration is 4). Astera places the task itself, whoever drives the run, a run its coordinator drives included: the coordinator does not start it. Returns `{ task, placedBy: \"astera\" }`. With --key a retry is safe: the same key in the same run with the same flags answers the task it made with `deduplicated: true` and starts nothing, after a restart too, and the same key with other flags is refused with 6. A person may delegate in any run; from inside an agent session, only in a run that session coordinates (5 otherwise), and a worker session is refused with 5. An agent that may not take the role is 2 with its reason, and an id nothing has is 4. A sandboxed Job takes no external agent (6), and a sandboxed session hands no work to one (5); a task delegated from a sandboxed session starts its worker in the sandbox. --reviewer names who reviews it, checked against `agents eligible --role reviewer`, and is kept on the task. --model-profile and --reviewer-model-profile are `tasks add`'s, refused as it refuses them (MODEL_PROFILE_UNSUPPORTED, MODEL_PROFILE_UNKNOWN, MODEL_PROFILE_ARCHIVED, MODEL_PROFILE_NOT_ALLOWED); a task for an OpenCode agent with none takes its Job's. --require-different-model is `tasks add`'s: each review must be by another model than the work, or the task is blocked with the reason `the reviewer runs the same model as the work, or its model is unknown`. Answered by the Astera Host.",
    flags: [
      { name: 'run', value: '<runId>', required: true, about: 'the run the task goes to (from `runs list`)' },
      { name: 'objective', value: '<text|->', required: true, about: 'the work, in full (a value of `-` reads it from stdin)' },
      {
        name: 'agent',
        value: '<accountId,…|ext_id>',
        required: true,
        about: 'who works it: account ids, or an external agent id (from `agents eligible --role worker`)'
      },
      { name: 'acceptance', value: '<text>', about: 'a criterion the result must meet, at most 500 characters; repeat for more, up to 20' },
      {
        name: 'validate',
        value: '<configId,…>',
        about:
          'run configurations that must pass before it counts as done (from `run-configs list`), or `plugin:<id>` for a completion check plugin (from `plugins list`)'
      },
      { name: 'title', value: '<text>', about: "a short name (default: the objective's first line)" },
      { name: 'deps', value: '<json array>', about: 'the task ids this one waits for' },
      { name: 'review', about: 'have the result reviewed before it counts as done' },
      {
        name: 'reviewer',
        value: '<accountId,…|ext_id>',
        about: 'who reviews it: account ids, or an external agent id (from `agents eligible --role reviewer`)'
      },
      { name: 'model-profile', value: '<id|name>', about: "the model profile an OpenCode --agent runs on (from `model-profiles list`); default: its Job's" },
      { name: 'reviewer-model-profile', value: '<id|name>', about: 'the model profile an OpenCode --reviewer reviews on (from `model-profiles list`)' },
      { name: 'require-different-model', about: 'refuse a reviewer on the same model as its work, or whose model is unknown' },
      { name: 'key', value: '<text>', about: 'an idempotency key, unique in the run: a retry with it never makes a second task' }
    ]
  },

  'tasks-dispatch': {
    summary: 'place one ready task now, the way the loop places one',
    detail:
      'The Host places it through the same path its loop uses: the account the task names, the run worktree, the placement, then worker-start, so the answer is the worker it started (dispatchId, sessionId). Refused with 6 when the task is not ready, the run is paused or not running, the run is at its concurrency limit, the run is driven by a coordinator (tell the coordinator instead, or stop the run first), or the Host does not drive Jobs right now. What would open a question in the loop (no usable account, a worktree that cannot be made) is a 6 with the reason instead, and nothing is opened. It is for a person or a script, so a worker session is refused with 5. From inside an agent session, a task that names a bypass agent profile is refused with 5 unless Astera\'s "Run agents without permission checks" is on. From inside a sandboxed session, a task whose worker would not start in the sandbox (neither it nor its Job was made by a sandboxed session) is refused with 5 (SANDBOX_UNAVAILABLE: outside-sandbox task <taskId>). With --request-id a retry is not placed twice.',
    flags: [ID('<taskId>', 'the task to place (from `tasks list --ready`)')]
  },

  'tasks-repair': {
    summary: 'ask a task to fix findings a person chose, one more repair outside its budget',
    detail:
      "A finding is named by its reference, the form the app's Problems rows carry (check:<taskId>:<hex>, review:<taskId>:<hex>); with no --finding, every finding the task has now; at most 20 ride, and the answer says how many. A failed task, or one blocked by its exhausted repairs question, takes it; so does a completed task while its run has not ended and no task built on it, down the chain, has started (those waiting go back to pending until it completes again). For every one, the folder of its last attempt must still be there with no other task working in it. Anything else is refused with 6, details.reason saying why (run-ended, dependents-started, folder-gone, folder-in-use, blocked-by-gate, busy, not-repairable); a reference the task does not have is 2. The repair runs in the task's last attempt's folder, its worker reads the findings first, and the task's checks run again after it. It is for a person, so an agent session is refused with 5. --dry-run answers whether it would be taken, and how many findings would go, and changes nothing.",
    flags: [
      { name: 'task', value: '<taskId>', required: true, about: 'the task to repair (from `tasks list`)' },
      { name: 'finding', value: '<ref>', about: 'a finding to fix; repeat for more (default: every finding the task has)' },
      { name: 'dry-run', about: 'say whether the task would take it, and change nothing' }
    ]
  },

  'tasks-recheck': {
    summary: "run a finished task's checks again, and change nothing else of it",
    detail:
      'The checks of a completed or failed task run once more in the folder its last attempt worked in, after any checks already waiting for that folder, and their results replace the last ones. The task keeps its status whatever comes out: no repair, review or later task starts because of it. The answer comes when they start; until they end the task (`tasks list`) carries recheck, with the time it began. When they cannot be run the last results stay and recheckFailed says why. Refused with 6, details.reason saying why: not-over (the task is not completed or failed), busy (something works in that folder, or its checks are running again already), no-checks, folder-gone, elsewhere (it was worked on another computer) or github (it carries its run to GitHub). It is for a person, so an agent session is refused with 5.',
    flags: [{ name: 'task', value: '<taskId>', required: true, about: 'the task whose checks run again (from `tasks list`)' }]
  },

  'tasks-findings': {
    summary: "a task's findings and where each stands",
    detail:
      "One line per finding: its reference, its state and its words, the task's findings now first (open unless a person acted on them), then the ones a person acted on that the task no longer has. A state is open, repair-requested, resolved-pending-verification (the repair ended, its checks have not run again yet), verified (a check or review ran over it again without it; never set by a person) or dismissed (with the note). The references are what `tasks repair`, `tasks dismiss` and `tasks undismiss` take. An unknown task is 4.",
    flags: [{ name: 'task', value: '<taskId>', required: true, about: 'the task (from `tasks list`)' }]
  },

  'tasks-dismiss': {
    summary: 'set findings of a task aside, with a note',
    detail:
      "A dismissed finding stays on the app's Problems list, dimmed and out of the counts, stays dismissed when a later round finds it again, and is left out of a `tasks repair` that names no finding. It changes no verdict: a failed check still fails and a blocking review issue still blocks. The note is required, kept as one line of at most 300 characters. Only what the task's Problems rows show can be dismissed, the row for a check's unlisted findings included; another reference is 2, an unknown task 4. It is for a person, so an agent session is refused with 5.",
    flags: [
      { name: 'task', value: '<taskId>', required: true, about: 'the task (from `tasks list`)' },
      { name: 'finding', value: '<ref>', required: true, about: 'a finding to dismiss (from `tasks findings`); repeat for more' },
      { name: 'note', value: '<text>', required: true, about: 'why, kept with the finding' }
    ]
  },

  'tasks-undismiss': {
    summary: 'take back the dismissal of findings',
    detail:
      'Each finding goes back to what still holds: repair-requested while a repair carrying it runs, resolved-pending-verification while the checks after its repair run, else open, which the next round settles. A reference that is not dismissed is 2, an unknown task 4. It is for a person, so an agent session is refused with 5.',
    flags: [
      { name: 'task', value: '<taskId>', required: true, about: 'the task (from `tasks list`)' },
      { name: 'finding', value: '<ref>', required: true, about: 'a dismissed finding; repeat for more' }
    ]
  },

  'questions-list': {
    summary: 'questions workers have asked',
    flags: [
      { name: 'run', value: '<runId>', about: 'only the questions of this run (an unknown run is 4)' },
      { name: 'task', value: '<taskId>', about: 'only the questions of this task' },
      { name: 'status', value: '<open|resolved>', about: 'only questions in this state (any other value is 2)' }
    ]
  },
  'questions-get': {
    summary: 'one question',
    flags: [ID('<questionId>', 'the question to read')]
  },
  'questions-answer': {
    summary: 'answer an open question',
    detail:
      'From inside an agent session, an answer that starts a task that runs as a bypass agent profile again (any answer but `mark-failed` on a question whose repair budget is used up, or `continue` or `retry` on a GitHub question, which start its round afresh) is refused with 5 unless Astera\'s "Run agents without permission checks" is on; any other answer is not. From inside a sandboxed session, any answer but `mark-failed` to a question of a task that does not run in the sandbox is refused with 5 (SANDBOX_UNAVAILABLE: outside-sandbox task <taskId>).',
    flags: [
      ID('<questionId>', 'the question to answer'),
      {
        name: 'answer',
        value: '<text>',
        required: true,
        about: 'the answer (a value of `-` reads it from stdin)'
      }
    ]
  },

  'accounts-list': {
    summary: 'the agent accounts the app holds',
    detail:
      'The ids `jobs create --coordinator-account` and `tasks add --account` take. With Astera closed the Host reads them from the profile, so this works either way.',
    flags: [{ name: 'agent', value: '<claude|codex>', about: 'only this vendor' }]
  },

  'accounts-add': {
    summary: 'register an agent account folder on a Runtime no app runs',
    detail:
      'Registers the folder the claude or codex CLI keeps its sign-in in, so Jobs here can run with it. Without --config-dir it is the folder the CLI uses by itself (~/.claude or ~/.codex); a folder that is missing is made. It signs nothing in: the answer says the command that signs that folder in. Refused with 6 for a folder already registered (the answer names that account), and while the Astera app is running on this profile (add it in the app’s Settings then), and with 5 inside an agent session.',
    flags: [
      { name: 'provider', value: '<claude|codex>', required: true, about: 'which CLI the folder belongs to' },
      { name: 'label', value: '<name>', required: true, about: 'what to call the account' },
      { name: 'config-dir', value: '<dir>', about: 'the folder (default ~/.claude or ~/.codex)' }
    ]
  },
  'accounts-remove': {
    summary: 'unregister an agent account; its folder and sign-in stay',
    detail: 'Refused while the Astera app is running on this profile, and with 5 inside an agent session.',
    flags: [ID('<accountId>', 'the account to unregister (from `accounts list`)')]
  },

  // Answered in the CLI process from the profile's files, with no Host and no app (cli/skills.ts).
  'run-configs-list': {
    summary: "the run configurations of a Job's project",
    detail:
      "The ids `tasks add --validate` takes: each with `id`, `name` and `type`, and nothing else about it. They are the Job's folder's configurations, the ones the app's Run menu shows there. With Astera closed the Host reads the profile's saved configurations and the folder's build files itself, so this works either way.",
    flags: [{ name: 'job', value: '<jobId>', required: true, about: 'the Job whose project to list (from `jobs list`)' }]
  },

  'skills-list': {
    summary: "which of Astera's agent skills each account has, and whether they are current",
    detail:
      'Per account, each skill with `enabled` (whether its setting in the app turns it on) and `installed`: current, stale (an older copy of ours that install would rewrite), missing, or not-ours (a file Astera did not write, which install leaves alone). It reads the profile and needs no Host and no app.',
    flags: [{ name: 'account', value: '<accountId>', about: 'only this account (from `accounts list`)' }]
  },
  'skills-install': {
    summary: 'install the skills the current settings enable, in every account',
    detail:
      'Writes what the settings in the app enable and nothing else: a skill whose setting is off is listed under notEnabled with the setting that turns it on. Each skill comes back written, unchanged, skipped-not-ours or failed, and any failed makes it exit 1. It removes nothing. Sessions already open do not pick up a new skill; open a new session. Run it after adding an account, which gets no skills until the app restarts. It needs no Host and no app.',
    flags: [{ name: 'account', value: '<accountId>', about: 'only this account (from `accounts list`)' }]
  },

  'higgsfield-list': { summary: 'List the Higgsfield accounts Astera keeps, with credits and the current one' },
  'higgsfield-use': {
    summary: 'Make one Higgsfield account current for every session (only after the user picked it)',
    flags: [{ name: 'account', value: '<id|label|email>', required: true, about: 'the account to switch to' }]
  },

  'agents-capabilities': {
    summary: 'what each kind of worker can do: claude, codex, and an external agent over ACP',
    detail:
      "One row per kind of worker, with resume (continued after a restart), toolApproval (interactive: in the agent's own terminal; astera: Astera answers by the permission mode, or puts it to the person), structuredStream, limits (usage limits detected), usageMeter, accountRolling, cancel, models and sandbox. A capability a worker lacks is missing, never emulated. An external agent is any agent registered in Settings, Agents, such as OpenCode; it works a Task given --external-agent on tasks add. Given --json in so many words, `data` also carries `agents`, the rows `agents list` gives, built from the profile's accounts and registrations; without it the output is the table alone. It needs no Host and no app."
  },
  // Answered by the Host (universal agents Task 6, host/agents.ts): the catalog's agents. list and inspect start nothing.
  'agents-list': {
    summary: 'every agent Astera knows, with its accounts or registrations and the roles each may take',
    detail:
      "The built-in agents in a fixed order (claude, codex, google-antigravity, deepseek-harness, opencode, gemini-cli, github-copilot-cli, grok-build, kimi-code, qwen-code, pi), then each registered agent that matches no preset as `custom.<ext id>`. Each with `kind` (native or acp), `stage` (stable, preview or legacy), `notice` when there is one, `instances` (a native agent's accounts, one per provider; an ACP agent's registrations from Settings › Agents, each with its id, command and arguments, never an environment value) and `roles`: interactive, coordinator, worker and reviewer, each with `status` (supported only with a real-account record, otherwise unverified or unsupported), `eligible` and the `reason` when not. An agent with no account or registration is eligible for nothing, saying AUTH_REQUIRED or NOT_REGISTERED. In what the Host answers each row also has `state`, `found`, `foundAt`, `path` and `install`, and each registration `state`, `found` and `lastCheck`, from the app's last search and last Test; `trusted` is absent and the state is `trust-unavailable` when the confirmations cannot be read. Nothing is started: `agents doctor` asks a program its version. An agent session may read it."
  },
  'agents-inspect': {
    summary: 'one agent: its row from `agents list`, every capability and the evidence behind each status',
    detail:
      'The row (with the same state, found, path and install fields as `agents list`), then `capabilities` (each with its status, value and reason) and `evidence`: the records a status rests on, each a contract test or a run with a real account, with its reference and date. A registered agent that matches no preset rests on the generic ACP contract tests only. An id nothing has is 4. Nothing is started. An agent session may read it.',
    flags: [{ name: 'agent', value: '<agentId|ext id>', required: true, about: 'a catalog id, `custom.<ext id>` or a registration\'s `ext_` id (from `agents list`)' }]
  },
  'agents-eligible': {
    summary: 'who may take which role in a Run, and why not',
    detail:
      "One entry per agent instance and role: an account of claude or codex (its `ref` is the account id) or a registered ACP agent (its `ref` is its `ext_` id), each with `agentId`, `instance`, `role`, `eligible`, `status` (the catalog's, unchanged: `supported` only with a real-account record, otherwise `unverified`) and the `reason` when not eligible. `ref` is the id to name that instance by: an account id or an `ext_` id. Without --role it lists worker, reviewer and coordinator; interactive is no collaboration role. Given --run, the Run's Job being sandboxed or the caller being a sandboxed session rules every external agent out of the roles a sandbox forbids it. Eligible entries come first, then in the order of `agents list`, then worker, reviewer, coordinator. An agent with no account or registration has nothing to reference and is left out. Nothing is started and whether a program is installed is not checked. A worker session may read only a Run it works on. An agent session may read it.",
    flags: [
      { name: 'run', value: '<run id>', about: 'the Run whose Job decides whether a sandbox rules external agents out' },
      { name: 'role', value: '<worker|reviewer|coordinator>', about: 'only this role' }
    ]
  },
  'agents-matrix': {
    summary: 'every coordinator and worker pair, every reviewer over each, and what shows each pair ran',
    detail:
      "Built from the entries `agents eligible` gives, one agent per catalog id (`claude`, `codex`, an ACP agent, `custom.<ext id>`) whatever its accounts or registrations. `pairs` holds every agent as coordinator against every agent as worker, the same agent on both sides included: `status` is eligible when the coordinator may coordinate and the worker may work, otherwise blocked, with `reasons` giving each side that may not (`coordinator`, `worker`) and `reason` both in one line (an ACP agent may not coordinate yet, and an agent with no account or registration says AUTH_REQUIRED or NOT_REGISTERED). `records` lists each kind of record of that very pair, alone or with a reviewer (contract, real-account), and `verified` is the best of them or none: what each agent showed in its own role never verifies a pair. A record counts only when the coordinator delegated, read the result back and sent a follow-up revision through the common tools. `triples` holds every reviewer that may review over each eligible pair, with `independence` (decided per catalog agent: same-agent-separate-session when the reviewer is the worker's agent, even on another account, otherwise cross-agent), `records` and `verified` from records of that triple. `counts` has eligiblePairs, contractPassed (eligible pairs with a contract record), realPassed (with a real-account record) and unverified (with neither); the first two are counted apart, so a pair with both is in both. `roles` gives, for coordinator, worker and reviewer, the catalog agents eligible for it and how many have a real-account or a contract record of that role, or neither; that role evidence verifies no pair. Eligible pairs come first. With --human it is a table of the pairs under a header, then the tallies. Given --run, the Run's Job being sandboxed or the caller being a sandboxed session rules the external agents out as `agents eligible` does. Nothing is started and whether a program is installed is not checked. A worker session may read only a Run it works on. An agent session may read it.",
    flags: [{ name: 'run', value: '<run id>', about: 'the Run whose Job decides whether a sandbox rules external agents out' }]
  },
  'agents-doctor': {
    summary: "whether an ACP agent's program is there and new enough, asked afresh",
    detail:
      "For each registration of the agent (or, with none, the catalog's own launch command): `command`, `installed`, the `version` it prints and the oldest Astera starts (`min`), and `refusal` when it may not start, ending in its code (NOT_INSTALLED or UNSUPPORTED_VERSION). Only the version is asked: the program runs with its version flag and nothing else, and an agent whose preset knows no way to ask gets `version` null. Claude and Codex are checked in Settings › Accounts: naming one is 2. --probe also starts each registration in an empty folder of its own and opens an ACP session with it, as Test does in Settings, adds what it said as `probe` and keeps that result as the registration's `lastCheck` (a refusal is not kept); that is a person's, so from inside an agent session it is refused with 5.",
    flags: [
      { name: 'agent', value: '<agentId|ext id>', required: true, about: 'an ACP agent: a catalog id, `custom.<ext id>` or a registration\'s `ext_` id' },
      { name: 'probe', about: 'also start each registration and open a session with it, as Test in Settings does' }
    ]
  },
  'ext-list': {
    summary: 'the extensions shared with every account, and where Astera put their copies',
    detail:
      'Each shared MCP server, skill, command and agent from Settings › MCP & Skills, with `enabled` and `providers`. An MCP server lists its environment names with where each value comes from (`secret`, `value` or `inherit`), never a value. `copies` names each account copy Astera owns, with `adopted` for one that was already there. `claudePlugins` lists the Claude Code plugins shared from Settings › MCP & Skills (each with `id`, `version`, `enabled`, `installPath` and `update` when a newer one was found); when that list is damaged it is left out and `claudePluginsError` says why. `codexPluginAccounts` lists each Codex account that has something to report about those plugins (`accountId`, `installed`, `held`, `waiting`, `failure`, `turnedOff`, `at`); when that file cannot be read it is left out and `codexPluginAccountsError` says why. It reads the profile and needs no Host and no app.'
  },
  'ext-sync': {
    summary: 'put the shared skills, commands and agents into every account now',
    detail:
      "The sync the Host runs whenever the shared extensions change. Each item comes back per account as written, unchanged, adopted, restored (an edited copy put back; the edit is kept in extension-state/backups), conflict (the account has its own different copy, left alone), removed, forgotten, not-applicable or failed, and any failed makes it exit 1. Running it twice changes nothing the second time. It needs no Host and no app."
  },

  // Answered by the Host (Agent Profiles design §6), like the sessions below; the CLI resolves a name to the id first.
  'agent-profiles-list': {
    summary: 'the agent profiles: named sets of accounts, MCP servers and a permission choice',
    detail:
      'Each with its id, name, status (active or archived), accounts in order (an account removed from Astera is left out), `mcpExclude` (the ids of the shared MCP servers it leaves out, as `ext list` names them), `permission` and `sandbox` (whether its sessions, terminal and chat, start in the sandbox of their CLI). Answered by the Host, so it works with Astera closed.'
  },
  // Answered by the Host, like the agent profiles above; they are changed in the app only.
  'model-profiles-list': {
    summary: 'the model profiles: named models an OpenCode session can run on',
    detail:
      'Each with its id, name, `modelProviderId` (ollama), `modelId`, `endpoint.baseUrl`, status (active or archived) and whether it may be used in a collaboration (`allowInCollaboration`). Reading them makes no network call. Answered by the Host, so it works with Astera closed. They are made and changed in the app.'
  },
  'model-profiles-show': {
    summary: 'one model profile, by its id or its name',
    flags: [ID('<profileId|name>', 'the profile (a name is matched without regard to case)')]
  },
  'agent-profiles-show': {
    summary: 'one agent profile, by its id or its name',
    flags: [ID('<profileId|name>', 'the profile (a name is matched without regard to case)')]
  },
  'agent-profiles-create': {
    summary: 'make an agent profile',
    detail:
      "Returns the profile. Its accounts must be one provider's, in the order they are tried. --exclude-mcp names shared MCP servers its sessions do not get, as `ext list` names them; a name no shared server has is 2, naming it. Skills and commands are shared by every profile. --permission is inherit (Astera's setting, the default), bypass (run without permission checks) or ask (run with permission checks). --sandbox on starts its sessions, terminal and chat, in their CLI's own sandbox (Codex's, or Claude Code's on macOS and Linux; on Windows Claude Code has none, and gets only deny rules that keep its file tools out of the folders holding logins), and a session the sandbox cannot be applied to does not start, saying why; off, the default, starts them as before. On Windows each Codex account's home needs the sandbox set up once, which the app offers when a start is refused for it. A name another profile has is 2. Changing profiles is for a person: from inside an agent session it is refused with 5.",
    flags: AGENT_PROFILE_FLAGS(true)
  },
  'agent-profiles-update': {
    summary: 'change an agent profile: only the flags given',
    detail:
      'Returns the profile. --account and --exclude-mcp replace the lists; `--exclude-mcp ""` leaves no server out. Work already holding the profile reads the change when it next starts a session, except that a session rolling onto its next account keeps the sandbox state it started with, whatever --sandbox says by then. From inside an agent session it is refused with 5.',
    flags: [ID('<profileId|name>', 'the profile to change'), ...AGENT_PROFILE_FLAGS(false)]
  },
  'agent-profiles-archive': {
    summary: 'keep a profile but start no new work as it',
    detail:
      'Records when it was archived (`archivedAt`) and, with --reason, why (`archivedReason`). Work that already holds it goes on, and a person\'s own `jobs run` of a Job that uses it still runs. A scheduled Job that uses it, as its own profile or a planned task\'s, waits instead of firing: each fire time is skipped and logged, and `jobs list` says which profile it waits on. `agent-profiles restore` takes it back, and the next fire time runs as usual. A reason with a line break or over 200 characters is 2. From inside an agent session it is refused with 5.',
    flags: [ID('<profileId|name>', 'the profile to archive'), { name: 'reason', value: '<text>', about: 'why, in one line of at most 200 characters' }]
  },
  'agent-profiles-restore': {
    summary: 'let an archived profile start work again',
    detail: 'Clears when and why it was archived. From inside an agent session it is refused with 5.',
    flags: [ID('<profileId|name>', 'the profile to restore')]
  },
  'agent-profiles-delete': {
    summary: 'delete an agent profile',
    detail:
      'Refused with 6 while unfinished work holds it (a live session, a queued or running task, an unfinished Job): archive it instead. From inside an agent session it is refused with 5.',
    flags: [ID('<profileId|name>', 'the profile to delete')]
  },
  // Answered by the Host (lifecycle design §7): the findings over every kind, since the noun is where agents live
  'agent-profiles-audit': {
    summary: 'what looks unused, duplicated, broken, failing, over-broad or costly, and what the Rules cannot cover',
    detail:
      'Findings about agent profiles, shared extensions, Runtimes, credentials, Jobs and Runs, each with its `key`, `rule`, `subject` (kind, id and name), `reason` and the `action` that would resolve it. Nothing is ever acted on: the command changes nothing but the ignore list, and only `audit-ignore` and `audit-unignore` change that. Findings from usage need Observe on for 30 days; until then `observe` says how many days it has been on, and none of them is raised. `unread` names a source that could not be read, whose findings are left out while the rest are given. `info` holds the lines that are not findings, such as a skill neither CLI can tell was used. The Host computes it and keeps it for a minute. `--quiet` prints only the keys, one per line. It exits 0 whatever it finds. An agent session may read it.',
    flags: [{ name: 'all', about: 'include the findings you ignored, each with `ignored`, when and its note' }]
  },
  'agent-profiles-audit-ignore': {
    summary: 'set a finding aside, so audit leaves it out until you bring it back',
    detail:
      "The key is a finding's `key` from `agent-profiles audit`; a key no current finding has is 4. The ignore holds until `audit-unignore`, whatever later happens to its subject. Ignoring it again replaces the note. A note with a line break or over 200 characters is 2. From inside an agent session it is refused with 5.",
    operand: { name: 'key', value: '<key>', about: 'the finding to set aside (from `agent-profiles audit`)' },
    flags: [{ name: 'note', value: '<text>', about: 'why, in one line of at most 200 characters' }]
  },
  'agent-profiles-audit-unignore': {
    summary: 'bring an ignored finding back',
    detail: 'Answers `removed`: false when the key was not ignored. From inside an agent session it is refused with 5.',
    operand: { name: 'key', value: '<key>', about: 'the finding to bring back (from `agent-profiles audit --all`)' }
  },

  // Answered by the Host (observe mode design §12): the records are read back with the decision the rules give them now.
  'audit-list': {
    summary: 'the tool calls observe mode recorded, newest first, each with what the rules would do with it',
    detail:
      'Each call with its session, action, short target (never the full command, output or file contents) and the decision the rules in force give it now: allow, would-deny or unknown (the rules cannot tell), with `ruleId`, the rule that decided, when one did. The decision is never stored, so editing a rule changes what past calls show. The filters combine. `truncated` says --limit cut the list, and `next` holds the --until and --before-id that ask for the next page. Answered by the Host, so it works with Astera closed. The log of what agents did is for a person: from inside an agent session it is refused with 5.',
    flags: [
      ...AUDIT_FILTERS,
      { name: 'before-id', value: '<recordId>', about: 'with --until, the page after this record (both from the last page’s `next`)' },
      { name: 'limit', value: '<n>', about: 'how many, from 1 to 2000 (default 200)' }
    ]
  },
  'audit-summary': {
    summary: 'how many recorded calls the rules allow, would deny or cannot tell, in all and per action',
    detail:
      'The counts for the calls the filters keep, decided by the rules in force now. `stoppedAtLimit` is true when a day of the period stopped recording at the size limit, or was removed to stay under it, so it holds fewer calls than were made; `droppedAtLimit` is true for the second. From inside an agent session it is refused with 5.',
    flags: AUDIT_FILTERS
  },
  // Answered by the Host (credentials design §7): what Astera keeps out of agent sessions, read here, changed in the app.
  'credentials-list': {
    summary: 'what the Credentials list keeps out of agent sessions: shared MCP servers\' secrets and the entries you registered',
    detail:
      'Each entry with the variable names and CLI login presets it hides, whether hiding is on, and the projects it is narrowed to (none: every agent session). Shared MCP servers that hold a stored secret appear on their own, hidden by default; the entries you registered hold no value, only names. Nothing is a value. The list is changed only in the Astera app (Settings › Security & Access › Credentials), so an agent cannot switch off its own hiding. A change counts for sessions started afterwards. An agent session may read it.'
  },
  'credentials-show': {
    summary: 'one entry of the Credentials list, by its id or its name, with its last uses',
    detail:
      'A shared MCP server is named by its server name or `mcp:<id>`; its last 20 uses through the Gateway come with it, except to an agent session, which may read the entry but not its uses. A name two entries share answers with their ids; use one.',
    flags: [ID('<id|name>', 'the entry')]
  },
  'credentials-doctor': {
    summary: 'what hiding reaches and what it cannot, on this machine',
    detail:
      'Each entry\'s hiding, the presets and the platforms they were measured on, the names that are never hidden (what the CLIs and Astera need, and what the OS gives every program, such as PATH and TEMP), where a login made inside a session goes (that session\'s own empty location), and the limits: a program running as you can still read your files and OS stores, git and Docker hand their stored logins to any program that asks, and a variable your shell startup files set can come back in the commands an agent runs through a shell. Then what the sandbox of an agent profile does for each CLI on each OS, and its limits. An agent session may read it.'
  },
  'policies-show': {
    summary: 'whether observe mode is on, the rules in order, and what it can see',
    detail:
      '`mode` is compatibility (nothing is observed), observe or enforce. The first rule whose action matches a call decides it; `otherwise` decides a call no rule matches. Until observe is first turned on these are the starter rules, and nothing is written. `coverage` says, per provider and kind of session, what observe can see of shell commands, file reads and writes, MCP calls and network requests, and `enforceCoverage` what enforce blocks of them. `sandboxCoverage` says, per CLI and OS, what the sandbox of an agent profile blocks of writes, the folders holding logins and the OS secret store, and that it allows the network; a note says where only the file tools are kept out, or where the runtime the sandbox of a CLI runs on was measured rather than the CLI itself. An agent session may read it.'
  },
  'policies-set-mode': {
    summary: 'turn observe or enforce mode on, or both off',
    detail:
      'Sessions started afterwards follow it; a running session keeps what it started with. The first time observe or enforce is turned on the starter rules are written. In enforce every session Astera starts runs a blocking hook before each tool call: a call the rules deny does not run, and is recorded as blocked. Turning it off keeps the records and the rules. From inside an agent session it is refused with 5.',
    flags: [
      {
        name: 'mode',
        value: '<compatibility|observe|enforce>',
        required: true,
        about: 'compatibility observes nothing; observe records every tool call; enforce also stops the calls the rules deny'
      }
    ]
  },
  'policies-set-otherwise': {
    summary: 'what a call no rule matches gets',
    detail: 'From inside an agent session it is refused with 5.',
    flags: [{ name: 'effect', value: '<allow|deny>', required: true, about: 'allow, or deny (shown as would-deny)' }]
  },
  'policies-rules-add': {
    summary: 'add a rule, at the end or at a place in the list',
    detail: `Returns the rule with its id, and the rules. ${RULE_ACTION} A rule with --scope matches only calls known to be inside, or outside, the session's project folder. From inside an agent session it is refused with 5.`,
    flags: [
      { name: 'effect', value: '<allow|deny>', required: true, about: 'what a call it matches gets' },
      { name: 'action', value: '<action>', required: true, about: 'the action it matches, or the start of one ending in * (git.*)' },
      RULE_SCOPE,
      { name: 'at', value: '<n>', about: 'its place in the list, from 0 (default: the end)' }
    ]
  },
  'policies-rules-edit': {
    summary: 'change a rule: only the flags given',
    detail: `Returns the rule, and the rules. ${RULE_ACTION} --clear-scope makes it match wherever the call was. An edit that names none of --effect, --action, --scope and --clear-scope is refused with 2 (reason nothing-to-change). A rule that is not there is 4. From inside an agent session it is refused with 5.`,
    flags: [
      RULE_ID,
      { name: 'effect', value: '<allow|deny>', about: 'what a call it matches gets' },
      { name: 'action', value: '<action>', about: 'the action it matches, or the start of one ending in * (git.*)' },
      RULE_SCOPE,
      { name: 'clear-scope', about: 'match wherever the call was (not with --scope)' }
    ]
  },
  'policies-rules-remove': {
    summary: 'remove a rule',
    detail: 'A rule that is not there is 4. From inside an agent session it is refused with 5.',
    flags: [RULE_ID]
  },
  'policies-rules-move': {
    summary: 'move a rule to another place in the list',
    detail: 'The rules are tried in order, so a rule moved up decides before the ones it passed. A rule that is not there is 4. From inside an agent session it is refused with 5.',
    flags: [RULE_ID, { name: 'to', value: '<n>', required: true, about: 'its new place in the list, from 0' }]
  },
  'policies-rules-reset': {
    summary: 'put back the starter rules and their otherwise; the mode stays',
    detail:
      'It also repairs a damaged rules file, a copy of which was kept beside it, and writes compatibility then (the mode sessions were starting in while it was damaged). When that copy could not be kept it is refused with 6 and leaves the file as it is. From inside an agent session it is refused with 5.'
  },

  // Answered by the Host out of its own registries, so the app may be closed; it needs a Host.
  'sessions-list': {
    summary: 'the agent sessions the Host holds, running and ended',
    detail:
      'Each with its id, which is the id `sessions read` and `sessions send` take and the one `ASTERA_SESSION` holds inside that session. `kind` is terminal (an agent CLI in a terminal) or chat. `state` is working, waiting or unknown, from the hook events a Claude terminal session writes and from what a Codex terminal says of itself; chat sessions are always unknown, and so is a session typed into since its last event. A session started from an agent profile carries `agentProfileId`, and one running in the sandbox of its agent CLI `sandboxed` and `sandboxKind` (sandbox, or deny-only for Claude Code on Windows without its shell route into Codex\'s sandbox). Plain shell tabs and run configurations are not sessions and are not listed. An agent session started with `sessions create --agent` is a chat row with no account, naming its agent in `agent` (its catalog id, the `ext_` registration and its name) and its `lifecycle` (created, starting, ready, running, awaitingApproval, canceling, disconnected, recovering, unknown, closing, closed or failed), and `restartOf` when it was restarted from another. A terminal agent session, started with --agent and --kind terminal, is a terminal row with no account whose id is `agt_` and 12 hex, naming its agent in `agent` the same way (its `adapter` is pty), with the `state` its agent reports itself (its OSC 7501 records, or OpenCode\'s status plugin); its `sources` say where from, and none when its start could not wire them. --acp lists only the agent sessions started with --agent, of both kinds. From inside an agent session the chat agent sessions listed are the ones that session started, and the terminal agent sessions are listed as every terminal session is. Answered by the Host, so it works with Astera closed. --status alive or ended reads `alive`, and working, waiting or unknown reads `state`. --provider is the provider of the account the session runs on, as `accounts list` prints it; a session whose account is gone matches neither. Any other value is refused with 2. --project keeps the sessions whose folder is inside the project (found the way `projects find` finds it), and the workers and coordinators of its runs wherever their worktree is; a folder no project holds is 4.',
    flags: [
      { name: 'status', value: '<alive|ended|working|waiting|unknown>', about: 'only sessions in this state' },
      { name: 'provider', value: '<claude|codex>', about: "only sessions on this vendor's accounts" },
      {
        name: 'project',
        value: '<path>',
        about: "only the sessions in the project's folder, and the workers and coordinators of its runs"
      },
      { name: 'acp', about: 'only the agent sessions started with --agent, chat and terminal' }
    ]
  },
  'sessions-read': {
    summary: "what a terminal session's tab shows, or a chat session's recent turns",
    detail:
      "`kind` says which shape came back. A terminal session: the Host replays its recent output into a terminal at the tab's size. `screen` is the visible rows, top first, with the empty rows below the last painted one left off; `scrollback` is up to --lines rows (at most 10000) from just above it, oldest first; `cols` and `rows` are the size; `screenWrapped` and `scrollbackWrapped` mark, row for row, each row that continues the one above it (a line wider than the tab). Text only, trailing spaces trimmed, no colours. The Host keeps about 256,000 characters of each running session and drops them when it ends. A chat session: `turns` is up to --turns turns (at most 200), oldest first, each with `role`, `text` and `tools` (one line per tool call), read from the transcript the agent writes, so it works with Astera closed and survives the session ending. `pending` names the card the session is waiting on (an approval or a question), answered by whichever process is that session's writer: the Host's own adapter, Astera closed included, or Astera when it holds the session instead. It is left out when neither can say. An agent session started with --agent in a chat reads the same way, from the journal the Host keeps of it; from inside another agent session it is refused with 5. A terminal agent session (--kind terminal) reads as a terminal session does, its screen, from any session. An OpenCode session of either kind on a model profile carries `model`, the profile it runs on, and an OpenCode session carries `modelUsage`, its usage by model (the fields of `runs get`'s `externalUsage`), each left out when none is known. --lines is for terminal sessions and --turns for chat sessions; the other one is refused with 2.",
    flags: [
      ID('<sessionId>', 'the session to read (from `sessions list`)'),
      { name: 'lines', value: '<n>', about: 'terminal: how many rows of scrollback above the screen (default 200)' },
      { name: 'turns', value: '<n>', about: 'chat: how many of the most recent turns (default 20)' }
    ]
  },
  'sessions-send': {
    summary: 'type into a terminal session and press Enter, or send a chat session one turn',
    detail:
      'A terminal session: writes the text, then Enter once the session has shown it and gone quiet (5 seconds at most), the way the app delivers a scheduled message. It types into whatever the session shows, a permission prompt included, so read it first; from inside an agent session, a send into a terminal session at a permission prompt or a question is refused with 6 before anything is typed. A chat session: the text is one turn, delivered by whichever process is that session\'s writer. With Astera open and holding the session, the app delivers it, and a session waiting on a card (an approval or a question) is refused with 6 naming the card: answer it with `chats answer`, or in Astera. Just after Astera starts, a session it has not taken back yet is a 6 as well. Otherwise, once the Host holds an adapter for the session, the Host delivers it itself, Astera closed included, refusing the same way for an open card; for a Codex session it sends only the text, with no model, effort or plan mode, so the settings the thread has now apply. A session the Host holds no adapter for still takes a blind write that queues behind any card. A send refused for a card, for a session not taken back yet or for a Codex session with no thread sent nothing, so the same --request-id can be used again. --no-enter is for terminal sessions only. One send at a time per session either way. `--text -` drops one trailing newline. A session that has ended is refused with 6. From inside a sandboxed session, a send to a session that is not sandboxed is refused with 5 before anything is typed (SANDBOX_UNAVAILABLE: outside-sandbox session <sessionId>). Any process running as you can do this to any session, agent sessions included. With --request-id a retry is not sent twice. --wait then waits until the turn ends: for a terminal session when its hook events leave it waiting with no prompt, for a terminal agent session when the state its agent reports does, for a chat session when its adapter goes back to idle. It exits 0 when the turn ended, 8 when a permission prompt or a question opened first (`details.promptId` names a chat prompt for `chats answer`), 7 when the deadline passed, and 1 when the session ended first; `data.turn` says which. --wait does not follow the turns of a Codex terminal session, a terminal agent session started with no status source reports no state, a chat session nothing holds cannot be read, and a terminal session busy in a turn would end the wait on that turn, so all four are refused with 6 before anything is typed. --wait with --no-enter is 2. An agent session started with --agent in a chat takes one prompt at a time: while its `lifecycle` is anything but ready (a turn running, a card open, a cancel or a stop under way) a send is refused with 6 naming it, and nothing is sent. From inside another agent session it is refused with 5. A terminal agent session (--kind terminal) is typed into as any terminal session is.',
    flags: [
      ID('<sessionId>', 'the session to type into (from `sessions list`)'),
      { name: 'text', value: '<text|->', required: true, about: 'what to type (a value of `-` reads it from stdin)' },
      { name: 'no-enter', about: 'terminal: type the text and do not press Enter' },
      { name: 'wait', about: 'after the send, wait until the turn it starts ends' },
      { name: 'timeout-ms', value: '<ms>', about: 'with --wait: how long to wait (default 3600000, one hour)' }
    ]
  },
  'sessions-create': {
    summary: 'start a terminal or chat session on an account, or a registered agent in a conversation or in its own terminal, in a folder',
    detail:
      "The Host starts it, so Astera may be open or closed: a terminal session the way it starts a worker (the agent CLI in a terminal, with Astera's hooks, the folder trusted, and its permission prompts on or off as Astera's setting says), a chat session the way it restarts one after a roll. With Astera open, it takes the session back and shows it as a tab. Answers the session as `sessions list` shows it; its id is what `sessions read` and `sessions send` take. --prompt is the first thing it is asked. --roll-accounts is the chain it rolls onto at a usage limit, --account first unless you place it; every account must be one vendor's. --unattended is for chat sessions: hold (the default) leaves a permission prompt open for someone to answer, deny-after-60s denies it after a minute when nobody has. A folder that does not exist is 2, an unknown account 4, and a Host started without the agent CLI paths is 6. A worker session (one with an open Dispatch) is refused with 5. With --request-id a retry does not start a second session. With --agent-profile the session starts from that agent profile, which decides its shared MCP servers and its permission prompts; without --account it runs on the profile's first account and rolls onto the others in order. An unknown or archived profile, or one with no account left, is 2. From inside an agent session, a bypass profile is refused with 5 unless Astera's \"Run agents without permission checks\" is on. From inside a sandboxed session the new session starts in its CLI's sandbox whatever its profile says, and it must itself be sandboxed: Claude Code on Windows is when its shell can run in Codex's sandbox, and otherwise the start is refused with the reason's code (SANDBOX_UNAVAILABLE: no-sandbox, cli-missing codex, windows-setup codex <account>, …). With --agent (an `ext_` id from `agents list`) the Host starts a conversation with that registered ACP agent instead, a chat row named in `agent` with its `lifecycle`, and answers once the agent is ready or failed. --account, --agent-profile and --roll-accounts are refused with 2 beside it, and an id that is not `ext_` and 8 hex is 2 too; an agent nobody registered is 4. ACP is no sandbox, so it is refused with 6 under Enforce (ENFORCE_UNAVAILABLE: acp-agent) and from inside a sandboxed session (SANDBOX_UNAVAILABLE: acp-agent). An agent that needs you to sign in, or that could not start, is 1 with its code in `details` and the sentence in `message`. From inside an agent session the new session is that session's: only it reaches the session through the sessions and chats commands. With --agent and --kind terminal the Host starts the agent's own terminal program instead, a terminal agent session: a terminal row with no account whose id is `agt_` and 12 hex, naming its agent in `agent` (its adapter is pty), answered once its program runs. Google Antigravity, GitHub Copilot, Grok Build, Kimi Code, Qwen Code, Pi, DeepSeek Harness, Hermes Agent and OpenCode open in a terminal; any other registration is 2 naming them (`code` UNSUPPORTED_AGENT). Hermes Agent opens in its own TUI, which asks before dangerous commands only (a chat with it asks before an edit too), and its shell is handed none of Astera's session, so it cannot coordinate a Run there (`code` UNSUPPORTED_AGENT). DeepSeek Harness opens in dsh-tui, and only where a person installed it beside the dsh they confirmed, else 1 (`code` DSH_TUI_MISSING); on Windows dsh-tui runs commands without asking, so it opens there only when Astera's \"Run agents without permission checks\" is on, else 1 (`code` DSH_TUI_ASKS_NEVER). It starts without a prompt in this version, so --prompt beside it is 2, and so is --unattended: it asks in its own screen before it acts, unless Astera's \"Run agents without permission checks\" is on. It is no sandbox either, so it is refused with 6 under Enforce (ENFORCE_UNAVAILABLE: agent-terminal) and from inside a sandboxed session (SANDBOX_UNAVAILABLE: agent-terminal). From inside an agent session the new terminal agent session is that session's to stop and resume; it is read and typed into as every terminal session is. With --model-profile (an id or a name from `model-profiles list`) an OpenCode agent session of either kind starts on that model profile: its Ollama is checked first, and the row names the model it started on in `model`. Beside an account (no --agent) it is 2. An unknown profile is 4 (`code` MODEL_PROFILE_UNKNOWN), an archived one 6 (MODEL_PROFILE_ARCHIVED), an agent that is not OpenCode, or a start on a remote Runtime, 2 (MODEL_PROFILE_UNSUPPORTED, `reason` agent or runtime), and an Ollama that does not pass the check 1 (MODEL_PROFILE_CHECK_FAILED, `reason` saying why); nothing is started then, and never on another model. From inside an agent session, a profile not allowed in collaboration is refused with 5 (MODEL_PROFILE_NOT_ALLOWED).",
    flags: [
      { name: 'account', value: '<accountId>', about: 'the account it runs on (from `accounts list`); required unless --agent-profile or --agent gives the session' },
      { name: 'agent', value: '<ext_id>', about: 'a registered external agent (from `agents list`) instead of an account: a conversation over ACP, or with --kind terminal its own terminal' },
      { name: 'agent-profile', value: '<id|name>', about: 'the agent profile it starts from (from `agent-profiles list`)' },
      { name: 'cwd', value: '<path>', required: true, about: 'the folder it starts in (a relative path is from here)' },
      { name: 'kind', value: '<terminal|chat>', about: 'terminal (default) or chat; with --agent, chat (default) or terminal' },
      { name: 'model-profile', value: '<id|name>', about: 'with --agent of OpenCode: the model profile it starts on (from `model-profiles list`)' },
      { name: 'title', value: '<text>', about: "the tab's title (default: the folder's name)" },
      { name: 'prompt', value: '<text|->', about: 'the first prompt (a value of `-` reads it from stdin)' },
      { name: 'roll-accounts', value: '<id,…>', about: 'the accounts to roll onto at a usage limit, in order' },
      { name: 'unattended', value: '<hold|deny-after-60s>', about: 'chat: a permission prompt nobody answers' }
    ]
  },
  'sessions-cancel': {
    summary: "stop the turn a chat session is running",
    detail:
      "Asks the agent to stop its turn and closes the session's open permission cards. `outcome` is confirmed when the agent answered the turn as cancelled, unconfirmed when it did not in time (its process is then ended and the session reads unknown), and not-running when no turn was running. A Claude or Codex chat's turn is stopped by whoever holds the chat: confirmed or not-running, and 6 when it could not be stopped. A terminal session started on an account is 2, and so is a terminal agent session (--kind terminal). From inside another agent session it is refused with 5. With --request-id a retry is not cancelled twice.",
    flags: [ID('<sessionId>', 'the chat session (from `sessions list`)')]
  },
  'sessions-option': {
    summary: 'set one of the options an agent session started with --agent in a chat offers',
    detail:
      "Sets one of the session's config options (a mode or a model, as the agent offers them) and answers every option as the agent now has it, in `configOptions`. A boolean option takes true or false. An option or a value the agent does not offer is 2, and the refusal names what it offers; a session that is not ready (a turn running, a card open) is 6. A terminal or chat session started on an account is 2, and so is a terminal agent session (--kind terminal). From inside a sandboxed session, or another agent session, it is refused with 5.",
    flags: [
      ID('<sessionId>', 'the ACP chat session (from `sessions list --acp`)'),
      { name: 'config', value: '<id>', required: true, about: 'the option to set' },
      { name: 'value', value: '<value>', required: true, about: 'its new value' }
    ]
  },
  'sessions-stop': {
    summary: 'end an agent session started with --agent',
    detail:
      "Cancels its turn if one runs, asks the agent to close the session when it offers that, and ends its process; `via` says which (session/close or kill). The session stays listed as closed, with its journal. A session already closed is 6. A terminal agent session (--kind terminal) is ended by ending its program (`via` is killed) and stays listed as not alive, with its folder and the conversation it last reported, so `sessions resume` can start it again; one that is not running is 6, except an Antigravity terminal that ended while waiting out its usage limit, which answers stopped (`via` is wait-ended) and its wait ends. A terminal or chat session started on an account is 2: end it in the app. From inside another agent session it is refused with 5. With --request-id a retry is not stopped twice.",
    flags: [ID('<sessionId>', 'the agent session to end (from `sessions list --acp`)')]
  },
  'sessions-resume': {
    summary: 'bring back an agent session started with --agent that lost its agent',
    detail:
      "Resumes a disconnected or unknown session in place: its agent is started again and asked for the same conversation (session/resume, else session/load, whose replay is counted and never run again), and the row answered is the same session, ready, in its own folder. Only with what it was started with: the same registered agent, command and args, this machine, and an agent that names the same name and version; anything else is 6 (CONFLICT) whose `details` holds its own `code`, BINDING_MISMATCH, and the `field` that differs. An agent that offers neither way back is 6 whose `details.code` is UNSUPPORTED_CAPABILITY. With --checkpoint the session is closed instead (when it is not) and a new one is started with the same agent and folder, `restartOf` it, whose first and only prompt is a briefing made from the old one's record; that works from failed and closed too, and the row answered is the new session's. A session that is running or ready is 6. Under Enforce, or from inside a sandboxed session, nothing is started and it is 6. A terminal agent session (--kind terminal) that has ended, by a stop or a Host restart, is started again in place on the conversation it last reported (with the agent's own flag for it), with the same id, folder and title, and its row is answered: one that never reported a conversation is 6 (start a new session), and so are one that runs and one whose registration is gone or no longer opens in a terminal; a start that fails is refused as `sessions create` refuses it, and --checkpoint beside it is 2. A session started with --model-profile is started on that profile again: when the profile's model or address changed since, or it was archived or deleted, nothing is started and it is 6 whose `details.code` is MODEL_PROFILE_CHANGED and whose `details.details` says what changed (`change`: `changed` with `from` and `to`, or `gone` with `from`) and whether a terminal goes on with the conversation's last model (`terminalKeepsLast`, OpenCode 2.x). Run it again with --accept-model-change to go on: on the profile as it is now, or for one gone on OpenCode's own settings. A chat on a model profile resumed in place is set to the profile's model once its conversation is open and before any prompt is sent to it, so a model picked in the chat before is not kept; when its agent offers no model option, does not offer the profile's model or does not take it, no prompt is sent, the agent is closed, the session is left as it was, and it is 1 whose `details.code` is MODEL_PROFILE_NOT_SELECTABLE and whose `details.reason` is no-model-option, model-not-offered or refused. From inside another agent session it is refused with 5, and --accept-model-change from inside any agent session is 5: the change is the person's to accept.",
    flags: [
      ID('<sessionId>', 'the agent session (from `sessions list --acp`)'),
      { name: 'checkpoint', about: "start a new session from this one's record instead of resuming it" },
      { name: 'accept-model-change', about: 'go on although its model profile changed or was archived since it started' }
    ]
  },
  'chats-pending': {
    summary: 'the permission prompts and questions chat sessions are waiting on',
    detail:
      'Each with its session, its prompt id (the id `chats answer` takes), its kind (approval or question), the tool it asks about and a one-line summary. Answered by the Host: it lists the sessions it writes to itself, the agent sessions started with --agent among them, and asks Astera, when it is open, for the rest. `complete` is false when Astera is open but could not be asked, so the list may be short. Works with Astera closed.',
    flags: [{ name: 'session', value: '<sessionId>', about: 'only this session (from `sessions list`)' }]
  },
  'chats-answer': {
    summary: 'allow or deny one permission prompt a chat session is waiting on',
    detail:
      'The session that holds the prompt answers it, whether Astera or the Host writes to it, and the turn goes on. Exactly one of --allow and --deny. A question is not a permission prompt and is refused with 6: answer it in Astera. A prompt that is no longer open is refused with 6 and nothing is answered. A prompt id is per session, so an id open in two sessions needs --session (2 otherwise). It is for a person: run from inside an agent session (where ASTERA_SESSION or ASTERA_AGENT_SHELL is set) it is refused with 5. With --request-id a retry is not answered twice.',
    flags: [
      ID('<promptId>', 'the prompt to answer (from `chats pending`)'),
      { name: 'allow', about: 'let the tool run' },
      { name: 'deny', about: 'refuse it; the turn goes on without it' },
      { name: 'session', value: '<sessionId>', about: 'the session that holds the prompt' }
    ]
  },

  'requests-show': {
    summary: 'did a call of mine land, and what did it answer',
    detail:
      'For a command whose answer was lost, which is exit 3 or exit 7 with the Host still there. Three states, and all three exit 0, because not finding a receipt is an answer rather than a failure: `completed` carries in `response` the envelope the command answered with, `pending` means a Host is running it right now, and `absent` means this Host holds no receipt for that id under your session, which is not proof that nothing happened. `interpretation` says which, in a sentence, and `hostStartedAt` says when this Host started: receipts live in its memory, so one that started after you sent the request never saw it. With no Host at all it is exit 3, because then there is no receipt to have and the question is answered by reading the state.',
    flags: [ID('<requestId>', 'the id the call was sent with (--request-id)')]
  },

  'browser-js': {
    summary: "run one script in this session's agent browser",
    detail:
      'One script: --script, --file, or the whole of stdin when neither is given. Giving both is refused. It needs a session the app started, with the agent browser switched on.',
    flags: [
      { name: 'script', value: '<text>', about: 'the script to run (a value of `-` reads stdin)' },
      { name: 'file', value: '<path>', about: 'a file to read the script from' }
    ]
  },
  'browser-help': { summary: 'the agent browser guide' }
}

/**
 * `jobs-wait` as a person types it: `jobs wait`.
 *
 * **The dash is a separator only when it separates a noun from one of its verbs.** Plenty of
 * command names contain a dash and are still one token: `agent-context` here, and every
 * session-only command — `worker-start`, `task-create`, `run-configs`, `gate-resolve`. Splitting
 * those printed a command that does not exist, and `parseArgs` would then read the first half as
 * the whole command. So the test is `NOUNS` itself, not a hand-kept list of exceptions: `worker` is
 * not a noun, `runs` is.
 *
 * **Each dash in turn, until a noun's verb follows it**, because a noun can hold a dash of its own
 * (`run-configs-list` is `run-configs list`) and so can a verb (`jobs-create-from-source` is
 * `jobs create-from-source`). The first dash where the rest is one of that noun's verbs is the split.
 *
 * Exported because cliOutput.ts builds `astera jobs get --help` as a recovery step and
 * cliAgentContext.ts prints one line per command, and three spellings of one rule would drift.
 */
export const spelledCommand = (cmd: string): string => {
  // Each dash in turn, since a noun (`run-configs`) and a verb (`create-from-source`) may hold one
  for (let dash = cmd.indexOf('-'); dash >= 0; dash = cmd.indexOf('-', dash + 1)) {
    const noun = cmd.slice(0, dash)
    const verb = cmd.slice(dash + 1)
    const verbs: readonly string[] | undefined = noun === 'browser' ? BROWSER_VERBS : noun === 'app' ? APP_VERBS : verbsOf(noun)
    if (verbs?.includes(verb) === true) return `${noun} ${verb}`
  }
  return cmd
}

/** `--id <jobId>`, or `[--timeout-ms <ms>]` when it is optional. */
const spelledFlag = (f: UsageFlag): string => {
  const body = f.value === undefined ? `--${f.name}` : `--${f.name} ${f.value}`
  return f.required === true ? body : `[${body}]`
}

/** One command with its flags, ready to copy: `astera jobs wait --id <jobId> [--timeout-ms <ms>]`, and the word it takes
 *  before them, when it takes one: `astera agent-profiles audit-ignore <key> [--note <text>]`.
 *
 *  Exported because cliAgentContext.ts prints the same line for the session-only commands, whose
 *  usage is not in `USAGE` — written twice the two spellings would drift. */
export const invocationLine = (cmd: string, flags: readonly UsageFlag[] = [], operand?: UsageOperand): string =>
  [`astera ${spelledCommand(cmd)}`, ...(operand ? [operand.value] : []), ...flags.map(spelledFlag)].join(' ')

/** The first line of the per-command level. */
const invocation = (cmd: PublicCommand): string => invocationLine(cmd, USAGE[cmd].flags ?? [], USAGE[cmd].operand)

type Row = readonly [string, string]

/** Two columns. `width` is passed in when several blocks have to line up as one table, as the root
 *  level's groups do — laid out separately they would each find their own column and the summaries
 *  would step in and out down the page. */
function columns(rows: readonly Row[], width = Math.max(...rows.map(([left]) => left.length))): string[] {
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`)
}

const TAIL = 'The full reference, including the exit codes, is docs/cli.md.'

/** Folds a `detail` paragraph into indented lines. Narrow enough that an 80-column terminal does
 *  not wrap it again at a different place. */
function wrapped(text: string): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    if (line !== '' && line.length + 1 + word.length > 76) {
      lines.push(line)
      line = word
    } else line = line === '' ? word : `${line} ${word}`
  }
  if (line !== '') lines.push(line)
  return lines.map((l) => `  ${l}`)
}

const isPhones = (cmd: string): boolean => cmd.startsWith('phones-')
/** The public commands docs/cli.md and `agent-context` name: all but the phones' until the phone app is out. */
export const documentedCommands = (): PublicCommand[] => (Object.keys(USAGE) as PublicCommand[]).filter((c) => PHONES_RELEASED || !isPhones(c))
/** What is said of a phones command where they are not shown. */
export const PHONES_NOT_OUT = 'the phones commands come with the Astera phone app, which is not out yet'

/** Level 1: every public command, one line each. */
export function rootUsage(phones = PHONES_RELEASED): string {
  const row = (cmd: PublicCommand): Row => [spelledCommand(cmd), USAGE[cmd].summary]
  const blocks: Row[][] = [
    TOP.map(row),
    ...Object.entries(NOUNS as Record<string, readonly string[]>)
      .filter(([noun]) => phones || noun !== 'phones')
      .map(([noun, verbs]) => verbs.map((verb) => row(`${noun}-${verb}` as PublicCommand))),
    BROWSER_VERBS.map((verb) => row(`browser-${verb}` as PublicCommand))
  ]
  const width = Math.max(...blocks.flat().map(([left]) => left.length))
  const groups = blocks.map((rows) => columns(rows, width))
  return [
    "astera: read and drive Astera's Jobs, runs, tasks and questions from a shell.",
    '',
    'usage:',
    '  astera <command> [flags]',
    '',
    'commands:',
    ...groups.flatMap((lines, i) => (i === 0 ? lines : ['', ...lines])),
    '',
    'output is JSON. --human prints aligned columns for reading, --quiet prints ids only.',
    'while a wait is on, a line every 15s goes to stderr, never stdout. --no-keepalive stops them.',
    'any other command whose Host has not answered in 3s says so on stderr the same way.',
    '--verbose says on stderr which Host was reached, its handshake, and how long each call took.',
    'astera --project <path> <command> filters jobs list, runs list and sessions list to that project.',
    // **The one flag here that changes what happens rather than how it is printed.** It was missing,
    // and `requests show`'s own usage text refers to it by name — so a person sent to that command
    // had no way to learn it from `--help`, which is the level that answers with nothing running.
    '--request-id <id> on any command says a retry is the same request: it is not done twice.',
    '--retry beside it says the call resends one whose answer was lost: after a Host restart it runs nothing.',
    '',
    "astera <noun> --help lists that noun's verbs.",
    'astera <noun> <verb> --help describes one command and its flags.',
    TAIL
  ].join('\n')
}

/** Level 2: one noun's verbs, one line each. */
export function nounUsage(noun: string, verbs: readonly string[]): string {
  return [
    `astera ${noun} <verb> [flags]`,
    '',
    ...columns(
      verbs.map((verb) => {
        const cmd = `${noun}-${verb}` as PublicCommand
        return [verb, USAGE[cmd].summary] as const
      })
    ),
    '',
    `astera ${noun} <verb> --help describes one command and its flags.`
  ].join('\n')
}

/** Level 3: one command, what it does, and its flags. */
export function commandUsage(cmd: PublicCommand): string {
  return usageText(invocation(cmd), USAGE[cmd])
}

/** Level 3 for a command `USAGE` does not carry, one a coordinator or worker session uses
 *  (`worker-release`, say): the entry `agent-context` prints for it, laid out the same way. */
export function sessionCommandUsage(cmd: string, entry: CommandUsage): string {
  return usageText(invocationLine(cmd, entry.flags ?? []), entry, [
    '',
    '  A command a coordinator or worker session uses. `astera help` documents it.'
  ])
}

function usageText(first: string, entry: CommandUsage, note: readonly string[] = []): string {
  const flags = entry.flags ?? []
  return [
    first,
    '',
    `  ${entry.summary}`,
    ...note,
    ...(entry.detail === undefined ? [] : ['', ...wrapped(entry.detail)]),
    ...(entry.operand === undefined ? [] : ['', 'argument:', ...columns([[entry.operand.value, `required  ${entry.operand.about}`]])]),
    ...(flags.length === 0
      ? []
      : [
          '',
          'flags:',
          ...columns(
            flags.map(
              (f) =>
                [
                  f.value === undefined ? `--${f.name}` : `--${f.name} ${f.value}`,
                  `${f.required === true ? 'required  ' : '          '}${f.about}`
                ] as const
            )
          )
        ]),
    '',
    TAIL
  ].join('\n')
}

/**
 * The two tokens that mean "print usage instead of running this". Either of them, anywhere on the
 * line, wins over the command.
 *
 * `-h` is the only single-dash token this program understands; `parseArgs` rejects every other one.
 *
 * **The two are not equally safe, and the difference is on purpose.** `--help` can never be
 * mistaken for a flag's value: `parseArgs` only consumes a following token as a value when it does
 * not start with `--`. `-h` can be, because that test excludes nothing else — so
 * `astera questions answer --id q --answer -h` prints usage instead of recording the answer `-h`.
 *
 * That case is given up knowingly rather than guarded. Guarding it means deciding here which tokens
 * `parseArgs` would have eaten, which is a second copy of its value rule sitting in another file,
 * and it would also stop `astera tasks list --ready -h` from working, which someone would type. The
 * cost of being wrong is one flag whose literal value is the two characters `-h`, no documented flag
 * takes such a value, and the failure is loud: usage text arrives where an envelope was expected.
 * `--help` is unambiguous everywhere and is what the documentation tells people to use.
 */
const HELP_TOKENS = new Set(['--help', '-h'])

/**
 * Usage for whatever the person asked about, or `null` when they did not ask.
 *
 * **It answers before `parseArgs`** (run.ts), because all three levels used to fail there: a leading
 * flag was `expected a command, got flag`, a noun with a flag where its verb goes was `jobs needs
 * one of: …`, and `jobs list --help` was worst of all — `--help` parsed as an ordinary flag, went to
 * the server, was ignored, and the command ran. Asking for help silently did the thing.
 */
export function usageFor(
  argv: string[],
  /** The usage of a session-only command, by name (cliAgentContext's `sessionUsage`). Passed in rather
   *  than imported, because cliAgentContext.ts imports this file. */
  sessionUsage: (name: string) => CommandUsage | undefined = () => undefined,
  /** Whether the phones commands are named (`phonesShown`). */
  phones = PHONES_RELEASED
): { text: string } | { error: string } | null {
  if (!argv.some((t) => HELP_TOKENS.has(t))) return null
  // The mode flags a line may start with (`astera --verbose jobs list --help`) are skipped, so the
  // command after them is the one described. A line that starts with any other flag gets the root.
  const lead = leadingGlobals(argv.filter((t) => !HELP_TOKENS.has(t)))
  const from = 'error' in lead ? 0 : lead.start
  const words: string[] = []
  for (const tok of argv.filter((t) => !HELP_TOKENS.has(t)).slice(from)) {
    if (tok.startsWith('-')) break
    words.push(tok)
  }
  const [first, second, ...rest] = words
  // The word a command takes besides its flags (`audit-ignore <key> --help`) is the command's, not a third word of the line
  const extra = second !== undefined && operandOf(`${first}-${second}`) !== undefined ? rest.slice(1) : rest
  if (extra.length > 0) return { error: `unexpected argument: ${extra[0]}` }
  if (first === undefined) return { text: rootUsage(phones) }
  if (first === 'phones' && !phones) return { error: PHONES_NOT_OUT }
  // **The rename hint is checked here too, and for the same reason it exists at all.** It is aimed
  // at an agent carrying the old vocabulary, and an agent that reads `astera help` every time it
  // starts is exactly the caller likely to ask for help on the name it remembers. Answering
  // `no usage for run-list` would drop the hint on the one audience it was written for.
  const renamed = renamedTo(first)
  if (renamed !== undefined)
    return { error: `${first} was renamed to \`${renamed}\` (try: astera ${renamed} --help)` }
  const verbs = first === 'browser' ? BROWSER_VERBS : verbsOf(first)
  if (verbs !== undefined) {
    if (second === undefined) return { text: nounUsage(first, verbs) }
    if (!verbs.includes(second))
      return { error: `unknown ${first} subcommand: ${second} (expected ${verbs.join(', ')})` }
    return { text: commandUsage(`${first}-${second}` as PublicCommand) }
  }
  if (second !== undefined) return { error: `${first} takes no subcommand` }
  // Not a public command. The coordinator's own commands land here, and they have usage too: the
  // entry `agent-context` prints (S4+S5 tidy: closing finished workers before `host stop` needs
  // `worker-release`, and its `--help` said "no usage").
  // A typo lands here too, and the command table is one flag away.
  if (!Object.hasOwn(USAGE, first)) {
    const session = sessionUsage(first)
    if (session !== undefined) return { text: sessionCommandUsage(first, session) }
    return {
      error: `no usage for ${first} (astera --help lists the commands, astera help documents the ones agents use)`
    }
  }
  return { text: commandUsage(first as PublicCommand) }
}

/**
 * The flags every command takes, public or not. They are read by the parser and by run.ts rather
 * than by any one command, so no `USAGE` entry lists them. cliAgentContext.ts describes each one
 * (`globalFlags`), and cliUsage.test.ts holds the two lists to the same names.
 */
export const GLOBAL_FLAGS: readonly string[] = [
  'json',
  'human',
  'quiet',
  'no-keepalive',
  'verbose',
  'project',
  'runtime',
  'request-id',
  'retry',
  'help'
]

/** Global flags that go **before** the command only. After the command `--project` is a command's own
 *  flag, accepted where `USAGE` declares it and refused elsewhere: accepting it on every command would
 *  let `runs get --project p` run and ignore it, the fault this check exists for. run.ts hands this
 *  check the line from the command on, so a leading `--project` never reaches it. */
const LEADING_ONLY: ReadonlySet<string> = new Set(['project', 'runtime'])

/** Flags a public command really reads that its `USAGE` entry leaves out on purpose. `--skills-dir`
 *  is the one, and the comment on `help` above says why it is not listed. */
const UNLISTED: Partial<Record<PublicCommand, readonly string[]>> = {
  help: ['skills-dir'],
  'browser-help': ['skills-dir'],
  'plugins-guide': ['skills-dir']
}

/**
 * Why this line is refused, or `null`: a **public** command given a flag it does not declare.
 *
 * **Refused, because ignoring it was a wrong answer that looked right** (conformance audit #59).
 * `parseArgs` carries every `--x` into `args` and each command reads only the keys it knows, so
 * `runs wait --timeout 30m` waited the one-hour default and `jobs list --project p` listed every Job.
 * A script reads either as the answer it asked for.
 *
 * **No near-miss is mapped to the flag it resembles.** `--timeout` is not read as `--timeout-ms`:
 * this CLI has no aliases (public CLI design §2), and the message lists the flags the command takes,
 * which is the whole fix.
 *
 * **Session-only commands are not checked.** Their flags are declared nowhere a machine can read
 * (cliAgentContext.ts), and the guide and sessions started by older builds pass flags a command
 * ignores. Refusing those would break a running coordinator over a flag that never did anything.
 * `accounts` and `run-configs` with no verb are session commands in this sense.
 *
 * **It reads the flags off `argv`, not off the parsed arguments**, so the message names the flag as
 * it was typed. Every token that starts with `--` is a flag: `parseArgs` never takes one as a value.
 * `--name=value` is the flag `--name` with its value inline, so the name is cut at the first `=`; a declared flag that takes no value refuses an inline value.
 */
export function unknownFlagError(cmd: string, argv: readonly string[]): string | null {
  if (!Object.hasOwn(USAGE, cmd)) return null
  const pc = cmd as PublicCommand
  const own = (USAGE[pc].flags ?? []).map((f) => f.name)
  const allowed = new Set(
    [...own, ...(UNLISTED[pc] ?? []), ...GLOBAL_FLAGS.filter((f) => !LEADING_ONLY.has(f))].map(camel)
  )
  const unknown = argv
    .filter((t) => t.startsWith('--'))
    .map((t) => (t.includes('=') ? t.slice(2, t.indexOf('=')) : t.slice(2)))
    .filter((name) => !allowed.has(camel(name)))
  if (unknown.length === 0) {
    // A flag that takes no value, written `--name=value`, is not the flag on: the Host reads it as off.
    const noValue = new Set((USAGE[pc].flags ?? []).filter((f) => f.value === undefined).map((f) => camel(f.name)))
    const inlineOnBare = argv.find((t) => t.startsWith('--') && t.includes('=') && noValue.has(camel(t.slice(2, t.indexOf('=')))))
    return inlineOnBare === undefined ? null : `--${inlineOnBare.slice(2, inlineOnBare.indexOf('='))} takes no value`
  }
  const named = [...new Set(unknown)].map((n) => `--${n}`).join(', ')
  const takes =
    own.length === 0
      ? `it takes no flags of its own`
      : `its flags are ${own.map((n) => `--${n}`).join(', ')}`
  return `${spelledCommand(cmd)} does not take ${named}: ${takes}, plus the global ones (--json, --human, --quiet, --no-keepalive, --verbose, --request-id)`
}
