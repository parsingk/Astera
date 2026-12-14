import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Custom agents Task 6: the Host builds one launch gate, and every start of a registered agent it makes goes through it.
// index.ts starts the whole Host, so its wiring is pinned by its text, as conversationHolder.wiring.test.ts pins its own;
// what the gate does with these parts is launchGate.test.ts's, and a headless Host's first start is acpSessions.test.ts's.
const index = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')
/** The call that starts with `start`, up to its closing line at the indent of main's body. */
const block = (start: string): string => {
  const at = index.indexOf(start)
  expect(at).toBeGreaterThanOrEqual(0)
  return index.slice(at, index.indexOf('\n  })', at))
}

describe("the Host's launch gate", () => {
  it('is built once, over the agent store and the registrations in app-settings.json, recording each use', () => {
    expect(index.match(/createLaunchGate\(/g)).toHaveLength(1)
    expect(index).toContain('const agentStore = agentSecretStore(profileDir)')
    // One trust over the store, shared by the gate and by what `agents list` marks as confirmed
    expect(index.match(/agentTrust\(/g)).toHaveLength(1)
    expect(index).toContain('const trust = agentTrust(agentStore)')
    const gate = block('const launch = createLaunchGate({')
    expect(gate).toContain("actor: 'host'")
    expect(gate).toContain("registrations: async () => (await readReviewerSettings(path.join(profileDir, 'app-settings.json'))).reviewers")
    expect(gate).toMatch(/\n {4}trust,\n/)
    expect(gate).toContain('secrets: agentSecrets(agentStore)')
    expect(gate).toContain('recordUse: (u) => useRecorder.record(u)')
  })

  it('is what the agent terminals, the agent chats and agents doctor start through', () => {
    expect(block('const agentTerminals = createAgentTerminals({')).toMatch(/\n {4}launch,\n/)
    expect(block('acpSessions = createAcpSessionManager({')).toMatch(/\n {4}launch,\n/)
    const at = index.indexOf('agents: createHostAgents({')
    expect(at).toBeGreaterThanOrEqual(0)
    const agents = index.slice(at, index.indexOf('\n    }),', at))
    expect(agents).toMatch(/\n {6}launch,\n/)
    // Its own line of the call, whether a later part follows it (`,`) or it ends the call
    expect(agents).toMatch(/\n {6}trusted: \(all\) => trust\.trusted\(all\)(,\n|$)/)
  })
})
