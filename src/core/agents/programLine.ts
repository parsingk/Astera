// What an account's sign-in tab types: DeepSeek's `dsh web` serves DeepSeek's own sign-in page on this PC and opens it in the
// browser, Hermes's `hermes model` asks for a provider and a model (as Orca does, measured on 0.3.0-rc.2 and 1.0.7). Astera
// never runs either itself: the person sees it in a terminal tab, and closes that tab when they are done, which stops it.
import path from 'node:path'

/** A word every shell reads as itself. */
const PLAIN = /^-{0,2}[A-Za-z0-9][A-Za-z0-9_.=-]*$/

/** The line that runs `program` with `args` in `shellFile`, the program quoted so a path with spaces or quotes runs as that
 *  one program: PowerShell takes it after `&` in single quotes (a quote doubled), cmd.exe in double quotes (a Windows path
 *  holds no double quote), any other shell in single quotes (a quote closed, escaped and reopened). The arguments are plain
 *  words, which need no quoting in any of them; anything else throws. */
export function programLine(shellFile: string, program: string, args: readonly string[]): string {
  for (const a of args) if (!PLAIN.test(a)) throw new Error(`not a plain word: ${JSON.stringify(a)}`)
  const rest = args.map((a) => ` ${a}`).join('')
  const shell = path.win32.basename(shellFile).toLowerCase()
  if (shell === 'pwsh.exe' || shell === 'powershell.exe') return `& '${program.replace(/'/g, "''")}'${rest}`
  if (shell === 'cmd.exe') return `"${program}"${rest}`
  return `'${program.replace(/'/g, "'\\''")}'${rest}`
}
