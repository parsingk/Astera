// The gateway token each ACP chat session carries in its stdio MCP server's env: minted when the session is handed its
// tools, registered under the session's `acp_` id, forgotten when the session ends or is handed a new one. The token
// is never logged.
import { randomBytes } from 'node:crypto'
import { rememberSecretValues } from '../core/remote/redact'
import type { AcpMcpServerStdio } from '../core/acp/mcpServer'

export interface ChatToolsPort {
  /** Forgets any token the session held, mints one, registers it under the session and answers the entry carrying it.
   *  [] when no entry can be made (no shuttle yet, an unsafe path): nothing is registered then. */
  hand(sessionId: string, folder: string): readonly AcpMcpServerStdio[]
  /** Forgets the session's token. */
  drop(sessionId: string): void
  /** Whether a chat can be handed the tools at all (a shuttle path exists): nothing is minted or registered to ask. */
  available?(): boolean
  /** Runs the tools once so their first answer to the agent is not a cold start (a dialect's mcpConnectMs). Never throws. */
  warm?(): void
}

export function createChatTools(d: {
  entry(sessionId: string, token: string): AcpMcpServerStdio | null
  register(token: string, sessionId: string, folder: string): void
  forget(sessionId: string): void
  mint?: () => string
  warm?: () => void
}): ChatToolsPort {
  const mint = d.mint ?? (() => randomBytes(32).toString('base64url'))
  return {
    hand: (sessionId, folder) => {
      d.forget(sessionId)
      const token = mint()
      const entry = d.entry(sessionId, token)
      if (!entry) return []
      d.register(token, sessionId, folder)
      // The agent's stderr and text may echo the token in a form no pattern knows (JSON): its value is taken out of every log line
      rememberSecretValues([token])
      return [entry]
    },
    drop: (sessionId) => d.forget(sessionId),
    available: () => d.entry('acp_000000000000', 'probe') !== null,
    ...(d.warm ? { warm: d.warm } : {})
  }
}
