// The HTTP client panel's own text (PE-F design, PE-02): English, Korean, Japanese and Spanish, chosen by the app's language from the
// panel's context, English when it names none or one the panel has no text for. No dash as sentence punctuation.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { text } = loadUi(['lib/text.js'])
const placeholders = (s: string): string[] => [...s.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]).sort()

describe('the panel’s text', () => {
  // Plugin panel theme design: Copy's words, and why it does not copy
  it('has the words of Copy', () => {
    for (const k of ['copy', 'copied', 'copyFailed', 'copyBinary', 'copyTruncated', 'copyTooLarge']) expect(Object.keys(text.STRINGS.en), k).toContain(k)
    expect(text.STRINGS.en.resLine).toBe('{time} · {size}')
  })

  it('has the words agents need', () => {
    const en = loadUi(['lib/text.js']).text.translator('en')
    for (const key of ['agentsTitle', 'agentsAllow', 'agentsNote', 'agentsLocal', 'agentsDropped', 'agentsEmpty', 'agentsAccess.read', 'agentsAccess.send', 'agentsSecrets', 'agentPill', 'agentCardTitle', 'agentBy', 'agentProject', 'agentEnvironment', 'agentSaved', 'agentOwnTerminal', 'agentDeadline', 'agentSend', 'agentDecline', 'agentSending', 'agentSent', 'agentNotAllowed', 'agentNotRun', 'agentFailed', 'agentGone', 'agentDismiss', 'activityTitle', 'activityEmpty', 'activityRefresh', 'outcome.done', 'outcome.refused', 'outcome.failed', 'outcome.not-approved'])
      expect(en(key), key).not.toBe(key)
    expect(en('agentSent', { status: 201, ms: 9 })).toBe('Sent: 201, 9 ms')
  })

  // Final review (branch 2): the words a card's end and count need, and two that read wrong
  it('says a declined card, a card that heard nothing and the requests past the list, and reads well in Korean and Spanish', () => {
    for (const key of ['agentDeclined', 'agentNoWord', 'agentMore']) expect(Object.keys(text.STRINGS.en), key).toContain(key)
    expect(text.STRINGS.ko.agentBy).toBe('요청한 곳')
    expect(text.STRINGS.es.agentDeadline).not.toContain('antes de las')
  })

  it('has every key in all four languages and nothing else', () => {
    expect([...text.LANGS]).toEqual(['en', 'ko', 'ja', 'es'])
    const keys = Object.keys(text.STRINGS.en).sort()
    expect(keys.length).toBeGreaterThan(20)
    for (const lang of text.LANGS) {
      expect(Object.keys(text.STRINGS[lang]).sort(), lang).toEqual(keys)
      for (const k of keys) expect(String(text.STRINGS[lang][k]).trim(), `${lang}:${k}`).not.toBe('')
    }
  })

  // Every refusal the broker can answer a send with, and the two a secret can, has a sentence of its own
  it('says each refusal', () => {
    const codes = ['NOT_GRANTED', 'REFUSED', 'NOT_ANSWERED', 'BUSY', 'PRIVATE_ADDRESS', 'BLOCKED_ADDRESS', 'TIMEOUT', 'TLS', 'NETWORK', 'REDIRECT_LIMIT', 'TOO_MANY_REQUESTS', 'TOO_MANY_CALLS', 'CANCELLED', 'ENCODING', 'NO_GESTURE', 'BAD_REQUEST', 'STORAGE_FULL', 'SECRET_UNKNOWN', 'SECRET_NOT_BOUND']
    for (const code of codes) expect(Object.keys(text.STRINGS.en), code).toContain(`err.${code}`)
    for (const reason of ['url', 'userinfo', 'scheme', 'missing', 'json', 'body-size', 'timeout', 'masked', 'placeholder']) expect(Object.keys(text.STRINGS.en), reason).toContain(`compose.${reason}`)
    for (const reason of ['not-json', 'not-a-collection', 'newer']) expect(Object.keys(text.STRINGS.en), reason).toContain(`import.${reason}`)
  })

  it('has no dash as sentence punctuation', () => {
    for (const lang of text.LANGS) for (const [k, v] of Object.entries(text.STRINGS[lang])) expect(v as string, `${lang}:${k}`).not.toMatch(/[—–]/)
  })

  it('uses the same placeholders in every language', () => {
    for (const k of Object.keys(text.STRINGS.en)) {
      const want = placeholders(text.STRINGS.en[k])
      for (const lang of text.LANGS) expect(placeholders(text.STRINGS[lang][k]), `${lang}:${k}`).toEqual(want)
    }
  })

  it('translates by the app language and falls back to English', () => {
    expect(text.translator('ko')('save')).toBe(text.STRINGS.ko.save)
    expect(text.translator('ko-KR')('save')).toBe(text.STRINGS.ko.save)
    expect(text.translator('fr')('save')).toBe(text.STRINGS.en.save)
    expect(text.translator(undefined)('save')).toBe(text.STRINGS.en.save)
    expect(text.translator('en')('exported', { name: 'a.svg' })).toContain('a.svg')
    expect(text.translator('ja')('exported', { name: 'b.svg' })).toContain('b.svg')
  })

  // The purpose Astera's secret prompt shows is the panel's, so it reads in the person's language
  it('names what a secret is for', () => {
    expect(text.translator('ko')('secretLabel', { name: 'tok', origin: 'http://127.0.0.1:18777' })).toBe('http://127.0.0.1:18777에 보낼 tok')
    expect(text.translator('en')('secretLabel', { name: 'tok', origin: 'https://api.example.com' })).toBe('tok sent to https://api.example.com')
  })

  it('reads a refusal’s code', () => {
    expect(text.codeOf(new Error('CONFLICT: the file changed'))).toBe('CONFLICT')
    expect(text.codeOf(new Error('NOT_UTF8: x'))).toBe('NOT_UTF8')
    expect(text.codeOf({ message: 'NO_GESTURE: click' })).toBe('NO_GESTURE')
    expect(text.codeOf(new Error('boom'))).toBe('FAILED')
    expect(text.codeOf('x')).toBe('FAILED')
  })
})
