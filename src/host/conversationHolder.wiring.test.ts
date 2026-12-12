import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Round 3, R10 (review I4 of step 6): a past conversation is continued where it is open, whichever of the Host's two agent
// session managers holds it. index.ts starts the whole Host, so its wiring is pinned by its text: each manager asks the
// other which of its sessions holds a conversation (each answers its own alone, so the two never ask each other in a loop).
const index = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')
const terminals = index.slice(index.indexOf('const agentTerminals = createAgentTerminals({'), index.indexOf('})', index.indexOf('const agentTerminals = createAgentTerminals({')))
const acp = index.slice(index.indexOf('acpSessions = createAcpSessionManager({'), index.indexOf("log: (m) => log.write(m)\n  })", index.indexOf('acpSessions = createAcpSessionManager({')))

describe('CONVERSATION_OPEN across the agent terminals and the agent chat sessions', () => {
  it('the agent terminals ask the chat sessions, and the chat sessions ask the agent terminals', () => {
    expect(terminals).toContain('conversationHolder: (c) => acpSessions?.conversationHolder(c)')
    expect(acp).toContain('conversationHolder: (c) => agentTerminals.conversationHolder(c)')
  })
})
