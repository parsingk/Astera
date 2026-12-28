import { presetOf, type ExternalReviewer, type PresetKey } from '../settings/externalReviewers'

/** An agent terminal's id: `agt_` and 12 hex. Node-free: the renderer imports this file. */
export const AGENT_TERMINAL_ID = /^agt_[0-9a-f]{12}$/

export function newAgentTerminalId(): string {
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  return 'agt_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

let lastMs = 0
let counter = 0

/** An OpenCode 2.x session id Astera chooses, in OpenCode's own layout so it sorts among the person's own sessions as
 *  theirs do: `ses_`, 12 hex of `~(ms * 4096 + counter)` (48 bits, so a newer id sorts first; the counter restarts when
 *  the millisecond changes and tells two ids of one millisecond apart), then 14 characters of 0-9A-Za-z, each drawn
 *  uniformly (a byte past the last multiple of 62 is thrown away, so no character is likelier). Node-free, as this file is. */
export function newOpencodeSessionId(now: number = Date.now()): string {
  if (now !== lastMs) {
    lastMs = now
    counter = 0
  }
  counter++
  const hex = ((~(BigInt(now) * 4096n + BigInt(counter))) & 0xffffffffffffn).toString(16).padStart(12, '0')
  let tail = ''
  while (tail.length < 14) {
    const bytes = new Uint8Array(32)
    crypto.getRandomValues(bytes)
    for (const b of bytes) if (b < 248 && tail.length < 14) tail += BASE62[b % 62]
  }
  return 'ses_' + hex + tail
}

export const isAgentTerminalId = (id: string): boolean => AGENT_TERMINAL_ID.test(id)

/** The presets that open as a terminal session. */
export const TERMINAL_PRESETS: ReadonlySet<PresetKey> = new Set<PresetKey>(['antigravity', 'copilot', 'grok', 'kimi', 'qwen', 'pi', 'deepseek-harness', 'hermes', 'opencode'])

/** Whether a registration is one of the terminal presets, read as presetOf reads it. */
export const isTerminalPresetRegistration = (r: Pick<ExternalReviewer, 'command' | 'args' | 'preset'>): boolean => {
  const p = presetOf(r)
  return p !== null && TERMINAL_PRESETS.has(p)
}

/** The registrations of one preset, in order, hidden ones included. */
export const registrationsForPreset = (regs: readonly ExternalReviewer[], preset: PresetKey): ExternalReviewer[] =>
  regs.filter((r) => presetOf(r) === preset)
