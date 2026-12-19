import { existsSync } from 'node:fs'
import path from 'node:path'
import { captureCommand } from '../sessions/statusline'
import { TERMINAL_PRESETS } from './ids'
import { presetOf, type ExternalReviewer } from '../settings/externalReviewers'
import { agyAccountDirOf, agyDirFlag } from '../agents/agyAccount'
import { DSH_PERMISSION, GROK_APPROVES } from '../agents/homeAgents'
import { guideSkillDirOf } from './guide'
import { mergeOpencodeContent } from '../modelProfiles/opencodeConfig'
import { AGENT_SHELL_ENV } from '../sessions/cliEnvKeys'
import { declaredStartOf } from '../agents/declared'
import { declaredTerminalLaunchOf } from './declaredLaunch'

export interface TerminalLaunch {
  args: string[]
  env: Record<string, string>
  files: { path: string; content: string }[]
  status: 'osc7501' | 'plugin' | 'none'
  statusReason?: string
  /** The conversation the agent is started on, when the launch names it (OpenCode 2.x, `--session`; Copilot, Grok Build, Qwen
   *  Code and Pi, `--session-id`). */
  conversationId?: string
  /** The first prompt of an agent that takes none on its command line (Kimi Code): given to it once it is free and has shown
   *  `after`, which it writes when its input box is there. */
  typed?: { text: string; after: string }
  /** The program to run in place of the registration's (DeepSeek Harness: dsh-tui beside dsh). */
  command?: string
  /** What it shows once its input box takes what is typed: nothing is typed into it before (DeepSeek's dsh-tui shows a
   *  guide whose first step is a sign-in, and says it is idle there too). */
  ready?: string
}

/** A launch refused: why, and for some a code the app says in its own words. */
export type LaunchRefusal = { error: string; code?: 'DSH_TUI_MISSING' | 'DSH_TUI_ASKS_NEVER' | 'PLUGIN_AGENT_UNAVAILABLE' }

/** What OpenCode asks about in ask mode. 1.x reads it as OPENCODE_PERMISSION, 2.x inside inline config, which
 *  mergeOpencodeContent writes over the person's own. */
const OPENCODE_ASK = { edit: 'ask', bash: 'ask', webfetch: 'ask' }

/** The leading integer of an `x.y.z` version; null when there is none or no version. */
export function opencodeMajor(version: string | null): number | null {
  const m = version === null ? null : /^\s*v?(\d+)(?:\.|$)/.exec(version)
  return m === null ? null : Number(m[1])
}

/** The agy status fields Astera keeps. `quota.<bucket>.…` stands for every bucket under `quota`. Nothing else
 *  of agy's payload (account email, paths, titles, transcript) is ever written. */
export const AGY_STATUS_FIELDS: readonly string[] = [
  'agent_state',
  'tool_confirmation_pending',
  'conversation_id',
  'model.id',
  'model.display_name',
  'context_window.context_window_size',
  'context_window.used_percentage',
  'context_window.total_input_tokens',
  'context_window.total_output_tokens',
  'quota.<bucket>.remaining_fraction',
  'quota.<bucket>.reset_time',
  'version'
]

/** Run by node from agy's statusLine, as `node <script>` or, on Windows, `require`d from `node -e`: reads the payload on
 *  stdin, writes the allowlisted projection to ASTERA_AGENT_STATUS_OUT atomically, prints nothing and never fails. A quota bucket's name is the one key the payload
 *  chooses that is written, so only a plain one is (BUCKET), and never a name `put` would read as the object's own
 *  machinery. Each run writes through a temp file of its own process, so two runs that overlap never rename each
 *  other's half-written file, and one that gives up removes it. */
export const AGY_CAPTURE_SCRIPT = `'use strict'
const fs = require('fs')
const FIELDS = ${JSON.stringify(AGY_STATUS_FIELDS)}
const BUCKET = /^[A-Za-z0-9_.-]{1,64}$/
const RESERVED = ['__proto__', 'constructor', 'prototype']
function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }
function put(dst, keys, value) {
  let o = dst
  for (let i = 0; i < keys.length - 1; i++) { if (!isObj(o[keys[i]])) o[keys[i]] = {}; o = o[keys[i]] }
  o[keys[keys.length - 1]] = value
}
function pick(src, keys, i, dst, outKeys) {
  if (!isObj(src) && i < keys.length) return
  if (i === keys.length) { if (src !== undefined && (src === null || typeof src !== 'object')) put(dst, outKeys, src); return }
  if (keys[i] === '<bucket>') {
    for (const b of Object.keys(src)) if (BUCKET.test(b) && !RESERVED.includes(b)) pick(src[b], keys, i + 1, dst, outKeys.concat(b))
    return
  }
  if (Object.prototype.hasOwnProperty.call(src, keys[i])) pick(src[keys[i]], keys, i + 1, dst, outKeys.concat(keys[i]))
}
// Windows refuses a rename over a file another process holds open, as the Astera Host does for the moment it reads it:
// a few tries, a short wait apart, and only for that refusal
const BUSY = ['EPERM', 'EACCES', 'EBUSY']
function pause(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch (e) { const end = Date.now() + ms; while (Date.now() < end) {} }
}
function renameRetrying(from, to) {
  for (let attempt = 1; ; attempt++) {
    try { fs.renameSync(from, to); return } catch (e) {
      if (attempt >= 5 || !BUSY.includes(e && e.code)) throw e
      pause(10 + attempt * 5)
    }
  }
}
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (c) => { input += c })
process.stdin.on('end', () => {
  try {
    const out = process.env.ASTERA_AGENT_STATUS_OUT
    if (!out) return
    const src = JSON.parse(input)
    const kept = {}
    for (const f of FIELDS) pick(src, f.split('.'), 0, kept, [])
    const tmp = out + '.' + process.pid + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(Object.assign({ at: Date.now() }, kept)))
    try { renameRetrying(tmp, out) } catch (e) {
      try { fs.unlinkSync(tmp) } catch (e2) {}
      throw e
    }
  } catch (e) { /* a status line must never fail the agent */ }
})
process.stdin.on('error', () => {})
`

/** What node runs in agy's statusLine on Windows: the capture script, found through the environment. It names no path,
 *  so it needs no quote. The script reads nothing of how it was started (no argv, `__filename` or `require.main`). */
const AGY_REQUIRE_CAPTURE = 'require(process.env.ASTERA_AGY_CAPTURE)'
/** A program name the `.\<name>` of the statusLine carries as it is. */
const PLAIN_PROGRAM = /^[A-Za-z0-9._-]+$/
/** What cmd acts on in a line after it expands `%ASTERA_AGY_NODE_DIR%` into it (`!` too: delayed expansion eats it). */
const CMD_ACTS_ON = /[%&|<>^"!]/

/**
 * agy's statusLine command and the variables it reads.
 *
 * **On Windows agy runs it through `cmd /C`, as one argument quoted as Go quotes one** (measured with agy 1.5.28): a
 * double quote reaches cmd as `\"` and breaks the line, and a single quote stays a literal character, so no quoting of a
 * path works there. The command holds no quote and no path: the script's path is in ASTERA_AGY_CAPTURE, which agy hands
 * the command with the rest of its environment, and node at a path runs from its own folder, ASTERA_AGY_NODE_DIR. `.\`,
 * since the agent's environment turns off the current-folder lookup (NoDefaultCurrentDirectoryInExePath, agentChildEnv).
 * Measured through agy and through `cmd /C` with a node folder holding a space, Hangul and parentheses.
 *
 * A node whose folder cmd would act on once expanded, or cannot `cd` to (a UNC path), or whose file name is not a plain
 * one, gives the bare `node` instead, found on PATH: a capture that may not find node beats a line cmd misreads. The Host's
 * node on Windows is its runtime's `astera-host.exe` under %LOCALAPPDATA%\astera\host-runtime, or the bare `node` already.
 *
 * Anywhere else agy runs the command through a POSIX shell, which reads captureCommand's quoted form.
 */
function agyStatusLineOf(platform: NodeJS.Platform, node: string, script: string): { command: string; env: Record<string, string> } {
  if (platform !== 'win32') return { command: captureCommand(node, script), env: {} }
  const env: Record<string, string> = { ASTERA_AGY_CAPTURE: script }
  const bare = { command: `node -e ${AGY_REQUIRE_CAPTURE}`, env }
  if (!/[\\/]/.test(node)) return PLAIN_PROGRAM.test(node) ? { command: `${node} -e ${AGY_REQUIRE_CAPTURE}`, env } : bare
  const dir = path.win32.dirname(node).replace(/\//g, '\\')
  const name = path.win32.basename(node)
  if (!path.win32.isAbsolute(node) || dir.startsWith('\\\\') || CMD_ACTS_ON.test(dir) || !PLAIN_PROGRAM.test(name)) return bare
  return { command: `cd /d %ASTERA_AGY_NODE_DIR%&&.\\${name} -e ${AGY_REQUIRE_CAPTURE}`, env: { ...env, ASTERA_AGY_NODE_DIR: dir } }
}

type Options = {
  /** The Host's platform: agy runs its statusLine through cmd on Windows and through a POSIX shell elsewhere. */
  platform: NodeJS.Platform
  sessionDir: string
  nodePath: string
  captureScriptPath: string
  /** The one config folder every OpenCode terminal session of the profile loads (`<profile>/agent-terminals/opencode`).
   *  OpenCode installs its plugin package into each config folder it loads, so one shared folder costs one install per
   *  profile and OpenCode version. The Host writes the status plugin into it; the plugin reads its session's own
   *  ASTERA_AGENT_STATUS_OUT from its process environment. */
  opencodeConfigDir: string
  ask: boolean
  /** The session's own "run without permission checks" (release step 5, Task 7a: the start form's box, ticked): the
   *  agent's own flag that approves without asking, agy `--dangerously-skip-permissions` (with no `agentMode` in its
   *  settings), OpenCode and Kimi `--auto`, Copilot `--allow-all`, Grok
   *  `--always-approve`, Qwen `--approval-mode yolo`, and for Pi, which asks nothing of itself, no extension that asks. Each is one argument of this run, written nowhere, so a resume passes it again. `ask`
   *  wins over it. Set when the session asks for it, or under the app-wide bypass when the session names no choice of its own
   *  (`ticked` in host/agentTerminals.ts: `o.bypass === true || (o.bypass === undefined && !ask)`) (ADR-UA-16, ADR-UA-17). */
  skipPermissions?: boolean
  /** The OpenCode version the Host read for its gate; null when it could not. From 2.0 the session opens on a private
   *  server and reports its state in OSC 7501 itself. */
  opencodeVersion: string | null
  /** The conversation id a new OpenCode 2.x session is started under (`--session`); a resume names its own. */
  opencodeSessionId: string
  /** What a Copilot session's launch depends on (copilotSignIn.ts); `sessionId` is the id a new conversation gets. */
  copilot?: { sessionId: string; signedIn: boolean; asksByDefault: boolean }
  /** What the launch of Grok Build, Kimi Code, Qwen Code or Pi depends on. `sessionId`: the id a new conversation gets;
   *  `resumeToken`: what Kimi and Pi sign the command that brings them back with (core/terminal/programResume.ts);
   *  `kimiMode`: the mode Kimi would open in, null when it could not be read (core/agents/kimiMode.ts); `piAsk`: the
   *  extension that has Pi ask (core/acp/piAsk.ts). */
  home?: { sessionId: string; resumeToken: string; kimiMode?: string | null; piAsk?: string }
  /** The folder holding agy's, Copilot's and Qwen's copy of the orchestration guide (`.agents/skills/...`), added to the session
   *  as a workspace folder; Pi is given the skill in it. Grok and Kimi find theirs in their own folder (guide.ts homeGuideOf). Absent when the Host has no guide to give. OpenCode finds its copy in `opencodeConfigDir` and takes no argument. */
  guideDir?: string
  resume?: string
  /** The session's first prompt, on its command line (release step 2: an agent coordinator's one-line launch prompt): agy,
   *  Copilot and Qwen `-i`, OpenCode `--prompt`, Grok and Pi after `--`; Kimi has none (`typed`). Ignored on a resume, which goes back into the conversation it left. */
  initialPrompt?: string
  hostEnv: Record<string, string | undefined>
  /** The inline config of the model profile an OpenCode session starts on (opencodeProfileConfig), which both majors read
   *  (measured), so it is written whatever the version; absent, OpenCode's own settings, and the launch is as before. */
  modelConfig?: Record<string, unknown>
  /** DeepSeek's terminal program, as the person confirmed it with the registration (`terminal`, beside its dsh). */
  dshTui?: string
  /** Whether that program is there; the disk's answer by default. */
  dshTuiFound?: (p: string) => boolean
}

/** What dsh-tui writes in its input box once the box takes what is typed (0.21.3). */
export const DSH_TUI_READY = 'Say something, or type / for commands'

/** DeepSeek's terminal: the community dsh-tui on its dsh (`--backend=dsh`, as it remembers the last of its backends), in the
 *  folder (`.`, else it opens on a list of conversations first), in English (it chose Chinese on a PC set to Korean). It
 *  reads whether it asks from DSH_PERMISSION_MODE when it starts, over what a person picked in it; on Windows it never asks
 *  whatever it is told ("Windows has no sandbox"), so a session that is to ask is not opened there. */
function dshLaunchOf(o: Options, skip: boolean): TerminalLaunch | LaunchRefusal {
  if (o.dshTui === undefined || !(o.dshTuiFound ?? existsSync)(o.dshTui))
    return { error: 'dsh-tui is not installed beside this dsh. Install it with npm install -g @deepseek-harness-tui/dsh-tui (it needs pnpm), or open DeepSeek as a chat.', code: 'DSH_TUI_MISSING' }
  if (o.platform === 'win32' && !skip)
    return { error: 'dsh-tui runs every command without asking on Windows. Run it without permission checks, or open DeepSeek as a chat, which asks.', code: 'DSH_TUI_ASKS_NEVER' }
  const prompt = o.resume === undefined ? o.initialPrompt : undefined
  return {
    command: o.dshTui,
    args: ['.', '--backend=dsh', ...(o.resume !== undefined ? ['--resume', o.resume] : []), ...(prompt !== undefined ? ['--', prompt] : [])],
    env: {
      DSH_TUI_LANG: 'en',
      [DSH_PERMISSION]: skip ? 'danger-full-access' : 'workspace-write',
      // dsh reads its skills from there too (dsh-skill-filesystem README); dsh-tui adds its own only without it
      ...(o.guideDir !== undefined ? { DSH_BUNDLED_SKILL_DIR: path.dirname(guideSkillDirOf(o.guideDir)) } : {})
    },
    files: [],
    status: 'osc7501',
    ...(o.resume !== undefined ? { conversationId: o.resume } : {}),
    ready: DSH_TUI_READY
  }
}

/** Copilot's command that has it ask before it acts, whatever it was set to. */
const COPILOT_ASK = '/permissions default'

/** What Kimi Code writes when its input box is there (2.5.0 to 2.10.1): after whether the folder can be trusted, and what to
 *  do with an older version's data, were answered. */
const KIMI_READY = 'Welcome to Kimi Code'

/** Copilot's launch. It reports its state in OSC 7501 itself and needs no file. A conversation opens as it was left,
 *  approving everything included, and the settings of the person or their organization can start a new one so; no argument
 *  of the run turns that off, so a session that is to ask says so first (measured, 1.0.128). */
function copilotLaunchOf(o: Options, skip: boolean): TerminalLaunch | { error: string } {
  if (o.copilot === undefined) return { error: 'What this Copilot is signed in to could not be read.' }
  const { sessionId, signedIn, asksByDefault } = o.copilot
  const conversationId = o.resume ?? sessionId
  const prompt = o.resume === undefined ? o.initialPrompt : undefined
  if (o.ask && prompt !== undefined && !asksByDefault)
    return { error: 'Copilot can start without asking unless its settings say otherwise, and a session that is to ask cannot both be told so and be given a first prompt. Set defaultPermissionMode to manual in its settings.json, or run without permission checks.' }
  const first = prompt ?? (o.ask ? COPILOT_ASK : undefined)
  return {
    args: [
      // As in a chat (copilotAcpArgs): without it, a folder nobody signed in to runs as the GitHub CLI's user
      ...(signedIn ? [] : ['--no-auto-login']),
      '--session-id',
      conversationId,
      ...(skip ? ['--allow-all'] : []),
      ...(o.guideDir !== undefined ? ['--add-dir', o.guideDir] : []),
      ...(first !== undefined ? ['-i', first] : [])
    ],
    env: {},
    files: [],
    status: 'osc7501',
    conversationId
  }
}

/** Grok Build's launch. It reports its state in OSC 7501 where it takes the terminal for one that reads it, which the two
 *  variables of the terminal that began it say (its configuration guide; measured, 1.0.112 and 2.0.21). The third keeps its
 *  copies going to the clipboard, which it would otherwise leave to that terminal. */
function grokLaunchOf(o: Options, skip: boolean): TerminalLaunch | { error: string } {
  if (o.home === undefined) return { error: 'No conversation id was made for this Grok Build.' }
  const conversationId = o.resume ?? o.home.sessionId
  const prompt = o.resume === undefined ? o.initialPrompt : undefined
  return {
    args: [
      o.resume !== undefined ? '--resume' : '--session-id',
      conversationId,
      ...(skip ? ['--always-approve'] : o.ask ? ['--permission-mode', 'default'] : []),
      ...(prompt !== undefined ? ['--', prompt] : [])
    ],
    env: { REX_SESSION: o.home.sessionId, REX_BLOCK: o.home.sessionId, GROK_CLIPBOARD_NO_OSC52: '1', ...(o.ask ? { [GROK_APPROVES]: '0' } : {}) },
    files: [],
    status: 'osc7501',
    conversationId
  }
}

/** Kimi Code's launch. No argument of it names a new conversation or has it ask (measured, 2.10.1): it says the first itself
 *  (OSC 7577), and where it would not ask, a session that is to ask is not opened. */
function kimiLaunchOf(o: Options, skip: boolean): TerminalLaunch | { error: string } {
  if (o.home === undefined) return { error: 'What mode this Kimi Code opens in could not be read.' }
  if (o.ask && o.home.kimiMode !== 'manual')
    return {
      error:
        o.resume !== undefined
          ? 'This conversation goes on without asking: it was left in that mode, or default_permission_mode in config.toml says so. Run it without permission checks, or start a new session.'
          : 'Its settings have it run without asking. Remove default_permission_mode from its config.toml, or run without permission checks.'
    }
  const typed = o.resume === undefined ? o.initialPrompt : undefined
  return {
    args: [...(o.resume !== undefined ? ['--session', o.resume] : []), ...(skip ? ['--auto'] : [])],
    env: { PI_PROGRAM_STATUS: '1', OSC7577_TOKEN: o.home.resumeToken },
    files: [],
    status: 'osc7501',
    ...(o.resume !== undefined ? { conversationId: o.resume } : {}),
    ...(typed !== undefined ? { typed: { text: typed, after: KIMI_READY } } : {})
  }
}

/** Qwen Code's launch. It reports its state in OSC 7501 unless told not to, and takes its mode from the argument over what
 *  its settings or the conversation say (measured, 0.30.5). */
function qwenLaunchOf(o: Options, skip: boolean): TerminalLaunch | { error: string } {
  if (o.home === undefined) return { error: 'No conversation id was made for this Qwen Code.' }
  const conversationId = o.resume ?? o.home.sessionId
  const prompt = o.resume === undefined ? o.initialPrompt : undefined
  return {
    args: [
      o.resume !== undefined ? '--resume' : '--session-id',
      conversationId,
      ...(skip ? ['--approval-mode', 'yolo'] : o.ask ? ['--approval-mode', 'default'] : []),
      ...(o.guideDir !== undefined ? ['--add-dir', o.guideDir] : []),
      // In one word: the next one is an option to it when it begins with a dash
      ...(prompt !== undefined ? [`--prompt-interactive=${prompt}`] : [])
    ],
    env: {},
    files: [],
    status: 'osc7501',
    conversationId
  }
}

/** Hermes Agent's terminal (1.0.7, measured 2026-12-18; Orca's launch, github.com/stablyai/orca, MIT): its TUI, which says
 *  its state with OSC 7501 itself. A first prompt is one --query= word, which a prompt that begins with -- cannot break. It
 *  asks as its profile says (approvals.mode, before dangerous commands only), so a session that is to ask opens as it is,
 *  the app saying so beside it; its shell is handed none of Astera's session, only the mark that it is an agent's. */
function hermesLaunchOf(o: Options, skip: boolean): TerminalLaunch {
  const prompt = o.resume === undefined ? o.initialPrompt : undefined
  return {
    args: ['chat', '--tui', ...(skip ? ['--yolo'] : []), ...(o.resume !== undefined ? ['--resume', o.resume] : []), ...(prompt !== undefined ? [`--query=${prompt}`] : [])],
    env: { [AGENT_SHELL_ENV]: '1' },
    files: [],
    status: 'osc7501',
    ...(o.resume !== undefined ? { conversationId: o.resume } : {})
  }
}

/** Pi's launch. It asks nothing before a tool runs, so a session that is to ask loads the extension that does. */
function piLaunchOf(o: Options): TerminalLaunch | { error: string } {
  if (o.home === undefined) return { error: 'No conversation id was made for this Pi.' }
  if (o.ask && o.home.piAsk === undefined) return { error: 'The extension that asks before Pi runs a tool could not be read.' }
  const conversationId = o.resume ?? o.home.sessionId
  const prompt = o.resume === undefined ? o.initialPrompt : undefined
  return {
    args: [
      o.resume !== undefined ? '--session' : '--session-id',
      conversationId,
      ...(o.ask ? ['-e', o.home.piAsk!] : []),
      ...(o.guideDir !== undefined ? ['--skill', guideSkillDirOf(o.guideDir)] : []),
      // Even there, a word that begins with @ is a file to it
      ...(prompt !== undefined ? ['--', prompt.startsWith('@') ? ` ${prompt}` : prompt] : [])
    ],
    env: { PI_PROGRAM_STATUS: '1', OSC7577_TOKEN: o.home.resumeToken },
    files: [],
    status: 'osc7501',
    conversationId
  }
}

/** The pty launch of a registered agent's terminal session: its arguments, extra environment and the files to write first.
 *  The registration's own args are its ACP args; a terminal launch takes only an Antigravity account's folder from them. */
export function terminalLaunchOf(agent: ExternalReviewer, o: Options): TerminalLaunch | LaunchRefusal {
  // A declared agent's, from the declaration the list holds now (provider plugin SDK §7)
  if (agent.plugin !== undefined) {
    const start = declaredStartOf(agent, 'terminal')
    if (!start.ok) return { error: start.error, code: start.code }
    if (o.home === undefined) return { error: `No conversation id was made for ${agent.name}.` }
    return declaredTerminalLaunchOf(start.agent, {
      ask: o.ask,
      ...(o.skipPermissions === true ? { skipPermissions: true } : {}),
      ...(o.resume !== undefined ? { resume: o.resume } : {}),
      ...(o.initialPrompt !== undefined ? { initialPrompt: o.initialPrompt } : {}),
      sessionId: o.home.sessionId,
      resumeToken: o.home.resumeToken,
      platform: o.platform
    })
  }
  const preset = presetOf(agent)
  if (preset === null || !TERMINAL_PRESETS.has(preset)) return { error: 'This agent has no terminal session.' }
  const statusOut = path.join(o.sessionDir, 'status.json')
  const prompt = o.resume === undefined ? o.initialPrompt : undefined
  const skip = o.skipPermissions === true && !o.ask
  if (preset === 'antigravity') {
    const settingsPath = path.join(o.sessionDir, 'agy-settings.json')
    const statusLine = agyStatusLineOf(o.platform, o.nodePath, o.captureScriptPath)
    const settings: Record<string, unknown> = {
      statusLine: { type: 'command', command: statusLine.command, stack_with_default: true }
    }
    if (o.ask) settings.agentMode = ''
    const accountDir = agyAccountDirOf(agent)
    return {
      args: [
        ...(accountDir !== null ? [agyDirFlag(accountDir)] : []),
        '--settings',
        settingsPath,
        ...(skip ? ['--dangerously-skip-permissions'] : []),
        ...(o.guideDir !== undefined ? ['--add-dir', o.guideDir] : []),
        ...(o.resume !== undefined ? ['--conversation', o.resume] : []),
        ...(prompt !== undefined ? ['-i', prompt] : [])
      ],
      env: { AGY_CLI_OSC7501: 'on', ASTERA_AGENT_STATUS_OUT: statusOut, ...statusLine.env },
      files: [{ path: settingsPath, content: JSON.stringify(settings) }],
      status: 'osc7501'
    }
  }
  if (preset === 'copilot') return copilotLaunchOf(o, skip)
  if (preset === 'grok') return grokLaunchOf(o, skip)
  if (preset === 'kimi') return kimiLaunchOf(o, skip)
  if (preset === 'qwen') return qwenLaunchOf(o, skip)
  if (preset === 'pi') return piLaunchOf(o)
  if (preset === 'deepseek-harness') return dshLaunchOf(o, skip)
  if (preset === 'hermes') return hermesLaunchOf(o, skip)
  const major = opencodeMajor(o.opencodeVersion)
  const v2 = major !== null && major >= 2
  const conversationId = o.resume ?? o.opencodeSessionId
  // 2.x: --standalone, since its default TUI shares one background service, which would give every session the first one's
  // environment and token. --session creates the conversation under the id Astera chose
  const args = [
    ...(v2 ? ['--standalone', '--session', conversationId] : o.resume !== undefined ? ['--session', o.resume] : []),
    // Both majors take it, and approve in the TUI what no rule of the person's denies
    ...(skip ? ['--auto'] : []),
    ...(prompt !== undefined ? ['--prompt', prompt] : [])
  ]
  const env: Record<string, string> = { ASTERA_AGENT_STATUS_OUT: statusOut }
  // 2.x does not read OPENCODE_PERMISSION; it reads the same map in inline config, which 1.x ignores. A version that could
  // not be read gets both, so it asks on either major. A model profile's config goes in the same inline config, merged
  // with the person's own and with that map
  const permission = o.ask && (v2 || major === null) ? OPENCODE_ASK : undefined
  if (permission !== undefined || o.modelConfig !== undefined)
    env.OPENCODE_CONFIG_CONTENT = mergeOpencodeContent(o.hostEnv.OPENCODE_CONFIG_CONTENT, { permission, ...(o.modelConfig !== undefined ? { profile: o.modelConfig } : {}) })
  if (o.ask && !v2) env.OPENCODE_PERMISSION = JSON.stringify(OPENCODE_ASK)
  const userDir = o.hostEnv.OPENCODE_CONFIG_DIR
  if (v2) {
    // No plugin to load: 2.x says its state itself, so a person's own folder costs it nothing
    if (userDir === undefined || userDir === '') env.OPENCODE_CONFIG_DIR = o.opencodeConfigDir
    return { args, env, files: [], status: 'osc7501', conversationId }
  }
  if (userDir !== undefined && userDir !== '') {
    return { args, env, files: [], status: 'none', statusReason: 'OPENCODE_CONFIG_DIR is set in your environment, so it is kept and the status plugin is not loaded.' }
  }
  env.OPENCODE_CONFIG_DIR = o.opencodeConfigDir
  return { args, env, files: [], status: 'plugin' }
}
