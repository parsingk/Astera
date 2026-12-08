// @ts-check
// Running trivy, git and tar (batch D design §10; Playwright Testing's runner, copied): always an argument list with no
// shell, so nothing the panel sends is read by a shell; always a time limit; a read's output capped; a call's own
// variables over the runner's; the tail of a stream kept; and a stop ends the whole tree the call started. A child's
// environment leaves Astera's own variables out (childEnv).
import { spawn as nodeSpawn } from 'node:child_process'

/** What a read may print before it is ended as too large. */
export const RUN_STDOUT_MAX = 4 * 1024 * 1024
/** The end of stderr kept, which is where the CLI says what went wrong. */
const STDERR_KEPT = 64 * 1024
/** The end of a stream's output kept, for a panel that opens after it began. */
export const TAIL_MAX = 65_536
/** How long the output pipes may stay open after the call's own process exited. */
const DRAIN_MS = 2000
/** On POSIX, how long a tree has after SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 3000

/**
 * @typedef {object} RunResult
 * @property {number | null} code the exit code, null when the call did not end on its own
 * @property {string} stdout
 * @property {string} stderr
 * @property {'not-found' | 'timeout' | 'cancelled' | 'too-large' | 'spawn'} [failure]
 * @property {string} [detail]
 */

/**
 * @typedef {object} Runner
 * @property {(args: string[], o: { timeoutMs: number, maxBytes?: number, signal?: AbortSignal, cwd?: string, env?: CallEnv }) => Promise<RunResult>} run
 * @property {(args: string[], o: { timeoutMs: number, cwd?: string, env?: CallEnv, onOutput: (text: string, from: 'out' | 'err') => void }) => { done: Promise<RunResult>, stop(): void, tail(): string }} stream
 */

/**
 * A call's own variables, over the runner's: a value `undefined` removes that variable for the call.
 * @typedef {Record<string, string | undefined>} CallEnv
 */

/**
 * Ends a process and everything it started; never throws. Windows: `taskkill /T /F` from the live parent, which follows
 * the whole tree. POSIX: first SIGINT to the process itself, which Playwright takes as Ctrl+C: it stops its workers and
 * the config's web server, which it starts in a process group of its own that a signal to the runner's group would not
 * reach (the final review); then SIGTERM and SIGKILL to the runner's group (the runner starts each call as a group
 * leader), KILL_GRACE_MS apart.
 * @param {number} pid
 * @param {NodeJS.Platform} platform
 * @param {{ kill?: (pid: number, signal: string) => void, later?: (fn: () => void, ms: number) => void }} [o] for tests
 */
export function killTree(pid, platform, o = {}) {
  const kill = o.kill ?? ((/** @type {number} */ p, /** @type {string} */ s) => void process.kill(p, /** @type {NodeJS.Signals} */ (s)))
  const later = o.later ?? ((/** @type {() => void} */ fn, /** @type {number} */ ms) => void setTimeout(fn, ms).unref())
  /** @param {number} target @param {string} signal */
  const send = (target, signal) => {
    try {
      kill(target, signal)
    } catch {
      // gone already
    }
  }
  if (platform === 'win32') {
    try {
      const k = nodeSpawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      k.on('error', () => {})
    } catch {
      // nothing to end
    }
    return
  }
  send(pid, 'SIGINT')
  later(() => send(-pid, 'SIGTERM'), KILL_GRACE_MS)
  later(() => send(-pid, 'SIGKILL'), 2 * KILL_GRACE_MS)
}

/** @param {unknown} e */
const messageOf = (e) => (e instanceof Error ? e.message : String(e))

/**
 * @param {{ program: string, prefix?: string[], spawn?: typeof nodeSpawn, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, killTree?: (pid: number) => void }} o
 * @returns {Runner}
 */
export function createRunner(o) {
  if (typeof o?.program !== 'string' || o.program === '') throw new Error('a runner needs a program: node or git')
  const program = o.program
  const prefix = o.prefix ?? []
  const spawn = o.spawn ?? nodeSpawn
  const platform = o.platform ?? process.platform
  const env = o.env ?? process.env
  const kill = o.killTree ?? ((/** @type {number} */ pid) => killTree(pid, platform))

  /**
   * The runner's variables with a call's own over them.
   * @param {CallEnv | undefined} own
   * @returns {NodeJS.ProcessEnv}
   */
  const envOf = (own) => {
    if (own === undefined) return env
    const merged = { ...env }
    for (const [k, v] of Object.entries(own)) {
      if (v === undefined) delete merged[k]
      else merged[k] = v
    }
    return merged
  }

  /**
   * Starts one call. `sink` gets decoded text: one decoder per pipe, so a character split across two chunks arrives whole.
   * @param {string[]} args
   * @param {number} timeoutMs
   * @param {{ out(text: string): void, err(text: string): void }} sink
   * @param {string | undefined} cwd the folder it runs in; the plugin's own when not given
   * @param {NodeJS.ProcessEnv} callEnv
   * @returns {{ done: Promise<{ code: number | null, failure?: RunResult['failure'], detail?: string }>, stop(why?: 'cancelled' | 'too-large'): void }}
   */
  function launch(args, timeoutMs, sink, cwd, callEnv) {
    /** @type {RunResult['failure']} */
    let failure
    /** @type {import('node:child_process').ChildProcess} */
    let child
    try {
      child = spawn(program, [...prefix, ...args], {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: callEnv,
        detached: platform !== 'win32',
        ...(cwd !== undefined ? { cwd } : {})
      })
    } catch (e) {
      return { done: Promise.resolve({ code: null, failure: 'spawn', detail: messageOf(e) }), stop() {} }
    }
    const outText = new TextDecoder('utf-8')
    const errText = new TextDecoder('utf-8')
    child.stdout?.on('data', (/** @type {Buffer} */ b) => sink.out(outText.decode(b, { stream: true })))
    child.stderr?.on('data', (/** @type {Buffer} */ b) => sink.err(errText.decode(b, { stream: true })))
    const running = () => child.exitCode === null && child.signalCode === null
    /** @param {NonNullable<RunResult['failure']>} why */
    const end = (why) => {
      if (failure === undefined) failure = why
      if (child.pid !== undefined && running()) kill(child.pid)
    }
    const timer = setTimeout(() => end('timeout'), timeoutMs)
    const done = new Promise((resolve) => {
      let settled = false
      /** @param {{ code: number | null, failure?: RunResult['failure'], detail?: string }} r */
      const settle = (r) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(r)
      }
      child.on('error', (/** @type {NodeJS.ErrnoException} */ e) =>
        settle({ code: null, failure: e.code === 'ENOENT' ? 'not-found' : 'spawn', detail: e.message })
      )
      const finish = (/** @type {number | null} */ code) => {
        const restOut = outText.decode()
        const restErr = errText.decode()
        if (restOut !== '') sink.out(restOut)
        if (restErr !== '') sink.err(restErr)
        settle(failure === undefined ? { code } : { code: null, failure })
      }
      child.on('close', finish)
      // A process it started can keep the output pipes open after it exited (a globalSetup's server, in a group of its
      // own): the call ends a moment after its own process does, whatever still holds the pipes (the final review)
      child.on('exit', (code) => {
        setTimeout(() => {
          child.stdout?.destroy()
          child.stderr?.destroy()
          finish(code)
        }, DRAIN_MS).unref()
      })
    })
    return { done, stop: (why = 'cancelled') => end(why) }
  }

  return {
    async run(args, { timeoutMs, maxBytes = RUN_STDOUT_MAX, signal, cwd, env: own }) {
      if (signal?.aborted) return { code: null, stdout: '', stderr: '', failure: 'cancelled' }
      let stdout = ''
      let bytes = 0
      let stderr = ''
      let over = false
      /** @type {ReturnType<typeof launch>} */
      const call = launch(args, timeoutMs, {
        out(text) {
          if (over) return
          const n = Buffer.byteLength(text)
          if (bytes + n > maxBytes) {
            // Keep what fits, by characters, then end the call
            let kept = ''
            for (const ch of text) {
              const w = Buffer.byteLength(ch)
              if (bytes + w > maxBytes) break
              kept += ch
              bytes += w
            }
            stdout += kept
            over = true
            call.stop('too-large')
            return
          }
          stdout += text
          bytes += n
        },
        err(text) {
          stderr = (stderr + text).slice(-STDERR_KEPT)
        }
      }, cwd, envOf(own))
      const onAbort = () => call.stop('cancelled')
      signal?.addEventListener('abort', onAbort, { once: true })
      const r = await call.done
      signal?.removeEventListener('abort', onAbort)
      return { ...r, stdout, stderr }
    },

    stream(args, { timeoutMs, onOutput, cwd, env: own }) {
      let stderr = ''
      let tail = ''
      /** @param {string} text */
      const keep = (text) => {
        tail += text
        if (tail.length > TAIL_MAX * 2) tail = tail.slice(-TAIL_MAX)
      }
      const call = launch(args, timeoutMs, {
        out(text) {
          keep(text)
          onOutput(text, 'out')
        },
        err(text) {
          stderr = (stderr + text).slice(-STDERR_KEPT)
          keep(text)
          onOutput(text, 'err')
        }
      }, cwd, envOf(own))
      return { done: call.done.then((r) => ({ ...r, stdout: '', stderr })), stop: () => call.stop('cancelled'), tail: () => tail.slice(-TAIL_MAX) }
    }
  }
}

/**
 * A child's environment: `env` without Astera's own variables (`ASTERA_*`, in any case), which say where the Host and
 * the session are and are no other program's business.
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function childEnv(env) {
  /** @type {NodeJS.ProcessEnv} */
  const out = {}
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !/^astera_/i.test(k)) out[k] = v
  return out
}

/** Trivy's own variables a run keeps: a scan only where the cache is; an update also where the database comes from and
 *  how to log in there. Any other TRIVY_ variable (a severity, skipped folders, a VEX, a config file) would narrow what a
 *  scan reports, past what its arguments say. */
const TRIVY_KEEP = {
  scan: ['TRIVY_CACHE_DIR'],
  update: ['TRIVY_CACHE_DIR', 'TRIVY_DB_REPOSITORY', 'TRIVY_JAVA_DB_REPOSITORY', 'TRIVY_USERNAME', 'TRIVY_PASSWORD', 'TRIVY_REGISTRY_TOKEN', 'TRIVY_INSECURE']
}

/**
 * The environment a Trivy run gets: `env` without its TRIVY_ variables (in any case) but those `purpose` keeps.
 * @param {NodeJS.ProcessEnv} env
 * @param {'scan' | 'update'} purpose
 * @returns {NodeJS.ProcessEnv}
 */
export function trivyEnv(env, purpose) {
  /** @type {NodeJS.ProcessEnv} */
  const out = {}
  for (const [k, v] of Object.entries(env)) if (v !== undefined && (!/^trivy_/i.test(k) || TRIVY_KEEP[purpose].includes(k.toUpperCase()))) out[k] = v
  return out
}
