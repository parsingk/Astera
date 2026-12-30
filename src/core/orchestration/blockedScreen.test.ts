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
    ['claude', 'claude-repository-trust', 'folder-trust'],
    ['claude', 'claude-onboarding-theme', 'sign-in'],
    ['claude', 'claude-login', 'sign-in'],
    ['claude', 'claude-permission-question', 'permission-question'],
    ['codex', 'codex-folder-trust', 'folder-trust'],
    ['codex', 'codex-signin', 'sign-in'],
    ['codex', 'codex-approval', 'approval'],
    ['codex', 'codex-plan', 'approval'],
    ['codex', 'codex-hooks-review', 'approval']
  ]
  for (const [provider, name, reason] of cases)
    it(`${name} is ${reason}`, () => {
      expect(blockedReasonOf(provider, screen(name))).toBe(reason)
    })

  // A person who moved the cursor and walked away leaves the screen waiting just the same.
  const CURSOR = /^(\s*)([❯›>])(\s*\d+\.)/
  const NUMBERED = /^\s*\d+\.\s/
  for (const [provider, name, reason] of cases)
    it(`${name} is ${reason} with the cursor on any of its numbered choices`, () => {
      const rows = screen(name)
      const at = rows.findIndex((r) => CURSOR.test(r))
      const col = at < 0 ? -1 : rows[at].search(/[❯›>]/)
      const others = rows.flatMap((r, i) => (i !== at && NUMBERED.test(r) ? [i] : []))
      for (const to of others) {
        const moved = rows.map((r, i) =>
          i === at ? `${r.slice(0, col)} ${r.slice(col + 1)}` : i === to ? `${r.slice(0, col)}${rows[at][col]}${r.slice(col + 1)}` : r
        )
        expect({ to: rows[to], reason: blockedReasonOf(provider, moved) }).toEqual({ to: rows[to], reason })
      }
    })

  // 2.1.358 asks this of a repository that is the home folder too (its own words, read from the binary).
  it('the question about a repository and the home folder is folder-trust', () => {
    const rows = screen('claude-repository-trust').map((r) =>
      r.replace('Trust this repository?', 'Trust this repository and your home folder?').replace('trust this repository', 'trust this repository and my home folder')
    )
    expect(rows.filter((r) => r.includes('home folder'))).toHaveLength(2)
    expect(blockedReasonOf('claude', rows)).toBe('folder-trust')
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
      '  Trust this repository? Yes, I trust this repository',
      '❯ please continue'
    ]
    expect(blockedReasonOf('claude', quoted)).toBeNull()
    const codexQuoted = [...screen('codex-idle-prompt'), '  Would you like to run the following command? No, and tell Codex what to do differently']
    expect(blockedReasonOf('codex', codexQuoted)).toBeNull()
  })

  // Review Focus 1, from the final review: an agent's own question with a typed answer under the cursor glyph is not a
  // dialog. A screen is one only with its menu: a second of its own choices near the cursor row, under its title.
  it('a typed answer to a question an agent asked in its own words is not blocked', () => {
    const asked = (question: string, answer: string): string[] => [
      `⏺ I found three flaky tests. ${question}`,
      '',
      answer,
      '',
      '✻ Working… (3s · esc to interrupt)',
      '────────────────────────────────────────',
      '❯ ',
      '────────────────────────────────────────'
    ]
    expect(blockedReasonOf('claude', asked('Do you want to start them now, or later?', '❯ yes'))).toBeNull()
    expect(blockedReasonOf('claude', asked('Do you want to keep it?', '> Yes, go ahead and keep it'))).toBeNull()
    expect(blockedReasonOf('claude', asked('Do you want to see what I did?', '❯ yesterday you said the tests pass'))).toBeNull()
    expect(blockedReasonOf('claude', asked('Do you want to open one?', '> Yes! Open a pull request.'))).toBeNull()
    expect(blockedReasonOf('claude', asked('Do you want to merge it?', '❯ no'))).toBeNull()
    expect(blockedReasonOf('claude', asked('Do you want to merge it?', '❯ Nope, not yet'))).toBeNull()
    const codex = ['• Would you like to run the integration tests too?', '', '› Yes, and also lint', '', '  ? for shortcuts']
    expect(blockedReasonOf('codex', codex)).toBeNull()
  })

  // Codex 0.172 opens it after a turn its policy stopped (tui/src/chatwidget/turn_runtime.rs, on_cyber_policy_error); it
  // needs an account that may turn it on, so its words are the source's and not a capture's
  it('the question about Daybreak after a stopped turn is approval', () => {
    expect(blockedReasonOf('codex', ['  Turn on Daybreak for your next request?', '', '› 1. Enable Daybreak', '  2. Not now', '', '  enter select · esc back'])).toBe('approval')
  })

  it('a one-word choice is a whole word: yesterday is not Yes', () => {
    const rows = [' Do you want to proceed?', ' ❯ yesterday it passed', '   No, and tell Claude what to do differently (esc)']
    expect(blockedReasonOf('claude', rows)).toBeNull()
    expect(blockedReasonOf('claude', rows.map((r) => r.replace('yesterday it passed', '1. Yes')))).toBe('permission-question')
    expect(blockedReasonOf('claude', [' Do you want to proceed?', ' ❯ 1. Yes', '   2. Not now'])).toBeNull()
    expect(blockedReasonOf('claude', [' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'])).toBe('permission-question')
  })

  it('a menu quoted above the words of its title is not blocked', () => {
    const quoted = ['  ❯ 1. Yes', '    3. No, and tell Claude what to do differently (esc)', '⏺ That is the dialog you get after: Do you want to proceed?']
    expect(blockedReasonOf('claude', quoted)).toBeNull()
  })

  it('a dialog drawn inside a side border, as older builds draw it, still reads', () => {
    const boxed = [
      '╭───────────────────────────────────────────────╮',
      '│ Do you trust the files in this folder?        │',
      '│                                               │',
      '│ ❯ Yes, proceed                                │',
      '│   No, exit                                    │',
      '╰───────────────────────────────────────────────╯'
    ]
    expect(blockedReasonOf('claude', boxed)).toBe('folder-trust')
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
  // Final review: Claude's first-run theme screen is drawn for a folder with credentials whose first start nobody
  // finished too (SOURCES.md), so the sentence does not say the account is signed out.
  it('the sign-in sentence also covers a first start nobody finished', () => {
    const s = blockedAdvice('sign-in')
    expect(s).toMatch(/first start/)
    expect(s).not.toMatch(/is not signed in on this machine\./)
  })
  it('says that accepting the consent elsewhere does not move this session, and the two ways on', () => {
    const s = blockedAdvice('consent')
    expect(s).toMatch(/another/)
    expect(s).toMatch(/runs stop/)
    expect(s).toMatch(/runs resume/)
  })
})
