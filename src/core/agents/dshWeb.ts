// What a DeepSeek account's sign-in tab types: `dsh web` serves DeepSeek's own sign-in page on this PC and opens it in the
// browser, as Orca does (measured on 0.3.0-rc.2). Astera never runs it itself: the person sees it in a terminal tab, and
// closes that tab when they are done, which stops it.
import path from 'node:path'

/** The line that runs `<dsh> web` in `shellFile`, the program quoted so a path with spaces or quotes runs as that one
 *  program: PowerShell takes it after `&` in single quotes (a quote doubled), cmd.exe in double quotes (a Windows path holds
 *  no double quote), any other shell in single quotes (a quote closed, escaped and reopened). */
export function dshWebLine(shellFile: string, dsh: string): string {
  const shell = path.win32.basename(shellFile).toLowerCase()
  if (shell === 'pwsh.exe' || shell === 'powershell.exe') return `& '${dsh.replace(/'/g, "''")}' web`
  if (shell === 'cmd.exe') return `"${dsh}" web`
  return `'${dsh.replace(/'/g, "'\\''")}' web`
}
