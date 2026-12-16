// Round 3, U1: "자리에 아무도 없을 때" (what a chat session does with a permission request nobody answers) is on no screen. New
// Session's 대화 kind and the chat tab's model menu no longer offer it, a new chat session always starts on 'hold', and
// its words are gone from every catalog. The command layer's option and a saved session's choice stay as they are
// (App.spawnUnattended.test.ts, core/chat).
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { CATALOGS, LANGS } from '../../../core/i18n'

const source = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8')
const GONE_KEYS = ['chat.unattended.heading', 'chat.unattended.hold', 'chat.unattended.deny60']

describe('자리에 아무도 없을 때 on no screen', () => {
  it('New Session’s 대화 kind offers no choice of it and starts every chat session on hold', () => {
    const dialog = source('./NewSessionDialog.tsx')
    for (const gone of ['chat.unattended', 'setUnattended', 'chatHoldsPrompts', 'appWideYolo']) expect(dialog, gone).not.toContain(gone)
    expect(dialog).toContain("...(kind === 'chat' ? { unattendedPermission: 'hold' as const } : {}),")
  })

  it('the chat tab’s model menu offers no section for it', () => {
    const menu = source('./conversation/ModelControl.tsx')
    expect(menu).not.toMatch(/unattended/i)
    const pane = source('./conversation/ConversationPane.tsx')
    for (const gone of ['unattended', 'setUnattendedPermission', 'refreshChatState']) expect(pane, gone).not.toContain(gone)
    expect(existsSync(new URL('./conversation/unattendedMenu.ts', import.meta.url))).toBe(false)
  })

  it('its words are in no catalog', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      expect(GONE_KEYS.filter((k) => m[k] !== undefined), lang).toEqual([])
    }
  })
})
