import { describe, it, expect } from 'vitest'
import { isPcLogin, nameOfSignIn, namedBySignIn, signInStep } from './agentAccount'
import { agyAccountDirOf, agyAccountFields, agyEmailOf } from './agyAccount'
import { canonicalOf } from './trustView'
import { presetOf, reviewerSettingsOf, type ExternalReviewer } from '../settings/externalReviewers'

const AGY = 'C:\\agy\\agy.exe'
const pc: ExternalReviewer = { id: 'ext_00000001', name: 'Antigravity', command: AGY, args: ['acp'], preset: 'antigravity', source: 'detected' }
const own = (dir: string): ExternalReviewer => ({ ...pc, id: 'ext_00000002', name: '회사', ...agyAccountFields(dir) })

describe('what to do about a sign-in an agent asks for', () => {
  // `agy` typed in a terminal signs in the PC's, whichever account was refused
  it('is a session of the account for Antigravity, the PC login included, and the agent’s own CLI for any other', () => {
    for (const r of [pc, own('C:\\x')]) expect(signInStep(r)).toBe('Open a terminal session with it in Astera and sign in there first.')
    expect(signInStep({ command: 'gemini', args: ['--acp'] })).toBe("Sign in with that agent's own CLI in a terminal first.")
  })
})

describe('an Antigravity account of its own', () => {
  it('starts agy on its folder with its sign-in kept in a file there, and reads its folder back', () => {
    const r = own('C:\\Users\\me\\.antigravity-accounts\\회사')
    expect(r.args).toEqual(['acp', '--gemini_dir=C:\\Users\\me\\.antigravity-accounts\\회사'])
    expect(r.env).toEqual([{ name: 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', secret: false, value: '1' }])
    expect(agyAccountDirOf(r)).toBe('C:\\Users\\me\\.antigravity-accounts\\회사')
    expect(agyAccountDirOf(pc)).toBeNull()
  })
  it('is kept by the settings as it is, and its folder is part of what a person confirms', () => {
    const r = own('C:\\x')
    expect(reviewerSettingsOf({ externalReviewers: [r] }).reviewers).toEqual([r])
    expect(presetOf(r)).toBe('antigravity')
    expect(canonicalOf(r)).not.toBe(canonicalOf(own('C:\\y')))
  })
  it('the PC login is an Antigravity registration with no folder of its own', () => {
    expect(isPcLogin(pc)).toBe(true)
    expect(isPcLogin(own('C:\\x'))).toBe(false)
    expect(isPcLogin({ ...pc, command: 'opencode', preset: 'opencode' })).toBe(false)
  })
})

describe('the email agy login --status prints', () => {
  it('reads it, and nothing from any other output', () => {
    expect(agyEmailOf('Signed in as me@example.com (Google OAuth).\n')).toBe('me@example.com')
    expect(agyEmailOf('\u001b[1mSigned in as me@example.com (Google OAuth).\u001b[0m')).toBe('me@example.com')
    expect(agyEmailOf('Signed in.')).toBeNull()
    expect(agyEmailOf('')).toBeNull()
  })
  it('a name takes 40 characters at most, which the settings keep', () => {
    expect(nameOfSignIn('me@example.com')).toBe('me@example.com')
    const long = `${'a'.repeat(39)}@example.com`
    expect(nameOfSignIn(long)).toBe('a'.repeat(39))
    expect(nameOfSignIn(`${'b'.repeat(60)}@example.com`)).toHaveLength(40)
  })
})

describe('the name Astera gave the PC login', () => {
  it('becomes its email; a name a person gave stays, and so does every other registration', () => {
    const named = { ...pc, id: 'ext_00000003', name: '내 계정' }
    const s = { reviewers: [pc, named, own('C:\\x')], reviewBy: null }
    const next = namedBySignIn(s, new Map([[pc.id, 'me@example.com'], [named.id, 'b@example.com'], ['ext_00000002', 'c@example.com']]))
    expect(next.reviewers.map((r) => r.name)).toEqual(['me@example.com', '내 계정', '회사'])
    expect(namedBySignIn(next, new Map([[pc.id, 'other@example.com']]))).toBe(next)
    expect(namedBySignIn(s, new Map())).toBe(s)
  })
})
