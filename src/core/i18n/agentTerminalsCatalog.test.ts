// The app's agent terminal sessions (S5b Task 9) speak in every language the app does: the tab's marks, its Resume, and
// the words a refusal is given from its code (the Host's sentences are the CLI's English, never shown).
import { describe, it, expect } from 'vitest'
import { CATALOGS, LANGS } from './index'

const KEYS = [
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
  'agentTerminal.conversationOpen',
  'agentTerminal.dshTuiMissing',
  'agentTerminal.dshTuiAsksNever',
  // Release step 9 Task 4: the mark after the limit-resume checkbox where an Antigravity terminal starts
  'session.new.previewMark'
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
      expect(m['agentTerminal.unsupportedAgent'], lang).toContain('DeepSeek Harness')
      // The command to install, as it is typed
      expect(m['agentTerminal.dshTuiMissing'], lang).toContain('npm install -g @deepseek-harness-tui/dsh-tui')
    }
  })

  it('says it in English as the brief wrote it', () => {
    const en = CATALOGS.en.messages as Record<string, string>
    expect(en['agentTerminal.resume']).toBe('Resume')
    expect(en['agentTerminal.noConversation']).toBe('{agent} reported no conversation for this session, so there is none to resume. Start a new session.')
  })
  // F5 (the person's answer "둘 다 빼기"): New Session's two lists of agent terminal sessions to open again are gone
  it('has no words left for New Session’s lists of agent terminal sessions to open again', () => {
    for (const lang of LANGS)
      for (const k of ['session.new.terminalAgents.reopen', 'session.new.terminalAgents.running']) expect(Object.keys(CATALOGS[lang].messages), `${lang} ${k}`).not.toContain(k)
  })
})

// Round 3, R10: History's 세션 이어하기 › 대화 for an agent that opens no past conversation in a chat
describe('an agent conversation’s 대화 refusal', () => {
  it('exists in en, ko, ja and es, names the agent, with no sentence dash and never the word CLI', () => {
    for (const lang of LANGS) {
      const text = (CATALOGS[lang].messages as Record<string, string | undefined>)['history.agent.chatCannotOpen'] ?? ''
      expect(text.trim(), lang).not.toBe('')
      expect(text, lang).toContain('{agent}')
      expect(text, lang).not.toMatch(/\s[—–-]\s|[—–]/)
      expect(text, lang).not.toMatch(/\bCLI\b/)
    }
  })
})
