import { afterEach, describe, it, expect } from 'vitest'
import { declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'
import { PLUGIN_TRUST_WARNING } from '../../../core/plugins/manifest'
import type { SettingField } from '../../../core/plugins/settings'
import { autoUpdateConfirm, autoUpdateLines, cancelRefusal, inUseAsk, inUseOf, removeBody, changelogOf, checkingLabel, configureChanges, configureDoneLine, failureLine, installFailureLine, installPrompt, keptLine, noticeLines, npmNotice, permissionLabel, progressLine, reasonLine, removeDoneLines, rolledBackLine, safeModeLine, splitChoices, statusLabel, trustLabel, unusableLine, updateConfirm } from './pluginsText'

const en = (key: MessageKey, params?: MessageParams): string => translate('en', key, params)
const ko = (key: MessageKey, params?: MessageParams): string => translate('ko', key, params)
const ja = (key: MessageKey, params?: MessageParams): string => translate('ja', key, params)
const es = (key: MessageKey, params?: MessageParams): string => translate('es', key, params)
const lf = String.fromCharCode(10)

const INSPECTION = {
  id: '@acme/astera-jira',
  name: '@acme/astera-jira',
  displayName: 'Jira',
  version: '1.0.0',
  apiVersion: '1',
  entry: './dist/plugin.js',
  capabilities: [],
  permissions: ['jobs.read', 'jobs.create'],
  compatible: true
}

describe('permissionLabel and statusLabel', () => {
  it('names each permission of the vocabulary in words, and an unknown one by its name', () => {
    expect(permissionLabel('jobs.read', en)).toBe('Read Jobs')
    expect(permissionLabel('jobs.create', en)).toBe('Create Jobs')
    expect(permissionLabel('events.subscribe', en)).toBe('Subscribe to events')
    expect(permissionLabel('network.raw', en)).toBe('network.raw')
    for (const p of ['projects.read', 'jobs.read', 'jobs.create', 'jobs.run', 'runs.read', 'runs.control', 'tasks.read', 'tasks.write', 'questions.read', 'questions.answer', 'completion.read', 'events.subscribe', 'github.read', 'github.write', 'how-it-works.read'])
      expect(permissionLabel(p, ko), p).not.toBe(p)
  })

  it('names each status, and an unknown one by itself', () => {
    expect(['running', 'starting', 'stopped', 'failed', 'disabled', 'incompatible'].map((s) => statusLabel(s, en))).toEqual([
      'Running',
      'Starting',
      'Stopped',
      'Failed',
      'Disabled',
      'Incompatible'
    ])
    expect(statusLabel('paused', en)).toBe('paused')
  })
})

// PE-D part 1 (source pinning): the dialog names where the installed copy came from when the install changes it
// PE-D part 2a: what the catalog says about an installed plugin
describe('noticeLines', () => {
  // PE-J design §2
  it('adds a warning line for a deprecated plugin, naming its replacement when there is one', () => {
    expect(noticeLines({ deprecated: { reason: 'Use Next', replacement: 'next', replacementName: 'Next Panel' } }, en)).toEqual([
      { text: 'No longer maintained: Use Next', warning: true },
      { text: 'Next Panel replaces it.', warning: false }
    ])
    expect(noticeLines({ deprecated: { reason: 'Gone' } }, en)).toEqual([{ text: 'No longer maintained: Gone', warning: true }])
    for (const t of [ko, ja, es]) expect(noticeLines({ deprecated: { reason: 'R', replacement: 'n', replacementName: 'N' } }, t).map((l) => l.text).join(' ')).toMatch(/R[\s\S]*N/)
  })

  it('reads each notice in each language', () => {
    const all = { update: { version: '0.3.0' }, replacement: { version: '0.2.0' }, catalogRevoked: 'leaks a token' }
    expect(noticeLines(all, en)).toEqual([
      { text: 'Update available: 0.3.0', warning: false },
      { text: 'Install 0.2.0 instead.', warning: false },
      { text: 'The catalog revoked this version: leaks a token', warning: true }
    ])
    expect(noticeLines({}, en)).toEqual([])
    for (const t of [ko, ja, es]) {
      const lines = noticeLines(all, t).map((l) => l.text)
      expect(lines[0]).toContain('0.3.0')
      expect(lines[1]).toContain('0.2.0')
      expect(lines[2]).toContain('leaks a token')
      expect(lines).not.toEqual(noticeLines(all, en).map((l) => l.text))
    }
  })
})

// PE-D part 3: what a removal kept and deleted, the kept data of a removed plugin, an install over it, and why Safe Mode
// is on
describe('removal, kept data and Safe Mode', () => {
  it('removeDoneLines say what was kept and deleted in each language', () => {
    const body = { id: 'a', removed: true, kept: { settings: 2, storageBytes: 10, backups: 1, dir: 'D:/p/plugins' }, deletedSecrets: ['api', 'token'] }
    // Final review I4: where it was kept, and how to delete it
    expect(removeDoneLines('Jira', body, en)).toEqual([
      'Removed the Jira plugin. Its settings and panel data are kept in D:/p/plugins for an install from the same place. Delete them under Kept data of removed plugins, or with astera plugins remove --id a --delete-data.',
      'Deleted its secrets: api, token. A token you gave it may still work at its service: revoke it there.'
    ])
    expect(removeDoneLines('Jira', { id: 'a', removed: true, deletedSecrets: [] }, en)).toEqual(['Removed the Jira plugin.'])
    expect(removeDoneLines('Jira', { id: 'a', removed: true, deletedSecrets: [], warning: 'x' }, en)).toEqual(['Removed the Jira plugin, but something could not be deleted: x'])
    for (const t of [ko, ja, es]) {
      const lines = removeDoneLines('Jira', body, t)
      expect(lines).toHaveLength(2)
      expect(lines[0]).toContain('Jira')
      expect(lines[0]).toContain('D:/p/plugins')
      expect(lines[0]).toContain('astera plugins remove --id a --delete-data')
      expect(lines[1]).toContain('api, token')
      expect(lines).not.toEqual(removeDoneLines('Jira', body, en))
    }
  })

  it('keptLine names the plugin, the day and what was kept', () => {
    const at = new Date(2026, 11, 4, 9, 30).getTime()
    const entry = { id: 'gone', keptAt: at, settings: 3, storageBytes: 2048, backups: 2, from: null }
    expect(keptLine(entry, en)).toBe(`gone: kept on ${new Date(at).toLocaleDateString()} (settings: 3, panel data: 2.0KB, backups: 2)`)
    for (const t of [ko, ja, es]) {
      const line = keptLine(entry, t)
      for (const part of ['gone', new Date(at).toLocaleDateString(), '2.0KB']) expect(line).toContain(part)
      expect(line).not.toBe(keptLine(entry, en))
    }
  })

  it('the install dialog says kept data will be used or deleted', () => {
    const at = new Date(2026, 11, 4).getTime()
    const day = new Date(at).toLocaleDateString()
    const kept = (used: boolean) => ({ ...INSPECTION, kept: { from: { kind: 'npm' }, keptAt: at, used } })
    expect(installPrompt(kept(true), 'D:/work/jira', en).body.split(lf)).toContain(`Uses the settings and panel data kept from the earlier install (${day}).`)
    expect(installPrompt(kept(false), 'D:/work/jira', en).body.split(lf)).toContain(
      `Deletes the settings and panel data kept from an earlier install from another place (${day}).`
    )
    expect(installPrompt(INSPECTION, 'D:/work/jira', en).body).not.toContain(day)
    // Plugin agent tools design §1
    const tools = { ...INSPECTION, agentTools: [{ name: 'query', title: 'Run a read', effect: 'read' }, { name: 'write', title: 'Run a write', effect: 'change' }] }
    expect(installPrompt(tools, 'D:/work/jira', en).body.split(lf)).toContain('Agent tools: query, write (changes things)')
    const updated = { ...INSPECTION, installed: { version: '0.9.0', change: { newPermissions: [], removedPermissions: [], newOrigins: [], removedOrigins: [], newTools: ['logs'], toolsNowChange: ['query'] } } }
    expect(installPrompt(updated, 'D:/work/jira', en).body.split(lf)).toEqual(expect.arrayContaining(['New agent tools: logs', 'Agent tools that now change things: query']))
    for (const t of [ko, ja, es]) {
      expect(installPrompt(kept(true), 'D:/work/jira', t).body).toContain(day)
      expect(installPrompt(kept(true), 'D:/work/jira', t).body).not.toBe(installPrompt(kept(false), 'D:/work/jira', t).body)
    }
  })

  it('safeModeLine says why Safe Mode is on', () => {
    const at = new Date(2026, 11, 4, 9, 30, 5).getTime()
    const when = new Date(at).toLocaleString()
    const body = { safeMode: true, safeModeBy: 'crash-loop', safeModeAt: at }
    expect(safeModeLine(body, en)).toBe(
      `Astera turned Safe Mode on at ${when}: the Host stopped 3 times within 10 minutes while starting plugins. Turn off or remove the plugin at fault, then turn Safe Mode off.`
    )
    expect(safeModeLine({ safeMode: true }, en)).toBeNull()
    expect(safeModeLine({}, en)).toBeNull()
    for (const t of [ko, ja, es]) {
      expect(safeModeLine(body, t)).toContain(when)
      expect(safeModeLine(body, t)).not.toBe(safeModeLine(body, en))
    }
  })
})

// PE-D part 1: a new copy under its check, and the last rollback
describe('checkingLabel and rolledBackLine', () => {
  it('a checking plugin and a rolled back one read as such in each language', () => {
    const rolledBack = { from: '1.1.0', to: '1.0.0', reason: 'activate threw: boom', at: 1 }
    expect(checkingLabel({ checking: true }, en)).toBe('Checking')
    expect(checkingLabel({}, en)).toBeNull()
    expect(rolledBackLine({ rolledBack }, en)).toBe('Rolled back from 1.1.0 to 1.0.0: activate threw: boom')
    expect(rolledBackLine({}, en)).toBeNull()
    expect(rolledBackLine({ rolledBack: { from: 1 } }, en)).toBeNull()
    for (const t of [ko, ja, es]) {
      expect(checkingLabel({ checking: true }, t)).not.toBe(checkingLabel({ checking: true }, en))
      const line = rolledBackLine({ rolledBack }, t) ?? ''
      for (const part of ['1.1.0', '1.0.0', 'activate threw: boom']) expect(line).toContain(part)
      expect(line).not.toBe(rolledBackLine({ rolledBack }, en))
    }
  })
})

describe('installPrompt and a source change', () => {
  const changed = (source: Record<string, unknown>) => ({ ...INSPECTION, installed: { version: '0.9.0', enabled: true, source, sourceChange: true, replaces: 'x' } })

  it('names the folder it replaces', () => {
    expect(installPrompt(changed({ kind: 'folder', path: 'D:/old' }), 'D:/new', en).body.split(lf)).toContain('It replaces 0.9.0, installed from the folder D:/old.')
  })

  it('names the catalog and publisher it replaces, or a catalog when they are unknown', () => {
    const catalog = { kind: 'catalog', id: 'p', version: '0.9.0', sha256: 'a', url: 'u' }
    expect(installPrompt(changed({ ...catalog, index: 'https://c/index.json', publisher: 'acme' }), 'D:/new', en).body.split(lf)).toContain(
      'It replaces 0.9.0, installed from the catalog https://c/index.json, published by acme.'
    )
    expect(installPrompt(changed(catalog), 'D:/new', en).body.split(lf)).toContain('It replaces 0.9.0, installed from a catalog.')
  })

  it('keeps the plain line when the source does not change', () => {
    const same = { ...INSPECTION, installed: { version: '0.9.0', enabled: true, source: { kind: 'npm', spec: 'p', version: '0.9.0' }, sourceChange: false } }
    expect(installPrompt(same, 'D:/new', en).body.split(lf)).toContain('It replaces the installed version 0.9.0.')
  })
})

// Provider plugin SDK §6, the approved consent mockup: an install lists each agent it adds with the line each side runs,
// whatever is checked, and an update shows what it changes of that in a warning box, the old line struck through
describe('installPrompt and the agents a plugin adds', () => {
  const HEX = { viewBox: '0 0 24 24', d: 'M12 2 21 7v10l-9 5-9-5V7z' }
  const MOCK = {
    id: 'mock',
    name: 'Mock Agent',
    publisher: 'Acme',
    icon: HEX,
    command: 'mock-agent',
    roles: ['interactive'],
    acp: { args: ['acp'] },
    terminal: { args: [], prompt: { mode: 'stdin' } },
    account: { homeEnv: 'MOCK_HOME', secretFiles: [], secretDirs: [], signIn: { in: 'session' } }
  }
  const ECHO = { id: 'echo', name: 'Echo Adapter', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } }
  const AGENTS = { ...INSPECTION, apiVersion: '2', trust: 'trusted', permissions: ['agents.register'], contributes: { commands: [], panels: [], agents: [MOCK, ECHO] } }

  it('lists each agent with what each side runs, a script on Astera’s Node and each account’s folder, and names the permission', () => {
    const p = installPrompt(AGENTS, 'C:\\work\\mock-agents', ko)
    expect(p.notice).toEqual({
      tone: 'plain',
      title: '추가하는 에이전트',
      items: [
        {
          label: 'Mock Agent',
          meta: '대화 · 터미널',
          mark: HEX,
          rows: [
            { label: '대화', value: 'mock-agent acp', code: true },
            { label: '터미널', value: 'mock-agent', code: true },
            { label: '계정 폴더', value: 'MOCK_HOME', code: true }
          ]
        },
        { label: 'Echo Adapter', meta: '대화', mark: null, rows: [{ label: '대화', value: 'dist/echo.mjs', code: true, note: '(Astera 의 Node 로 실행)' }] }
      ]
    })
    expect(p.choices).toEqual([{ id: 'agents.register', label: '에이전트 추가', defaultChecked: true }])
    // The approved mockup: the version and where it comes from under the title, the choices under a heading, and the trust
    // sentence shortened beside the buttons with the whole of it on hover
    expect(p.consent).toEqual({
      meta: '버전 1.0.0 · C:\\work\\mock-agents',
      choicesTitle: '권한',
      trust: { short: '이 컴퓨터에서 사용자 권한으로 실행됩니다', full: ko('settings.plugins.install.trust') }
    })
    for (const t of [en, ja, es]) expect(permissionLabel('agents.register', t)).not.toBe('agents.register')
    expect(installPrompt(INSPECTION, 'D:/work', ko).notice).toBeUndefined()
  })

  it('shows what an update changes of what an agent runs, the line before struck through and the line after', () => {
    const change = { newPermissions: [], removedPermissions: [], newOrigins: [], removedOrigins: [], carried: ['agents.register'] }
    const agentChanges = { added: [], removed: [], changed: [{ id: 'mock', before: ['acp: mock-agent acp'], after: ['acp: npx @acme/mock-agent@2 acp'] }] }
    const update = { ...AGENTS, version: '1.1.0', installed: { version: '1.0.0', enabled: true, source: { kind: 'folder', path: '/a' }, sourceChange: false, change: { ...change, agentChanges } } }
    expect(installPrompt(update, 'C:/work/mock-agents', ko).notice).toEqual({
      tone: 'warn',
      title: '이 업데이트는 실행할 프로그램을 바꿉니다',
      items: [
        {
          label: 'Mock Agent',
          mark: HEX,
          rows: [
            { label: '대화', value: 'mock-agent acp', code: true, gone: true },
            { label: '', value: 'npx @acme/mock-agent@2 acp', code: true }
          ]
        }
      ]
    })
    // An agent it adds is listed as an install lists it, and one it no longer adds by its id
    const more = { ...update, installed: { ...update.installed, change: { ...change, agentChanges: { added: ['echo'], removed: ['old'], changed: [] } } } }
    expect(installPrompt(more, 'C:/work/mock-agents', ko).notice?.items).toEqual([
      { label: 'Echo Adapter', meta: '대화 · 새 에이전트', mark: null, rows: [{ label: '대화', value: 'dist/echo.mjs', code: true, note: '(Astera 의 Node 로 실행)' }] },
      { label: 'old', meta: '더 이상 추가하지 않음', mark: null, rows: [] }
    ])
    // An update that changes nothing an agent runs shows no box
    expect(installPrompt({ ...update, installed: { ...update.installed, change } }, 'C:/work/mock-agents', ko).notice).toBeUndefined()
  })

  // What an update asks again about, an install shows first: the arguments each permission mode adds, and a terminal sign in
  it('shows the arguments of each permission mode and a terminal sign in, and names every key an update changes', () => {
    const term = {
      ...MOCK,
      acp: undefined,
      terminal: { args: [], prompt: { args: ['{prompt}'] }, ask: { args: ['--ask'] }, skip: { args: ['--yolo'] }, status: 'none' },
      account: { homeEnv: 'MOCK_HOME', secretFiles: [], secretDirs: [], signIn: { in: 'terminal', args: ['login'] } }
    }
    const p = installPrompt({ ...AGENTS, contributes: { commands: [], panels: [], agents: [term] } }, 'C:/work/mock-agents', ko)
    expect(p.notice?.items[0].rows).toEqual([
      { label: '터미널', value: 'mock-agent', code: true },
      { label: '묻고 실행', value: '--ask', code: true },
      { label: '권한 확인 없이 실행', value: '--yolo', code: true },
      { label: '계정 폴더', value: 'MOCK_HOME', code: true },
      { label: '로그인', value: 'mock-agent login', code: true }
    ])
    const change = { newPermissions: [], removedPermissions: [], newOrigins: [], removedOrigins: [], carried: ['agents.register'] }
    const lines = (skip: string) => [`terminal.prompt: {prompt}`, `terminal.sessionId: --id {id}`, `terminal.resume: -r {id}`, `terminal.ask: --ask`, `terminal.skip: ${skip}`, 'account.secretFiles: a.json', 'account.secretDirs: keys', `account.signIn: mock-agent ${skip}`]
    const agentChanges = { added: [], removed: [], changed: [{ id: 'mock', before: lines('--yolo'), after: lines('--yolo-more') }] }
    const update = { ...AGENTS, version: '1.1.0', installed: { version: '1.0.0', enabled: true, source: { kind: 'folder', path: '/a' }, sourceChange: false, change: { ...change, agentChanges } } }
    const labels = installPrompt(update, 'C:/work/mock-agents', ko).notice!.items[0].rows.map((r) => r.label).filter((l) => l !== '')
    expect(labels).toEqual(['프롬프트 넘기기', '세션 ID 넘기기', '이어 열기', '묻고 실행', '권한 확인 없이 실행', '세션이 못 읽는 파일', '세션이 못 읽는 폴더', '로그인'])
  })

  // An install refused because another installed plugin already adds the same program says it as the Host does
  it('says a refusal for a program another plugin already adds in the app\u2019s words, naming both', () => {
    const message = 'astera.contributes.agents: mock runs mock-agent, which Other Agents already adds'
    expect(installFailureLine({ ok: false, code: 'PLUGIN_AGENT_TAKEN', message, taken: { program: 'mock-agent', plugin: 'Other Agents' } }, ko)).toBe(
      '이 플러그인의 에이전트가 쓰는 mock-agent 프로그램은 Other Agents 플러그인의 에이전트가 이미 씁니다. 한 프로그램에는 에이전트 하나만 둘 수 있습니다.'
    )
    for (const t of [en, ja, es]) expect(installFailureLine({ ok: false, code: 'PLUGIN_AGENT_TAKEN', message, taken: { program: 'mock-agent', plugin: 'Other Agents' } }, t)).toContain('mock-agent')
    expect(installFailureLine({ ok: false, code: 'PLUGIN_AGENT_TAKEN', message }, ko)).toBe(message)
  })
})

describe('installPrompt (spec §31)', () => {
  // 2d final review M7: spec §31 lists the permissions, then the trust sentence, then the buttons. The approved consent
  // mockup (12-20) keeps that order with the sentence shortened beside the buttons, the whole of it on hover.
  it('asks for each permission, all checked, and puts the trust sentence after them, shortened beside the buttons', () => {
    const p = installPrompt(INSPECTION, 'D:/work/jira 플러그인', en)
    expect(p.title).toBe('Install Jira')
    expect(p.choices).toEqual([
      { id: 'jobs.read', label: 'Read Jobs', defaultChecked: true },
      { id: 'jobs.create', label: 'Create Jobs', defaultChecked: true }
    ])
    expect(p.body).toBe('')
    expect(p.consent).toEqual({
      meta: 'Version 1.0.0 · D:/work/jira 플러그인',
      choicesTitle: 'Permissions',
      trust: { short: en('settings.plugins.install.trustShort'), full: PLUGIN_TRUST_WARNING }
    })
    expect(p.confirmLabel).toBe('Install')
  })

  // 2d final review I2: an update asks again (design P6), and what the person withheld stays unchecked. PE-D part 2b: what
  // the update newly asks for starts unchecked too, read from what the installed copy asked for when the Host does not
  // say what changed
  it('leaves unchecked on an update what was withheld before, and what is newly asked for', () => {
    const p = installPrompt(
      { ...INSPECTION, permissions: ['jobs.read', 'jobs.create', 'events.subscribe'], installed: { version: '0.9.0', enabled: true } },
      'D:/work/jira',
      en,
      { permissions: ['jobs.read'], requested: ['jobs.read', 'jobs.create'] }
    )
    expect(p.choices).toEqual([
      { id: 'jobs.read', label: 'Read Jobs', defaultChecked: true },
      { id: 'jobs.create', label: 'Create Jobs', hint: 'not granted before', defaultChecked: false },
      { id: 'events.subscribe', label: 'Subscribe to events', hint: 'new in this version', defaultChecked: false }
    ])
  })

  // The approved consent mockup (12-20) leaves out the plugin's own description: the Plugins tab shows it
  it('says what it replaces, why it will not run, what it serves, and that it asks for nothing, without its description', () => {
    const p = installPrompt(
      {
        ...INSPECTION,
        description: 'Turns Jira issues into Jobs',
        capabilities: ['job-source'],
        permissions: [],
        compatible: false,
        reason: 'this Astera does not serve job-source plugins yet',
        installed: { version: '0.9.0', enabled: true }
      },
      'D:/work/jira',
      en
    )
    expect(p.choices).toEqual([])
    expect(p.body.split(lf)).toEqual([
      'It replaces the installed version 0.9.0.',
      'Capabilities: job-source',
      'It will not run on this Astera: this Astera does not serve job-source plugins yet'
    ])
    expect(p.consent).toMatchObject({ meta: 'Version 1.0.0 · D:/work/jira', empty: 'It asks for no permissions.' })
  })

  // Plugins 2e: a package from npm says so where a folder would be named.
  it('names the npm package it comes from', () => {
    // The words the user chose on 2026-10-13: the package, where it comes from.
    expect(installPrompt({ ...INSPECTION, source: { npm: '@acme/astera-jira@^1.0.0', version: '1.0.0' } }, { npm: '@acme/astera-jira@^1.0.0' }, en).consent.meta).toBe(
      'Version 1.0.0 · From the npm package @acme/astera-jira@^1.0.0'
    )
    expect(installPrompt(INSPECTION, { npm: '@acme/astera-jira' }, ko).consent.meta).toBe('버전 1.0.0 · 출처: npm 패키지 @acme/astera-jira')
    expect(ko('settings.plugins.installNpm')).toBe('패키지 이름으로 설치')
    expect(ko('settings.plugins.npmPlaceholder')).toBe('패키지 이름 (예: @acme/astera-jira)')
  })

  it('reads in Korean too', () => {
    expect(installPrompt(INSPECTION, 'D:/x', ko).consent.trust.full).toContain('신뢰된 코드')
  })
})

// PE-D part 2b: an update's dialog reads what the Host says it changes
describe('an update’s dialog', () => {
  const change = (over: Record<string, unknown> = {}) => ({ newPermissions: [], removedPermissions: [], newOrigins: [], removedOrigins: [], carried: [], ...over })
  const update = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    ...INSPECTION,
    version: '1.1.0',
    permissions: ['jobs.read', 'jobs.create', 'network.request'],
    installed: { version: '1.0.0', enabled: true, change: change(over) },
    ...extra
  })
  const PREVIOUS = { permissions: ['jobs.read'], requested: ['jobs.read', 'jobs.create'] }

  it('a new permission starts unchecked, a withheld one says it was not granted before', () => {
    const p = installPrompt(update({ newPermissions: ['network.request'] }), 'D:/work/jira', en, PREVIOUS)
    expect(p.choices).toEqual([
      { id: 'jobs.read', label: 'Read Jobs', defaultChecked: true },
      { id: 'jobs.create', label: 'Create Jobs', hint: 'not granted before', defaultChecked: false },
      { id: 'network.request', label: expect.any(String), hint: 'new in this version', defaultChecked: false }
    ])
  })

  it('a new origin and a widened one start unchecked', () => {
    const network = [
      { origin: 'https://a.example', access: 'send' },
      { origin: 'https://b.example', access: 'read' }
    ]
    const p = installPrompt(
      update({ newOrigins: [{ origin: 'https://a.example', access: 'send', widened: true }, { origin: 'https://b.example', access: 'read' }] }, { network }),
      'D:/work/jira',
      en,
      { ...PREVIOUS, network: [{ origin: 'https://a.example', access: 'read' }], origins: [{ origin: 'https://a.example', access: 'read' }] }
    )
    const origins = p.choices.filter((c) => c.id.startsWith('origin:'))
    expect(origins.map((c) => [c.id, c.defaultChecked, c.hint])).toEqual([
      ['origin:https://a.example', false, 'new in this version'],
      ['origin:https://b.example', false, 'new in this version']
    ])
  })

  it('says what it no longer asks for and a lower trust level', () => {
    const p = installPrompt(update({ removedPermissions: ['tasks.read'], trust: { from: 'trusted', to: 'restricted-ui', raised: false } }), 'D:/work/jira', en, PREVIOUS)
    expect(p.body.split(lf)).toContain('No longer asks for: Read tasks')
    expect(p.body.split(lf)).toContain('Its trust level goes from Trusted code to Restricted UI.')
    expect(updateConfirm(update({ trust: { from: 'trusted', to: 'restricted-ui', raised: false } }), en)).toBeNull()
  })

  it('going back offers the restore, checked, in its own group; without a backup a warning line', () => {
    const at = Date.UTC(2026, 11, 3)
    const back = installPrompt(update({ downgrade: true, backup: { version: '0.9.0', at } }, { version: '0.9.0' }), 'D:/work/jira', en, PREVIOUS)
    expect(back.body.split(lf)).toContain('This goes back from 1.0.0 to 0.9.0.')
    const restore = back.choices.find((c) => c.id === 'data:restore')
    expect(restore).toEqual({
      id: 'data:restore',
      label: `Restore the data backed up from 0.9.0 on ${new Date(at).toLocaleDateString()}`,
      hint: 'Settings and panel data changed since are replaced. Secrets stay as they are. Today’s data is backed up first.',
      group: 'Data',
      defaultChecked: true
    })
    const bare = installPrompt(update({ downgrade: true }, { version: '0.9.0' }), 'D:/work/jira', en, PREVIOUS)
    expect(bare.choices.some((c) => c.id === 'data:restore')).toBe(false)
    expect(bare.body.split(lf)).toContain('No data was backed up from 0.9.0: today’s data stays, and the older version may not read it.')
  })

  it('a raised trust level or another publisher asks first, with no button focused', () => {
    const raised = updateConfirm(update({ trust: { from: 'restricted-ui', to: 'trusted', raised: true } }), en)
    expect(raised).toMatchObject({ title: 'Jira asks for more trust', confirmLabel: 'Continue', focusNone: true })
    expect(raised?.body.split(lf)[0]).toBe('Its trust level goes from Restricted UI to Trusted code.')
    expect(raised?.body).toContain(PLUGIN_TRUST_WARNING)
    const other = updateConfirm(update({ publisher: { from: 'acme', to: 'evil' } }), en)
    expect(other).toMatchObject({ title: 'Jira comes from another publisher', body: 'It was published by acme; this version is published by evil.', focusNone: true })
    expect(updateConfirm(update(), en)).toBeNull()
    expect(updateConfirm(INSPECTION, en)).toBeNull()
  })

  it('splitChoices takes data:restore out of the grant', () => {
    expect(splitChoices(['jobs.read', 'data:restore'])).toEqual({ grant: ['jobs.read'], data: 'restore' })
    expect(splitChoices(['jobs.read'])).toEqual({ grant: ['jobs.read'] })
  })

  // Final review M8: what is new is worded from the Host's items, in the person's language
  it('a wait on changes is worded from its items in each language', () => {
    const items = {
      permissions: ['network.request'],
      origins: [{ origin: 'https://b.example', access: 'read' }],
      trust: { from: 'restricted-ui', to: 'trusted' },
      publisher: { from: 'acme', to: 'other' }
    }
    const plugin = { autoUpdate: true, autoUpdateWaits: { version: '0.2.0', why: 'changes', detail: 'new permission network.request', items } }
    for (const t of [en, ko, ja, es]) {
      const [line] = autoUpdateLines(plugin, t)
      expect(line.text).toContain(permissionLabel('network.request', t))
      expect(line.text).toContain('https://b.example')
      expect(line.text).toContain(`${trustLabel('restricted-ui', t)} → ${trustLabel('trusted', t)}`)
      expect(line.text).toContain('acme → other')
      expect(line.text).not.toContain('new permission')
    }
    const unread = autoUpdateLines({ autoUpdate: true, autoUpdateWaits: { version: '0.2.0', why: 'changes', items: { permissions: [], origins: [], unreadable: true } } }, en)
    expect(unread[0].text).toBe('Waiting to update to 0.2.0: it asks for something new (the installed copy cannot be read).')
    // With no version (the check is off and no update is offered), the line still reads
    expect(autoUpdateLines({ autoUpdate: true, autoUpdateWaits: { why: 'check-off' } }, en)[0].text).toBe('Updates by itself only while the catalog is checked automatically.')
  })

  it('autoUpdateLines and autoUpdateConfirm read each case in each language', () => {
    const wait = (why: string, detail?: string) => ({ autoUpdate: true, autoUpdateWaits: { version: '0.2.0', why, ...(detail ? { detail } : {}) } })
    expect(autoUpdateLines(wait('changes', 'new permission network.request'), en)).toEqual([
      { text: 'Waiting to update to 0.2.0: it asks for something new (new permission network.request).', warning: false }
    ])
    expect(autoUpdateLines(wait('settings', 'token'), en)[0].text).toBe('Waiting to update to 0.2.0: it needs settings (token).')
    expect(autoUpdateLines(wait('check-off'), en)[0].text).toBe('Updates by itself only while the catalog is checked automatically.')
    expect(autoUpdateLines(wait('rolled-back'), en)[0].text).toBe('0.2.0 failed its check before, so it is not installed by itself.')
    expect(autoUpdateLines(wait('failed', 'boom'), en)).toEqual([{ text: 'Could not update to 0.2.0 by itself: boom', warning: true }])
    const both = { autoUpdated: { from: '0.1.0', to: '0.2.0', at: 1 }, autoUpdateSkip: '0.3.0' }
    expect(autoUpdateLines(both, en).map((l) => l.text)).toEqual(['Updated by itself from 0.1.0 to 0.2.0', '0.3.0 skipped'])
    expect(autoUpdateLines({}, en)).toEqual([])
    for (const t of [ko, ja, es]) {
      const lines = autoUpdateLines({ ...wait('changes', 'x'), ...both }, t).map((l) => l.text)
      expect(lines.join(' ')).toContain('0.2.0')
      expect(lines.join(' ')).toContain('0.3.0')
      expect(lines).not.toEqual(autoUpdateLines({ ...wait('changes', 'x'), ...both }, en).map((l) => l.text))
    }
    expect(autoUpdateConfirm({ displayName: 'Jira', trust: 'trusted' }, en)).toMatchObject({ title: 'Let Jira update by itself?', confirmLabel: 'Continue' })
    expect(autoUpdateConfirm({ displayName: 'Jira', trust: 'trusted' }, en)?.body).toContain('Jira runs code on this computer.')
    expect(autoUpdateConfirm({ displayName: 'Hello', trust: 'restricted-ui' }, en)).toBeNull()
  })

  // PE-E part 1: an auto-update a person cancelled waits on that version, and the row says so
  it('autoUpdateLines says a cancelled version', () => {
    expect(autoUpdateLines({ autoUpdate: true, autoUpdateCancelled: '0.3.0' }, en)).toEqual([{ text: 'Does not update to 0.3.0 by itself: you cancelled it.', warning: false }])
    for (const t of [ko, ja, es]) {
      const [line] = autoUpdateLines({ autoUpdate: true, autoUpdateCancelled: '0.3.0' }, t)
      expect(line.text).toContain('0.3.0')
      expect(line.text).not.toBe('Does not update to 0.3.0 by itself: you cancelled it.')
    }
    expect(autoUpdateLines({ autoUpdate: true, autoUpdateCancelled: 3 }, en)).toEqual([])
  })
})

// PE-E part 1: what an install in flight is doing, and every version of a catalog entry
describe('progressLine and changelogOf', () => {
  const rec = (stage: string, o: Record<string, unknown> = {}) => ({ id: 'astera-hello-panel', stage, startedAt: 1, cancellable: stage !== 'committing', ...o })
  it('progressLine reads each stage in each language', () => {
    expect(progressLine(rec('downloading', { bytes: 1536, total: 4096 }), en)).toBe('Downloading 1.5KB of 4.0KB')
    expect(progressLine(rec('downloading', { bytes: 1536 }), en)).toBe('Downloading 1.5KB')
    // Final review minor 1: no byte count yet (npm's pack) is said with none, not as 0B
    expect(progressLine(rec('downloading'), en)).toBe('Downloading')
    expect(progressLine(rec('installing-dependencies'), en)).toBe('Installing dependencies')
    expect(progressLine(rec('copying'), en)).toBe('Copying')
    expect(progressLine(rec('committing'), en)).toBe('Placing it, can no longer be cancelled')
    // A stage a newer Host names is shown by its name
    expect(progressLine(rec('verifying'), en)).toBe('verifying')
    // Final review minor 2: a cancel taken, still unwinding
    expect(progressLine(rec('installing-dependencies', { cancellable: false, cancelling: true }), en)).toBe('Cancelling')
    for (const t of [ko, ja, es]) {
      const lines = ['downloading', 'installing-dependencies', 'copying', 'committing'].map((s) => progressLine(rec(s, { bytes: 1536, total: 4096 }), t))
      expect(lines[0]).toContain('1.5KB')
      expect(lines[0]).toContain('4.0KB')
      expect(new Set(lines).size).toBe(4)
      expect(lines).not.toEqual(['downloading', 'installing-dependencies', 'copying', 'committing'].map((s) => progressLine(rec(s, { bytes: 1536, total: 4096 }), en)))
    }
  })

  it('changelogOf lists every version newest first', () => {
    const entry = {
      revokedVersions: { '0.9.0': 'leaks a token' },
      // Final review I2: why each version cannot be used here, as the Host says it
      unusable: { '2.0.0': 'astera', '1.10.0': 'platform' },
      versions: [
        { version: '0.9.0', releaseNotes: 'Old' },
        { version: '1.10.0', releaseNotes: 'Newest', platforms: [{ os: 'linux', arch: 'x64' }, { os: 'darwin', arch: 'arm64' }] },
        { version: '2.0.0', asteraRange: '>=9.0.0' },
        { version: '1.2.0', platforms: [] },
        { version: 7 }
      ]
    }
    // Found by the PE-E part 1 real run: a version for another platform read as any other in the changelog
    expect(changelogOf(entry)).toEqual([
      { version: '2.0.0', notes: '', needs: 'astera', range: '>=9.0.0' },
      { version: '1.10.0', notes: 'Newest', platforms: 'linux/x64, darwin/arm64', needs: 'platform', range: '' },
      { version: '1.2.0', notes: '' },
      { version: '0.9.0', notes: 'Old', revoked: 'leaks a token' }
    ])
    expect(changelogOf({})).toEqual([])
  })

  it('unusableLine says why a version cannot be used here, in each language', () => {
    expect(unusableLine({ needs: 'astera', range: '>=9.0.0' }, en)).toBe('Needs Astera >=9.0.0')
    expect(unusableLine({ needs: 'platform', range: '' }, en)).toBe('Not for this platform')
    expect(unusableLine({}, en)).toBeNull()
    for (const t of [ko, ja, es]) {
      expect(unusableLine({ needs: 'astera', range: '>=9.0.0' }, t)).toContain('>=9.0.0')
      expect(unusableLine({ needs: 'platform', range: '' }, t)).not.toBe('Not for this platform')
    }
  })

  // Final review I4: Cancel's two expected refusals were red errors in the Host's English
  it('cancelRefusal words the expected refusals as information in each language', () => {
    expect(cancelRefusal({ ok: false, code: 'CONFLICT', message: 'a is being placed; it can no longer be cancelled', reason: 'committing' }, 'Hello', en)).toEqual({ text: 'Placing it, can no longer be cancelled', info: true })
    expect(cancelRefusal({ ok: false, code: 'CONFLICT', message: 'a is already being cancelled', reason: 'cancelling' }, 'Hello', en)).toEqual({ text: 'Cancelling', info: true })
    expect(cancelRefusal({ ok: false, code: 'NOT_FOUND', message: 'nothing of a is being installed' }, 'Hello', en)).toEqual({ text: 'Hello is no longer being installed.', info: true })
    expect(cancelRefusal({ ok: false, code: 'HOST_NOT_RUNNING', message: 'x' }, 'Hello', en).info).toBe(false)
    for (const t of [ko, ja, es]) expect(cancelRefusal({ ok: false, code: 'NOT_FOUND', message: 'nothing of a is being installed' }, 'Hello', t).text).not.toContain('nothing of')
  })
})

describe('configureChanges (spec §23, §24)', () => {
  const fields: SettingField[] = [
    { key: 'baseUrl', type: 'string', required: true },
    { key: 'pageSize', type: 'integer', default: 50, enum: [25, 50, 100], required: false },
    { key: 'ratio', type: 'number', required: false },
    { key: 'dryRun', type: 'boolean', default: false, required: false },
    { key: 'token', type: 'string', secret: true, required: true },
    { key: 'spare', type: 'string', secret: true, required: false }
  ]
  const shown = { values: { baseUrl: 'https://a.example.com', pageSize: 50, ratio: 1.5, dryRun: false }, secrets: { token: 'set', spare: 'unset' } }

  it('is nothing when nothing was touched, or touched back to what it was', () => {
    expect(configureChanges(fields, shown, {}, new Set())).toBeNull()
    expect(configureChanges(fields, shown, { baseUrl: 'https://a.example.com', pageSize: '50', dryRun: false }, new Set())).toBeNull()
  })

  it('sets what changed, as typed, and a boolean as a boolean', () => {
    expect(configureChanges(fields, shown, { baseUrl: 'https://b.example.com', pageSize: '100', ratio: '2.5', dryRun: true }, new Set())).toEqual({
      set: { baseUrl: 'https://b.example.com', pageSize: '100', ratio: '2.5', dryRun: true },
      unset: []
    })
  })

  // 2d final review M6: a boolean with no value and no default shows unchecked; unchecking it again changes nothing.
  it('sees a boolean turned on and off again as no change', () => {
    const flag: SettingField[] = [{ key: 'flag', type: 'boolean', required: false }]
    expect(configureChanges(flag, { values: {}, secrets: {} }, { flag: false }, new Set())).toBeNull()
    expect(configureChanges(flag, { values: {}, secrets: {} }, { flag: true }, new Set())).toEqual({ set: { flag: true }, unset: [] })
  })

  it('unsets an emptied field, unless what it showed was its default', () => {
    expect(configureChanges(fields, shown, { ratio: '' }, new Set())).toEqual({ set: {}, unset: ['ratio'] })
    expect(configureChanges(fields, shown, { pageSize: '' }, new Set())).toBeNull()
  })

  it('leaves a secret alone when its box is empty, sets it when typed in, and unsets it only when cleared', () => {
    expect(configureChanges(fields, shown, { token: '' }, new Set())).toBeNull()
    expect(configureChanges(fields, shown, { token: 'tok-2' }, new Set())).toEqual({ set: { token: 'tok-2' }, unset: [] })
    expect(configureChanges(fields, shown, {}, new Set(['token']))).toEqual({ set: {}, unset: ['token'] })
    expect(configureChanges(fields, shown, {}, new Set(['spare']))).toBeNull()
  })
})

describe('configureDoneLine', () => {
  it('says how the plugin stands after a save', () => {
    expect(configureDoneLine({ status: 'running', restarted: true }, en)).toBe('Saved. The plugin was restarted.')
    expect(configureDoneLine({ status: 'starting' }, en)).toBe('Saved. The plugin is starting.')
    // 2d final review M1: the Host's own sentence (manager.ts heldBack), said in the app's words.
    expect(configureDoneLine({ status: 'stopped', reason: 'needs settings: token; set them with astera plugins configure --id @acme/jira' }, en)).toBe(
      'Saved. It still needs settings: token.'
    )
    expect(configureDoneLine({ status: 'stopped', reason: 'the settings cannot be read: x' }, en)).toBe('Saved. It does not run yet: the settings cannot be read: x')
    expect(configureDoneLine({ status: 'failed', reason: 'activate threw: x' }, en)).toBe('Saved. It failed before, and starts again only when you press Start again.')
    expect(configureDoneLine({ status: 'disabled' }, en)).toBe('Saved. It is disabled, and starts with these values when you enable it.')
    expect(configureDoneLine({ status: 'stopped' }, en)).toBe('Saved.')
  })
})

// Found on the dev app: the Host's reason for a held-back plugin points at the CLI, in English, beside a Configure button.
describe('reasonLine', () => {
  it('says which settings a held-back plugin needs, in the app’s words', () => {
    expect(reasonLine('needs settings: baseUrl, token; set them with astera plugins configure --id @acme/jira', en)).toBe(
      'Needs settings: baseUrl, token. Set them with Configure.'
    )
  })

  // The 2026-12-08 Mac check: every row said "Safe Mode is on: no plugin runs" in English on a Korean screen
  it('says in the app’s words that Safe Mode keeps a plugin from running, or did not stop one already running', () => {
    expect(reasonLine('Safe Mode is on: no plugin runs', ko)).toBe('Safe Mode 가 켜져 있어 어떤 플러그인도 실행되지 않습니다.')
    expect(reasonLine('Safe Mode is on: no plugin runs', en)).toBe('Safe Mode is on: no plugin runs.')
    const still = 'Safe Mode is on, but this plugin was already running: turn Safe Mode off and on again, or restart the Host, to stop it'
    expect(reasonLine(still, ko)).toBe('Safe Mode 가 켜졌지만 이 플러그인은 이미 실행 중이었습니다. 멈추려면 Safe Mode 를 껐다가 다시 켜거나 Host 를 다시 시작하세요.')
    expect(reasonLine(still, ja)).toBe('Safe Mode がオンですが、このプラグインはすでに実行中でした。止めるには Safe Mode をオフにしてからオンに戻すか、Host を再起動してください。')
  })

  it('gives any other reason as the Host said it', () => {
    expect(reasonLine('activate threw: 401 for [redacted] (3 times in a row, each within 30 s of starting)', en)).toBe(
      'activate threw: 401 for [redacted] (3 times in a row, each within 30 s of starting)'
    )
    expect(reasonLine('', en)).toBe('')
  })
})

// Provider plugin SDK §8, the approved removal mockup: a change that would take a plugin from under its agents lists the
// chats and terminals it would end and says the button ends them first; an agent working on a Task makes it wait
describe('a plugin whose agents are in use', () => {
  // The Host names each session as its tab does (agentsInUse.ts): its title, else its folder's name
  const USE = {
    sessions: [
      { id: 'acp_1', title: 'proj', kind: 'chat' as const, agent: '@acme/mock:mock' },
      { id: 'agt_1', title: 'proj', kind: 'terminal' as const, agent: '@acme/mock:mock' }
    ],
    busy: []
  }
  const declare = (): void =>
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'],
      contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] }, icon: { viewBox: '0 0 24 24', d: 'M2 2h20v20H2z' } }] } }] }))
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  // The approved mockup: the agent and the kind of session, then its tab's name, quieter (the app check of Task 14 found
  // the id where the agent's name was)
  it('lists the sessions it would end, each by its agent and kind and its tab\u2019s name, and names the button that ends them first', () => {
    declare()
    expect(inUseAsk(USE, 'remove', ko)).toEqual({
      notice: {
        title: '이 플러그인의 에이전트로 세션 2개가 돌고 있습니다',
        items: [
          { label: 'Mock Agent 대화', meta: 'proj', agent: '@acme/mock:mock' },
          { label: 'Mock Agent 터미널', meta: 'proj', agent: '@acme/mock:mock' }
        ],
        note: '제거하려면 먼저 끝내야 합니다. 끝내면 대화 기록은 남습니다.'
      },
      confirmLabel: '세션 끝내고 제거'
    })
    expect(inUseAsk(USE, 'remove', en)).toMatchObject({ notice: { items: [{ label: 'Mock Agent chat' }, { label: 'Mock Agent terminal' }] } })
    expect(inUseAsk(USE, 'remove', es)).toMatchObject({ notice: { items: [{ label: 'Conversación de Mock Agent' }, { label: 'Terminal de Mock Agent' }] } })
    expect(inUseAsk(USE, 'remove', ja)).toMatchObject({ notice: { items: [{ label: 'Mock Agent の会話' }, { label: 'Mock Agent のターミナル' }] } })
  })

  it('says only the kind of session where the window no longer knows the agent', () => {
    expect(inUseAsk(USE, 'remove', ko)).toMatchObject({ notice: { items: [{ label: '대화', meta: 'proj' }, { label: '터미널', meta: 'proj' }] } })
  })

  it('names the button that ends the sessions first for each change', () => {
    const off = inUseAsk(USE, 'disable', ko)
    expect('notice' in off && [off.notice.note, off.confirmLabel]).toEqual(['끄려면 먼저 끝내야 합니다. 끝내면 대화 기록은 남습니다.', '세션 끝내고 끄기'])
    const up = inUseAsk(USE, 'update', ko)
    expect('notice' in up && [up.notice.note, up.confirmLabel]).toEqual(['업데이트하려면 먼저 끝내야 합니다. 끝내면 대화 기록은 남습니다.', '세션 끝내고 업데이트'])
  })

  // What a plugin's own answer says uses its agents, read before its removal asks; anything else is nothing
  it('reads what uses its agents from a plugin’s answer, and nothing from what is not that', () => {
    expect(inUseOf(USE)).toEqual(USE)
    expect(inUseOf(undefined)).toBeNull()
    expect(inUseOf({ sessions: 'x', busy: [] })).toBeNull()
    expect(inUseOf({ sessions: [], busy: [] })).toBeNull()
  })

  it('asks nothing while an agent of it works on a Task: it says to wait, naming the Tasks', () => {
    expect(inUseAsk({ ...USE, busy: ['Fix the login'] }, 'remove', ko)).toEqual({ wait: '이 플러그인의 에이전트가 작업을 하고 있습니다(Fix the login). 작업이 끝난 뒤에 다시 하세요.' })
  })

  it('says the refusal in the app’s words: the Tasks to wait for, or the sessions to end', () => {
    declare()
    const refused = (inUse: { sessions: typeof USE.sessions; busy: string[] }) => ({ ok: false as const, code: 'PLUGIN_AGENT_IN_USE', message: 'x', inUse })
    expect(failureLine(refused({ ...USE, busy: ['Fix the login'] }), ko)).toBe('이 플러그인의 에이전트가 작업을 하고 있습니다(Fix the login). 작업이 끝난 뒤에 다시 하세요.')
    expect(failureLine(refused(USE), ko)).toBe('이 플러그인의 에이전트로 도는 세션이 있습니다(Mock Agent 대화, Mock Agent 터미널). 세션을 끝낸 뒤에 다시 하세요.')
    // A Host that sent no list is said as it said it
    expect(failureLine({ ok: false, code: 'PLUGIN_AGENT_IN_USE', message: 'in use by Mock chat' }, ko)).toBe('in use by Mock chat')
  })

  it('says why auto-update waits while its agents are in use', () => {
    expect(autoUpdateLines({ autoUpdate: true, autoUpdateWaits: { version: '0.2.0', why: 'in-use', detail: 'Mock chat' } }, ko)[0].text).toBe(
      '0.2.0 업데이트 대기 중: 이 플러그인의 에이전트를 쓰는 중입니다(Mock chat).'
    )
  })

  it('says, removing a plugin that adds agents, that their registrations and accounts stay', () => {
    expect(removeBody(['Mock Agent', 'Echo Adapter'], ko)).toBe(
      ko('settings.plugins.remove.body') + lf + lf + '이 플러그인이 더한 에이전트(Mock Agent, Echo Adapter)의 등록과 계정은 남고 "플러그인 없음"으로 보입니다. 다시 설치하면 그대로 씁니다.'
    )
    expect(removeBody([], ko)).toBe(ko('settings.plugins.remove.body'))
  })
})

describe('failureLine', () => {
  it('says in the app’s words that no Host is there, that it runs no plugins, or that it did not answer', () => {
    expect(failureLine({ ok: false, code: 'HOST_NOT_RUNNING', message: 'x' }, en)).toBe('The app is not connected to the Host.')
    expect(failureLine({ ok: false, code: 'NOT_SUPPORTED', message: 'unknown command: plugins-list' }, en)).toBe(
      'The running Host does not support plugins (unknown command: plugins-list). Restart the Host.'
    )
    expect(failureLine({ ok: false, code: 'TIMEOUT', message: 'x' }, en)).toBe('The Host did not answer in time. The list shows whether it was done.')
    expect(failureLine({ ok: false, code: 'HOST_LOST', message: 'x' }, en)).toBe('The connection to the Host closed. The list shows whether it was done.')
  })

  // 2d final review I1: a read that failed is the list itself; it does not send the person to the list.
  it('says a read was not answered without pointing at the list', () => {
    expect(failureLine({ ok: false, code: 'TIMEOUT', message: 'x' }, en, { read: true })).toBe('The Host did not answer in time.')
    expect(failureLine({ ok: false, code: 'HOST_LOST', message: 'x' }, en, { read: true })).toBe('The connection to the Host closed.')
    expect(failureLine({ ok: false, code: 'TIMEOUT', message: 'x' }, ko, { read: true })).toBe('Host 가 제때 답하지 않았습니다.')
    expect(failureLine({ ok: false, code: 'HOST_NOT_RUNNING', message: 'x' }, en, { read: true })).toBe('The app is not connected to the Host.')
  })

  // 2e final review M4: the Host's sentence points at a CLI flag; the app has a folder button instead.
  it('says npm is missing in the app’s words, pointing at the folder button', () => {
    const missing = { ok: false as const, code: 'PLUGIN_NPM_MISSING', message: 'npm was not found on this computer: ... with --path' }
    expect(failureLine(missing, en)).toBe('npm was not found on this computer. Install Node.js, which brings npm, or use Install from a folder…')
    expect(failureLine(missing, ko)).toBe('이 컴퓨터에 npm 이 없습니다. npm 이 함께 오는 Node.js 를 설치하거나, 폴더에서 설치… 를 쓰세요.')
  })

  // Plugins 2e-2 (the user's decision 2026-10-13): a network that blocks the fetch of Astera's npm gets its own notice.
  it('says which of the three kept Astera from its own npm, a blocking network in so many words', () => {
    const f = (code: string, message = 'x', reason?: string) => ({ ok: false as const, code, message, ...(reason !== undefined ? { reason } : {}) })
    // With what the Host found, so a person and an administrator can tell DNS from a proxy's sign-in (2e-2 final review M1).
    expect(failureLine(f('PLUGIN_NPM_BLOCKED', 'x', 'Failed to establish tunnel: 407 Proxy Authentication Required'), ko)).toBe(
      'Astera 가 npm 을 받아 오지 못했습니다. registry.npmjs.org 에 닿지 못했거나 거절당했습니다(Failed to establish tunnel: 407 Proxy Authentication Required). 회사망, 방화벽, 프록시가 막고 있을 수 있습니다. 네트워크 관리자에게 registry.npmjs.org 접근을 요청하거나, Node.js 를 설치하거나, 폴더에서 설치… 를 쓰세요.'
    )
    expect(failureLine(f('PLUGIN_NPM_BLOCKED', 'x', 'ENOTFOUND'), en)).toBe(
      'Astera could not fetch npm: registry.npmjs.org could not be reached or refused it (ENOTFOUND). A company network, a firewall or a proxy may block it. Ask your network administrator for access to registry.npmjs.org, install Node.js, or use Install from a folder.'
    )
    expect(failureLine(f('PLUGIN_NPM_ALTERED'), en)).toBe(
      'The npm Astera fetched is not the real one, so it was not used: something on the network, such as a security appliance or a sign-in page, may have changed it. Install Node.js, or use Install from a folder.'
    )
    expect(failureLine(f('PLUGIN_NPM_FETCH_FAILED', 'disk full'), en)).toBe('Astera could not set npm up. Install Node.js, or use Install from a folder. (disk full)')
    // Found on the dev app: the Host's sentence repeated the advice in English; only its reason is kept, as the Host
    // sends it on its own (2e-2 final review M1, rather than read out of the sentence).
    expect(failureLine(f('PLUGIN_NPM_FETCH_FAILED', 'npm is not installed, and Astera could not set up ...', "EEXIST: file already exists, mkdir 'C:/p'"), en)).toBe(
      "Astera could not set npm up. Install Node.js, or use Install from a folder. (EEXIST: file already exists, mkdir 'C:/p')"
    )
  })

  it('keeps a notice under the package row for what kept npm away, and for nothing else', () => {
    for (const code of ['PLUGIN_NPM_BLOCKED', 'PLUGIN_NPM_ALTERED', 'PLUGIN_NPM_FETCH_FAILED', 'PLUGIN_NPM_MISSING'])
      expect(npmNotice({ ok: false, code, message: 'x' }), code).toBe(true)
    for (const code of ['NOT_FOUND', 'CONFLICT', 'HOST_NOT_RUNNING', 'FAILED']) expect(npmNotice({ ok: false, code, message: 'x' }), code).toBe(false)
  })

  // Test matrix T17 screen check: a folder picked by mistake showed the Host's English sentence in a Korean app
  it('says in the app’s words that what was picked is no plugin', () => {
    const none = { ok: false as const, code: 'PLUGIN_NO_PACKAGE', message: 'no package.json in D:\\x' }
    expect(failureLine(none, ko, { read: true })).toBe('이 폴더에는 package.json 이 없어 Astera 플러그인이 아닙니다. 플러그인이 든 폴더를 고르세요.')
    expect(failureLine(none, en, { read: true })).toBe('This folder has no package.json, so it is not an Astera plugin. Choose the folder a plugin is in.')
    const other = { ok: false as const, code: 'PLUGIN_NOT_A_PLUGIN', message: 'D:\\x\\package.json: astera is missing: ...' }
    expect(failureLine(other, ko, { read: true })).toBe('Astera 플러그인이 아닙니다. package.json 에 플러그인 정보(astera)가 없습니다.')
    expect(failureLine(other, en, { read: true })).toBe('This is not an Astera plugin: its package.json has no plugin section (astera).')
  })

  // Mac check 2026-12-08: a folder installed before its dependencies were installed, then failed on first use
  it('says in the app’s words which dependencies a picked folder lacks', () => {
    const r = { ok: false as const, code: 'PLUGIN_DEPENDENCIES_MISSING', message: 'cannot install from D:\\x: pg is not in its node_modules: …', reason: 'pg, @redis/client' }
    expect(failureLine(r, ko, { read: true })).toBe('이 폴더에는 플러그인이 쓰는 의존성(pg, @redis/client)이 없습니다. 폴더에서 npm ci 나 npm install 을 먼저 실행한 뒤 다시 고르세요.')
    expect(failureLine(r, en, { read: true })).toBe('This folder lacks dependencies the plugin uses (pg, @redis/client). Run npm ci or npm install in the folder first, then choose it again.')
  })

  it('gives the Host’s own sentence otherwise', () => {
    expect(failureLine({ ok: false, code: 'CONFLICT', message: 'D:/x changed since it was shown' }, en)).toBe('D:/x changed since it was shown')
  })
})

// 2d final review M4: the one conflict an install has is the folder changing under the warning (manager.ts installable).
describe('installFailureLine', () => {
  it('says in the app’s words that the folder changed and nothing was installed', () => {
    const changed = { ok: false as const, code: 'CONFLICT', message: 'the folder changed after it was shown: it now holds x@1.0.1; run the install again' }
    expect(installFailureLine(changed, en)).toBe('The folder changed after the warning was shown, so nothing was installed. Install it again.')
    expect(installFailureLine(changed, ko)).toBe('경고를 보여 준 뒤 폴더가 바뀌어 아무것도 설치하지 않았습니다. 다시 설치하세요.')
    expect(installFailureLine({ ok: false, code: 'HOST_NOT_RUNNING', message: 'x' }, en)).toBe('The app is not connected to the Host.')
  })
})

// Plugin API 2 (ADR-008): the trust level is said wherever a plugin is installed or listed
describe('the trust level in Settings', () => {
  it('names the UI permissions, the ready status and both trust levels', () => {
    for (const p of ['commands.register', 'panels.register', 'workspace.read']) {
      expect(permissionLabel(p, en), p).not.toBe(p)
      expect(permissionLabel(p, ko), p).not.toBe(p)
    }
    expect(statusLabel('ready', en)).toBe('Ready')
    expect(trustLabel('trusted', en)).toBe('Trusted code')
    expect(trustLabel('restricted-ui', en)).toBe('Restricted UI')
    expect(trustLabel('declarative', en)).toBe('Themes only')
    // An answer from a Host without the field: the plugin is a trusted one, as every API 1 plugin is
    expect(trustLabel(undefined, en)).toBe('Trusted code')
  })

  it('ends a UI-only plugin’s install prompt with the restricted UI notice, never the trusted code warning', () => {
    const ui = installPrompt({ ...INSPECTION, trust: 'restricted-ui', permissions: ['panels.register'] }, 'D:/work/hello', en)
    expect(ui.consent.trust).toEqual({ short: en('settings.plugins.install.restrictedUiShort'), full: en('settings.plugins.install.restrictedUi') })
    const both = installPrompt({ ...INSPECTION, trust: 'trusted' }, 'D:/work/both', en)
    expect(both.consent.trust).toEqual({ short: en('settings.plugins.install.trustShort'), full: en('settings.plugins.install.trust') })
  })

  // Phase 4: a catalog install says who published it and the sha256 of the bytes that will install
  it('says a catalog install is from the catalog, by its publisher and sha256', () => {
    const ui = installPrompt(INSPECTION, { catalog: { publisher: 'example', sha256: 'a'.repeat(64) } }, en)
    expect(ui.consent.meta).toContain(en('settings.plugins.install.fromCatalog', { publisher: 'example', sha256: 'a'.repeat(64) }))
  })

  it('ends a themes-only plugin’s install prompt with the declarative notice', () => {
    const themes = installPrompt({ ...INSPECTION, trust: 'declarative', permissions: ['themes.register'] }, 'D:/work/dusk', en)
    expect(themes.consent.trust).toEqual({ short: en('settings.plugins.install.declarativeShort'), full: en('settings.plugins.install.declarative') })
  })
})

// Screen check: the tab's opening sentence said every plugin is a program running as trusted code
describe('the Plugins tab hint', () => {
  it('names every trust level in every language', () => {
    for (const lang of ['ko', 'en', 'ja', 'es'] as const) {
      // A label inside a sentence may start lower case (es: "El código de confianza")
      const tr = (key: MessageKey): string => translate(lang, key).toLowerCase()
      expect(tr('settings.plugins.hint'), lang).toContain(tr('settings.plugins.trust.trusted'))
      expect(tr('settings.plugins.hint'), lang).toContain(tr('settings.plugins.trust.restrictedUi'))
      expect(tr('settings.plugins.hint'), lang).toContain(tr('settings.plugins.trust.declarative'))
    }
  })
})

// PE-B part 1: the origins a plugin declares are asked for with its permissions
describe('installPrompt and declared origins', () => {
  const UI = { id: 'http-client', displayName: 'HTTP', version: '1.0.0', trust: 'restricted-ui', permissions: ['panels.register', 'network.request'] }
  it('an install shows a choice per declared origin', () => {
    const p = installPrompt({ ...UI, network: [{ origin: 'https://api.example.com', access: 'send' }, { origin: 'http://localhost:3000', access: 'read' }] }, 'D:/work/http', en)
    expect(p.choices.slice(2)).toEqual([
      { id: 'origin:https://api.example.com', label: 'Connect to https://api.example.com (read and send)', defaultChecked: true },
      { id: 'origin:http://localhost:3000', label: 'Connect to http://localhost:3000 (read)', defaultChecked: true }
    ])
    expect(p.choices[1]).toMatchObject({ id: 'network.request', label: 'Make network requests you allow' })
  })
  // PE-D part 2b: an origin declared only now starts unchecked too
  it('an update leaves unchecked an origin declared before and not granted, and one declared only now', () => {
    const p = installPrompt(
      { ...UI, installed: { version: '0.9.0', enabled: true }, network: [{ origin: 'https://a.com', access: 'read' }, { origin: 'https://b.com', access: 'read' }] },
      'D:/work/http',
      en,
      { permissions: ['panels.register', 'network.request'], requested: ['panels.register', 'network.request'], network: [{ origin: 'https://a.com', access: 'read' }], origins: [] }
    )
    expect(p.choices.slice(2).map((c) => [c.id, c.defaultChecked])).toEqual([
      ['origin:https://a.com', false],
      ['origin:https://b.com', false]
    ])
  })
})
