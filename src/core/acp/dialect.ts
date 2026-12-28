// What one agent does over ACP that the others do not, by preset. Every other agent has no dialect, and its connection is
// as it was. A dialect names what would let its agent approve by itself, since in a chat of Astera's every approval is
// Astera's to ask (acpPermissions.ts): the config values it may not stand on, put back wherever they turn up, and the
// slash commands that set them. Node-free.
//
// Copilot's is measured on Copilot CLI 1.0.128 and 1.0.106 (2026-12-16). Which of its commands switch it to approving by
// itself, and where a command's exit code is, are also how Orca reads it (github.com/stablyai/orca, MIT). The others were
// measured on 2026-12-17: Grok Build 1.0.112 and 2.0.21, Kimi Code 2.10.1, Qwen Code 0.30.5, Pi 1.10.0 through pi-acp 0.0.36.
// DeepSeek Harness was measured on 0.3.0-rc.2 and rc.3 on 2026-12-18; the words it signs in with are Orca's (DSH_AUTH_PATTERN).
// Hermes Agent was measured on 1.0.7 on 2026-12-18 and 19; how a command's result gives its exit code (HERMES_TERMINAL_RESULT)
// and its second sign-in sentence are Orca's hermes-dialect.ts (github.com/stablyai/orca, MIT).
import { presetOf, type ExternalReviewer, type PresetKey } from '../settings/externalReviewers'
import { declaredAgentOf } from '../agents/declared'
import type { AcpCommand, AcpConfigOption, AcpUpdate } from './connection'
import { PI_ASK_CHOICES, PI_ASK_TITLE, PI_SHELL_TOOLS } from './piAsk'

interface HeldOption {
  id: string
  /** Whether the agent may stand on `value`. */
  allows(value: string): boolean
  /** What it is put back to. */
  back: string
}

export interface AcpDialect {
  held: readonly HeldOption[]
  /** Lower case, without the slash; an alias the agent does not list too. */
  withheldCommands: readonly string[]
  /** An update as the other agents would have sent it. */
  update?(u: AcpUpdate['update']): AcpUpdate['update']
  /** The same of what `session/request_permission` is given. */
  permission?(p: Record<string, unknown>): Record<string, unknown>
  /** The `usage` of a turn's answer, for one that gives it elsewhere; undefined when it is not there. */
  usage?(answer: Record<string, unknown>): unknown
  /** What went wrong, of a message in which the agent itself says so and then ends its turn as if it were done. */
  errorIn?(u: AcpUpdate['update']): string | undefined
  /** What it says by itself when a declined request ends its turn: no word of the model's. */
  declinedNotice?: string
  /** The words of an error it answers when nobody is signed in, for one that says so with no code of its own; also read in
   *  what the agent said in a turn that then failed, for one that says it there and fails with a bare error (Hermes). */
  signIn?: RegExp
  /** How long a session/new or a reopen waits, for an agent slower to open than OPEN_TIMEOUT_MS allows. */
  openMs?: number
  /** How long a dispose with no turn running gives the agent to end by itself once its input is closed, before its tree is
   *  killed: for one whose tree holds what other windows of it share (Hermes's gateway). */
  closeGraceMs?: number
  /** How long a cancel waits for the turn's answer, for an agent slower to answer one than CANCEL_WAIT_MS allows. */
  cancelMs?: number
  /** How long the agent gives a chat's MCP servers to answer before it goes on without them, for one that gives them only
   *  seconds (Hermes, fixed in it): the Host warms the Astera tools as it starts (chatTools.ts warm). */
  mcpConnectMs?: number
}

const COPILOT_MODE = 'https://agentclientprotocol.com/protocol/session-modes#'
const COPILOT_ERROR = 'Error: '

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** These agents call a command that ran `completed` whatever it exited with; the code is beside its output, where
 *  `exitOf` finds it. */
const failedExit = (exitOf: (rawOutput: Record<string, unknown>) => unknown) => (u: AcpUpdate['update']): AcpUpdate['update'] => {
  if (u.sessionUpdate !== 'tool_call_update' || u.status !== 'completed' || !isObj(u.rawOutput)) return u
  const code = exitOf(u.rawOutput)
  return typeof code === 'number' && code !== 0 ? { ...u, status: 'failed' } : u
}

function copilotExit({ contents }: Record<string, unknown>): unknown {
  const exit = Array.isArray(contents) ? contents.find((c) => isObj(c) && c.type === 'shell_exit') : undefined
  return isObj(exit) ? exit.exitCode : undefined
}

/** The card calls an `allow_always` "in this session", so one whose answer the agent keeps for longer is not offered. */
const sessionOnly = (lasts: (optionId: string) => boolean) => (p: Record<string, unknown>): Record<string, unknown> =>
  Array.isArray(p.options) ? { ...p, options: p.options.filter((o) => !isObj(o) || o.kind !== 'allow_always' || lasts(String(o.optionId))) } : p

/** The texts of a tool call's content. */
const textsOf = (content: unknown): string[] =>
  Array.isArray(content) ? content.flatMap((c) => (isObj(c) && isObj(c.content) && typeof c.content.text === 'string' ? [c.content.text] : [])) : []

/** An object written as JSON; null for anything else. */
function objectIn(text: string | undefined): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text ?? '')
    return isObj(v) ? v : null
  } catch {
    return null
  }
}

const KIMI_ASKS = 'Requesting approval to '
/** What Kimi says it does, with a command by itself. */
const kimiTitle = (title: string): string => title.replace(/^Running: /, '')

/** Kimi titles a command `Bash` until it runs, so one that was refused would never say what it was. */
function kimiUpdate(u: AcpUpdate['update']): AcpUpdate['update'] {
  if (u.kind !== 'execute' || typeof u.title !== 'string') return u
  const command = u.sessionUpdate === 'tool_call' ? objectIn(textsOf(u.content)[0])?.command : undefined
  return { ...u, title: typeof command === 'string' && command !== '' ? command : kimiTitle(u.title) }
}

/** Its question has the tool's name for a title, no kind, and what it would do as the last of its texts. */
function kimiPermission(p: Record<string, unknown>): Record<string, unknown> {
  if (!isObj(p.toolCall)) return p
  const what = textsOf(p.toolCall.content).find((t) => t.startsWith(KIMI_ASKS))?.slice(KIMI_ASKS.length)
  if (what === undefined) return p
  const kind = p.toolCall.title === 'Bash' ? 'execute' : p.toolCall.title === 'Write' || p.toolCall.title === 'Edit' ? 'edit' : undefined
  return { ...p, toolCall: { ...p.toolCall, title: kimiTitle(what), ...(kind !== undefined ? { kind } : {}) } }
}

/** pi-acp hands on a question of an extension as a permission with a name for each choice. Astera's own (piAsk.ts) says in
 *  its title what it asks about; any other is the person's and stays as it is. */
function piPermission(p: Record<string, unknown>): Record<string, unknown> {
  const title = isObj(p.toolCall) && typeof p.toolCall.title === 'string' ? p.toolCall.title : ''
  const ask = title.startsWith(PI_ASK_TITLE) ? objectIn(title.slice(PI_ASK_TITLE.length)) : null
  if (ask === null || typeof ask.tool !== 'string' || typeof ask.what !== 'string' || typeof ask.id !== 'string') return p
  const shell = PI_SHELL_TOOLS.includes(ask.tool)
  return {
    ...p,
    toolCall: { toolCallId: ask.id, title: shell ? ask.what : `${ask.tool} ${ask.what}`, kind: shell ? 'execute' : ask.tool === 'write' || ask.tool === 'edit' ? 'edit' : 'other' },
    options: Array.isArray(p.options) ? p.options.map((o) => (isObj(o) && o.name === PI_ASK_CHOICES.session ? { ...o, kind: 'allow_always' } : o)) : p.options
  }
}

/** A command's result as Hermes writes it (Orca's TERMINAL_RESULT): its output, then its exit code, then what was approved. */
const HERMES_TERMINAL_RESULT = /^terminal result\n(?:- \*\*output:\*\* ([\s\S]*?)\n)?- \*\*exit_code:\*\* (-?\d+)(?:\n- \*\*(?:approval|error):\*\* [^\n]*)*$/u
const HERMES_EXIT = '\n- **exit_code:** '

/** Hermes calls a command `completed` whatever it exited with. Read only where its result names one exit code: an output that
 *  names one too could be taken for it (Orca reads it so). */
function hermesUpdate(u: AcpUpdate['update']): AcpUpdate['update'] {
  if (u.sessionUpdate !== 'tool_call_update' || u.status !== 'completed') return u
  const [first] = textsOf(u.content)
  if (first === undefined || first.split(HERMES_EXIT).length !== 2) return u
  const code = HERMES_TERMINAL_RESULT.exec(first)?.[2]
  return code !== undefined && Number(code) !== 0 ? { ...u, status: 'failed' } : u
}

const ASKING_OR_PLANNING: HeldOption = { id: 'mode', allows: (v) => v === 'default' || v === 'plan', back: 'default' }

/** Grok's counts are under `_meta`, two of them with names of their own. */
function grokUsage({ _meta }: Record<string, unknown>): unknown {
  const u = isObj(_meta) ? _meta.usage : undefined
  return isObj(u) ? { ...u, thoughtTokens: u.reasoningTokens, cachedWriteTokens: u.cacheCreationTokens } : undefined
}

/** Its tools (its tool catalog), by what they do and by the input that says what they do it to. */
const DSH_TOOLS: Readonly<Record<string, { kind: string; by?: string }>> = {
  bash: { kind: 'execute', by: 'command' },
  pwsh: { kind: 'execute', by: 'command' },
  write: { kind: 'edit', by: 'file_path' },
  edit: { kind: 'edit', by: 'file_path' },
  apply_patch: { kind: 'edit' },
  read: { kind: 'read', by: 'file_path' },
  read_image: { kind: 'read', by: 'file_path' },
  grep: { kind: 'search', by: 'pattern' },
  glob: { kind: 'search', by: 'pattern' },
  web_fetch: { kind: 'fetch', by: 'url' }
}
const DSH_FILE = 'file_path'

/** DeepSeek titles a call by its tool's name and calls every kind `other`; a call it makes again to be let out of its sandbox
 *  carries the reason as `justification`. */
function dshUpdate(u: AcpUpdate['update']): AcpUpdate['update'] {
  if (u.sessionUpdate !== 'tool_call' || typeof u.title !== 'string' || !isObj(u.rawInput)) return u
  const tool = Object.hasOwn(DSH_TOOLS, u.title) ? DSH_TOOLS[u.title] : undefined
  if (tool === undefined) return u
  const input = u.rawInput
  const what = tool.by !== undefined && typeof input[tool.by] === 'string' && input[tool.by] !== '' ? (input[tool.by] as string) : u.title
  const why = typeof input.justification === 'string' && input.justification !== '' ? `: ${input.justification}` : ''
  const file = tool.by === DSH_FILE && what !== u.title && u.locations === undefined ? { locations: [{ path: what }] } : {}
  return { ...u, title: what + why, kind: tool.kind, ...file }
}

const DIALECTS: Partial<Record<PresetKey, AcpDialect>> = {
  copilot: {
    held: [
      // Its autopilot mode turns allow_all on for as long as it runs
      { id: 'mode', allows: (v) => v !== `${COPILOT_MODE}autopilot`, back: `${COPILOT_MODE}agent` },
      { id: 'allow_all', allows: (v) => v === 'off', back: 'off' }
    ],
    withheldCommands: ['allow-all', 'yolo', 'permissions', 'autopilot', 'goal'],
    update: failedExit(copilotExit),
    // A message of the model's has an id; one without is Copilot's own
    errorIn: (u) => (u.messageId === undefined && isObj(u.content) && typeof u.content.text === 'string' && u.content.text.startsWith(COPILOT_ERROR) ? u.content.text.slice(COPILOT_ERROR.length) : undefined),
    declinedNotice: 'Info: Operation cancelled by user'
  },
  grok: {
    // Its mode is none of its options: its start says it (REVIEWER_PRESETS), over what its settings say
    held: [],
    withheldCommands: ['always-approve', 'auto-review', 'auto', 'yolo'],
    update: failedExit((o) => o.exit_code),
    permission: sessionOnly((id) => id.endsWith('-session')),
    usage: grokUsage
  },
  kimi: { held: [ASKING_OR_PLANNING], withheldCommands: ['auto', 'yolo', 'permission'], update: kimiUpdate, permission: kimiPermission },
  qwen: {
    held: [ASKING_OR_PLANNING],
    // The last three put another conversation in the place of this one
    withheldCommands: ['approval-mode', 'clear', 'reset', 'new'],
    update: failedExit((o) => o.exitCode),
    permission: sessionOnly(() => false)
  },
  pi: { held: [], withheldCommands: [], permission: piPermission },
  // Whether it asks is the mode it starts in (DSH_PERMISSION_MODE, spawn.ts), which none of its options or commands sets
  'deepseek-harness': {
    held: [],
    withheldCommands: [],
    update: dshUpdate,
    signIn: /no api key for provider route|deepseek_api_key|api key.*missing|unauthorized|authentication required|invalid api key|not signed in/i
  },
  hermes: {
    // Its edits ask only while this is ask; whether a dangerous command asks is its profile's (hermesAsksNever)
    held: [{ id: 'edit_approval_policy', allows: (v) => v === 'ask', back: 'ask' }],
    // The last three put another conversation in the place of this one; /compress is left to it
    withheldCommands: ['yolo', 'approvals', 'reset', 'new', 'clear'],
    update: hermesUpdate,
    signIn: /has no model provider set|Hermes is not connected to any AI provider yet\./,
    // A cold gateway starts in about a minute and session/new takes up to 40 s more (measured)
    openMs: 180_000,
    // Its gateway is in its tree and every Hermes window of the root shares it; it ends in under half a second once its input
    // closes (measured), and the Host waits EXIT_WAIT_MS (5 s) for the end
    closeGraceMs: 2_000,
    // It answers a cancel about 3 s after it when idle and past 5 s while busy (measured): a cancel not answered in time ends
    // its tree, the gateway every Hermes window of the root shares with it
    cancelMs: 15_000,
    // Its chat MCP servers get connect_timeout=5 (gateway/session_local_mcp.py), and it goes on without one that misses it
    mcpConnectMs: 5_000
  }
}

export const dialectOf = (preset: PresetKey | null): AcpDialect | undefined => (preset === null ? undefined : DIALECTS[preset])

/** The dialect a registration speaks: a declared agent's is data its plugin gives (provider plugin SDK §7: waits and the
 *  words it says when nobody is signed in, matched as plain words in any case, never a pattern a plugin wrote); any other
 *  its preset's. Undefined for a declared key the list does not hold, whose start is refused before anything opens. */
export function agentDialectOf(r: Pick<ExternalReviewer, 'command' | 'args' | 'preset' | 'plugin'>): AcpDialect | undefined {
  if (r.plugin === undefined) return dialectOf(presetOf(r))
  const acp = declaredAgentOf(r.plugin)?.acp
  if (acp === undefined) return undefined
  const words = acp.signIn ?? []
  return {
    held: [],
    withheldCommands: [],
    ...(acp.openMs !== undefined ? { openMs: acp.openMs } : {}),
    ...(acp.cancelMs !== undefined ? { cancelMs: acp.cancelMs } : {}),
    ...(acp.closeGraceMs !== undefined ? { closeGraceMs: acp.closeGraceMs } : {}),
    ...(words.length > 0 ? { signIn: new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i') } : {})
  }
}

const heldOf = (d: AcpDialect, o: AcpConfigOption): HeldOption | undefined => d.held.find((h) => h.id === o.id)

/** The options a chat offers: without the values the agent may not stand on, and without an option that leaves no choice. */
export function shownOptions(d: AcpDialect, options: readonly AcpConfigOption[]): AcpConfigOption[] {
  return options.flatMap((o) => {
    const h = heldOf(d, o)
    if (h === undefined) return [o]
    const left = (o.options ?? []).filter((x) => h.allows(x.value))
    return left.length > 1 ? [{ ...o, options: left }] : []
  })
}

/** What has to be set for the agent to ask again; empty when it asks. */
export function heldBack(d: AcpDialect, options: readonly AcpConfigOption[]): { id: string; value: string }[] {
  return d.held.flatMap((h) => {
    const now = options.find((o) => o.id === h.id)?.currentValue
    return now === undefined || (typeof now === 'string' && h.allows(now)) ? [] : [{ id: h.id, value: h.back }]
  })
}

export const shownCommands = <T extends Pick<AcpCommand, 'name'>>(d: AcpDialect, commands: readonly T[]): T[] => commands.filter((c) => !d.withheldCommands.includes(c.name.toLowerCase()))

/** The withheld command a prompt starts with, `/allow-all`; null when it starts with none. */
export function withheldCommandIn(d: AcpDialect | undefined, text: string): string | null {
  const name = /^\s*\/([^\s/]+)/.exec(text)?.[1].toLowerCase()
  return name !== undefined && d?.withheldCommands.includes(name) ? `/${name}` : null
}
