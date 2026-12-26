// The versions of what a Job's work calls (remote logs and diagnosis design §5.9): facts beside the checks, since a
// project may bring its own Node or browser. Each tool is run once for as long as it is the same file.
import type { OverviewTool } from '../remote/overview'
import type { CliVersionProbe } from '../sessions/cliVersion'
import { fileIdentityAsync, runHelpAsync } from '../sessions/codexNoDaemon'
import { defaultProbe } from '../sessions/pathProbe'
import type { SignInAccount } from './signIns'
import { findTool } from './toolLookup'

/** The first version in what a tool prints, or null. */
export const versionIn = (text: string): string | null => /(?<![\w-])[vn]?(\d+(?:\.\d+)+)/.exec(text)?.[1] ?? null

const TOOLS: ReadonlyArray<{ name: string; files: readonly string[]; args: readonly string[]; only?: NodeJS.Platform }> = [
  { name: 'Git', files: ['git'], args: ['--version'] },
  { name: 'Node', files: ['node'], args: ['--version'] },
  { name: 'ffmpeg', files: ['ffmpeg'], args: ['-version'] },
  // Asked on Linux only: Chrome on Windows opens a window for --version
  { name: 'Chromium', files: ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'], args: ['--version'], only: 'linux' }
]

/** How long a tool that did not answer is left alone. */
const AGAIN_MS = 60_000

export function createToolVersions(d: {
  platform: NodeJS.Platform
  /** The providers with a registered account: the others' CLIs are nobody's concern here. */
  providers(): Promise<{ claude: boolean; codex: boolean }>
  /** An agent CLI's version, null when it is not there (sessions/cliVersion.ts asks it and keeps it). */
  cli(provider: 'claude' | 'codex'): Promise<string | null>
  /** Where a tool is on the PATH the agents get. */
  find(name: string): Promise<string | null>
  /** What a program printed, null when it failed or took too long. */
  run(file: string, args: readonly string[]): Promise<string | null>
  /** Changes when the file at this path does. */
  identity(file: string): Promise<string>
  /** Test injection. */
  now?(): number
}): () => Promise<OverviewTool[]> {
  const now = d.now ?? Date.now
  const known = new Map<string, { of: string; version: string; until: number }>()
  const versionOf = async (t: (typeof TOOLS)[number]): Promise<string | null> => {
    for (const name of t.files) {
      const at = await d.find(name).catch(() => null)
      if (at === null) continue
      const of = await d.identity(at)
      const kept = known.get(t.name)
      if (kept?.of === of && now() < kept.until) return kept.version
      // There, whatever it says of itself: a question mark, never "not there"
      const said = await d.run(at, t.args).catch(() => null)
      const version = versionIn(said ?? '') ?? '?'
      // One that failed or was late is asked again before long: a computer under load is not one with a broken tool
      known.set(t.name, { of, version, until: said === null ? now() + AGAIN_MS : Infinity })
      return version
    }
    return null
  }
  return async () => {
    const used = await d.providers()
    const agents = ([['Claude', 'claude'], ['Codex', 'codex']] as const).filter(([, p]) => used[p])
    return Promise.all([
      ...agents.map(async ([name, p]) => ({ name, version: await d.cli(p).catch(() => null) })),
      ...TOOLS.filter((t) => t.only === undefined || t.only === d.platform).map(async (t) => ({ name: t.name, version: await versionOf(t) }))
    ])
  }
}

/** The same over this computer, for the Host and for the command line. */
export function toolVersionsHere(d: {
  platform: NodeJS.Platform
  /** The environment the agents get. */
  env(): NodeJS.ProcessEnv
  accounts(): Promise<readonly Pick<SignInAccount, 'provider'>[]>
  cli: Pick<CliVersionProbe, 'warm' | 'cached'>
}): () => Promise<OverviewTool[]> {
  return createToolVersions({
    platform: d.platform,
    providers: async () => {
      const list = await d.accounts().catch(() => [])
      return { claude: list.some((a) => a.provider === 'claude'), codex: list.some((a) => a.provider === 'codex') }
    },
    cli: async (p) => {
      await d.cli.warm(p)
      return d.cli.cached(p) ?? null
    },
    find: (name) => findTool(d.env().PATH ?? '', name, { platform: d.platform, probe: defaultProbe, pathext: d.env().PATHEXT }),
    run: (file, args) => runHelpAsync({ file, args: [...args] }),
    identity: fileIdentityAsync
  })
}
