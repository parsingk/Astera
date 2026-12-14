// The stdio MCP server entry a chat session's agent is handed at session creation (ACP `mcpServers`).
export interface AcpMcpServerStdio {
  name: 'astera'
  command: string
  args: string[]
  env: { name: string; value: string }[]
}
