// What a declared agent runs on one side (provider plugin SDK design §7). Every start reads the line from the installed
// declaration, never from the registration: a command and the side's arguments, or a script in the plugin started by
// Astera's own Node (ELECTRON_RUN_AS_NODE, docs/plugins.md "The Node a plugin runs on") by its absolute path, so no shell
// reads a path with spaces or another script's characters.
import path from 'node:path'
import type { DeclaredAgent } from './declared'

export interface DeclaredCommand {
  command: string
  args: string[]
  env?: Record<string, string>
}

/** The program and arguments `a` runs on `side`, with what a script needs beside them. `platform` joins the script's
 *  path the way the plugin's folder is written. */
export function declaredCommandOf(a: DeclaredAgent, side: 'acp' | 'terminal', platform: NodeJS.Platform = process.platform): DeclaredCommand {
  const sideArgs = [...((side === 'acp' ? a.acp?.args : a.terminal?.args) ?? [])]
  if (a.script !== undefined) {
    const file = (platform === 'win32' ? path.win32 : path.posix).join(a.plugin.dir, a.script)
    return { command: process.execPath, args: [file, ...sideArgs], env: { ELECTRON_RUN_AS_NODE: '1' } }
  }
  return { command: a.command as string, args: sideArgs }
}
