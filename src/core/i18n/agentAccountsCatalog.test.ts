// The words of S5c's account list (New Session and Settings): in every language, with their placeholders, no sentence
// dash and no "CLI" in screen copy. Later S5c tasks append their keys to KEYS.
import { describe, it, expect } from 'vitest'
import { DETECTED_NAME, TERMINAL_PRESET_ORDER } from '../agents/detect'
import { CATALOGS, LANGS } from './index'

// Settings > 계정's found/missing notes, path editor and search again went with R9 (2026-12-12): a found agent is a row of
// the Claude/Codex form, whose remove button is settings.agentAccounts.hide
const KEYS = ['session.pick.usage', 'session.pick.usageReset', 'session.pick.group.custom', 'session.pick.missing',
  'settings.agentAccounts.hide', 'account.add.loginHintAntigravity', 'account.add.loginHintCommand', 'account.add.loginHintScreen', 'account.add.loginHintPi', 'account.agent.notInstalled', 'account.agent.pcLogin', 'account.agent.inUse', 'account.agent.inUseUnknown',
  'account.agent.nameTooLong', 'account.agent.hostOld', 'account.agy.mergeNote', 'account.agy.logoutWarning', 'account.agy.logoutWarningPc', 'account.copilot.mergeNote', 'account.agent.mergeNote', 'account.agent.logoutNote', 'account.agent.signInStays',
  'session.resume.otherAgentAccount']

const PLACEHOLDERS: Record<string, string[]> = {
  'session.pick.usage': ['{bucket}', '{percent}', '{date}'],
  'session.pick.usageReset': ['{bucket}'],
  'account.agent.nameTooLong': ['{max}'],
  'account.agent.inUse': ['{titles}'],
  'account.agent.notInstalled': ['{agent}'],
  'account.agent.pcLogin': ['{agent}'],
  'account.agent.hostOld': ['{agent}'],
  // Typed in a session of the account: Astera signs nobody in to these agents, nor out of them
  'account.add.loginHintCommand': ['/login'],
  'account.add.loginHintPi': ['/login', 'Astera'],
  'account.agent.logoutNote': ['{agent}', '/logout'],
  'account.agent.signInStays': ['{agent}'],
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
  it('says which agents open as a terminal by name where one was refused, and elsewhere by what they are not', () => {
    const apart = ['settings.history.deleteAgentKept', 'settings.history.deleteAgentUnchecked', 'jobs.new.coordinatorAgentsHint']
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string>
      for (const preset of TERMINAL_PRESET_ORDER) expect(m['agentTerminal.unsupportedAgent'], lang).toContain(DETECTED_NAME[preset])
      for (const k of apart) for (const name of ['Claude', 'Codex']) expect(m[k], `${lang} ${k}`).toContain(name)
      for (const k of [...apart, 'jobs.new.workerAccountHint']) for (const name of ['Antigravity', 'Copilot', 'OpenCode']) expect(m[k], `${lang} ${k}`).not.toContain(name)
    }
  })
  // F4: Settings > 검토자 gives an Antigravity or OpenCode row its 수정/삭제 again, so nothing points to Settings > 계정
  it('has no "managed in Settings › Accounts" line any more, in any language', () => {
    for (const lang of LANGS) expect(Object.keys(CATALOGS[lang].messages), lang).not.toContain('settings.reviewer.managedInAccounts')
  })
})
