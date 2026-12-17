// The app's ACP agent sessions (S5 Task 11) speak in every language the app does: a start's refusals, the twelve
// lifecycles, the pane's buttons and notices, and the words a refusal is given from its code (the Host's sentences are the
// CLI's, never shown).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOGS, LANGS } from './index'

const dir = path.dirname(fileURLToPath(import.meta.url))

const LIFECYCLES = ['created', 'starting', 'ready', 'running', 'awaitingApproval', 'canceling', 'disconnected', 'recovering', 'unknown', 'closing', 'closed', 'failed']

// The brief's keys, then the ones the app needs to word every refusal itself (the report lists them)
const KEYS = [
  'session.spawn.enforce.acpAgent',
  'session.spawn.signIn',
  'session.spawn.signInSession',
  ...LIFECYCLES.map((l) => `acp.lifecycle.${l}`),
  'acp.session.cancel',
  'acp.session.resume',
  'acp.session.checkpoint',
  'acp.session.checkpointBody',
  'acp.session.end',
  'acp.session.uncertain',
  'acp.session.trimmed',
  'acp.session.incomplete',
  'acp.session.restartOf',
  'session.spawn.sandbox.acpAgent',
  'session.spawn.agentFailed',
  'session.spawn.agentFailedWhy',
  'acp.session.endBody',
  'acp.session.hostDown',
  'acp.session.hostLost',
  'acp.session.bindingMismatch',
  'acp.session.cannotResume',
  'acp.session.attachmentUnsupported',
  'acp.session.commandWithheld',
  'acp.session.answerClosed',
  'acp.session.notFound',
  'acp.session.busy',
  'acp.session.failed',
  'acp.session.folderUnknown',
  'acp.session.unreadable',
  'chat.answer.failed'
]

// Each placeholder a key's words must keep, in every language
const PLACEHOLDERS: Record<string, string[]> = {
  'session.spawn.signIn': ['{agent}'],
  'session.spawn.signInSession': ['{agent}'],
  'session.spawn.agentFailed': ['{agent}', '{code}'],
  'session.spawn.agentFailedWhy': ['{agent}', '{reason}'],
  'acp.session.restartOf': ['{id}'],
  'acp.session.bindingMismatch': ['{agent}', '{field}'],
  'acp.session.cannotResume': ['{agent}'],
  'acp.session.attachmentUnsupported': ['{agent}'],
  'acp.session.commandWithheld': ['{agent}'],
  'acp.session.busy': ['{state}'],
  'acp.session.failed': ['{status}'],
  'chat.answer.failed': ['{message}']
}

describe('the ACP agent sessions’ words', () => {
  it('every new acp.* and session.* key exists in en, ko, ja and es with no sentence dash', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      expect(KEYS.filter((k) => !m[k]?.trim()), lang).toEqual([])
      expect(KEYS.filter((k) => /\s[—–-]\s|[—–]/.test(m[k] ?? '')), lang).toEqual([])
      for (const [k, ps] of Object.entries(PLACEHOLDERS)) for (const p of ps) expect(m[k], `${lang} ${k}`).toContain(p)
    }
    expect([...LANGS].sort()).toEqual(['en', 'es', 'ja', 'ko'])
  })

  it('says it in English as the plan wrote it', () => {
    const en = CATALOGS.en.messages as Record<string, string>
    expect(en['session.spawn.signIn']).toBe('{agent} needs you to sign in. Run its command in a terminal, sign in, then try again.')
    expect(en['acp.session.uncertain']).toBe('The connection was lost during the last turn. Its outcome is unknown and nothing was sent again.')
    expect(en['acp.session.checkpointBody']).toBe(
      'This agent cannot continue the same conversation. Astera starts a new one with a summary of this one. The original stays as it is.'
    )
    expect(en['acp.session.trimmed']).toBe('Earlier conversation was trimmed from this record.')
    expect(en['acp.session.incomplete']).toBe('Part of this conversation could not be saved.')
    expect(en['session.spawn.enforce.acpAgent']).toBe('Enforce mode needs OS isolation, which an external agent session does not have.')
  })

  // Fix round 1, minor 4: End session promises only what stays true. A closed session is not offered to reopen, so the
  // restart from its record is this tab's, while it is open; nothing says "later"
  it('says of an end only what stays true', () => {
    const en = CATALOGS.en.messages as Record<string, string>
    expect(en['acp.session.endBody']).toBe(
      'The agent stops and this conversation ends. Its record stays, and Restart from record in this tab can start a new conversation from it.'
    )
    for (const lang of LANGS) expect((CATALOGS[lang].messages as Record<string, string>)['acp.session.endBody'], lang).not.toMatch(/later|나중에|あとで|más tarde/)
  })

  // What a person reads in a tab's header must not read as a promise the app does not keep: MCP reaches no ACP session
  // in S5, and only what the agent offered is offered
  it('promises nothing of MCP or of an option picker', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      expect(KEYS.filter((k) => /MCP/.test(m[k] ?? '')), lang).toEqual([])
    }
  })
  // F5 (the person's answer "빼기"): New Session's list of agent sessions to open again is gone
  it('has no words left for New Session’s list of agent sessions to open again', () => {
    for (const lang of LANGS) expect(Object.keys(CATALOGS[lang].messages), lang).not.toContain('session.new.agent.reopen')
  })
  // G4 (fix round 2): nor the comments that headed those words
  it('has no comment left that headed New Session’s lists of sessions to open again', () => {
    for (const lang of LANGS) expect(readFileSync(path.join(dir, 'messages', `${lang}.ts`), 'utf8'), lang).not.toMatch(/^\s*\/\/.*to open again/m)
  })
})
