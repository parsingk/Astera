// What an agent declares in its ACP `initialize` answer, read into plain facts. Only the camelCase keys of the
// ACP schema are read (some agents also send snake_case duplicates; those are ignored, not merged). A missing or
// malformed field reads as false/empty/absent, never invented, and parsing never throws.

export interface HandshakeFacts {
  protocolVersion: number | null
  agent: { name?: string; title?: string; version?: string }
  loadSession: boolean
  sessionCapabilities: { resume: boolean; list: boolean; close: boolean; fork: boolean }
  /** stdio is always true: ACP v1 makes stdio MCP servers mandatory. */
  mcp: { stdio: true; http: boolean; sse: boolean }
  prompt: { image: boolean; embeddedContext: boolean }
  authMethods: { id: string; name?: string }[]
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
/** A session capability is declared by `true` or by any object (ACP sends `{}`); anything else is not declared. */
const declared = (v: unknown): boolean => v === true || obj(v) !== undefined

export function parseInitialize(result: unknown): HandshakeFacts {
  const r = obj(result)
  const caps = obj(r?.agentCapabilities)
  const session = obj(caps?.sessionCapabilities)
  const mcp = obj(caps?.mcpCapabilities)
  const prompt = obj(caps?.promptCapabilities)
  const info = obj(r?.agentInfo)
  const agent: HandshakeFacts['agent'] = {}
  for (const k of ['name', 'title', 'version'] as const) {
    const v = str(info?.[k])
    if (v !== undefined) agent[k] = v
  }
  const authMethods: HandshakeFacts['authMethods'] = []
  if (Array.isArray(r?.authMethods)) {
    for (const m of r.authMethods) {
      const o = obj(m)
      const id = str(o?.id)
      if (id === undefined) continue
      const name = str(o?.name)
      authMethods.push(name === undefined ? { id } : { id, name })
    }
  }
  return {
    protocolVersion: typeof r?.protocolVersion === 'number' ? r.protocolVersion : null,
    agent,
    loadSession: caps?.loadSession === true,
    sessionCapabilities: { resume: declared(session?.resume), list: declared(session?.list), close: declared(session?.close), fork: declared(session?.fork) },
    mcp: { stdio: true, http: mcp?.http === true, sse: mcp?.sse === true },
    prompt: { image: prompt?.image === true, embeddedContext: prompt?.embeddedContext === true },
    authMethods
  }
}
