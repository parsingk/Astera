import { describe, it, expect } from 'vitest'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { presetOf } from '../settings/externalReviewers'
import { ACCOUNT_PRESETS, ACCOUNT_ROOT, accountDirOf, accountFields, isAccountPreset, isPcLogin, signInStep, signsInByTerminal, signsInInSession, terminalSignInOf, type AccountPreset } from './agentAccount'
import { catalogIdOf } from './catalog'

const agent = (o: Partial<ExternalReviewer>): ExternalReviewer => ({ id: 'ext_00000001', name: 'n', command: 'copilot', args: ['--acp'], preset: 'copilot', ...o })
const DIR = 'C:\\Users\\me\\.copilot-accounts\\work'

describe('an agent account', () => {
  it('is every terminal agent\'s but OpenCode\'s, which needs none', () => {
    expect(ACCOUNT_PRESETS).toEqual(['antigravity', 'copilot', 'grok', 'kimi', 'qwen', 'pi', 'deepseek-harness', 'hermes'])
    for (const p of ACCOUNT_PRESETS) expect(isAccountPreset(p), p).toBe(true)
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

  // The variable that names each agent's folder (measured: grok 1.0.112 and 2.0.21, kimi 2.10.1, qwen 0.30.5, pi 1.10.0)
  it.each<[AccountPreset, string, string, string[], string, string]>([
    ['grok', 'grok', 'GROK_HOME', ['--permission-mode', 'default', 'agent', 'stdio'], '.grok-accounts', 'grok-build'],
    ['kimi', 'kimi', 'KIMI_CODE_HOME', ['acp'], '.kimi-accounts', 'kimi-code'],
    ['qwen', 'qwen', 'QWEN_HOME', ['--acp'], '.qwen-accounts', 'qwen-code'],
    ['pi', 'pi', 'PI_CODING_AGENT_DIR', ['acp'], '.pi-accounts', 'pi'],
    // DeepSeek Harness 0.3.0-rc.2 and rc.3 (measured 2026-12-18)
    ['deepseek-harness', 'dsh', 'DSH_HOME', ['--profile', 'acp'], '.dsh-accounts', 'deepseek-harness'],
    // Hermes Agent 1.0.7 (measured 2026-12-19): its accounts are profiles in its own root, which hermesHome.ts finds; this is
    // only where they are on macOS and Linux with nothing set
    ['hermes', 'hermes', 'HERMES_HOME', ['acp'], '.hermes/profiles', 'hermes-agent']
  ])('%s is started on a folder of its own by %s\'s %s', (preset, command, variable, args, root, catalogId) => {
    const r = agent({ command, preset, ...accountFields(preset, '/h/x/work') })
    expect(r.args).toEqual(args)
    expect(r.env).toEqual([{ name: variable, secret: false, value: '/h/x/work' }])
    expect(presetOf(r)).toBe(preset)
    expect(accountDirOf(r)).toBe('/h/x/work')
    expect(isPcLogin(r)).toBe(false)
    expect(isPcLogin(agent({ command, preset, args, env: undefined }))).toBe(true)
    expect(ACCOUNT_ROOT[preset]).toBe(root)
    expect(catalogIdOf(r)).toBe(catalogId)
    expect(signsInInSession(catalogId)).toBe(true)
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

  // DeepSeek signs in with `dsh web` (its terminal is only where dsh-tui is installed, and asks never on Windows)
  it('a DeepSeek account signs in with dsh web, in a terminal with that account in Astera', () => {
    expect(signInStep(agent({ command: 'dsh', args: ['--profile', 'acp'], preset: 'deepseek-harness' }))).toBe('Run `dsh web` in a terminal with that account in Astera and sign in there first.')
  })

  // DeepSeek and Hermes sign in from a tab of their own the app opens (agentAccounts.signInTerminal), not a session of their
  // own: by their kind on an account's row, by their catalog id on a chat and a refusal
  it('a DeepSeek or Hermes account signs in from a sign-in tab of its own, by its kind and by its catalog id', () => {
    expect(['deepseek-harness', 'hermes', 'copilot', 'pi', 'opencode', 'claude', null].map(signsInByTerminal)).toEqual([true, true, false, false, false, false, false])
    expect(['deepseek-harness', 'hermes-agent', 'hermes', 'github-copilot-cli', undefined, 7].map(terminalSignInOf)).toEqual(['deepseek-harness', 'hermes', null, null, null, null])
  })

  // Hermes picks its provider and model with `hermes model`, in the account's sign-in tab (spec 2026-12-19)
  it('a Hermes account signs in with hermes model, in a terminal with that account in Astera', () => {
    expect(signInStep(agent({ command: 'hermes', args: ['acp'], preset: 'hermes' }))).toBe('Run `hermes model` in a terminal with that account in Astera and sign in there first.')
  })
})
