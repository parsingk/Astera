// A stand-in for lib/process.mjs's runner: each call is answered by the first pattern its joined arguments match, and
// recorded with its time limit. A call no pattern matches throws, so a test sees a command it did not expect.
export type FakeResult = { code?: number | null; stdout?: string; stderr?: string; failure?: string; detail?: string }
export type FakeAnswer = FakeResult | ((args: string[]) => FakeResult)

/** A stream the test drives: `say` hands it output, `finish` ends it, `stopped` says whether the code under test stopped it. */
export type FakeStream = {
  args: string[]
  timeoutMs: number
  cwd?: string
  say(text: string): void
  finish(r: FakeResult): void
  stopped: boolean
}

export function fakeRunner(answers: Array<[RegExp, FakeAnswer]>) {
  const calls: Array<{ args: string[]; timeoutMs: number }> = []
  const streams: FakeStream[] = []
  return {
    calls,
    streams,
    async run(args: string[], o: { timeoutMs: number }) {
      calls.push({ args, timeoutMs: o.timeoutMs })
      const hit = answers.find(([re]) => re.test(args.join(' ')))
      if (!hit) throw new Error(`no answer for: ${args.join(' ')}`)
      const a = typeof hit[1] === 'function' ? hit[1](args) : hit[1]
      return { code: 0, stdout: '', stderr: '', ...a }
    },
    stream(args: string[], o: { timeoutMs: number; cwd?: string; onOutput(text: string, from: 'out' | 'err'): void }) {
      let settle: (r: FakeResult) => void = () => {}
      const done = new Promise<FakeResult & { stdout: string; stderr: string }>((resolve) => {
        settle = (r) => resolve({ code: 0, stdout: '', stderr: '', ...r })
      })
      let ended = false
      const s: FakeStream = {
        args,
        timeoutMs: o.timeoutMs,
        ...(o.cwd !== undefined ? { cwd: o.cwd } : {}),
        say: (text) => o.onOutput(text, 'out'),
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
        }
      }
    }
  }
}

/** One line of JSON per item, as `--format '{{json .}}'` prints them. */
export const lines = (items: object[]): string => items.map((i) => JSON.stringify(i)).join('\n') + '\n'

// Shapes copied from Docker 27.5.1 on Windows (Docker Desktop 4.38), with made-up names
export const VERSION = {
  Client: { Version: '27.5.1', ApiVersion: '1.47', Os: 'windows', Arch: 'amd64', Context: 'desktop-linux' },
  Server: { Platform: { Name: 'Docker Desktop 4.38.0 (181591)' }, Version: '27.5.1', ApiVersion: '1.47', Os: 'linux', Arch: 'amd64' }
}
export const CONTEXTS = [
  { Name: 'default', Description: 'Current DOCKER_HOST based configuration', DockerEndpoint: 'npipe:////./pipe/docker_engine', Current: false, Error: '', ContextType: 'moby' },
  { Name: 'desktop-linux', Description: 'Docker Desktop', DockerEndpoint: 'npipe:////./pipe/dockerDesktopLinuxEngine', Current: true, Error: '', ContextType: 'moby' }
]
export const PS = [
  {
    Command: '"redis-server --requirepass s3cret --appendonly yes"',
    CreatedAt: '2026-11-16 14:56:37 +0900 KST',
    ID: '0b06a13e5c569e465c1f4daff93e0824f94d0e79635b0d0bf234bceca0a44ac7',
    Image: 'redis:7-alpine',
    Labels: 'com.docker.compose.project=shop,com.docker.compose.project.working_dir=C:\\Work\\Shop,com.docker.compose.service=cache,note=a,b',
    Names: 'shop-cache-1',
    Ports: '0.0.0.0:6379->6379/tcp',
    State: 'running',
    Status: 'Up 3 days'
  },
  {
    Command: '"sh -c \'sleep 1\'"',
    CreatedAt: '2026-11-10 09:00:00 +0900 KST',
    ID: '9f1d2c3b4a5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8',
    Image: 'ubuntu:24.04',
    Labels: '',
    Names: 'lonely',
    Ports: '',
    State: 'exited',
    Status: 'Exited (0) 2 weeks ago'
  }
]
export const IMAGES = [{ Containers: 'N/A', CreatedAt: '2026-11-09 19:38:38 +0900 KST', CreatedSince: '3 weeks ago', ID: '329bb78715a6', Repository: 'redis', Tag: '7-alpine', Size: '41MB' }]
export const COMPOSE_LS = [{ Name: 'shop', Status: 'running(1)', ConfigFiles: 'C:\\Work\\Shop\\compose.yaml,C:\\Work\\Shop\\compose.override.yaml' }]
export const STATS = [{ BlockIO: '808MB / 286MB', CPUPerc: '0.40%', Container: '0b06a13e5c56', ID: '0b06a13e5c56', MemPerc: '5.95%', MemUsage: '176.7MiB / 2.898GiB', Name: 'shop-cache-1', NetIO: '3kB / 0B', PIDs: '11' }]
