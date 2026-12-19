// `astera plugins test` for the agents a plugin declares (provider plugin SDK design §9). An agent on a program of its own
// is looked for as a session would find it, and its declared version read as a start reads it; its terminal line is
// said, not run, since a program drawn for a person cannot be judged here. Its chat is asked what a chat asks, through
// Astera's own ACP connection (core/acp/connection.ts), each step its own check: initialize, session/new, one prompt, a
// cancel, and the close. A script runs on this Node, as Astera's Node runs it (core/agents/declaredStart.ts). The first
// step that fails ends that agent's checks, and nothing it started is left running.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentRunLines, type AgentDeclaration } from '../core/plugins/agentDeclarations'
import { openAcpConnection, type AcpConnection } from '../core/acp/connection'
import type { HandshakeFacts } from '../core/acp/handshake'
import { killOnce } from '../core/acp/client'
import { JSONRPC_LINE_MAX_CHARS } from '../core/acp/jsonRpc'
import { agentChildEnv, resolveAgentCommand } from '../core/acp/spawn'
import { agentVersion, belowMinimum } from '../core/acp/version'
import { declaredCommandOf } from '../core/agents/declaredStart'
import { nodeProcFactory } from '../core/sessions/nodeProcFactory'
import type { ProcLike } from '../core/sessions/proc'
import { locateProgram } from '../host/agents'
import type { TestCheck } from './pluginTest'

/** What the chat is asked to say, and what it is asked before it is cancelled. */
const PROMPT = 'Reply with one short sentence: hello from astera plugins test.'
const LONG_PROMPT = 'Count from 1 to 200, one number per line.'
/** How long a turn may take to answer, and how long the cancel waits for the first thing the agent says. */
const TURN_MS = 120_000
const FIRST_WORD_MS = 2_000

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const within = <T>(p: Promise<T>, ms: number, why: string): Promise<T> =>
  Promise.race([p, sleep(ms).then(() => Promise.reject(new Error(why)))])

/** The checks of every agent of the plugin in `dir`, in the order the manifest lists them. */
export async function agentChecks(
  agents: readonly AgentDeclaration[],
  dir: string,
  o: { version: string; platform: NodeJS.Platform; startMs: number }
): Promise<TestCheck[]> {
  const out: TestCheck[] = []
  for (const a of agents) out.push(...(await checksOf(a, dir, o)))
  return out
}

async function checksOf(a: AgentDeclaration, dir: string, o: { version: string; platform: NodeJS.Platform; startMs: number }): Promise<TestCheck[]> {
  const out: TestCheck[] = []
  const step = (name: string, ok: boolean, detail: string): boolean => {
    out.push({ name: `${a.id} ${name}`, ok, detail })
    return ok
  }
  if (a.command !== undefined) {
    if (!(await locateProgram({ command: a.command }, o.platform))) {
      step('program', false, `${a.command} is not on PATH, so nothing of it was started`)
      return out
    }
    step('program', true, `${a.command} is found as a session finds it`)
    if (a.version !== undefined) {
      const v = await agentVersion(a.command, a.version.args, { platform: o.platform, fresh: true })
      const min = a.version.min
      if (v === null) step('version', false, `${[a.command, ...a.version.args].join(' ')} printed no version Astera reads`)
      else if (min !== undefined && belowMinimum(v, min)) step('version', false, `${v}, older than ${min}, the oldest the plugin names`)
      else step('version', true, min !== undefined ? `${v}, at least ${min} as the plugin asks` : v)
    }
  }
  if (a.terminal !== undefined) {
    const lines = agentRunLines(a)
    const run = lines.find((l) => l.startsWith('terminal: '))!.slice('terminal: '.length)
    const prompt = lines.find((l) => l.startsWith('terminal.prompt: '))?.slice('terminal.prompt: '.length)
    const typed = 'typed' in a.terminal.prompt ? a.terminal.prompt.typed.after : ''
    step('terminal', true, `a terminal session runs ${run}${prompt !== undefined ? ` ${prompt}` : `, typing the prompt once it shows ${JSON.stringify(typed)}`}`)
  }
  if (a.acp !== undefined) await chat(a, a.acp, dir, o, step)
  return out
}

/** The chat steps, each a check, ended at the first that fails. */
async function chat(
  a: AgentDeclaration,
  acp: NonNullable<AgentDeclaration['acp']>,
  dir: string,
  o: { version: string; platform: NodeJS.Platform; startMs: number },
  step: (name: string, ok: boolean, detail: string) => boolean
): Promise<void> {
  const start =
    a.script !== undefined
      ? { ok: true as const, ...fromLine(declaredCommandOf({ ...a, key: '', plugin: { id: '', displayName: '', folder: '', dir, installedAt: 0 }, dormant: null }, 'acp', o.platform)) }
      : await resolveAgentCommand({ command: a.command as string, args: acp.args }, o.platform)
  if (!start.ok) {
    step('initialize', false, start.error)
    return
  }
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-plugin-test-agent-'))
  let proc: ProcLike | undefined
  let conn: AcpConnection | undefined
  try {
    proc = killOnce(nodeProcFactory(start.file, start.args, { cwd, env: { ...agentChildEnv(process.env, o.platform), ...start.env }, group: true, maxLineChars: JSONRPC_LINE_MAX_CHARS }))
    let text = ''
    let spoke: () => void = () => {}
    let initialized: HandshakeFacts | null = null
    try {
      conn = await openAcpConnection({
        proc,
        cwd,
        clientVersion: o.version,
        open: { kind: 'new' },
        log: () => {},
        onUpdate: (u) => {
          const c = u.update.content as { type?: unknown; text?: unknown } | undefined
          if (u.update.sessionUpdate === 'agent_message_chunk' && c?.type === 'text' && typeof c.text === 'string') text += c.text
          spoke()
        },
        // Nothing it asks is allowed: a test makes no change
        onPermission: async () => ({ outcome: 'cancelled' }),
        checkHandshake: (h) => {
          initialized = h
        },
        timeouts: { initializeMs: o.startMs, openMs: acp.openMs ?? o.startMs, ...(acp.cancelMs !== undefined ? { cancelMs: acp.cancelMs } : {}) }
      })
    } catch (e) {
      if (initialized !== null) step('initialize', true, answered(initialized))
      step(initialized === null ? 'initialize' : 'session/new', false, messageOf(e))
      return
    }
    step('initialize', true, answered(conn.handshake))
    step('session/new', true, `opened the session ${conn.providerSessionId}`)

    let turn: { stopReason: string }
    try {
      turn = await within(conn.prompt(PROMPT), TURN_MS, `answered nothing within ${TURN_MS / 1000} seconds`)
    } catch (e) {
      step('prompt', false, messageOf(e))
      return
    }
    const said = text.length
    if (!step('prompt', said > 0 && turn.stopReason !== 'refusal', said > 0 ? `ended the turn ${turn.stopReason}, saying ${said} characters` : `ended the turn ${turn.stopReason} without saying anything`)) return

    const first = new Promise<void>((r) => (spoke = r))
    let ended = false
    const long = conn.prompt(LONG_PROMPT).then(
      (t) => ((ended = true), t),
      (e: unknown) => ((ended = true), e instanceof Error ? e : new Error(String(e)))
    )
    await Promise.race([first, sleep(FIRST_WORD_MS), long])
    if (ended) {
      const r = await long
      if (!step('cancel', !(r instanceof Error), r instanceof Error ? messageOf(r) : `the turn ended ${r.stopReason} before a cancel could be sent, so cancel was not checked`)) return
    } else {
      const outcome = await conn.cancel()
      if (outcome === 'unconfirmed') {
        // A process that ended instead fails its turn with why, which says more than an unanswered cancel
        const r = await Promise.race([long, sleep(100).then(() => null)])
        step('cancel', false, r instanceof Error ? messageOf(r) : 'did not end the turn after session/cancel; Astera would end its process')
        return
      }
      const r = await long
      if (r instanceof Error) {
        step('cancel', false, messageOf(r))
        return
      }
      if (!step('cancel', r.stopReason === 'cancelled', r.stopReason === 'cancelled' ? 'ended the turn cancelled after session/cancel' : `ended the turn ${r.stopReason} after session/cancel; ACP asks for cancelled`)) return
    }

    try {
      const how = await conn.closeSession()
      step('close', true, `${how === 'closed' ? 'answered session/close' : 'offers no session/close'}; Astera ends its process, as closing a chat does`)
    } catch (e) {
      step('close', false, messageOf(e))
    }
  } catch (e) {
    step('initialize', false, messageOf(e))
  } finally {
    // The whole tree, as a chat's close ends it
    if (conn !== undefined) conn.dispose()
    else proc?.kill()
    await fs.rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
  }
}

/** A declared start as resolveAgentCommand answers one. */
const fromLine = (l: { command: string; args: string[]; env?: Record<string, string> }): { file: string; args: string[]; env?: Record<string, string> } => ({
  file: l.command,
  args: l.args,
  ...(l.env !== undefined ? { env: l.env } : {})
})

/** What initialize answered, in a check's words. */
const answered = (h: HandshakeFacts): string => {
  const who = [h.agent.name, h.agent.version].filter((x) => x !== undefined && x !== '').join(' ')
  return `answered protocol version ${String(h.protocolVersion)}${who !== '' ? ` as ${who}` : ''}`
}
