import { describe, it, expect } from 'vitest'
import os from 'node:os'
import { createTokenTable } from './gateway/tokens'
import { createChatTools } from './chatTools'
import { redactAgentText } from '../core/acp/shared'
import type { AcpMcpServerStdio } from '../core/acp/mcpServer'

function rig(entryOf: (token: string) => AcpMcpServerStdio | null = (token) => ({ name: 'astera', command: 'node', args: ['shuttle.js'], env: [{ name: 'ASTERA_GATEWAY_TOKEN', value: token }] })) {
  const table = createTokenTable((id) => id)
  let n = 0
  const tools = createChatTools({
    entry: (_id, token) => entryOf(token),
    register: (token, sessionId, folder) => table.register(token, { ownerId: sessionId, folder, grant: new Set() }),
    forget: (sessionId) => void table.forgetOwner(sessionId),
    mint: () => `tok_${++n}`
  })
  return { table, tools, dir: os.tmpdir() }
}

describe('createChatTools', () => {
  it('takes the minted token out of an agent line that echoes it as JSON', () => {
    const token = 'Qw3rTy9uIo2pAs5dFg8hJk1lZx4cVb7n'
    const t = createChatTools({ entry: (_i, tok) => ({ name: 'astera', command: 'node', args: [], env: [{ name: 'X', value: tok }] }), register: () => {}, forget: () => {}, mint: () => token })
    t.hand('acp_1', os.tmpdir())
    expect(redactAgentText(`{"value":"${token}"}`, 500)).not.toContain(token)
  })

  it('says whether any entry can be made, minting and registering nothing', () => {
    const yes = rig()
    expect(yes.tools.available?.()).toBe(true)
    expect(yes.table.sessionOf('tok_1')).toBeNull()
    expect(rig(() => null).tools.available?.()).toBe(false)
  })

  it('hands one entry with a fresh token registered under the session', () => {
    const { table, tools, dir } = rig()
    const got = tools.hand('acp_1', dir)
    expect(got).toHaveLength(1)
    expect(got[0].env).toEqual([{ name: 'ASTERA_GATEWAY_TOKEN', value: 'tok_1' }])
    expect(table.sessionOf('tok_1')).toBe('acp_1')
  })

  it('a second hand (a resume) refuses the token from before it', () => {
    const { table, tools, dir } = rig()
    tools.hand('acp_1', dir)
    tools.hand('acp_1', dir)
    expect(table.sessionOf('tok_1')).toBeNull()
    expect(table.sessionOf('tok_2')).toBe('acp_1')
  })

  it('drop forgets the token', () => {
    const { table, tools, dir } = rig()
    tools.hand('acp_1', dir)
    tools.hand('acp_1', dir)
    tools.drop('acp_1')
    expect(table.sessionOf('tok_2')).toBeNull()
  })

  it('answers [] and registers nothing when no entry can be made', () => {
    const { table, tools, dir } = rig(() => null)
    expect(tools.hand('acp_1', dir)).toEqual([])
    expect(table.owners()).toBe(0)
  })
})
