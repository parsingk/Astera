// @ts-check
// Running the docker CLI (PE-04): always an argument list with no shell, so nothing the panel sends is read by a shell;
// always a time limit; a read's output capped; and a stop ends the whole tree the call started (`docker compose` runs a
// plugin binary of its own under docker).
import { spawn as nodeSpawn } from 'node:child_process'

/** What a read may print before it is ended as too large. */
export const RUN_STDOUT_MAX = 4 * 1024 * 1024
/** The end of stderr kept, which is where the CLI says what went wrong. */
const STDERR_KEPT = 64 * 1024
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
 * @property {(args: string[], o: { timeoutMs: number, maxBytes?: number, signal?: AbortSignal, cwd?: string }) => Promise<RunResult>} run
 * @property {(args: string[], o: { timeoutMs: number, cwd?: string, onOutput: (text: string, from: 'out' | 'err') => void }) => { done: Promise<RunResult>, stop(): void }} stream
 */

/**
 * Ends a process and everything it started; never throws. Windows: `taskkill /T /F` from the live parent. POSIX: the
 * process group (the runner starts each call as a group leader), SIGTERM then SIGKILL.
 * @param {number} pid
 * @param {NodeJS.Platform} platform
 */
export function killTree(pid, platform) {
  try {
    if (platform === 'win32') {
      const k = nodeSpawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      k.on('error', () => {})
      return
    }
    process.kill(-pid, 'SIGTERM')
    setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        // gone
      }
    }, KILL_GRACE_MS).unref()
  } catch {
    // gone already
  }
}

/** @param {unknown} e */
const messageOf = (e) => (e instanceof Error ? e.message : String(e))

/**
 * @param {{ program?: string, prefix?: string[], spawn?: typeof nodeSpawn, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, killTree?: (pid: number) => void }} [o]
 * @returns {Runner}
 */
export function createRunner(o = {}) {
  const program = o.program ?? 'docker'
  const prefix = o.prefix ?? []
  const spawn = o.spawn ?? nodeSpawn
  const platform = o.platform ?? process.platform
  const env = o.env ?? process.env
  const kill = o.killTree ?? ((/** @type {number} */ pid) => killTree(pid, platform))

  /**
   * Starts one call. `sink` gets decoded text: one decoder per pipe, so a character split across two chunks arrives whole.
   * @param {string[]} args
   * @param {number} timeoutMs
   * @param {{ out(text: string): void, err(text: string): void }} sink
   * @param {string | undefined} cwd the folder it runs in; the plugin's own when not given
   * @returns {{ done: Promise<{ code: number | null, failure?: RunResult['failure'], detail?: string }>, stop(why?: 'cancelled' | 'too-large'): void }}
   */
  function launch(args, timeoutMs, sink, cwd) {
    /** @type {RunResult['failure']} */
    let failure
    /** @type {import('node:child_process').ChildProcess} */
    let child
    try {
      child = spawn(program, [...prefix, ...args], {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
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
      child.on('close', (code) => {
        const restOut = outText.decode()
        const restErr = errText.decode()
        if (restOut !== '') sink.out(restOut)
        if (restErr !== '') sink.err(restErr)
        settle(failure === undefined ? { code } : { code: null, failure })
      })
    })
    return { done, stop: (why = 'cancelled') => end(why) }
  }

  return {
    async run(args, { timeoutMs, maxBytes = RUN_STDOUT_MAX, signal, cwd }) {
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
      }, cwd)
      const onAbort = () => call.stop('cancelled')
      signal?.addEventListener('abort', onAbort, { once: true })
      const r = await call.done
      signal?.removeEventListener('abort', onAbort)
      return { ...r, stdout, stderr }
    },

    stream(args, { timeoutMs, onOutput, cwd }) {
      let stderr = ''
      const call = launch(args, timeoutMs, {
        out: (text) => onOutput(text, 'out'),
        err(text) {
          stderr = (stderr + text).slice(-STDERR_KEPT)
          onOutput(text, 'err')
        }
      }, cwd)
      return { done: call.done.then((r) => ({ ...r, stdout: '', stderr })), stop: () => call.stop('cancelled') }
    }
  }
}
