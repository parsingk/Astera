// A stand-in for lib/process.mjs's runner (Playwright Testing's, copied): each call is answered by the first pattern its joined
// arguments match, and recorded with its time limit, folder and variables. A call no pattern matches throws, so a test
// sees a command it did not expect.
export type FakeResult = { code?: number | null; stdout?: string; stderr?: string; failure?: string; detail?: string }
export type FakeAnswer = FakeResult | ((args: string[]) => FakeResult)
type CallEnv = Record<string, string | undefined>

/** A stream the test drives: `say` hands it output, `finish` ends it, `stopped` says whether the code under test stopped it. */
export type FakeStream = {
  args: string[]
  timeoutMs: number
  cwd?: string
  env?: CallEnv
  say(text: string): void
  finish(r: FakeResult): void
  stopped: boolean
}

export function fakeRunner(answers: Array<[RegExp, FakeAnswer]> = []) {
  const calls: Array<{ args: string[]; timeoutMs: number; cwd?: string; env?: CallEnv }> = []
  const streams: FakeStream[] = []
  return {
    calls,
    streams,
    async run(args: string[], o: { timeoutMs: number; cwd?: string; env?: CallEnv }) {
      calls.push({ args, timeoutMs: o.timeoutMs, ...(o.cwd !== undefined ? { cwd: o.cwd } : {}), ...(o.env !== undefined ? { env: o.env } : {}) })
      const hit = answers.find(([re]) => re.test(args.join(' ')))
      if (!hit) throw new Error(`no answer for: ${args.join(' ')}`)
      const a = typeof hit[1] === 'function' ? hit[1](args) : hit[1]
      return { code: 0, stdout: '', stderr: '', ...a }
    },
    stream(args: string[], o: { timeoutMs: number; cwd?: string; env?: CallEnv; onOutput(text: string, from: 'out' | 'err'): void }) {
      let settle: (r: FakeResult) => void = () => {}
      const done = new Promise<FakeResult & { stdout: string; stderr: string }>((resolve) => {
        settle = (r) => resolve({ code: 0, stdout: '', stderr: '', ...r })
      })
      let ended = false
      let tail = ''
      const s: FakeStream = {
        args,
        timeoutMs: o.timeoutMs,
        ...(o.cwd !== undefined ? { cwd: o.cwd } : {}),
        ...(o.env !== undefined ? { env: o.env } : {}),
        say: (text) => {
          tail = (tail + text).slice(-65_536)
          o.onOutput(text, 'out')
        },
        finish(r) {
          if (ended) return
          ended = true
          settle(r)
        },
        stopped: false
      }
      streams.push(s)
      return {
        done,
        stop() {
          s.stopped = true
          s.finish({ code: null, failure: 'cancelled' })
        },
        tail: () => tail
      }
    }
  }
}
