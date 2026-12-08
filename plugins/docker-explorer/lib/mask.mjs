// @ts-check
// What Docker Explorer never shows (PE-04): every environment value in inspect, label and log driver option values
// named like a secret, and a command argument that is one (`--requirepass x`, `--api-token=x`, also inside a shell-form
// command line), in inspect and in a listed container's command.
// Masking too much is the safe side: names are matched by part, so `monkey` counts as a key.

export const MASK = '••••'
const SECRET = /pass|pwd|secret|token|key|auth|credential/i
/** `--name=value` or `-n=value`, and a bare `--name` flag. */
const WITH_VALUE = /^(--?)([A-Za-z0-9_.-]+)=([\s\S]*)$/
const BARE_FLAG = /^--?([A-Za-z0-9_.-]+)$/

/** @param {string} name */
export const isSecretName = (name) => SECRET.test(name)

/**
 * A command's arguments with secret values masked: `--x-token=v` keeps its name, and the argument after a bare secret
 * flag goes, unless it is itself a flag. An argument holding spaces is a command line of its own (shell form:
 * `sh -c "redis-server --requirepass x"`, a health check's `CMD-SHELL`), masked word by word.
 * @param {string[]} args
 * @returns {string[]}
 */
export function maskArgs(args) {
  /** @type {string[]} */
  const out = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const v = typeof a === 'string' ? WITH_VALUE.exec(a) : null
    if (v && isSecretName(v[2])) {
      out.push(`${v[1]}${v[2]}=${MASK}`)
      continue
    }
    if (typeof a === 'string' && /\s/.test(a)) {
      out.push(maskCommandLine(a))
      continue
    }
    out.push(a)
    const bare = typeof a === 'string' ? BARE_FLAG.exec(a) : null
    if (bare && isSecretName(bare[1]) && i + 1 < args.length && typeof args[i + 1] === 'string' && !args[i + 1].startsWith('-')) {
      out.push(MASK)
      i++
    }
  }
  return out
}

/**
 * A command line as `docker ps` prints it (`"redis-server --requirepass x"`), masked word by word, its spacing and
 * quotes kept.
 * @param {string} line
 * @returns {string}
 */
export function maskCommandLine(line) {
  if (typeof line !== 'string') return line
  const parts = line.split(/(\s+)/)
  /** @type {number[]} */
  const words = []
  parts.forEach((p, i) => {
    if (p !== '' && !/^\s+$/.test(p)) words.push(i)
  })
  // Each word without its surrounding quotes, masked as an argument list, then put back with them
  const quoted = words.map((i) => /^(["']*)([\s\S]*?)(["']*)$/.exec(parts[i]) ?? ['', '', parts[i], ''])
  const masked = maskArgs(quoted.map((q) => q[2]))
  words.forEach((i, k) => {
    parts[i] = `${quoted[k][1]}${masked[k]}${quoted[k][3]}`
  })
  return parts.join('')
}

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {unknown} x @returns {x is string[]} */
const isStrings = (x) => Array.isArray(x) && x.every((s) => typeof s === 'string')

/**
 * `docker inspect`'s output with secrets masked, as a new value; anything not shaped like it comes back as it is.
 * @param {unknown} value
 * @returns {unknown}
 */
export function maskInspect(value) {
  if (!Array.isArray(value)) return value
  const copy = /** @type {unknown[]} */ (structuredClone(value))
  for (const item of copy) {
    if (!isObject(item)) continue
    if (typeof item.Path === 'string') item.Path = maskArgs([item.Path])[0]
    if (isStrings(item.Args)) item.Args = maskArgs(item.Args)
    // A log driver's options (splunk-token, awslogs credentials, gelf auth)
    const log = isObject(item.HostConfig) && isObject(item.HostConfig.LogConfig) ? item.HostConfig.LogConfig.Config : undefined
    if (isObject(log)) for (const k of Object.keys(log)) if (isSecretName(k)) log[k] = MASK
    const config = item.Config
    if (!isObject(config)) continue
    if (isStrings(config.Env)) config.Env = config.Env.map((e) => (e.includes('=') ? `${e.slice(0, e.indexOf('=') + 1)}${MASK}` : e))
    if (isObject(config.Labels)) for (const k of Object.keys(config.Labels)) if (isSecretName(k)) config.Labels[k] = MASK
    if (isStrings(config.Cmd)) config.Cmd = maskArgs(config.Cmd)
    if (isStrings(config.Entrypoint)) config.Entrypoint = maskArgs(config.Entrypoint)
    if (isObject(config.Healthcheck) && isStrings(config.Healthcheck.Test)) config.Healthcheck.Test = maskArgs(config.Healthcheck.Test)
  }
  return copy
}
