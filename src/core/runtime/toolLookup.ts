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
