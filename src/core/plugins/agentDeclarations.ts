// The agents a plugin declares (provider plugin SDK design §4): `astera.contributes.agents`, each field held to its rule, so
// `plugins validate`, an install and every list of agents read the same thing. A declaration that names an agent Astera has
// built in, by id or by program, is refused (decisions D3, M1). Node-free: the renderer reads declarations too.
import { BUILTIN_AGENT_IDS, BUILTIN_AGENT_NAMES, BUILTIN_IDENTITIES, declarationIdentities, nameIdentity } from '../agents/programIdentity'
import { HOME_AGENTS } from '../agents/homeAgents'
import { ROLES, type Role } from '../agents/types'
import { comparatorsOf, INVISIBLE, isSemver, MANIFEST_PATTERNS, pathProblem } from './manifest'

export interface DeclaredTerminal {
  args: string[]
  /** `args` hold `{prompt}` once; `typed` types the prompt once the program shows `after`, which needs OSC 7501. */
  prompt: { args: string[] } | { typed: { after: string } }
  /** Each holds `{id}` once: the conversation Astera names for a new session, and the one a resume goes back into. */
  sessionId?: { args: string[] }
  resume?: { args: string[] }
  /** The arguments of a session that asks, and of one that runs without permission checks. */
  ask?: { args: string[] }
  skip?: { args: string[] }
  status: 'osc7501' | 'none'
  /** What it shows once its input box takes what is typed: nothing is typed before. */
  ready?: string
}

export interface DeclaredAccount {
  /** The variable that names the agent's folder; an account sets it to a folder of its own. */
  homeEnv: string
  /** The PC's own folder, from the home folder. */
  pcDir?: string
  /** What in its folder a sandboxed session may not read. */
  secretFiles: string[]
  secretDirs: string[]
  /** What it reads before its folder, removed when an account sets `homeEnv`. */
  clearEnv: string[]
  signIn: { in: 'session'; hint?: string } | { in: 'terminal'; args: string[] }
  /** Signed in when one of these files in its folder is there and not empty; absent: Astera cannot tell. */
  signedIn?: { files: string[] }
}

export interface AgentDeclaration {
  id: string
  name: string
  publisher: string
  icon?: { viewBox: string; d: string }
  /** The program both sides run (on PATH, or an absolute path), or a file in the plugin that Astera's Node runs. */
  command?: string
  script?: string
  version?: { args: string[]; min?: string }
  /** Text Astera shows a person who has not installed the program, never runs. */
  install?: { docs?: string; command?: Partial<Record<'win32' | 'darwin' | 'linux', string>> }
  roles: Role[]
  acp?: { args: string[]; openMs?: number; cancelMs?: number; closeGraceMs?: number; signIn?: string[] }
  terminal?: DeclaredTerminal
  account?: DeclaredAccount
}

/** The limits each field is held to; manifestSchema.test.ts holds the SDK's schema to the ones it can say. */
export const AGENT_DECLARATION_LIMITS = {
  agents: 4,
  name: 40,
  publisher: 40,
  iconPath: 4000,
  args: 32,
  arg: 1000,
  versionArgs: 8,
  installCommand: 300,
  signInPhrases: 8,
  signInPhrase: 100,
  hint: 200,
  secretFiles: 16,
  secretDirs: 16,
  clearEnv: 16,
  signedInFiles: 8,
  signInArgs: 8,
  openMs: [10_000, 600_000],
  cancelMs: [1_000, 60_000],
  // Under the transport's EXIT_WAIT_MS, so a close that gives the agent its grace still ends its tree in time
  closeGraceMs: [0, 4_000]
} as const

/** The first Astera that reads declared agents: a plugin that declares any must leave out every Astera before it. */
export const AGENTS_MIN_ASTERA = '1.5.12'
const BEFORE_AGENTS: [number, number, number] = [1, 5, 11]

/** The name of a variable an account sets or clears. */
export const HOME_ENV = /^[A-Z][A-Z0-9_]{1,63}$/
/** The variables a built-in agent's folder goes by: Claude's, Codex's, OpenCode's and Gemini's, and each in HOME_AGENTS. */
export const BUILTIN_HOME_ENVS: ReadonlySet<string> = new Set(['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'OPENCODE_CONFIG_DIR', 'GEMINI_CLI_HOME', ...Object.values(HOME_AGENTS).map((a) => a.env)])
/** What a declared agent may never set or clear: Astera's own, the system's, Node's and Electron's, and a built-in agent's. */
const RESERVED_ENV = /^(ASTERA_|XDG_|NODE_|ELECTRON_|NPM_)|^(PATH|PATHEXT|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|SHELL|COMSPEC|SYSTEMROOT|WINDIR|PROGRAMDATA)$/

/** Text that is one line a person reads as written: no control, line-separating, invisible or direction-changing character. */
const TEXT_CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/
const ICON_VIEWBOX = /^\s*-?(?:\d+\.?\d*|\.\d+)(?:[\s,]+-?(?:\d+\.?\d*|\.\d+)){3}\s*$/
const ICON_PATH = /^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-eE\s]+$/
/** What a shell reads as its own syntax in a program name. */
const SHELL_SYNTAX = /[&|<>^%!"'`$;*?()[\]{}\r\n]/
/** A word every shell reads as itself (programLine.ts). */
const PLAIN_WORD = /^-{0,2}[A-Za-z0-9][A-Za-z0-9_.=-]*$/
const SCRIPT = /\.(?:m|c)?js$/

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Why `range` does not leave out every Astera that cannot read declared agents, or null. */
export function agentsEnginesProblem(range: string | undefined): string | null {
  const need = `engines.astera must leave out every Astera before ${AGENTS_MIN_ASTERA}, which cannot run declared agents (">=${AGENTS_MIN_ASTERA}")`
  if (range === undefined) return need
  const floor = (comparatorsOf(range) ?? []).some(({ op, at }) => {
    const d = at[0] - BEFORE_AGENTS[0] || at[1] - BEFORE_AGENTS[1] || at[2] - BEFORE_AGENTS[2]
    return (op === '>' && d >= 0) || ((op === '>=' || op === '=') && d > 0)
  })
  return floor ? null : need
}

/** One declaration read against its rules: the declaration, or the problems that leave it out. `keepBuiltIn` reads one that
 *  names a built-in agent's id or program as any other (an installed plugin's, which a list puts to sleep instead). */
function declarationOf(item: Record<string, unknown>, id: string, keepBuiltIn: boolean): { ok: true; agent: AgentDeclaration } | { ok: false; problems: string[] } {
  const problems: string[] = []
  const bad = (p: string): undefined => {
    problems.push(p)
    return undefined
  }
  const text = (key: string, v: unknown, max: number): string | undefined => {
    const t = typeof v === 'string' ? v.trim() : ''
    if (t === '' || t.length > max) return bad(`${key} needs 1 to ${max} characters`)
    if (TEXT_CONTROL.test(t) || INVISIBLE.test(t)) return bad(`${key} holds a control, invisible or direction-changing character`)
    return t
  }
  const args = (key: string, v: unknown, max: number = AGENT_DECLARATION_LIMITS.args): string[] | undefined => {
    if (!Array.isArray(v) || v.length > max || !v.every((a) => typeof a === 'string' && a.length <= AGENT_DECLARATION_LIMITS.arg && !TEXT_CONTROL.test(a)))
      return bad(`${key} must be a list of at most ${max} arguments of at most ${AGENT_DECLARATION_LIMITS.arg} characters, without control characters`)
    return [...(v as string[])]
  }
  const relative = (key: string, v: unknown): string | undefined => {
    if (typeof v !== 'string' || v.trim() === '' || TEXT_CONTROL.test(v)) return bad(`${key} must be a path relative to the folder`)
    const where = pathProblem(key, v)
    if (where !== null) return bad(where)
    // A folder on Windows and a letter of the name elsewhere: one declaration names one file on every platform
    return v.includes('\\') ? bad(`${key} ${v} holds a backslash: use / between folders`) : v
  }
  const relatives = (key: string, v: unknown, max: number): string[] | undefined => {
    if (v === undefined) return []
    if (!Array.isArray(v) || v.length > max) return bad(`${key} must be a list of at most ${max} paths`)
    const out = v.map((x) => relative(key, x))
    return out.every((x) => x !== undefined) ? (out as string[]) : undefined
  }
  const envName = (key: string, v: unknown): string | undefined =>
    typeof v === 'string' && HOME_ENV.test(v) && !RESERVED_ENV.test(v) && !BUILTIN_HOME_ENVS.has(v)
      ? v
      : bad(`${key} ${String(v)} must be an upper-case variable name that is not Astera's, the system's or a built-in agent's`)
  const ms = (key: string, v: unknown, [lo, hi]: readonly [number, number]): number | undefined =>
    v === undefined ? undefined : typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : bad(`${key} must be a whole number of milliseconds from ${lo} to ${hi}`)
  /** A slot's arguments, holding `slot` exactly once. */
  const slotted = (key: string, v: unknown, slot: string): { args: string[] } | undefined => {
    if (!isObject(v)) return bad(`${key} must be { "args": [...] }`)
    const a = args(`${key}.args`, v.args)
    if (a === undefined) return undefined
    return a.reduce((n, x) => n + x.split(slot).length - 1, 0) === 1 ? { args: a } : bad(`${key}.args must hold ${slot} once`)
  }
  const plain = (key: string, v: unknown): { args: string[] } | undefined => {
    if (!isObject(v)) return bad(`${key} must be { "args": [...] }`)
    const a = args(`${key}.args`, v.args)
    return a === undefined ? undefined : { args: a }
  }

  const name = text('name', item.name, AGENT_DECLARATION_LIMITS.name)
  const publisher = text('publisher', item.publisher, AGENT_DECLARATION_LIMITS.publisher)
  if (!keepBuiltIn && BUILTIN_AGENT_IDS.has(id)) bad(`${id} is an agent Astera has built in; add it from Settings instead`)
  // A person picks an account by its agent's name (New Session): one a built-in agent has would read as Astera's own
  if (!keepBuiltIn && name !== undefined && BUILTIN_AGENT_NAMES.has(nameIdentity(name)))
    bad(`name ${name} is the name of an agent Astera has built in; give it a name a person can tell apart`)

  let icon: AgentDeclaration['icon']
  if (item.icon !== undefined) {
    const i = item.icon
    if (!isObject(i) || typeof i.viewBox !== 'string' || !ICON_VIEWBOX.test(i.viewBox) || typeof i.d !== 'string' || i.d.length > AGENT_DECLARATION_LIMITS.iconPath || !ICON_PATH.test(i.d))
      bad(`icon must be { "viewBox": four numbers, "d": path commands and numbers, at most ${AGENT_DECLARATION_LIMITS.iconPath} characters }`)
    else icon = { viewBox: i.viewBox.trim(), d: i.d }
  }

  const hasCommand = item.command !== undefined
  const hasScript = item.script !== undefined
  let command: string | undefined
  let script: string | undefined
  if (hasCommand === hasScript) bad('needs a command or a script, not both')
  else if (hasCommand) {
    const c = item.command
    if (typeof c !== 'string' || c.trim() === '' || SHELL_SYNTAX.test(c) || TEXT_CONTROL.test(c)) bad('command must be a program name or an absolute path, without shell syntax')
    else if (/[\\/]/.test(c) && !(c.startsWith('/') || c.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(c))) bad(`command ${c} is a relative path; use a name found on PATH, an absolute path or a script`)
    else command = c.trim()
  } else {
    script = relative('script', item.script)
    if (script !== undefined && !SCRIPT.test(script)) script = bad(`script ${script} is not a .js, .mjs or .cjs file`)
  }

  let version: AgentDeclaration['version']
  if (item.version !== undefined) {
    const v = item.version
    if (hasScript && !hasCommand) bad("version is for a command: a script's version is the plugin's")
    else if (!isObject(v)) bad('version must be { "args": [...], "min": "x.y.z" }')
    else {
      const a = args('version.args', v.args, AGENT_DECLARATION_LIMITS.versionArgs)
      if (v.min !== undefined && !isSemver(v.min)) bad(`version.min ${String(v.min)} is not a semver version`)
      else if (a !== undefined) version = { args: a, ...(typeof v.min === 'string' ? { min: v.min } : {}) }
    }
  }

  let install: AgentDeclaration['install']
  if (item.install !== undefined) {
    const i = item.install
    if (!isObject(i)) bad('install must be { "docs": "https://...", "command": { "win32": "..." } }')
    else {
      const out: NonNullable<AgentDeclaration['install']> = {}
      if (i.docs !== undefined) {
        let https = false
        try {
          https = typeof i.docs === 'string' && i.docs.length <= 500 && new URL(i.docs).protocol === 'https:'
        } catch {
          https = false
        }
        if (https) out.docs = i.docs as string
        else bad('install.docs must be an https: address')
      }
      if (i.command !== undefined) {
        if (!isObject(i.command)) bad('install.command must name a command per platform: win32, darwin, linux')
        else
          for (const [platform, c] of Object.entries(i.command)) {
            if (platform !== 'win32' && platform !== 'darwin' && platform !== 'linux') bad(`install.command.${platform} is not win32, darwin or linux`)
            else {
              const t = text(`install.command.${platform}`, c, AGENT_DECLARATION_LIMITS.installCommand)
              if (t !== undefined) (out.command ??= {})[platform] = t
            }
          }
      }
      install = out
    }
  }

  const roles = Array.isArray(item.roles) && item.roles.length > 0 && item.roles.every((r) => (ROLES as readonly unknown[]).includes(r)) && new Set(item.roles).size === item.roles.length ? (item.roles as Role[]) : undefined
  if (roles === undefined) bad(`roles must list at least one of ${ROLES.join(', ')}, each once`)

  let acp: AgentDeclaration['acp']
  if (item.acp !== undefined) {
    const a = item.acp
    if (!isObject(a)) bad('acp must be an object')
    else {
      const list = args('acp.args', a.args ?? [])
      const openMs = ms('acp.openMs', a.openMs, AGENT_DECLARATION_LIMITS.openMs)
      const cancelMs = ms('acp.cancelMs', a.cancelMs, AGENT_DECLARATION_LIMITS.cancelMs)
      const closeGraceMs = ms('acp.closeGraceMs', a.closeGraceMs, AGENT_DECLARATION_LIMITS.closeGraceMs)
      let signIn: string[] | undefined
      if (a.signIn !== undefined) {
        const s = a.signIn
        if (!Array.isArray(s) || s.length === 0 || s.length > AGENT_DECLARATION_LIMITS.signInPhrases)
          bad(`acp.signIn must list 1 to ${AGENT_DECLARATION_LIMITS.signInPhrases} phrases the agent says when nobody is signed in`)
        else {
          const phrases = s.map((p, n) => text(`acp.signIn[${n}]`, p, AGENT_DECLARATION_LIMITS.signInPhrase))
          if (phrases.every((p) => p !== undefined)) signIn = phrases as string[]
        }
      }
      if (list !== undefined)
        acp = {
          args: list,
          ...(openMs !== undefined ? { openMs } : {}),
          ...(cancelMs !== undefined ? { cancelMs } : {}),
          ...(closeGraceMs !== undefined ? { closeGraceMs } : {}),
          ...(signIn !== undefined ? { signIn } : {})
        }
    }
  }

  let terminal: DeclaredTerminal | undefined
  if (item.terminal !== undefined) {
    const t = item.terminal
    if (!isObject(t)) bad('terminal must be an object')
    else {
      const list = args('terminal.args', t.args ?? [])
      const status = t.status === 'osc7501' || t.status === 'none' ? t.status : bad('terminal.status must be osc7501 or none')
      let prompt: DeclaredTerminal['prompt'] | undefined
      if (!isObject(t.prompt)) bad('terminal.prompt must be { "args": [..."{prompt}"...] } or { "typed": { "after": "..." } }')
      else if (t.prompt.typed !== undefined) {
        const after = isObject(t.prompt.typed) ? text('terminal.prompt.typed.after', t.prompt.typed.after, AGENT_DECLARATION_LIMITS.hint) : bad('terminal.prompt.typed must be { "after": "..." }')
        if (after !== undefined && status !== undefined)
          prompt = status === 'osc7501' ? { typed: { after } } : bad('terminal.prompt.typed needs terminal.status osc7501: a typed prompt waits for the agent to wait')
      } else prompt = slotted('terminal.prompt', t.prompt, '{prompt}')
      const sessionId = t.sessionId === undefined ? undefined : slotted('terminal.sessionId', t.sessionId, '{id}')
      const resume = t.resume === undefined ? undefined : slotted('terminal.resume', t.resume, '{id}')
      const ask = t.ask === undefined ? undefined : plain('terminal.ask', t.ask)
      const skip = t.skip === undefined ? undefined : plain('terminal.skip', t.skip)
      const ready = t.ready === undefined ? undefined : text('terminal.ready', t.ready, AGENT_DECLARATION_LIMITS.hint)
      if (list !== undefined && status !== undefined && prompt !== undefined)
        terminal = {
          args: list,
          prompt,
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(resume !== undefined ? { resume } : {}),
          ...(ask !== undefined ? { ask } : {}),
          ...(skip !== undefined ? { skip } : {}),
          status,
          ...(ready !== undefined ? { ready } : {})
        }
    }
  }
  if (item.acp === undefined && item.terminal === undefined) bad('needs acp, terminal or both: how Astera starts it')

  let account: DeclaredAccount | undefined
  if (item.account !== undefined) {
    const a = item.account
    if (!isObject(a)) bad('account must be an object')
    else {
      const homeEnv = envName('account.homeEnv', a.homeEnv)
      const pcDir = a.pcDir === undefined ? undefined : relative('account.pcDir', a.pcDir)
      const secretFiles = relatives('account.secretFiles', a.secretFiles, AGENT_DECLARATION_LIMITS.secretFiles)
      const secretDirs = relatives('account.secretDirs', a.secretDirs, AGENT_DECLARATION_LIMITS.secretDirs)
      let clearEnv: string[] | undefined = []
      if (a.clearEnv !== undefined) {
        if (!Array.isArray(a.clearEnv) || a.clearEnv.length > AGENT_DECLARATION_LIMITS.clearEnv) clearEnv = bad(`account.clearEnv must list at most ${AGENT_DECLARATION_LIMITS.clearEnv} variables`)
        else {
          const names = a.clearEnv.map((n) => envName('account.clearEnv', n))
          clearEnv = names.every((n) => n !== undefined) ? (names as string[]) : undefined
        }
      }
      let signIn: DeclaredAccount['signIn'] | undefined = { in: 'session' }
      if (a.signIn !== undefined) {
        const s = a.signIn
        if (isObject(s) && s.in === 'session') {
          const hint = s.hint === undefined ? undefined : text('account.signIn.hint', s.hint, AGENT_DECLARATION_LIMITS.hint)
          signIn = s.hint !== undefined && hint === undefined ? undefined : { in: 'session', ...(hint !== undefined ? { hint } : {}) }
        } else if (isObject(s) && s.in === 'terminal' && Array.isArray(s.args) && s.args.length <= AGENT_DECLARATION_LIMITS.signInArgs && s.args.every((x) => typeof x === 'string' && PLAIN_WORD.test(x)))
          signIn = { in: 'terminal', args: [...(s.args as string[])] }
        else signIn = bad(`account.signIn must be { "in": "session", "hint": "..." } or { "in": "terminal", "args": [at most ${AGENT_DECLARATION_LIMITS.signInArgs} plain words] }`)
      }
      let signedIn: DeclaredAccount['signedIn'] | null = null
      if (a.signedIn !== undefined) {
        const files = isObject(a.signedIn) ? relatives('account.signedIn.files', a.signedIn.files, AGENT_DECLARATION_LIMITS.signedInFiles) : bad('account.signedIn must be { "files": [...] }')
        signedIn = files !== undefined && files.length > 0 ? { files } : files === undefined ? undefined : bad('account.signedIn.files must name a file')
      }
      if (homeEnv !== undefined && secretFiles !== undefined && secretDirs !== undefined && clearEnv !== undefined && signIn !== undefined && signedIn !== undefined)
        account = {
          homeEnv,
          ...(pcDir !== undefined ? { pcDir } : {}),
          secretFiles,
          secretDirs,
          clearEnv,
          signIn,
          ...(signedIn !== null ? { signedIn } : {})
        }
    }
  }

  if (!keepBuiltIn && command !== undefined && problems.length === 0) {
    const builtIn = declarationIdentities({ command, ...(acp ? { acp } : {}), ...(terminal ? { terminal } : {}) }).find((x) => BUILTIN_IDENTITIES.has(x))
    if (builtIn !== undefined) bad(`runs ${builtIn.replace(/^\w+:/, '')}, an agent Astera has built in; add it from Settings instead`)
  }
  if (problems.length > 0 || name === undefined || publisher === undefined || roles === undefined) return { ok: false, problems }
  return {
    ok: true,
    agent: {
      id,
      name,
      publisher,
      ...(icon !== undefined ? { icon } : {}),
      ...(command !== undefined ? { command } : {}),
      ...(script !== undefined ? { script } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(install !== undefined ? { install } : {}),
      roles: [...roles],
      ...(acp !== undefined ? { acp } : {}),
      ...(terminal !== undefined ? { terminal } : {}),
      ...(account !== undefined ? { account } : {})
    }
  }
}

/** `astera.contributes.agents`: each declaration checked, named once, at most AGENT_DECLARATION_LIMITS.agents, and no two on one
 *  program. Each problem is named by its field; a declaration with any is left out. `o.keepBuiltIn`: see declarationOf. */
export function agentDeclarationsOf(v: unknown, problems: string[], o: { keepBuiltIn?: boolean } = {}): AgentDeclaration[] {
  const field = 'astera.contributes.agents'
  if (v === undefined) return []
  if (!Array.isArray(v)) {
    problems.push(`${field} is not a list`)
    return []
  }
  if (v.length > AGENT_DECLARATION_LIMITS.agents) {
    problems.push(`${field} lists ${v.length}; at most ${AGENT_DECLARATION_LIMITS.agents}`)
    return []
  }
  const out: AgentDeclaration[] = []
  const programs = new Map<string, string>()
  for (const item of v) {
    if (!isObject(item)) {
      problems.push(`${field}: an entry is not an object`)
      continue
    }
    const id = item.id
    if (typeof id !== 'string' || !MANIFEST_PATTERNS.contributionId.test(id)) {
      problems.push(`${field}: ${String(id)} is not an id of lower-case letters, digits and . _ - (at most 64)`)
      continue
    }
    if (out.some((a) => a.id === id)) {
      problems.push(`${field} names ${id} twice`)
      continue
    }
    const r = declarationOf(item, id, o.keepBuiltIn === true)
    if (!r.ok) {
      for (const p of r.problems) problems.push(`${field}: ${id}: ${p}`)
      continue
    }
    const shared = declarationIdentities(r.agent).find((x) => programs.has(x))
    if (shared !== undefined) {
      problems.push(`${field}: ${id}: runs ${shared.replace(/^\w+:/, '')}, which ${programs.get(shared)} runs as well; one agent per program`)
      continue
    }
    for (const x of declarationIdentities(r.agent)) programs.set(x, id)
    out.push(r.agent)
  }
  return out
}

/** An argument as a line shows it: a word as itself, anything else (a space, a quote, nothing) in JSON quotes, so two
 *  different lists never read the same. */
const shownArg = (a: string): string => (/^[^\s"'\\]+$/.test(a) ? a : JSON.stringify(a))

/** What a person approves of one agent, a line each (provider plugin SDK design §6): what each side runs with each of its
 *  argument lists, and where an account keeps its sign-in. An update that changes a line asks again; a name, an icon, roles
 *  or a text Astera shows do not change one. */
export function agentRunLines(a: AgentDeclaration): string[] {
  const program = a.script !== undefined ? `script ${shownArg(a.script)}` : shownArg(a.command ?? '')
  const run = (args: readonly string[]): string => [program, ...args.map(shownArg)].join(' ')
  const words = (args: readonly string[]): string => args.map(shownArg).join(' ')
  const t = a.terminal
  const account = a.account
  return [
    ...(a.acp ? [`acp: ${run(a.acp.args)}`] : []),
    ...(t ? [`terminal: ${run(t.args)}`] : []),
    ...(t && 'args' in t.prompt ? [`terminal.prompt: ${words(t.prompt.args)}`] : []),
    ...(t?.sessionId ? [`terminal.sessionId: ${words(t.sessionId.args)}`] : []),
    ...(t?.resume ? [`terminal.resume: ${words(t.resume.args)}`] : []),
    ...(t?.ask ? [`terminal.ask: ${words(t.ask.args)}`] : []),
    ...(t?.skip ? [`terminal.skip: ${words(t.skip.args)}`] : []),
    ...(account ? [`account.homeEnv: ${account.homeEnv}`] : []),
    ...(account && account.secretFiles.length > 0 ? [`account.secretFiles: ${account.secretFiles.map(shownArg).join(', ')}`] : []),
    ...(account && account.secretDirs.length > 0 ? [`account.secretDirs: ${account.secretDirs.map(shownArg).join(', ')}`] : []),
    ...(account?.signIn.in === 'terminal' ? [`account.signIn: ${run(account.signIn.args)}`] : [])
  ]
}

/** A declared agent as an install's consent shows it (provider plugin SDK design §6, the approved mockup): the line each side
 *  runs, written as agentRunLines writes it, whether its program is a script Astera's Node runs, the variable each
 *  account's folder goes in, and what else runs that an update asks again about: the arguments a terminal adds for each
 *  permission mode (`ask`, `skip`) and a sign in in a terminal (`signIn`, its whole line). */
export type ConsentAgent = {
  id: string
  name: string
  publisher: string
  icon?: { viewBox: string; d: string }
  chat?: string
  terminal?: string
  ask?: string
  skip?: string
  script: boolean
  homeEnv?: string
  signIn?: string
}

/** The agents an inspection's `contributes` declares (it came as JSON from the Host, so anything else in the list is left
 *  out), as the consent shows them. */
export function consentAgentsOf(contributes: unknown): ConsentAgent[] {
  const agents = typeof contributes === 'object' && contributes !== null ? (contributes as { agents?: unknown }).agents : undefined
  if (!Array.isArray(agents)) return []
  const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
  const args = (v: unknown): string[] | undefined => {
    const a = typeof v === 'object' && v !== null ? (v as { args?: unknown }).args : undefined
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : undefined
  }
  return agents.flatMap((raw): ConsentAgent[] => {
    if (typeof raw !== 'object' || raw === null) return []
    const a = raw as Record<string, unknown>
    const id = text(a.id)
    if (id === undefined) return []
    const script = text(a.script)
    const program = shownArg(script ?? text(a.command) ?? '')
    const line = (side: string[] | undefined): string | undefined => (side === undefined ? undefined : [program, ...side.map(shownArg)].join(' '))
    const chat = line(args(a.acp))
    const terminal = line(args(a.terminal))
    const slot = (key: 'ask' | 'skip'): string | undefined => {
      const v = typeof a.terminal === 'object' && a.terminal !== null ? args((a.terminal as Record<string, unknown>)[key]) : undefined
      return v === undefined ? undefined : v.map(shownArg).join(' ')
    }
    const ask = slot('ask')
    const skip = slot('skip')
    const icon = a.icon as { viewBox?: unknown; d?: unknown } | undefined
    const account = typeof a.account === 'object' && a.account !== null ? (a.account as { homeEnv?: unknown; signIn?: unknown }) : undefined
    const homeEnv = text(account?.homeEnv)
    const signInOf = account?.signIn as { in?: unknown } | undefined
    const signIn = signInOf?.in === 'terminal' ? line(args(signInOf)) : undefined
    return [
      {
        id,
        name: text(a.name) ?? id,
        publisher: text(a.publisher) ?? '',
        ...(icon && typeof icon.viewBox === 'string' && typeof icon.d === 'string' ? { icon: { viewBox: icon.viewBox, d: icon.d } } : {}),
        ...(chat !== undefined ? { chat } : {}),
        ...(terminal !== undefined ? { terminal } : {}),
        ...(ask !== undefined ? { ask } : {}),
        ...(skip !== undefined ? { skip } : {}),
        script: script !== undefined,
        ...(homeEnv !== undefined ? { homeEnv } : {}),
        ...(signIn !== undefined ? { signIn } : {})
      }
    ]
  })
}

/** One of agentRunLines' lines taken apart: its key (`acp`, `terminal`, `account.homeEnv`, …), what follows, and whether
 *  the program it names is a script Astera's Node runs. */
export function runLineParts(line: string): { key: string; value: string; script: boolean } {
  const at = line.indexOf(': ')
  const key = at === -1 ? '' : line.slice(0, at)
  const rest = at === -1 ? line : line.slice(at + 2)
  return rest.startsWith('script ') ? { key, value: rest.slice('script '.length), script: true } : { key, value: rest, script: false }
}

/** Every agent's run lines, each after its id: what `plugins dev` holds as approved and compares a folder against. */
export const agentApprovalLines = (agents: readonly AgentDeclaration[] | undefined): string[] => (agents ?? []).flatMap((a) => agentRunLines(a).map((l) => `${a.id} ${l}`))
