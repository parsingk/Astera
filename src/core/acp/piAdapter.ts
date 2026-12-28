// A chat with Pi. Pi speaks no ACP; pi-acp (MIT, Sergii Kozak) does it for it and starts Pi itself, in its RPC mode. Astera
// ships the adapter as a bundle of its own (src/piAcp/index.ts), so nothing has to be installed beside Pi, and runs it with
// the program it is running on itself. `acp` among a registration's arguments stands for it: Pi has no such argument.
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { GitBashResolver } from '../sessions/gitBash'
import { presetOf, type ExternalReviewer } from '../settings/externalReviewers'
import { PI_ASK_EXTENSION, PI_ASK_VARIABLE } from './piAsk'

/** `script`: the adapter's bundle; `dir`: the profile's folder for what Astera gives its agents; `gitBash`: the process's
 *  search for Git Bash (piBashDir). */
let adapter: { script: string; dir: string; gitBash?: Pick<GitBashResolver, 'resolve'> } | null = null

/** Set once by each program that starts agents (src/host/index.ts, src/main/core.ts). */
export function usePiAdapter(a: typeof adapter): void {
  adapter = a
}

/** Whether an ACP start is Pi's, however its command line was written: Pi by itself would run every tool unasked. */
export const isPiChat = (r: Pick<ExternalReviewer, 'command' | 'args' | 'preset'>): boolean => presetOf(r) === 'pi'

/** The arguments that are Pi's own. */
export const piArgsOf = (args: readonly string[]): string[] => args.filter((a, i) => a !== 'acp' || i !== args.indexOf('acp'))

/** Where the extension that asks is, in the profile's folder for what Astera gives its agents. */
export const piAskPath = (dir: string): string => path.join(dir, 'pi', 'ask.js')

/** The same, written when it is missing or says anything else. Throws when it cannot be. */
export async function piAskFile(dir: string | undefined = adapter?.dir): Promise<string> {
  if (dir === undefined) throw new Error('this program was not told where to keep it')
  const file = piAskPath(dir)
  if ((await fs.readFile(file, 'utf8').catch(() => null)) === PI_ASK_EXTENSION) return file
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`
  try {
    await fs.writeFile(tmp, PI_ASK_EXTENSION)
    await fs.rename(tmp, file)
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw e
  }
  return file
}

/** On Windows, the folder of the Git Bash Pi is to run its commands with, which goes first on its PATH; null for none. Pi
 *  looks in Program Files, then asks git where its shell is, which git 2.45.1 answers `/bin/sh`, and then takes the first
 *  bash.exe of the PATH: that is Windows' own, which starts WSL, where an Astera worktree is no git repository (measured,
 *  1.10.0). A `shellPath` in its settings still goes before all of it. */
export async function piBashDir(env: Record<string, string | undefined>, platform: NodeJS.Platform): Promise<string | null> {
  if (platform !== 'win32') return null
  const bash = env.CLAUDE_CODE_GIT_BASH_PATH || (await adapter?.gitBash?.resolve(env))
  return bash ? path.win32.dirname(bash) : null
}

/** The refusal of a Pi that could not be given what asks before a tool runs. */
export const noPiAsk = (e: unknown): string => `the extension that asks before Pi runs a tool could not be written: ${e instanceof Error ? e.message : String(e)}`

/** What a chat with the Pi at `command` starts, with `extra` as more arguments of Pi's own. */
export async function piChatStart(command: string, extra: readonly string[], platform: NodeJS.Platform): Promise<{ ok: true; file: string; args: string[]; env: Record<string, string> } | { ok: false; error: string }> {
  let ask: string
  try {
    ask = await piAskFile()
  } catch (e) {
    return { ok: false, error: noPiAsk(e) }
  }
  const bash = await piBashDir(process.env, platform)
  return {
    ok: true,
    file: process.execPath,
    args: [adapter!.script],
    env: {
      // The app and the Host off Windows run on Electron's program, which is node only when told to be. The adapter takes
      // it off again before it starts Pi
      ELECTRON_RUN_AS_NODE: '1',
      PI_ACP_PI_COMMAND: command,
      // Read by the adapter as Astera patches it (patches/pi-acp+0.0.36.patch)
      ASTERA_PI_ARGS: JSON.stringify(['-e', ask, ...extra]),
      [PI_ASK_VARIABLE]: 'acp',
      // Put first on the PATH by the adapter's program (src/piAcp/index.ts)
      ...(bash !== null ? { ASTERA_PI_BASH: bash } : {}),
      // Without it the adapter asks npm for Pi's newest version on every new chat, and says so in it
      PI_SKIP_VERSION_CHECK: '1'
    }
  }
}
