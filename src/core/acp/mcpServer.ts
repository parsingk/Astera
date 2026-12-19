// The stdio MCP server entry a chat session's agent is handed at session creation (ACP `mcpServers`).
import path from 'node:path'
import { CMD_UNSAFE } from './spawn'

export interface AcpMcpServerStdio {
  name: 'astera'
  command: string
  args: string[]
  env: { name: string; value: string }[]
}

/** The entry that runs the Astera shuttle's `mcp serve` for one chat session, or null when nothing safe can be named.
 *  The entry never names the app binary (`process.execPath`, an `.asar`, an entry script): the shuttle sets
 *  ELECTRON_RUN_AS_NODE itself, so an agent that drops the env list cannot start the Astera GUI. On win32 the shuttle is a
 *  `.cmd`, run through the absolute ComSpec; a path holding what cmd.exe reads as syntax (CMD_UNSAFE) is refused. */
export function asteraMcpServer(a: {
  platform: NodeJS.Platform
  shuttlePath: string | null
  comSpec: string | undefined
  sessionId: string
  token: string
  profileDir: string
}): AcpMcpServerStdio | null {
  const { shuttlePath } = a
  if (shuttlePath === null || shuttlePath === '') return null
  const env = [
    { name: 'ASTERA_SESSION', value: a.sessionId },
    { name: 'ASTERA_GATEWAY_TOKEN', value: a.token },
    { name: 'ASTERA_PROFILE_DIR', value: a.profileDir }
  ]
  if (a.platform === 'win32') {
    if (a.comSpec === undefined || !path.win32.isAbsolute(a.comSpec)) return null
    if (!path.win32.isAbsolute(shuttlePath) || CMD_UNSAFE.test(shuttlePath)) return null
    return { name: 'astera', command: a.comSpec, args: ['/d', '/s', '/c', 'call', shuttlePath, 'mcp', 'serve'], env }
  }
  if (!path.posix.isAbsolute(shuttlePath)) return null
  return { name: 'astera', command: shuttlePath, args: ['mcp', 'serve'], env }
}

/** The shuttle run once for its help, which reads no Host: for an agent that gives a chat's MCP servers only seconds to answer
 *  (a dialect's mcpConnectMs), run as it starts so the shuttle's first answer is not a cold start (measured 2026-12-19: over
 *  5 s while Hermes started on the same disk, 0.24 s once warm). Null where asteraMcpServer would refuse the shuttle. */
export function asteraShuttleWarm(a: { platform: NodeJS.Platform; shuttlePath: string | null; comSpec: string | undefined }): { command: string; args: string[] } | null {
  const entry = asteraMcpServer({ ...a, sessionId: '', token: '', profileDir: '' })
  if (entry === null) return null
  return { command: entry.command, args: [...entry.args.slice(0, -2), '--help'] }
}
