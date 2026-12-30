// The hooks Astera gives a Codex session and the trust Codex needs before it runs one, all as `-c` values, so nothing is
// written into the person's Codex config and a repository's own `.codex/` hooks stay untrusted. Two of them: Enforce's,
// which blocks a tool call (enforce design §5), and the one that says when Codex asks the person for a permission, which
// its rollout does not (Mobile M3b design §4.1). Measured on codex 0.160 and 0.172 (inventory §19): a hook passed this way
// comes from the session-flags layer beside the person's own hooks, and runs only when `hooks.state` names its key with
// the hash Codex computes; an untrusted one is skipped, or asked about as the session starts, which is why the Host also
// proves that Enforce's ran (the session's enforce file).
import { createHash } from 'node:crypto'

const TIMEOUT = 10

/** Each event by the name its key and its hash carry. */
const KEYS = { PreToolUse: 'pre_tool_use', PermissionRequest: 'permission_request' } as const

export interface CodexHook {
  event: keyof typeof KEYS
  command: string
}

/** The session-flags layer's config path(s), as the hook key's source. On Windows Codex has been seen naming it both
 *  ways (measured); elsewhere it is the one form (codex-rs hooks/src/engine/discovery.rs). */
function sourcesFor(platform: NodeJS.Platform): string[] {
  return platform === 'win32' ? ['C:\\<session-flags>\\config.toml', 'C:\\<session-flags>/config.toml'] : ['/<session-flags>/config.toml']
}

/** `v` as JSON with every object's keys in order, compact: serde_json's canonical form, which Python's
 *  `json.dumps(sort_keys=True, separators=(',', ':'), ensure_ascii=False)` matches. */
function sortedJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(sortedJson).join(',')}]`
  if (typeof v === 'object' && v !== null)
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${sortedJson((v as Record<string, unknown>)[k])}`)
      .join(',')}}`
  return JSON.stringify(v)
}

/** The trust hash Codex checks for the one hook of `event` (codex-rs hooks/src/engine/discovery.rs `hook_hash`,
 *  config/src/fingerprint.rs). */
export function codexHookHash(event: CodexHook['event'], command: string): string {
  const identity = { event_name: KEYS[event], matcher: '*', hooks: [{ type: 'command', command, timeout: TIMEOUT, async: false }] }
  return `sha256:${createHash('sha256').update(sortedJson(identity), 'utf8').digest('hex')}`
}

/** `s` as a TOML literal string, which escapes nothing and needs no double quote; one it cannot hold (three single quotes,
 *  a control character) as a basic string, a quote, a backslash and every control character escaped. */
function tomlString(s: string): string {
  // eslint-disable-next-line no-control-regex
  if (!/'''|[\u0000-\u001f\u007f]/.test(s)) return `'''${s}'''`
  // eslint-disable-next-line no-control-regex
  const escaped = s.replace(/[\\"\u0000-\u001f\u007f]/g, (c) =>
    c === '\\' || c === '"' ? `\\${c}` : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
  return `"${escaped}"`
}

/**
 * The arguments that make a Codex session (terminal or `app-server`) run `hooks`. `hooks.state` is one TOML value for all
 * of them, because its keys hold dots (`config.toml`) that a `-c` key path cannot (inventory §19).
 *
 * **No double quote of its own, and a space in every value.** A codex npm installed is a `codex.cmd`, which cmd.exe runs,
 * and node-pty quotes an argument only for a space: without one, or with a double quote that ends the quoting for cmd.exe,
 * `<session-flags>` was a redirection to it, and the session did not start (measured 2026-12-30).
 */
export function codexHookArgs(a: { hooks: readonly CodexHook[]; platform: NodeJS.Platform }): string[] {
  if (a.hooks.length === 0) return []
  const state = a.hooks.flatMap(({ event, command }) => {
    const hash = codexHookHash(event, command)
    return sourcesFor(a.platform).map((src) => `'${src}:${KEYS[event]}:0:0'={trusted_hash='${hash}'}`)
  })
  return [
    ...a.hooks.flatMap(({ event, command }) => [
      '-c',
      `hooks.${event}=[ {matcher='*',hooks=[{type='command',command=${tomlString(command)},timeout=${TIMEOUT}}]} ]`
    ]),
    '-c',
    `hooks.state={ ${state.join(',')} }`
  ]
}
