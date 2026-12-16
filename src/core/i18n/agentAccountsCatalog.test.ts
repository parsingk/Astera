// The words of S5c's account list (New Session and Settings): in every language, with their placeholders, no sentence
// dash and no "CLI" in screen copy. Later S5c tasks append their keys to KEYS.
import { describe, it, expect } from 'vitest'
import { CATALOGS, LANGS } from './index'

// Settings > 계정's found/missing notes, path editor and search again went with R9 (2026-12-12): a found agent is a row of
// the Claude/Codex form, whose remove button is settings.agentAccounts.hide
const KEYS = ['session.pick.usage', 'session.pick.usageReset', 'session.pick.group.custom', 'session.pick.missing',
  'settings.agentAccounts.hide', 'account.add.loginHintAntigravity', 'account.add.loginHintCopilot', 'account.agent.notInstalled', 'account.agent.pcLogin', 'account.agent.inUse', 'account.agent.inUseUnknown',
  'account.agent.nameTooLong', 'account.agent.hostOld', 'account.agy.mergeNote', 'account.agy.logoutWarning', 'account.agy.logoutWarningPc', 'account.copilot.mergeNote', 'account.copilot.logoutNote',
  'session.resume.otherAgentAccount']

const PLACEHOLDERS: Record<string, string[]> = {
  'session.pick.usage': ['{bucket}', '{percent}', '{date}'],
  'session.pick.usageReset': ['{bucket}'],
  'account.agent.nameTooLong': ['{max}'],
  'account.agent.inUse': ['{titles}'],
  'account.agent.notInstalled': ['{agent}'],
  'account.agent.pcLogin': ['{agent}'],
  'account.agent.hostOld': ['{agent}'],
  // The two are typed in a session of the account: Astera signs nobody in or out of Copilot
  'account.add.loginHintCopilot': ['/login'],
  'account.copilot.logoutNote': ['/logout'],
  'session.resume.otherAgentAccount': ['{account}']
}

describe('the agent accounts’ words', () => {
  it('every S5c key exists in en, ko, ja and es with its placeholders, no sentence dash and no CLI', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      expect(KEYS.filter((k) => !m[k]?.trim()), lang).toEqual([])
      expect(KEYS.filter((k) => /\s[—–-]\s|[—–]/.test(m[k] ?? '')), lang).toEqual([])
      for (const k of KEYS) expect(m[k], `${lang} ${k}`).not.toMatch(/\bCLI\b/)
      for (const [k, ps] of Object.entries(PLACEHOLDERS)) for (const p of ps) expect(m[k], `${lang} ${k}`).toContain(p)
    }
    expect([...LANGS].sort()).toEqual(['en', 'es', 'ja', 'ko'])
  })
  it('what is said of the agents Astera opens as a terminal names each of them', () => {
    const each = ['settings.history.deleteAgentKept', 'settings.history.deleteAgentUnchecked', 'jobs.new.coordinatorAgentsHint', 'jobs.new.workerAccountHint', 'agentTerminal.unsupportedAgent']
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string>
      for (const k of each) for (const agent of ['Antigravity', 'Copilot', 'OpenCode']) expect(m[k], `${lang} ${k}`).toContain(agent)
    }
  })
  // F4: Settings > 검토자 gives an Antigravity or OpenCode row its 수정/삭제 again, so nothing points to Settings > 계정
  it('has no "managed in Settings › Accounts" line any more, in any language', () => {
    for (const lang of LANGS) expect(Object.keys(CATALOGS[lang].messages), lang).not.toContain('settings.reviewer.managedInAccounts')
  })
})
