import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseInitialize } from './handshake'

const antigravity = JSON.parse(
  readFileSync(fileURLToPath(new URL('./__fixtures__/antigravity-1.5.27-initialize.json', import.meta.url)), 'utf8')
) as unknown

const NONE = {
  protocolVersion: null,
  agent: {},
  loadSession: false,
  sessionCapabilities: { resume: false, list: false, close: false, fork: false },
  mcp: { stdio: true, http: false, sse: false },
  prompt: { image: false, embeddedContext: false },
  authMethods: []
}

describe('parseInitialize', () => {
  it('reads OpenCode: loadSession, http without sse, all four session capabilities', () => {
    const f = parseInitialize({
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: { http: true, sse: false },
        promptCapabilities: { image: true, embeddedContext: true },
        sessionCapabilities: { resume: {}, list: {}, close: {}, fork: {} }
      },
      agentInfo: { name: 'OpenCode', version: '1.0.0' }
    })
    expect(f.protocolVersion).toBe(1)
    expect(f.loadSession).toBe(true)
    expect(f.mcp).toEqual({ stdio: true, http: true, sse: false })
    expect(f.sessionCapabilities).toEqual({ resume: true, list: true, close: true, fork: true })
    expect(f.prompt).toEqual({ image: true, embeddedContext: true })
    expect(f.agent).toEqual({ name: 'OpenCode', version: '1.0.0' })
  })

  it('reads DeepSeek Harness: loadSession absent, resume/list/close only', () => {
    const f = parseInitialize({
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {}, list: {}, close: {} } }
    })
    expect(f.loadSession).toBe(false)
    expect(f.sessionCapabilities).toEqual({ resume: true, list: true, close: true, fork: false })
  })

  it('reads a bare protocolVersion as nothing declared', () => {
    expect(parseInitialize({ protocolVersion: 1 })).toEqual({ ...NONE, protocolVersion: 1 })
  })

  it('reads a malformed agentCapabilities as all false', () => {
    expect(parseInitialize({ protocolVersion: 1, agentCapabilities: 'x' })).toEqual({ ...NONE, protocolVersion: 1 })
  })

  it('never throws on junk', () => {
    for (const junk of [null, undefined, 5, 'x', [], { agentCapabilities: null, authMethods: 'x', agentInfo: 3 }]) {
      expect(() => parseInitialize(junk)).not.toThrow()
    }
    expect(parseInitialize(null)).toEqual(NONE)
  })

  it('counts a session capability declared only by true or an object', () => {
    const f = parseInitialize({
      agentCapabilities: { sessionCapabilities: { resume: true, list: false, close: null, fork: 'yes' } }
    })
    expect(f.sessionCapabilities).toEqual({ resume: true, list: false, close: false, fork: false })
  })

  it('keeps only well-formed auth methods', () => {
    const f = parseInitialize({ authMethods: [{ id: 'a', name: 'A' }, { id: 'b' }, { name: 'no id' }, 'x', { id: 5 }] })
    expect(f.authMethods).toEqual([{ id: 'a', name: 'A' }, { id: 'b' }])
  })

  it('reads the real Antigravity 1.5.27 answer, ignoring the snake_case duplicates', () => {
    const f = parseInitialize(antigravity)
    expect(f.protocolVersion).toBe(1)
    expect(f.loadSession).toBe(true)
    expect(f.sessionCapabilities).toEqual({ resume: true, list: true, close: true, fork: true })
    expect(f.mcp).toEqual({ stdio: true, http: true, sse: false })
    expect(f.prompt).toEqual({ image: true, embeddedContext: true })
    expect(f.authMethods.map((m) => m.id)).toEqual(['oauth-personal', 'oauth-business', 'gemini-api-key', 'agent-platform'])
    expect(f.agent.name).toBe('Antigravity ACP Server')
    expect(f.agent.version).toBe('1.5.27')
  })

  it('does not merge snake_case duplicates', () => {
    const f = parseInitialize({ agentCapabilities: { load_session: true, session_capabilities: { resume: {} }, mcp_capabilities: { http: true } } })
    expect(f.loadSession).toBe(false)
    expect(f.sessionCapabilities.resume).toBe(false)
    expect(f.mcp.http).toBe(false)
  })
})
