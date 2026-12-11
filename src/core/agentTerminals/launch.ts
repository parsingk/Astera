import path from 'node:path'
import { captureCommand } from '../sessions/statusline'
import { TERMINAL_PRESETS } from './ids'
import { presetOf, type ExternalReviewer } from '../settings/externalReviewers'

export interface TerminalLaunch {
  args: string[]
  env: Record<string, string>
  files: { path: string; content: string }[]
  status: 'osc7501' | 'plugin' | 'none'
  statusReason?: string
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

/** Run by `node <script>` from agy's statusLine: reads the payload on stdin, writes the allowlisted projection to
 *  ASTERA_AGENT_STATUS_OUT atomically, prints nothing and never fails. A quota bucket's name is the one key the payload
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

type Options = {
  sessionDir: string
  nodePath: string
  captureScriptPath: string
  /** The one config folder every OpenCode terminal session of the profile loads (`<profile>/agent-terminals/opencode`).
   *  OpenCode installs its plugin package into each config folder it loads, so one shared folder costs one install per
   *  profile and OpenCode version. The Host writes the status plugin into it; the plugin reads its session's own
   *  ASTERA_AGENT_STATUS_OUT from its process environment. */
  opencodeConfigDir: string
  ask: boolean
  resume?: string
  hostEnv: Record<string, string | undefined>
}

/** The pty launch of a registered agent's terminal session: its arguments, extra environment and the files to write first.
 *  The registration's own args are its ACP args; a terminal launch ignores them. */
export function terminalLaunchOf(agent: ExternalReviewer, o: Options): TerminalLaunch | { error: string } {
  const preset = presetOf(agent)
  if (preset === null || !TERMINAL_PRESETS.has(preset)) return { error: 'This agent has no terminal session.' }
  const statusOut = path.join(o.sessionDir, 'status.json')
  if (preset === 'antigravity') {
    const settingsPath = path.join(o.sessionDir, 'agy-settings.json')
    const settings: Record<string, unknown> = {
      statusLine: { type: 'command', command: captureCommand(o.nodePath, o.captureScriptPath), stack_with_default: true }
    }
    if (o.ask) settings.agentMode = ''
    return {
      args: ['--settings', settingsPath, ...(o.resume !== undefined ? ['--conversation', o.resume] : [])],
      env: { AGY_CLI_OSC7501: 'on', ASTERA_AGENT_STATUS_OUT: statusOut },
      files: [{ path: settingsPath, content: JSON.stringify(settings) }],
      status: 'osc7501'
    }
  }
  const args = o.resume !== undefined ? ['--session', o.resume] : []
  const env: Record<string, string> = { ASTERA_AGENT_STATUS_OUT: statusOut }
  if (o.ask) env.OPENCODE_PERMISSION = '{"edit":"ask","bash":"ask","webfetch":"ask"}'
  const userDir = o.hostEnv.OPENCODE_CONFIG_DIR
  if (userDir !== undefined && userDir !== '') {
    return { args, env, files: [], status: 'none', statusReason: 'OPENCODE_CONFIG_DIR is set in your environment, so it is kept and the status plugin is not loaded.' }
  }
  env.OPENCODE_CONFIG_DIR = o.opencodeConfigDir
  return { args, env, files: [], status: 'plugin' }
}
