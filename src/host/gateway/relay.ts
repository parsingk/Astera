// What the MCP Gateway passes between a session and a shared server whose MCP revisions may differ (MCP 2026-07-28 design
// §4.2 to §4.4): a session is always served as MCP 2025-11-25 or older, a server may speak that or only 2026-07-28.
import { ProtocolError, ProtocolErrorCode, SdkError, SdkErrorCode, type Client, type Result, type ServerCapabilities, type StandardSchemaV1 } from '@modelcontextprotocol/client'
import type { CredentialUse } from '../../core/audit/types'

/** Takes any result as it is: the SDK's own schemas drop the fields they do not know. */
export const ANY_RESULT: StandardSchemaV1<unknown, Result> = { '~standard': { version: 1, vendor: 'astera', validate: (value) => ({ value: value as Result }) } }

/** What a session is shown of a server's capabilities. A 2026-07-28 server has no request to set a log level or to
 *  subscribe to one resource, so neither is offered. */
export function shownCapabilities(client: Client): ServerCapabilities {
  const caps = client.getServerCapabilities() ?? {}
  if (client.getProtocolEra() !== 'modern') return caps
  const { logging: _logging, resources, ...rest } = caps
  if (!resources) return rest
  const { subscribe: _subscribe, ...kept } = resources
  return { ...rest, resources: kept }
}

/** The requests passed to a server with these capabilities; any other is refused. */
export function passedMethods(caps: ServerCapabilities): ReadonlySet<string> {
  return new Set([
    ...(caps.tools ? ['tools/list', 'tools/call'] : []),
    ...(caps.resources ? ['resources/list', 'resources/templates/list', 'resources/read'] : []),
    ...(caps.resources?.subscribe ? ['resources/subscribe', 'resources/unsubscribe'] : []),
    ...(caps.prompts ? ['prompts/list', 'prompts/get'] : []),
    ...(caps.completions ? ['completion/complete'] : []),
    ...(caps.logging ? ['logging/setLevel'] : [])
  ])
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Tool outputs for one session. A 2026-07-28 tool's output may be any JSON, the older revisions' only an object: the SDK
 *  writes such a tool's schema into the list as `{ result: <its schema> }`, and the results of its calls are put in the
 *  same shape here, since a client checks one against the other. A result without `content` gets an empty one: a
 *  client may refuse it otherwise, and not every older server gives it. */
export function outputsForSession(): { listed(r: Result): void; result(tool: unknown, r: Result): Result } {
  const wrapped = new Set<unknown>()
  return {
    listed: (r) => {
      for (const t of Array.isArray(r.tools) ? r.tools : []) {
        if (isObject(t) && isObject(t.outputSchema) && t.outputSchema.type !== 'object') wrapped.add(t.name)
        else if (isObject(t)) wrapped.delete(t.name)
      }
    },
    result: (tool, r) => {
      const out = r.structuredContent
      const content = Array.isArray(r.content) ? r.content : []
      if (out === undefined || (isObject(out) && !wrapped.has(tool))) return { ...r, content }
      const said = isObject(out) || content.some((c) => isObject(c) && c.type === 'text')
      return { ...r, content: said ? content : [...content, { type: 'text', text: JSON.stringify(out) }], structuredContent: { result: out } }
    }
  }
}

/** The client's errors for a request that was sent and not answered. An aborted one is a `RequestTimeout` too. */
const NO_ANSWER: ReadonlySet<unknown> = new Set([SdkErrorCode.RequestTimeout, SdkErrorCode.ConnectionClosed, SdkErrorCode.SendFailed])

/** Whether the server let the time run out: a cancelled request ends in the same error, and says nothing of the server. */
export const timedOut = (err: unknown, signal: AbortSignal): boolean => err instanceof SdkError && err.code === SdkErrorCode.RequestTimeout && !signal.aborted

/** How a `tools/call` that was sent and gave `err` ended: what it did is unknown unless the server answered. */
export const failedOutcome = (err: unknown): CredentialUse['outcome'] => (err instanceof SdkError && NO_ANSWER.has(err.code) ? 'unknown' : 'failed')

/** What a server asked its client for that the Gateway does not do, or null for any other error. A server that looks first
 *  refuses the call (`MissingRequiredClientCapability`) and names what it needs; an older one may use that code for
 *  something else. One that asks anyway is refused by the SDK's client, whose error names the request. */
function askedFor(err: unknown): string[] | null {
  const data = isObject(err) && isObject(err.data) ? err.data : {}
  if (err instanceof ProtocolError && err.code === ProtocolErrorCode.MissingRequiredClientCapability && isObject(data.requiredCapabilities)) return Object.keys(data.requiredCapabilities)
  if (err instanceof SdkError && err.code === SdkErrorCode.CapabilityNotSupported && typeof data.key === 'string') return [String(data.method).split('/')[0]]
  return null
}

/** What the session is told for `err`. The server's own error stays as it is, except the one about what its client can do:
 *  that client is the Gateway, not the session. A tool call with no answer says so, for the agent to check before it calls
 *  again; the Gateway itself never sends a call twice. */
export function errorForSession(err: unknown, server: string, timeoutMs: number, method: string): unknown {
  const wanted = askedFor(err)
  if (wanted !== null) {
    const what = wanted.includes('elicitation') ? 'for input from the person' : `its client for ${wanted.join(' and ')}`
    return new ProtocolError(ProtocolErrorCode.InternalError, `${server} asked ${what}, which shared servers cannot do in Astera.`)
  }
  if (!(err instanceof SdkError)) return err
  if (!NO_ANSWER.has(err.code)) return new ProtocolError(ProtocolErrorCode.InternalError, err.message)
  const check = method === 'tools/call' ? ' The call was sent and may have taken effect: check before calling it again.' : ''
  // The codes the SDK's earlier versions gave a session for the two
  return err.code === SdkErrorCode.RequestTimeout
    ? new ProtocolError(-32001, `No answer came from ${server} within ${Math.round(timeoutMs / 1000)} s.${check}`)
    : new ProtocolError(-32000, `${server} stopped before it answered.${check}`)
}
