// claude, codex and git on one PATH (headless Host package design §4, the agents check): the shell's, and the Host's
// own when it answers `runtime-status`. POSIX PATHs only; a Windows Host leaves this out.

import path from 'node:path'
import { findOnPath, type Probe } from '../sessions/pathProbe'
import type { ToolLookup, ToolName } from './statusChecks'

const TOOLS: readonly ToolName[] = ['claude', 'codex', 'git']

export async function lookupTools(pathValue: string, probe: Probe): Promise<ToolLookup> {
  const found = await Promise.all(TOOLS.map((t) => findOnPath(pathValue, t, probe, ':', path.posix.join)))
  return { claude: found[0].at, codex: found[1].at, git: found[2].at }
}

/** Where `name` sits on `pathValue`, as that platform's shell would find it: on Windows each folder in PATH order tries
 *  the PATHEXT endings in order (`codex.cmd`, `git.exe`); elsewhere the bare name. Null when none is there. */
export async function findTool(
  pathValue: string,
  name: string,
  o: { platform: NodeJS.Platform; probe: Probe; pathext?: string }
): Promise<string | null> {
  if (o.platform !== 'win32') return (await findOnPath(pathValue, name, o.probe, ':', path.posix.join)).at
  const exts = (o.pathext ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((e) => e !== '')
  const candidates = pathValue
    .split(';')
    .filter((d) => d !== '')
    .flatMap((dir) => exts.map((e) => path.win32.join(dir, `${name}${e.toLowerCase()}`)))
  const results = await Promise.all(candidates.map((c) => o.probe(c)))
  const first = results.indexOf('present')
  return first >= 0 ? candidates[first] : null
}
