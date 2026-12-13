// Settings › 모델 프로필: the tab's place in the nav, the row line, the editor's fields, and that only 모델 불러오기 and
// 시험해 보기 ever reach an Ollama (saving or opening makes no network call). Handlers cannot be clicked without a DOM, so
// the work each button does lives in small functions that these tests call with spies.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ModelProfile } from '../../../core/modelProfiles/types'
import type { ModelProfilesApi } from '../../../core/types'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key) })
}))
const mod = await import('./ModelProfilesSettings')
const { publishModelProfiles } = await import('../lib/modelProfiles')

const here = (f: string): string => readFileSync(join(__dirname, f), 'utf8')
const source = here('ModelProfilesSettings.tsx')
const app = readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8')

const profile = (over: Partial<ModelProfile> = {}): ModelProfile => ({
  id: 'mp_aaaaaaaaaaaa',
  revision: 7,
  name: 'Qwen coder',
  agentProviderId: 'opencode',
  modelProviderId: 'ollama',
  modelId: 'qwen3-coder',
  runtimeId: 'r',
  authKind: 'local-no-auth',
  endpoint: { baseUrl: 'http://127.0.0.1:11434' },
  billingKind: 'local',
  allowInCollaboration: false,
  status: 'active',
  createdAt: '',
  updatedAt: '1',
  ...over
})

const api = (): { [K in keyof ModelProfilesApi]: ReturnType<typeof vi.fn> } => ({
  list: vi.fn(async () => ({ ok: true, body: { profiles: [], allowedEndpoints: [] } })),
  create: vi.fn(async () => ({ ok: true, body: {} })),
  update: vi.fn(async () => ({ ok: true, body: {} })),
  archive: vi.fn(async () => ({ ok: true, body: {} })),
  restore: vi.fn(async () => ({ ok: true, body: {} })),
  models: vi.fn(async () => ({ ok: true, body: { models: ['a', 'b'] } })),
  check: vi.fn(async () => ({ ok: true, body: { ok: true } })),
  setEndpoints: vi.fn(async () => ({ ok: true, body: {} }))
})
const withApi = (m: ReturnType<typeof api>): void => {
  ;(globalThis as { window?: unknown }).window = { api: { modelProfiles: m } }
}
const render = (): string => renderToStaticMarkup(React.createElement(mod.ModelProfilesSettings))

describe('the tab', () => {
  it('is keyed modelProfiles, labelled by its catalog string, right after agentProfiles', () => {
    const a = app.indexOf("['agentProfiles', t('settings.tab.agentProfiles')]")
    const m = app.indexOf("['modelProfiles', t('settings.tab.modelProfiles')]")
    expect(a).toBeGreaterThan(0)
    expect(m).toBeGreaterThan(a)
    expect(app.slice(a, m).split('\n').filter((l) => /^\s*\[/.test(l)).length).toBe(1)
    expect(app).toMatch(/\|\s*'modelProfiles'/)
    expect(app).toContain("settingsTab === 'modelProfiles' && <ModelProfilesSettings")
  })
})

describe('the rows', () => {
  it('shows the name, the line with Ollama and where, and the status, never the revision', () => {
    publishModelProfiles({ profiles: [profile(), profile({ id: 'mp_bbbbbbbbbbbb', name: 'Far', endpoint: { baseUrl: 'http://gpu.lan:11434' }, status: 'archived' })], allowedEndpoints: [] })
    withApi(api())
    const html = render()
    expect(html).toContain('Qwen coder')
    expect(html).toContain('settings.modelProfiles.rowLine {&quot;provider&quot;:&quot;Ollama&quot;,&quot;where&quot;:&quot;settings.modelProfiles.thisComputer&quot;,&quot;auth&quot;:&quot;settings.modelProfiles.auth&quot;}')
    expect(html).toContain('{&quot;provider&quot;:&quot;Ollama&quot;,&quot;where&quot;:&quot;gpu.lan&quot;')
    expect(html).toContain('settings.modelProfiles.status.active')
    expect(html).toContain('settings.modelProfiles.status.archived')
    expect(html).not.toMatch(/revision/i)
  })

  it('opening the tab and drawing it calls no network method', () => {
    publishModelProfiles({ profiles: [profile()], allowedEndpoints: ['http://gpu.lan:11434'] })
    const m = api()
    withApi(m)
    render()
    expect(m.models).not.toHaveBeenCalled()
    expect(m.check).not.toHaveBeenCalled()
  })

  it('has the allowed addresses list at the bottom', () => {
    publishModelProfiles({ profiles: [], allowedEndpoints: ['http://gpu.lan:11434'] })
    withApi(api())
    const html = render()
    expect(html).toContain('settings.modelProfiles.endpoints')
    expect(html).toContain('gpu.lan:11434')
    expect(html.indexOf('settings.modelProfiles.endpoints')).toBeGreaterThan(html.indexOf('settings.modelProfiles.none'))
  })
})

describe('where', () => {
  it('says this computer for loopback and the host otherwise', () => {
    const t = (k: string): string => k
    for (const u of ['http://127.0.0.1:11434', 'http://127.5.6.7', 'http://localhost:11434', 'http://[::1]:11434']) expect(mod.whereOf(u, t), u).toBe('settings.modelProfiles.thisComputer')
    expect(mod.whereOf('http://gpu.lan:11434', t)).toBe('gpu.lan')
    expect(mod.whereOf('http://10.0.0.2:11434', t)).toBe('10.0.0.2')
    expect(mod.whereOf('not a url', t)).toBe('not a url')
  })
})

describe('result words', () => {
  it('maps a reason to one of seven keys', () => {
    expect(mod.checkKey('model-missing')).toBe('settings.modelProfiles.check.modelMissing')
    expect(mod.checkKey('too-large')).toBe('settings.modelProfiles.check.tooLarge')
    expect(mod.checkKey('no-tools')).toBe('settings.modelProfiles.check.noTools')
    expect(mod.checkKey('unreachable')).toBe('settings.modelProfiles.check.unreachable')
    expect(mod.checkKey('redirect')).toBe('settings.modelProfiles.check.badAnswer')
    expect(mod.checkKey('bad-answer')).toBe('settings.modelProfiles.check.badAnswer')
    for (const r of ['link-local', 'not-allowed', 'private', 'unresolved', 'anything-else']) expect(mod.checkKey(r), r).toBe('settings.modelProfiles.check.refused')
  })

  it('maps a save refusal to its own words', () => {
    expect(mod.rejectionKey('name-empty')).toBe('settings.modelProfiles.rejected.nameEmpty')
    expect(mod.rejectionKey('name-too-long')).toBe('settings.modelProfiles.rejected.nameTooLong')
    expect(mod.rejectionKey('name-taken')).toBe('settings.modelProfiles.rejected.nameTaken')
    expect(mod.rejectionKey('model-empty')).toBe('settings.modelProfiles.rejected.modelEmpty')
    expect(mod.rejectionKey('model-invalid')).toBe('settings.modelProfiles.rejected.modelInvalid')
    expect(mod.rejectionKey('url-invalid')).toBe('settings.modelProfiles.rejected.urlInvalid')
    expect(mod.rejectionKey('something')).toBeNull()
  })
})

describe('what each button does', () => {
  const draft = { name: 'N', modelId: 'm', baseUrl: 'http://127.0.0.1:11434', allowInCollaboration: true }

  it('save creates or updates and reaches no Ollama', async () => {
    const m = api()
    withApi(m)
    await mod.saveProfile(null, draft)
    await mod.saveProfile('mp_aaaaaaaaaaaa', draft)
    expect(m.create).toHaveBeenCalledWith(draft)
    expect(m.update).toHaveBeenCalledWith('mp_aaaaaaaaaaaa', draft)
    expect(m.models).not.toHaveBeenCalled()
    expect(m.check).not.toHaveBeenCalled()
  })

  it('archive and restore reach no Ollama', async () => {
    const m = api()
    withApi(m)
    await mod.setArchived('mp_a', true)
    await mod.setArchived('mp_a', false)
    expect(m.archive).toHaveBeenCalledWith('mp_a')
    expect(m.restore).toHaveBeenCalledWith('mp_a')
    expect(m.models).not.toHaveBeenCalled()
    expect(m.check).not.toHaveBeenCalled()
  })

  it('모델 불러오기 asks models(baseUrl) and nothing else', async () => {
    const m = api()
    withApi(m)
    expect(await mod.loadModelList('http://x:1')).toEqual({ models: ['a', 'b'] })
    expect(m.models).toHaveBeenCalledWith('http://x:1')
    expect(m.check).not.toHaveBeenCalled()
  })

  it('a failed 모델 불러오기 carries its reason', async () => {
    const m = api()
    m.models.mockResolvedValue({ ok: false, code: 'X', message: 'm', reason: 'unreachable' })
    withApi(m)
    expect(await mod.loadModelList('http://x:1')).toMatchObject({ failure: { reason: 'unreachable' } })
  })

  it('시험해 보기 checks the draft model and address, and says it in one of the check words', async () => {
    const m = api()
    withApi(m)
    const t = (k: string, p?: Record<string, unknown>): string => (p ? `${k} ${JSON.stringify(p)}` : k)
    expect(await mod.tryModel(draft, t)).toBe('settings.modelProfiles.check.ok')
    expect(m.check).toHaveBeenCalledWith({ baseUrl: draft.baseUrl, modelId: 'm' })
    m.check.mockResolvedValue({ ok: false, code: 'X', message: 'm', reason: 'model-missing' })
    expect(await mod.tryModel(draft, t)).toBe('settings.modelProfiles.check.modelMissing {"model":"m"}')
    expect(m.models).not.toHaveBeenCalled()
  })

  it('the allowed addresses save through setEndpoints, blanks dropped', async () => {
    const m = api()
    withApi(m)
    await mod.saveEndpoints(['http://a:1', ' ', 'http://b:2 '])
    expect(m.setEndpoints).toHaveBeenCalledWith(['http://a:1', 'http://b:2'])
  })

  it('the save handler source reaches only create and update', () => {
    const fn = source.slice(source.indexOf('export async function saveProfile'), source.indexOf('export async function setArchived'))
    expect(fn).toMatch(/modelProfiles\.create/)
    expect(fn).toMatch(/modelProfiles\.update/)
    expect(fn).not.toMatch(/modelProfiles\.(models|check)/)
  })
})

describe('the editor', () => {
  it('has the fields, the plain-text facts and the buttons', () => {
    for (const k of ['name', 'model', 'address', 'allow', 'load', 'try', 'save', 'archive', 'restore', 'agent', 'provider', 'billing', 'auth']) expect(source, k).toContain(`settings.modelProfiles.${k}'`)
    expect(source).toContain('OLLAMA_DEFAULT_URL')
    expect(source).toContain('<Select')
    expect(source).toContain("'OpenCode'")
    expect(source).toContain("'Ollama'")
  })

  it('uses no colour literal and no new class', () => {
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/)
    expect(source).not.toMatch(/style=\{\{/)
    const known = new Set(['settings-stack', 'settings-hint', 'is-warning', 'ext-list', 'is-uncapped', 'ext-row', 'is-open', 'ext-row-head', 'agent-profile-head', 'ext-row-chevron', 'ext-row-body', 'plugin-name', 'plugin-status', 'plugin-field', 'plugin-field-label', 'settings-gen-input', 'check-small', 'remote-actions', 'remote-actions-grow', 'settings-gen-refresh', 'agent-profile-new', 'primary', 'settings-row'])
    for (const m of source.matchAll(/className="([^"]+)"/g)) for (const c of m[1].split(/\s+/)) expect(known.has(c), c).toBe(true)
  })

  it('never says CLI or a revision on screen', () => {
    expect(source).not.toMatch(/\bCLI\b/)
    expect(source).not.toMatch(/\.revision/)
  })
})
