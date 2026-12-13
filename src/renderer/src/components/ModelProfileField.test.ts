// The New Session "모델 프로필" field (design 3.2): OpenCode's alone, right under the account field and above the worktree row
// in both agent forms; "OpenCode 설정 그대로" first, then the active profiles with their billing text as the trigger meta; a
// line under it only while a profile is picked. The Claude and Codex forms draw what they did before, and nothing here has
// a colour of its own. The Remote Runtime's own dialog is not touched.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { CATALOGS, t as translate } from '../../../core/i18n'
import type { ModelProfile } from '../../../core/modelProfiles/types'

const profile = (over: Partial<ModelProfile>): ModelProfile => ({
  id: 'mp_0a1b2c3d4e5f', revision: 1, name: 'Gpt oss', agentProviderId: 'opencode', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', runtimeId: 'local',
  authKind: 'local-no-auth', endpoint: { baseUrl: 'http://127.0.0.1:11434' }, billingKind: 'local', allowInCollaboration: false, status: 'active', createdAt: '', updatedAt: '', ...over
})
let list: ModelProfile[] = []
let loaded = true
vi.mock('../lib/modelProfiles', () => ({ useModelProfiles: () => ({ profiles: list, allowedEndpoints: [], loaded }), reloadModelProfiles: async () => {} }))
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key) })
}))
const { ModelProfileField, modelProfileFields, resolveModelProfile, choiceStateFor } = await import('./ModelProfileField')
const { createAgentSessionArgs, acpRefusalMessage, acpTabOf, sameAcpTab } = await import('../lib/acpSessions')
const { createAgentTerminalArgs, agentTerminalTabOf, agentTerminalRefusalMessage } = await import('../lib/agentTerminals')

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (f: string): string => readFileSync(path.join(here, f), 'utf8')
const draw = (props: object): string => renderToStaticMarkup(React.createElement(ModelProfileField, { onChange: () => {}, value: '', ...props } as never))

describe('ModelProfileField', () => {
  it('says "OpenCode 설정 그대로" in Korean for the empty choice', () => {
    expect(CATALOGS.ko.messages['modelProfiles.pick.none']).toBe('OpenCode 설정 그대로')
  })

  it('draws nothing for any preset but opencode', () => {
    list = [profile({})]
    for (const preset of ['antigravity', 'claude', 'codex', undefined]) expect(draw({ preset }), String(preset)).toBe('')
  })

  it('draws nothing while there is no active OpenCode profile (or the list is not loaded), unless it follows a Job', () => {
    list = []
    expect(draw({ preset: 'opencode' })).toBe('')
    list = [profile({ status: 'archived' }), profile({ id: 'mp_aaaaaaaaaaaa', agentProviderId: 'other' })]
    expect(draw({ preset: 'opencode' })).toBe('')
    expect(draw({ preset: 'opencode', followName: 'Gpt oss' })).toContain('modelProfiles.pick.followJob')
    list = [profile({})]
    expect(draw({ preset: 'opencode' })).toContain('<div class="field">')
  })

  it('draws a .field with the label and the Select for opencode, the empty choice first, and no hint while none is picked', () => {
    list = [profile({})]
    const html = draw({ preset: 'opencode' })
    expect(html).toMatch(/^<div class="field"><label>modelProfiles\.pick\.label<\/label>/)
    expect(html).toContain('modelProfiles.pick.none')
    expect(html).not.toContain('modal-hint')
  })

  it('shows the trigger meta and the hint with the provider name, where and auth once a profile is picked', () => {
    list = [profile({})]
    const html = draw({ preset: 'opencode', value: 'mp_0a1b2c3d4e5f' })
    expect(html).toContain('sel-trigger-meta')
    expect(html).toContain('modelProfiles.billing.local')
    expect(html).toContain('<p class="modal-hint">modelProfiles.pick.hint {&quot;provider&quot;:&quot;Ollama&quot;,&quot;where&quot;:&quot;settings.modelProfiles.thisComputer&quot;,&quot;auth&quot;:&quot;settings.modelProfiles.auth&quot;}</p>')
    // no meta on the empty choice
    expect(draw({ preset: 'opencode', value: '' })).not.toContain('sel-trigger-meta')
  })

  it('reads a picked profile that is archived or gone as the empty choice', () => {
    list = [profile({ status: 'archived' })]
    const html = draw({ preset: 'opencode', value: 'mp_0a1b2c3d4e5f' })
    expect(html).not.toContain('sel-trigger-meta')
    expect(html).not.toContain('modal-hint')
  })

  it('a Job with a model profile has the empty choice follow it by name', () => {
    list = []
    expect(draw({ preset: 'opencode', followName: 'Gpt oss' })).toContain('modelProfiles.pick.followJob {&quot;name&quot;:&quot;Gpt oss&quot;}')
  })

  // Model profiles design 3.7: the New Job form says what its field decides (the Job's OpenCode Tasks), as AgentProfileField's
  // hint does; a session form gives none and draws as before
  it("says a form's own hint under the Select whether or not a profile is picked, before the picked profile's line", () => {
    list = [profile({})]
    expect(draw({ preset: 'opencode', hint: 'the job hint' })).toContain('</div><p class="modal-hint">the job hint</p></div>')
    const picked = draw({ preset: 'opencode', hint: 'the job hint', value: 'mp_0a1b2c3d4e5f' })
    expect(picked.indexOf('the job hint')).toBeLessThan(picked.indexOf('modelProfiles.pick.hint'))
    expect(draw({ preset: 'opencode', hint: 'the job hint' }).match(/modal-hint/g)).toHaveLength(1)
    list = []
    expect(draw({ preset: 'opencode', hint: 'the job hint' })).toBe('')
  })

  // Fix round 1: Settings › 검토자 keeps a stored profile that was archived or deleted since as its selected item, so the
  // person sees why its reviews fail and can pick another; every other form reads it as the empty choice, as before
  it('with keepUnusable, shows an archived pick by its name marked archived, and a deleted one by its id marked deleted, selected', () => {
    loaded = true
    const archivedWord = 'settings.modelProfiles.status.archived'
    const deletedWord = 'modelProfiles.pick.deleted'
    list = [profile({ id: 'mp_aaaaaaaaaaaa', name: 'Other' }), profile({ status: 'archived' })]
    const archived = draw({ preset: 'opencode', value: 'mp_0a1b2c3d4e5f', keepUnusable: true })
    expect(archived).toContain('Gpt oss')
    expect(archived).toContain(archivedWord)
    expect(archived).not.toContain(deletedWord)
    expect(archived).not.toContain('modelProfiles.pick.hint')
    const deleted = draw({ preset: 'opencode', value: 'mp_ffffffffffff', keepUnusable: true })
    expect(deleted).toContain('mp_ffffffffffff')
    expect(deleted).toContain(deletedWord)
    expect(deleted).not.toContain(archivedWord)
    // Even with no active profile left to pick, the field stays to say so
    list = [profile({ status: 'archived' })]
    expect(draw({ preset: 'opencode', value: 'mp_0a1b2c3d4e5f', keepUnusable: true })).toContain('Gpt oss')
    expect(draw({ preset: 'opencode', value: '', keepUnusable: true })).toBe('')
    // Without it, the other forms are as before
    expect(draw({ preset: 'opencode', value: 'mp_0a1b2c3d4e5f' })).toBe('')
    list = [profile({ id: 'mp_aaaaaaaaaaaa', name: 'Other' }), profile({ status: 'archived' })]
    expect(draw({ preset: 'opencode', value: 'mp_0a1b2c3d4e5f' })).not.toContain(archivedWord)
    // An active pick is shown as it always was
    expect(draw({ preset: 'opencode', value: 'mp_aaaaaaaaaaaa', keepUnusable: true })).not.toContain(archivedWord)
  })

  // Fix round 2: before the list is read, a stored pick is nothing special: not called deleted while nothing is known
  it('with keepUnusable, marks nothing before the list is read', () => {
    loaded = false
    list = []
    expect(draw({ preset: 'opencode', value: 'mp_0a1b2c3d4e5f', keepUnusable: true })).toBe('')
    list = [profile({ id: 'mp_aaaaaaaaaaaa', name: 'Other' })]
    const html = draw({ preset: 'opencode', value: 'mp_0a1b2c3d4e5f', keepUnusable: true })
    expect(html).not.toContain('modelProfiles.pick.deleted')
    expect(html).not.toContain('settings.modelProfiles.status.archived')
    expect(html).not.toContain('mp_0a1b2c3d4e5f')
    loaded = true
  })

  it('has no colour literal and no style of its own', () => {
    const src = read('ModelProfileField.tsx')
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
    expect(src).not.toContain('style=')
  })
})

describe('what a start sends', () => {
  it('puts modelProfile in the args only for a non-empty string, in both kinds', () => {
    const chat = { agentId: 'ext_0000000a', cwd: 'D:/w', title: '', prompt: '' }
    const term = { agentId: 'ext_0000000a', cwd: 'D:/w', title: '' }
    expect(createAgentSessionArgs({ ...chat, modelProfile: 'mp_0a1b2c3d4e5f' })).toMatchObject({ modelProfile: 'mp_0a1b2c3d4e5f' })
    expect(createAgentTerminalArgs({ ...term, modelProfile: 'mp_0a1b2c3d4e5f' })).toMatchObject({ modelProfile: 'mp_0a1b2c3d4e5f' })
    for (const v of ['', undefined]) {
      expect('modelProfile' in createAgentSessionArgs({ ...chat, ...(v === undefined ? {} : { modelProfile: v }) })).toBe(false)
      expect('modelProfile' in createAgentTerminalArgs({ ...term, ...(v === undefined ? {} : { modelProfile: v }) })).toBe(false)
    }
    expect(createAgentSessionArgs(chat)).toEqual({ agent: 'ext_0000000a', cwd: 'D:/w' })
  })

  it('sends it only from an OpenCode form', () => {
    expect(modelProfileFields('opencode', 'mp_0a1b2c3d4e5f')).toEqual({ modelProfile: 'mp_0a1b2c3d4e5f' })
    expect(modelProfileFields('opencode', '')).toEqual({})
    expect(modelProfileFields('antigravity', 'mp_0a1b2c3d4e5f')).toEqual({})
    expect(modelProfileFields(undefined, 'mp_0a1b2c3d4e5f')).toEqual({})
  })
})

describe('the session forms and the dialog', () => {
  const dialog = read('NewSessionDialog.tsx')
  const forms = dialog.slice(dialog.indexOf('export function AgentChatStart'))

  it('puts the field right after the account field and before the worktree row in both agent forms', () => {
    const rows = '          {picker}\n        </div>\n      </div>\n      <ModelProfileField preset={preset} value={modelProfile.value} onChange={modelProfile.setValue} />\n      {worktree}\n'
    expect(forms.split(rows)).toHaveLength(3)
  })

  it('hands the chat form its preset as the terminal form has it, and nothing else of the dialog mentions the field', () => {
    expect(dialog).toContain('            agent={{ id: agentChosen.pick.id, name: agentChosen.name }}\n            preset={agentChosen.kind}\n            cwd={cwd}\n            onOpen={onAgentSession}')
    const importLine = "import { ModelProfileField, modelProfileFields, useModelProfileChoice } from './ModelProfileField'"
    expect(dialog.slice(0, dialog.indexOf('export function AgentChatStart')).replace(importLine, '')).not.toMatch(/ModelProfile|modelProfile/)
    expect(dialog.match(/<ModelProfileField/g)).toHaveLength(2)
  })

  it('leaves the Claude and Codex account form as it was (the person: the existing window stays the same)', () => {
    const account = dialog.slice(dialog.indexOf('            {worktreeFields}\n            <AgentProfileField'))
    const accountLabel = "<div className=\"field\">\n              <label>{t('session.field.account')}</label>\n"
    expect(account.slice(0, account.indexOf(accountLabel) + accountLabel.length)).toBe(
      "            {worktreeFields}\n            <AgentProfileField\n              profiles={profiles}\n              accounts={accounts}\n              value={profileId ?? ''}\n              hint={t('agentProfiles.pick.permission')}\n              onChange={(p, ids) => {\n                setProfileId(p?.id)\n                // The profile's accounts are the person's choice now: the folder's default account must not replace them\n                if (p) {\n                  touched.current = true\n                  setAccountIds(ids)\n                }\n              }}\n            />\n            <div className=\"field\">\n              <label>{t('session.field.account')}</label>\n"
    )
    // the account form's start and the dialog above the forms know nothing of model profiles
    expect(dialog.slice(0, dialog.indexOf('export function AgentChatStart')).replace(/^import \{ ModelProfileField.*$/m, '')).not.toMatch(/modelProfile|ModelProfile/)
  })

  it('sends the choice, remembers it beside the agent, and names the model in a refusal', () => {
    expect(forms).toContain("...modelProfileFields(preset, modelProfile.value) }))")
    expect(forms).toContain("...modelProfileFields(preset, modelProfile.value), ...(modelProfile.modelId !== undefined ? { modelId: modelProfile.modelId } : {}) })")
    expect(forms.match(/setDefaultModelProfile\(rememberAt, modelProfile\.value \|\| null\)/g)).toHaveLength(2)
    expect(forms.match(/remember && rememberAt !== null && preset === 'opencode'/g)).toHaveLength(2)
  })

  it('does not touch the remote Runtime’s own new-session dialog', () => {
    const app = readFileSync(path.join(here, '..', 'App.tsx'), 'utf8')
    expect(app).not.toMatch(/ModelProfileField/)
    expect(read('RemoteSessionsDialog.tsx')).not.toMatch(/modelProfile|ModelProfile/)
  })
})

describe('the remembered choice', () => {
  const A = profile({}), B = profile({ id: 'mp_bbbbbbbbbbbb', name: 'B' }), ARCH = profile({ id: 'mp_cccccccccccc', status: 'archived' })
  it('resolves: remembered active id when nothing was picked', () => {
    expect(resolveModelProfile(undefined, A.id, [A, B])).toBe(A.id)
  })
  it('resolves: a remembered id that is archived, unknown or absent reads as the empty choice', () => {
    expect(resolveModelProfile(undefined, ARCH.id, [A, ARCH])).toBe('')
    expect(resolveModelProfile(undefined, 'mp_dddddddddddd', [A])).toBe('')
    expect(resolveModelProfile(undefined, null, [A])).toBe('')
    expect(resolveModelProfile(undefined, A.id, [])).toBe('')
  })
  it('resolves: an explicit empty choice beats a remembered id, and an explicit id wins', () => {
    expect(resolveModelProfile('', A.id, [A, B])).toBe('')
    expect(resolveModelProfile(B.id, A.id, [A, B])).toBe(B.id)
  })
  it('resets the choice and the remembered id when the preset or the folder changes, and keeps them otherwise', () => {
    const held = { key: 'opencode|D:/a', chosen: B.id as string | undefined, saved: A.id as string | null }
    expect(choiceStateFor(held, 'opencode|D:/a')).toBe(held)
    for (const key of ['antigravity|D:/a', 'opencode|D:/b', 'opencode|']) expect(choiceStateFor(held, key)).toEqual({ key, chosen: undefined, saved: null })
  })

  it('reads from getDefaultModelProfile only for OpenCode with a folder', () => {
    const src = read('ModelProfileField.tsx')
    expect(src).toContain("if (preset !== 'opencode' || rememberAt === null) return")
    expect(src).toContain('window.api.projects.getDefaultModelProfile(rememberAt)')
    expect(src).toContain('resolveModelProfile(cur.chosen, cur.saved, active)')
  })
})

describe('the status bar carriers', () => {
  const row = { id: 'acp_0123456789ab', state: 'idle', alive: true, cwd: 'D:/w', title: '', agent: { id: 'opencode', instanceId: 'i', name: 'OpenCode', adapter: 'acp' as const } }
  it('carry the model of a row, and compare it', () => {
    const withModel = acpTabOf({ ...row, model: { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' } } as never, 'D:/w')
    const without = acpTabOf(row as never, 'D:/w')
    expect(withModel.model).toEqual({ modelProviderId: 'ollama', modelId: 'gpt-oss:20b' })
    expect('model' in without).toBe(false)
    expect(sameAcpTab(withModel, without)).toBe(false)
    expect(sameAcpTab(withModel, { ...withModel })).toBe(true)
    const term = agentTerminalTabOf({ ...row, id: 'agt_0123456789ab', kind: 'terminal', model: { modelProviderId: 'ollama', modelId: 'x' } } as never, 'agt_0123456789ab')
    expect(term.model).toEqual({ modelProviderId: 'ollama', modelId: 'x' })
  })
})

describe('the refusal words', () => {
  const words = (r: { status: number; body: unknown }, model = 'gpt-oss:20b'): string => {
    const m = acpRefusalMessage(r, { model })
    const text = (x: { key: string; params?: Record<string, unknown> }): string =>
      translate('ko', x.key as never, Object.fromEntries(Object.entries(x.params ?? {}).map(([k, v]) => [k, typeof v === 'object' && v !== null ? text(v as never) : v])) as never)
    return text(m as never)
  }
  it('says each Task 5 code in its own words, before the generic ones', () => {
    expect(words({ status: 404, body: { code: 'MODEL_PROFILE_UNKNOWN' } })).toBe('이 모델 프로필이 없습니다')
    expect(words({ status: 409, body: { code: 'MODEL_PROFILE_ARCHIVED' } })).toBe('이 모델 프로필은 보관되어 있습니다')
    expect(words({ status: 400, body: { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' } })).toBe('이 에이전트는 모델 프로필을 쓰지 않습니다')
    expect(words({ status: 400, body: { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'runtime' } })).toBe('이 실행 환경에서는 모델 프로필을 쓸 수 없습니다')
    expect(words({ status: 403, body: { code: 'MODEL_PROFILE_NOT_ALLOWED' } })).toBe('허용하지 않는 주소의 모델 프로필입니다')
  })
  it('says why a check failed in the words Settings uses, with the model named', () => {
    expect(words({ status: 424, body: { code: 'MODEL_PROFILE_CHECK_FAILED', reason: 'model-missing' } })).toBe('모델 프로필을 쓸 수 없습니다. 이 Ollama에 gpt-oss:20b 모델이 없습니다')
    expect(words({ status: 424, body: { code: 'MODEL_PROFILE_CHECK_FAILED', reason: 'unreachable' } })).toBe('모델 프로필을 쓸 수 없습니다. 이 주소에 닿지 않습니다')
    expect(words({ status: 424, body: { code: 'MODEL_PROFILE_CHECK_FAILED', reason: 'private' } })).toBe('모델 프로필을 쓸 수 없습니다. 허용하지 않는 주소입니다')
  })
  // Ruling 29: a chat reopened on its profile whose agent did not take the profile's model; its 424 is the profile's, not
  // the agent's own start failure
  it('says a reopen whose model could not be set in its own words, whatever the reason', () => {
    for (const reason of ['no-model-option', 'model-not-offered', 'refused'])
      expect(words({ status: 424, body: { code: 'MODEL_PROFILE_NOT_SELECTABLE', reason, agent: 'OpenCode' } })).toBe('OpenCode가 이 대화를 모델 프로필의 모델로 바꾸지 못해 다시 열지 않았습니다')
  })
  it('the terminal start falls through to the same words', () => {
    expect(agentTerminalRefusalMessage({ status: 404, body: { code: 'MODEL_PROFILE_UNKNOWN' } }, { agent: 'OpenCode' })).toEqual({ key: 'modelProfiles.refused.unknown' })
  })
})
