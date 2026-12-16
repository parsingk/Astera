// What one agent does over ACP that the others do not, by preset. Every other agent has no dialect, and its connection is
// as it was. A dialect names what would let its agent approve by itself, since in a chat of Astera's every approval is
// Astera's to ask (acpPermissions.ts): the config values it may not stand on, put back wherever they turn up, and the
// slash commands that set them. Node-free.
//
// Copilot's is measured on Copilot CLI 1.0.128 and 1.0.106 (2026-12-16). Which of its commands switch it to approving by
// itself, and where a command's exit code is, are also how Orca reads it (github.com/stablyai/orca, MIT).
import type { PresetKey } from '../settings/externalReviewers'
import type { AcpCommand, AcpConfigOption, AcpUpdate } from './connection'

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
}

const COPILOT_MODE = 'https://agentclientprotocol.com/protocol/session-modes#'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Copilot calls a command that ran `completed` whatever it exited with; the code is beside its output. */
function failedExit(u: AcpUpdate['update']): AcpUpdate['update'] {
  if (u.sessionUpdate !== 'tool_call_update' || u.status !== 'completed' || !isObj(u.rawOutput) || !Array.isArray(u.rawOutput.contents)) return u
  const exit = u.rawOutput.contents.find((c) => isObj(c) && c.type === 'shell_exit')
  return isObj(exit) && typeof exit.exitCode === 'number' && exit.exitCode !== 0 ? { ...u, status: 'failed' } : u
}

const DIALECTS: Partial<Record<PresetKey, AcpDialect>> = {
  copilot: {
    held: [
      // Its autopilot mode turns allow_all on for as long as it runs
      { id: 'mode', allows: (v) => v !== `${COPILOT_MODE}autopilot`, back: `${COPILOT_MODE}agent` },
      { id: 'allow_all', allows: (v) => v === 'off', back: 'off' }
    ],
    withheldCommands: ['allow-all', 'yolo', 'permissions', 'autopilot', 'goal'],
    update: failedExit
  }
}

export const dialectOf = (preset: PresetKey | null): AcpDialect | undefined => (preset === null ? undefined : DIALECTS[preset])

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
