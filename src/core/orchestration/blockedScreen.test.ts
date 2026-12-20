import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { blockedAdvice, blockedReasonOf } from './blockedScreen'
import type { BlockedReason } from '../publicContract'

/** A screen as the Host's live terminal reads it (__fixtures__/blocked/SOURCES.md says where each came from). */
const screen = (name: string): string[] => JSON.parse(readFileSync(new URL(`./__fixtures__/blocked/${name}.json`, import.meta.url), 'utf8'))

describe('blockedReasonOf (headless runtime design §4)', () => {
  const cases: Array<['claude' | 'codex', string, BlockedReason]> = [
    ['claude', 'claude-consent', 'consent'],
    ['claude', 'claude-folder-trust', 'folder-trust'],
    ['claude', 'claude-onboarding-theme', 'sign-in'],
    ['claude', 'claude-login', 'sign-in'],
    ['claude', 'claude-permission-question', 'permission-question'],
    ['codex', 'codex-folder-trust', 'folder-trust'],
    ['codex', 'codex-signin', 'sign-in'],
    ['codex', 'codex-approval', 'approval']
  ]
  for (const [provider, name, reason] of cases)
    it(`${name} is ${reason}`, () => {
      expect(blockedReasonOf(provider, screen(name))).toBe(reason)
    })

  it('a screen at its prompt is not blocked', () => {
    expect(blockedReasonOf('claude', screen('claude-idle-prompt'))).toBeNull()
    expect(blockedReasonOf('codex', screen('codex-idle-prompt'))).toBeNull()
    expect(blockedReasonOf('claude', [])).toBeNull()
  })

  it('the same screen with the cursor on another of its choices is still blocked', () => {
    const moved = screen('claude-consent').map((r) => r.replace('❯ No, exit', '  No, exit').replace('  Yes, I accept', '❯ Yes, I accept'))
    expect(blockedReasonOf('claude', moved)).toBe('consent')
  })

  it('a panel the terminal drew without spaces still reads', () => {
    expect(blockedReasonOf('claude', screen('claude-consent').map((r) => r.replace(/ (?=\S)/g, '')))).toBe('consent')
  })

  // Review Focus 1: a worker that prints a waiting screen's words as ordinary text (it quotes Claude's docs, a test log)
  // is not blocked. Only a cursor on one of that screen's own choices makes it one.
  it('the words of a screen quoted in a transcript, with no cursor on its choices, are not blocked', () => {
    const quoted = [
      ...screen('claude-idle-prompt').slice(0, 10),
      '⏺ The docs say: WARNING: Claude Code running in Bypass Permissions mode. 1. No, exit 2. Yes, I accept',
      '  Do you want to proceed? 1. Yes 3. No, and tell Claude what to do differently',
      '  Trust this folder? Yes, I trust this folder',
      '❯ please continue'
    ]
    expect(blockedReasonOf('claude', quoted)).toBeNull()
    const codexQuoted = [...screen('codex-idle-prompt'), '  Would you like to run the following command? No, and tell Codex what to do differently']
    expect(blockedReasonOf('codex', codexQuoted)).toBeNull()
  })

  it('a claude screen is not read for codex, nor the reverse', () => {
    expect(blockedReasonOf('codex', screen('claude-consent'))).toBeNull()
    expect(blockedReasonOf('codex', screen('claude-permission-question'))).toBeNull()
    expect(blockedReasonOf('claude', screen('codex-approval'))).toBeNull()
    expect(blockedReasonOf('claude', screen('codex-signin'))).toBeNull()
  })
})

describe('blockedAdvice', () => {
  const reasons: BlockedReason[] = ['consent', 'folder-trust', 'sign-in', 'permission-question', 'approval']
  it('is one plain sentence for every reason, with no path in it', () => {
    for (const r of reasons) {
      const s = blockedAdvice(r)
      expect(s.length, r).toBeGreaterThan(20)
      expect(s, r).not.toMatch(/[/\\~]/)
    }
  })
  // The coordinator waits at the same screens a worker does (a mark's `who`), and the sentence is the first mark's
  it('names no worker in particular: the coordinator can be the one waiting', () => {
    for (const r of reasons) expect(blockedAdvice(r), r).not.toMatch(/\bworker\b/i)
  })
  it('says that accepting the consent elsewhere does not move this session, and the two ways on', () => {
    const s = blockedAdvice('consent')
    expect(s).toMatch(/another/)
    expect(s).toMatch(/runs stop/)
    expect(s).toMatch(/runs resume/)
  })
})
