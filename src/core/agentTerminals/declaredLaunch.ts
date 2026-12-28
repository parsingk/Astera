// A declared agent's terminal launch (provider plugin SDK design §4, §7): the generic branch of terminalLaunchOf. It fills
// the slots its plugin declares after `terminal.args`, and refuses a choice the plugin gives it no arguments for, as a
// built-in terminal refuses one.
import { existsSync } from 'node:fs'
import type { DeclaredAgent } from '../agents/declared'
import { declaredCommandOf } from '../agents/declaredStart'
import type { LaunchRefusal, TerminalLaunch } from './launch'

type Options = {
  /** The session asks before the agent acts; else it runs without permission checks (`skipPermissions`). */
  ask: boolean
  skipPermissions?: boolean
  /** The conversation a resume goes back into; a new session's prompt is then not given. */
  resume?: string
  initialPrompt?: string
  /** The id a new conversation gets, for a declaration with a `sessionId` slot. */
  sessionId: string
  /** What the program signs the command that brings it back with (OSC 7577, core/terminal/programResume.ts). */
  resumeToken: string
  platform: NodeJS.Platform
  /** Whether the plugin's script is there; the disk's answer by default. */
  exists?: (file: string) => boolean
}

/** `args` with `slot` filled by `value` in each argument that holds it, the value taken whole. */
const fill = (args: readonly string[], slot: string, value: string): string[] => args.map((a) => a.replace(slot, () => value))

export function declaredTerminalLaunchOf(a: DeclaredAgent, o: Options): TerminalLaunch | LaunchRefusal {
  const t = a.terminal
  if (t === undefined) return { error: `${a.name} has no terminal side in ${a.plugin.displayName}`, code: 'PLUGIN_AGENT_UNAVAILABLE' }
  const by = `${a.plugin.displayName} gives ${a.name} no way to`
  const skip = o.skipPermissions === true && !o.ask
  if (o.ask && t.ask === undefined) return { error: `${by} ask before it acts. Run it without permission checks.` }
  if (skip && t.skip === undefined) return { error: `${by} run without permission checks. Run it asking first.` }
  if (o.resume !== undefined && t.resume === undefined) return { error: `${by} go back into a conversation. Start a new session.` }
  const line = declaredCommandOf(a, 'terminal', o.platform)
  if (a.script !== undefined && !(o.exists ?? existsSync)(line.args[0])) return { error: `${a.name} cannot start: the plugin's file ${a.script} is not there` }
  const conversationId = o.resume ?? (t.sessionId !== undefined ? o.sessionId : undefined)
  const prompt = o.resume === undefined ? o.initialPrompt : undefined
  const args = [
    ...line.args,
    ...(o.resume !== undefined && t.resume !== undefined ? fill(t.resume.args, '{id}', o.resume) : t.sessionId !== undefined ? fill(t.sessionId.args, '{id}', o.sessionId) : []),
    ...(o.ask && t.ask !== undefined ? t.ask.args : []),
    ...(skip && t.skip !== undefined ? t.skip.args : []),
    ...(prompt !== undefined && 'args' in t.prompt ? fill(t.prompt.args, '{prompt}', prompt) : [])
  ]
  return {
    command: line.command,
    args,
    env: { OSC7577_TOKEN: o.resumeToken, ...line.env },
    files: [],
    status: t.status,
    ...(conversationId !== undefined ? { conversationId } : {}),
    ...(prompt !== undefined && 'typed' in t.prompt ? { typed: { text: prompt, after: t.prompt.typed.after } } : {}),
    ...(t.ready !== undefined ? { ready: t.ready } : {})
  }
}
