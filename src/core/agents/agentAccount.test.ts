import { describe, it, expect } from 'vitest'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { accountDirOf, accountFields, isAccountPreset, isPcLogin, signInStep } from './agentAccount'

const agent = (o: Partial<ExternalReviewer>): ExternalReviewer => ({ id: 'ext_00000001', name: 'n', command: 'copilot', args: ['--acp'], preset: 'copilot', ...o })
const DIR = 'C:\\Users\\me\\.copilot-accounts\\work'

describe('an agent account', () => {
  it('is Antigravity\'s and Copilot\'s: OpenCode needs none', () => {
    expect(isAccountPreset('antigravity')).toBe(true)
    expect(isAccountPreset('copilot')).toBe(true)
    expect(isAccountPreset('opencode')).toBe(false)
    expect(isAccountPreset(null)).toBe(false)
  })

  it('Copilot\'s folder is in its environment, Antigravity\'s in its arguments', () => {
    const copilot = agent(accountFields('copilot', DIR))
    expect(copilot.args).toEqual(['--acp'])
    expect(copilot.env).toEqual([{ name: 'COPILOT_HOME', secret: false, value: DIR }])
    expect(accountDirOf(copilot)).toBe(DIR)
    const agy = agent({ command: 'agy', preset: 'antigravity', ...accountFields('antigravity', '/h/.antigravity-accounts/a') })
    expect(agy.args).toEqual(['acp', '--gemini_dir=/h/.antigravity-accounts/a'])
    expect(accountDirOf(agy)).toBe('/h/.antigravity-accounts/a')
  })

  it('one with no folder of its own is the PC\'s sign-in', () => {
    expect(accountDirOf(agent({}))).toBeNull()
    expect(isPcLogin(agent({}))).toBe(true)
    expect(isPcLogin(agent(accountFields('copilot', DIR)))).toBe(false)
    expect(isPcLogin(agent({ command: 'opencode', args: ['acp'], preset: 'opencode' }))).toBe(false)
    // Windows takes a variable's name in any case
    expect(accountDirOf(agent({ env: [{ name: 'Copilot_Home', secret: false, value: DIR }] }))).toBe(DIR)
  })

  it('signs in from a session of its own', () => {
    expect(signInStep(agent({}))).toContain('in Astera')
    expect(signInStep(agent({ command: 'opencode', args: ['acp'], preset: 'opencode' }))).not.toContain('in Astera')
  })
})
