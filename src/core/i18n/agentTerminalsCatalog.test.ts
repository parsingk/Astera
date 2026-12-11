// The app's agent terminal sessions (S5b Task 9) speak in every language the app does: New Session › Terminal's reopen
// lists, the tab's marks, its Resume, and the words a refusal is given from its code (the Host's sentences are the
// CLI's English, never shown).
import { describe, it, expect } from 'vitest'
import { CATALOGS, LANGS } from './index'

const KEYS = [
  'session.new.terminalAgents.reopen',
  'session.new.terminalAgents.running',
  'session.spawn.enforce.agentTerminal',
  'session.spawn.sandbox.agentTerminal',
  'agentTerminal.needs.permission',
  'agentTerminal.needs.question',
  'agentTerminal.ended',
  'agentTerminal.resume',
  'agentTerminal.resuming',
  'agentTerminal.end',
  'agentTerminal.noConversation',
  'agentTerminal.busy',
  'agentTerminal.unsupportedAgent',
  'agentTerminal.conversationOpen'
]

// Each placeholder a key's words must keep, in every language
const PLACEHOLDERS: Record<string, string[]> = {
  'agentTerminal.noConversation': ['{agent}'],
  'agentTerminal.unsupportedAgent': ['{agent}']
}

describe('the agent terminal sessions’ words', () => {
  it('every new key exists in en, ko, ja and es with no sentence dash', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      expect(KEYS.filter((k) => !m[k]?.trim()), lang).toEqual([])
      expect(KEYS.filter((k) => /\s[—–-]\s|[—–]/.test(m[k] ?? '')), lang).toEqual([])
      for (const [k, ps] of Object.entries(PLACEHOLDERS)) for (const p of ps) expect(m[k], `${lang} ${k}`).toContain(p)
    }
    expect([...LANGS].sort()).toEqual(['en', 'es', 'ja', 'ko'])
  })

  it('names the two agents that open as a terminal as they name themselves, in every language', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string>
      expect(m['agentTerminal.unsupportedAgent'], lang).toContain('Google Antigravity')
      expect(m['agentTerminal.unsupportedAgent'], lang).toContain('OpenCode')
    }
  })

  it('says it in English as the brief wrote it', () => {
    const en = CATALOGS.en.messages as Record<string, string>
    expect(en['agentTerminal.resume']).toBe('Resume')
    expect(en['agentTerminal.noConversation']).toBe('{agent} reported no conversation for this session, so there is none to resume. Start a new session.')
  })
})
