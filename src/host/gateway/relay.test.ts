// What a session is told for an error of a shared server or of the Gateway's own client (MCP 2026-07-28 design §4.3, §4.4).
import { describe, it, expect } from 'vitest'
import { ProtocolError, SdkError, SdkErrorCode } from '@modelcontextprotocol/client'
import { errorForSession } from './relay'

const told = (err: unknown, method = 'tools/call') => {
  const e = errorForSession(err, 'echo', 600_000, method) as ProtocolError
  return { code: e.code, message: e.message }
}

describe('errorForSession', () => {
  it('names what a server wanted of its client, when that is not input from the person', () => {
    expect(told(new ProtocolError(-32021, 'no', { requiredCapabilities: { sampling: {} } })).message).toBe('echo asked its client for sampling, which shared servers cannot do in Astera.')
  })

  // Branch review 5: the older revisions give that code no meaning, so it may be anything the server has to say
  it('leaves a server’s own error with that code as it is', () => {
    const own = new ProtocolError(-32021, 'the daily quota is used up', { left: 0 })
    expect(errorForSession(own, 'echo', 600_000, 'tools/call')).toBe(own)
  })

  it('says to check first only for a tool call: nothing else has an effect', () => {
    const timeout = new SdkError(SdkErrorCode.RequestTimeout, 'Request timed out')
    expect(told(timeout)).toEqual({ code: -32001, message: 'No answer came from echo within 600 s. The call was sent and may have taken effect: check before calling it again.' })
    expect(told(timeout, 'tools/list')).toEqual({ code: -32001, message: 'No answer came from echo within 600 s.' })
    expect(told(new SdkError(SdkErrorCode.ConnectionClosed, 'Connection closed'), 'prompts/get')).toEqual({ code: -32000, message: 'echo stopped before it answered.' })
  })

  it('gives the client’s other errors a number for a code, as the protocol wants', () => {
    expect(told(new SdkError(SdkErrorCode.NotConnected, 'Not connected'))).toEqual({ code: -32603, message: 'Not connected' })
  })
})
