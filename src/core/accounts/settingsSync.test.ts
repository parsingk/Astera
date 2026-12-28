import { describe, it, expect, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isHomeClaudeDir, syncClaudeSettings, syncCodexSettings, syncHomeSettings } from './settingsSync'
import { readTomlObject } from '../providers/configWrite'
import { foldsCaseHere } from '../testPaths'

let home: string
let target: string

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-sync-'))
  target = path.join(home, '.claude-accounts', 'claude3')
  await fs.mkdir(target, { recursive: true })
})

/** The source used to be hardcoded to the home account, and these cases still cover that shape */
const syncFromHome = (): ReturnType<typeof syncClaudeSettings> =>
  syncClaudeSettings(path.join(home, '.claude'), target, home, { capabilities: true })

async function writeHomeSettings(data: unknown): Promise<void> {
  await fs.mkdir(path.join(home, '.claude'), { recursive: true })
  await fs.writeFile(path.join(home, '.claude', 'settings.json'), JSON.stringify(data), 'utf8')
}

async function readTarget(name: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(path.join(target, name), 'utf8'))
}

describe('isHomeClaudeDir', () => {
  it('<home>/.claude만 홈 디렉토리로 판정한다 (대소문자는 접는 플랫폼에서만 무시)', () => {
    expect(isHomeClaudeDir(home, path.join(home, '.claude'))).toBe(true)
    expect(isHomeClaudeDir(home, path.join(home, '.CLAUDE'))).toBe(foldsCaseHere)
    expect(isHomeClaudeDir(home, target)).toBe(false)
  })
})

describe('syncClaudeSettings —settings.json 파트', () => {
  it('최상위 키 단위로 병합한다 — 같은 키는 기본 계정 우선, 대상 전용 키 유지', async () => {
    await writeHomeSettings({ theme: 'light', model: 'claude-fable-5' })
    await fs.writeFile(
      path.join(target, 'settings.json'),
      JSON.stringify({ theme: 'dark', skipDangerousModePermissionPrompt: true }),
      'utf8'
    )
    const r = await syncFromHome()
    expect(r.settingsApplied).toBe(true)
    expect(await readTarget('settings.json')).toEqual({
      theme: 'light',
      model: 'claude-fable-5',
      skipDangerousModePermissionPrompt: true
    })
  })

  it('중첩 객체(enabledPlugins 등)도 최상위 키 단위로 통째 교체한다', async () => {
    await writeHomeSettings({ enabledPlugins: { 'a@mkt': true } })
    await fs.writeFile(
      path.join(target, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'b@mkt': true } }),
      'utf8'
    )
    await syncFromHome()
    expect((await readTarget('settings.json')).enabledPlugins).toEqual({ 'a@mkt': true })
  })

  it('기본 계정 settings.json이 없으면 settings 파트를 스킵하고 대상을 건드리지 않는다', async () => {
    const original = JSON.stringify({ theme: 'dark' })
    await fs.writeFile(path.join(target, 'settings.json'), original, 'utf8')
    const r = await syncFromHome()
    expect(r.settingsApplied).toBe(false)
    expect(await fs.readFile(path.join(target, 'settings.json'), 'utf8')).toBe(original)
  })

  it('기본 계정 settings.json이 손상 JSON이면 settings 파트를 스킵한다', async () => {
    await fs.mkdir(path.join(home, '.claude'), { recursive: true })
    await fs.writeFile(path.join(home, '.claude', 'settings.json'), '{broken', 'utf8')
    const r = await syncFromHome()
    expect(r.settingsApplied).toBe(false)
  })

  it('대상 settings.json이 없으면 기본 계정 값으로 새로 만든다 (.bak 없음)', async () => {
    await writeHomeSettings({ theme: 'light' })
    const r = await syncFromHome()
    expect(r.settingsApplied).toBe(true)
    expect(await readTarget('settings.json')).toEqual({ theme: 'light' })
    await expect(fs.access(path.join(target, 'settings.json.bak'))).rejects.toThrow()
  })

  it('덮어쓰기 전 대상 settings.json을 .bak으로 백업한다', async () => {
    await writeHomeSettings({ theme: 'light' })
    const original = JSON.stringify({ theme: 'dark' })
    await fs.writeFile(path.join(target, 'settings.json'), original, 'utf8')
    await syncFromHome()
    expect(await fs.readFile(path.join(target, 'settings.json.bak'), 'utf8')).toBe(original)
  })

  it('대상 settings.json이 손상이면 .bak 보존 후 기본 계정 값만으로 작성한다', async () => {
    await writeHomeSettings({ theme: 'light' })
    await fs.writeFile(path.join(target, 'settings.json'), '{broken', 'utf8')
    const r = await syncFromHome()
    expect(r.settingsApplied).toBe(true)
    expect(await readTarget('settings.json')).toEqual({ theme: 'light' })
    expect(await fs.readFile(path.join(target, 'settings.json.bak'), 'utf8')).toBe('{broken')
  })
})

async function writeHomeSidecar(data: unknown): Promise<void> {
  await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify(data), 'utf8')
}

describe('syncClaudeSettings —mcpServers 파트', () => {
  it('서버 이름 단위로 병합한다 — 같은 이름은 기본 계정 우선, 대상 전용 서버 유지', async () => {
    await writeHomeSidecar({
      mcpServers: { atlassian: { type: 'http', url: 'https://mcp.atlassian.com/v1/mcp' } },
      oauthAccount: { email: 'home@example.com' }
    })
    await fs.writeFile(
      path.join(target, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          atlassian: { type: 'http', url: 'https://old.example' },
          mine: { type: 'stdio', command: 'mine.exe' }
        }
      }),
      'utf8'
    )
    const r = await syncFromHome()
    expect(r.mcpApplied).toBe(true)
    expect((await readTarget('.claude.json')).mcpServers).toEqual({
      atlassian: { type: 'http', url: 'https://mcp.atlassian.com/v1/mcp' },
      mine: { type: 'stdio', command: 'mine.exe' }
    })
  })

  it('대상 .claude.json의 mcpServers 외 키는 보존하고, 소스의 다른 키는 가져오지 않는다', async () => {
    await writeHomeSidecar({
      mcpServers: { serena: { type: 'stdio', command: 'serena.exe' } },
      oauthAccount: { email: 'home@example.com' }
    })
    await fs.writeFile(
      path.join(target, '.claude.json'),
      JSON.stringify({ oauthAccount: { email: 'claude3@example.com' }, projects: { 'D:/x': {} } }),
      'utf8'
    )
    await syncFromHome()
    const written = await readTarget('.claude.json')
    expect(written.oauthAccount).toEqual({ email: 'claude3@example.com' }) // 계정 정체성 불가침
    expect(written.projects).toEqual({ 'D:/x': {} })
    expect(written.mcpServers).toEqual({ serena: { type: 'stdio', command: 'serena.exe' } })
  })

  it('홈 사이드카가 없거나 mcpServers 키가 없으면 MCP 파트를 스킵하고 대상 파일을 만들지 않는다', async () => {
    const r1 = await syncFromHome()
    expect(r1.mcpApplied).toBe(false)
    await writeHomeSidecar({ oauthAccount: { email: 'home@example.com' } })
    const r2 = await syncFromHome()
    expect(r2.mcpApplied).toBe(false)
    await expect(fs.access(path.join(target, '.claude.json'))).rejects.toThrow()
  })

  it('덮어쓰기 전 대상 .claude.json을 .bak으로 백업한다', async () => {
    await writeHomeSidecar({ mcpServers: { serena: { type: 'stdio', command: 'serena.exe' } } })
    const original = JSON.stringify({ oauthAccount: { email: 'claude3@example.com' } })
    await fs.writeFile(path.join(target, '.claude.json'), original, 'utf8')
    await syncFromHome()
    expect(await fs.readFile(path.join(target, '.claude.json.bak'), 'utf8')).toBe(original)
  })
})

async function writeHomeContent(dir: string, rel: string, data: string): Promise<void> {
  const full = path.join(home, '.claude', dir, rel)
  await fs.mkdir(path.dirname(full), { recursive: true })
  await fs.writeFile(full, data, 'utf8')
}

async function readTargetFile(rel: string): Promise<string> {
  return fs.readFile(path.join(target, rel), 'utf8')
}

describe('syncClaudeSettings —콘텐츠 디렉토리 파트', () => {
  it('skills 트리를 대상으로 재귀 복사하고 contentApplied에 담는다', async () => {
    await writeHomeContent('skills', 'weekly/SKILL.md', 'name: weekly')
    await writeHomeContent('skills', 'weekly/lib/helper.js', 'export const x = 1')
    const r = await syncFromHome()
    expect(r.contentApplied).toContain('skills')
    expect(await readTargetFile('skills/weekly/SKILL.md')).toBe('name: weekly')
    expect(await readTargetFile('skills/weekly/lib/helper.js')).toBe('export const x = 1')
  })

  it('대상 전용 파일(생성된 reports 등)은 병합 후에도 보존한다', async () => {
    await writeHomeContent('skills', 'weekly/SKILL.md', 'name: weekly')
    const reportPath = path.join(target, 'skills', 'weekly', 'reports', 'r.md')
    await fs.mkdir(path.dirname(reportPath), { recursive: true })
    await fs.writeFile(reportPath, 'my report', 'utf8')
    await syncFromHome()
    expect(await readTargetFile('skills/weekly/reports/r.md')).toBe('my report')
    expect(await readTargetFile('skills/weekly/SKILL.md')).toBe('name: weekly')
  })

  it('동명 파일은 소스 내용으로 덮어쓴다', async () => {
    await writeHomeContent('skills', 'weekly/SKILL.md', 'name: new')
    const dest = path.join(target, 'skills', 'weekly', 'SKILL.md')
    await fs.mkdir(path.dirname(dest), { recursive: true })
    await fs.writeFile(dest, 'name: old', 'utf8')
    await syncFromHome()
    expect(await readTargetFile('skills/weekly/SKILL.md')).toBe('name: new')
  })

  it('소스 디렉토리가 없으면 스킵하고 대상 폴더를 만들지 않으며 contentApplied에서 제외한다', async () => {
    const r = await syncFromHome()
    expect(r.contentApplied).not.toContain('skills')
    await expect(fs.access(path.join(target, 'skills'))).rejects.toThrow()
  })

  it('대상 콘텐츠 디렉토리가 없어도 소스로부터 새로 생성한다', async () => {
    await writeHomeContent('commands', 'foo.md', 'cmd')
    const r = await syncFromHome()
    expect(r.contentApplied).toContain('commands')
    expect(await readTargetFile('commands/foo.md')).toBe('cmd')
  })

  it('skills·commands·agents를 모두 순회한다', async () => {
    await writeHomeContent('skills', 's.md', 'a')
    await writeHomeContent('commands', 'c.md', 'b')
    await writeHomeContent('agents', 'g.md', 'c')
    const r = await syncFromHome()
    expect(r.contentApplied.sort()).toEqual(['agents', 'commands', 'skills'])
  })
})

// Agent Control Plane release 1 (design §4.7, D9): once something is shared in Extensions, the button leaves MCP
// servers, skills, commands and agents to it
describe('syncClaudeSettings — capabilities 가 꺼져 있을 때', () => {
  it('settings.json 만 가져오고 mcpServers 와 skills·commands·agents 는 건드리지 않는다', async () => {
    await writeHomeSettings({ theme: 'light' })
    await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { linear: { command: 'npx' } } }), 'utf8')
    await fs.mkdir(path.join(home, '.claude', 'skills', 'review'), { recursive: true })
    await fs.writeFile(path.join(home, '.claude', 'skills', 'review', 'SKILL.md'), '# review', 'utf8')
    const r = await syncClaudeSettings(path.join(home, '.claude'), target, home, { capabilities: false })
    expect(r).toEqual({ settingsApplied: true, mcpApplied: false, contentApplied: [] })
    await expect(fs.access(path.join(target, '.claude.json'))).rejects.toThrow()
    await expect(fs.access(path.join(target, 'skills'))).rejects.toThrow()
  })
})

// Plugins shared through Astera (Claude plugin sharing P3, C1): the account keeps its own two plugin keys, and every other
// key is copied as before
describe('syncClaudeSettings — keepTargetKeys', () => {
  const PLUGIN_KEYS = ['enabledPlugins', 'extraKnownMarketplaces']

  it('keepTargetKeys 의 키는 대상 값을 유지한다', async () => {
    await writeHomeSettings({
      theme: 'light',
      enabledPlugins: { b: true },
      extraKnownMarketplaces: { fromSrc: { source: { source: 'github', repo: 'acme/src' } } }
    })
    await fs.writeFile(
      path.join(target, 'settings.json'),
      JSON.stringify({
        theme: 'dark',
        enabledPlugins: { a: true },
        extraKnownMarketplaces: { own: { source: { source: 'github', repo: 'acme/own' } } }
      }),
      'utf8'
    )
    const r = await syncClaudeSettings(path.join(home, '.claude'), target, home, {
      capabilities: false,
      keepTargetKeys: PLUGIN_KEYS
    })
    expect(r.settingsApplied).toBe(true)
    expect(await readTarget('settings.json')).toEqual({
      theme: 'light',
      enabledPlugins: { a: true },
      extraKnownMarketplaces: { own: { source: { source: 'github', repo: 'acme/own' } } }
    })
  })

  it('keepTargetKeys 의 키가 대상에 없으면 만들지 않는다', async () => {
    await writeHomeSettings({ theme: 'light', enabledPlugins: { b: true }, extraKnownMarketplaces: { fromSrc: {} } })
    await fs.writeFile(path.join(target, 'settings.json'), JSON.stringify({ model: 'claude-fable-5' }), 'utf8')
    const opts = { capabilities: false, keepTargetKeys: PLUGIN_KEYS }
    await syncClaudeSettings(path.join(home, '.claude'), target, home, opts)
    expect(await readTarget('settings.json')).toEqual({ theme: 'light', model: 'claude-fable-5' })

    // the same when the target has no settings.json at all
    await fs.rm(path.join(target, 'settings.json'))
    await syncClaudeSettings(path.join(home, '.claude'), target, home, opts)
    expect(await readTarget('settings.json')).toEqual({ theme: 'light' })
  })

  it('keepTargetKeys 가 비면 오늘과 같다', async () => {
    const other = path.join(home, '.claude-accounts', 'claude4')
    await fs.mkdir(other, { recursive: true })
    await writeHomeSettings({ theme: 'light', enabledPlugins: { b: true }, model: 'claude-fable-5' })
    const before = JSON.stringify({ enabledPlugins: { a: true }, skipDangerousModePermissionPrompt: true })
    await fs.writeFile(path.join(target, 'settings.json'), before, 'utf8')
    await fs.writeFile(path.join(other, 'settings.json'), before, 'utf8')

    const src = path.join(home, '.claude')
    await syncClaudeSettings(src, target, home, { capabilities: true })
    await syncClaudeSettings(src, other, home, { capabilities: true, keepTargetKeys: [] })
    expect(await fs.readFile(path.join(other, 'settings.json'), 'utf8')).toBe(
      await fs.readFile(path.join(target, 'settings.json'), 'utf8')
    )
    expect((await readTarget('settings.json')).enabledPlugins).toEqual({ b: true })
  })
})

// The source is no longer always the home account — it is whichever account is that provider's default,
// which is usually but not necessarily the home one.
describe('syncClaudeSettings — 원본이 홈이 아닌 계정일 때', () => {
  let src: string

  beforeEach(async () => {
    src = path.join(home, '.claude-accounts', 'claude1')
    await fs.mkdir(src, { recursive: true })
  })

  it('MCP를 홈 사이드카가 아니라 원본 계정 폴더의 .claude.json에서 읽는다', async () => {
    // 홈 사이드카에도 값을 심어 둔다 — 경로 분기가 틀리면 이 값이 새어 들어와 바로 드러난다
    await writeHomeSidecar({ mcpServers: { fromHome: { type: 'stdio', command: 'home.exe' } } })
    await fs.writeFile(
      path.join(src, '.claude.json'),
      JSON.stringify({ mcpServers: { fromSrc: { type: 'stdio', command: 'src.exe' } } }),
      'utf8'
    )
    const r = await syncClaudeSettings(src, target, home, { capabilities: true })
    expect(r.mcpApplied).toBe(true)
    expect((await readTarget('.claude.json')).mcpServers).toEqual({
      fromSrc: { type: 'stdio', command: 'src.exe' }
    })
  })

  it('settings.json과 콘텐츠 디렉토리도 원본 계정 폴더에서 가져온다', async () => {
    await fs.writeFile(path.join(src, 'settings.json'), JSON.stringify({ theme: 'src' }), 'utf8')
    await fs.mkdir(path.join(src, 'skills'), { recursive: true })
    await fs.writeFile(path.join(src, 'skills', 's.md'), 'from src', 'utf8')
    // 홈에도 다른 값을 둬서, 홈을 읽으면 실패하도록 한다
    await writeHomeSettings({ theme: 'home' })
    await writeHomeContent('skills', 's.md', 'from home')

    const r = await syncClaudeSettings(src, target, home, { capabilities: true })
    expect(r.settingsApplied).toBe(true)
    expect(await readTarget('settings.json')).toEqual({ theme: 'src' })
    expect(await readTargetFile('skills/s.md')).toBe('from src')
  })
})

describe('syncCodexSettings', () => {
  let src: string
  let dst: string

  beforeEach(async () => {
    src = path.join(home, '.codex')
    dst = path.join(home, '.codex-accounts', 'codex2')
    await fs.mkdir(src, { recursive: true })
    await fs.mkdir(dst, { recursive: true })
  })

  // Agent Control Plane release 1 (design §4.7, D9): merged, no longer replaced
  it('config.toml을 키 단위로 합친다: 원본 키가 이기고, 대상의 주석·폴더 신뢰·훅 승인은 남는다', async () => {
    await fs.writeFile(
      path.join(src, 'config.toml'),
      'model = "src"\n[projects."C:/src"]\ntrust_level = "trusted"\n[hooks.state]\nsrc = { trusted_hash = "sha256:s" }\n[mcp_servers.linear]\ncommand = "npx"\n',
      'utf8'
    )
    await fs.writeFile(
      path.join(dst, 'config.toml'),
      '# my notes\nmodel = "old"\napproval_policy = "never"\n[projects."D:/work"]\ntrust_level = "trusted"\n[hooks.state]\nmine = { trusted_hash = "sha256:d" }\n[mcp_servers.own]\ncommand = "own"\n',
      'utf8'
    )
    const r = await syncCodexSettings(src, dst, { capabilities: true })
    expect(r.settingsApplied).toBe(true)
    const text = await fs.readFile(path.join(dst, 'config.toml'), 'utf8')
    expect(text).toContain('# my notes')
    const merged = readTomlObject(text)
    expect(merged.model).toBe('src')
    expect(merged.approval_policy).toBe('never')
    expect(Object.keys(merged.projects as object)).toEqual(['D:/work'])
    expect(JSON.parse(JSON.stringify(merged.hooks))).toEqual({ state: { mine: { trusted_hash: 'sha256:d' } } })
    expect(Object.keys(merged.mcp_servers as object).sort()).toEqual(['linear', 'own'])
    expect(await fs.readFile(path.join(dst, 'config.toml.bak'), 'utf8')).toContain('model = "old"')
  })

  it('capabilities 가 꺼져 있으면 대상의 mcp_servers 를 그대로 둔다', async () => {
    await fs.writeFile(path.join(src, 'config.toml'), 'model = "src"\n[mcp_servers.linear]\ncommand = "npx"\n', 'utf8')
    await fs.writeFile(path.join(dst, 'config.toml'), 'model = "old"\n[mcp_servers.own]\ncommand = "own"\n', 'utf8')
    await syncCodexSettings(src, dst, { capabilities: false })
    const merged = readTomlObject(await fs.readFile(path.join(dst, 'config.toml'), 'utf8'))
    expect(merged.model).toBe('src')
    expect(Object.keys(merged.mcp_servers as object)).toEqual(['own'])
  })

  it('대상에 config.toml이 없으면 새로 만들고 .bak은 남기지 않는다', async () => {
    await fs.writeFile(path.join(src, 'config.toml'), 'model = "src"\n', 'utf8')
    const r = await syncCodexSettings(src, dst, { capabilities: true })
    expect(r.settingsApplied).toBe(true)
    expect(await fs.readFile(path.join(dst, 'config.toml'), 'utf8')).toBe('model = "src"\n')
    await expect(fs.access(path.join(dst, 'config.toml.bak'))).rejects.toThrow()
  })

  it('원본에 config.toml이 없으면 아무것도 하지 않는다', async () => {
    await fs.writeFile(path.join(dst, 'config.toml'), 'model = "keep"\n', 'utf8')
    const r = await syncCodexSettings(src, dst, { capabilities: true })
    expect(r.settingsApplied).toBe(false)
    expect(await fs.readFile(path.join(dst, 'config.toml'), 'utf8')).toBe('model = "keep"\n')
  })

  it('auth.json과 sessions는 손대지 않는다 — 자격증명·기록은 복사 대상이 아니다', async () => {
    await fs.writeFile(path.join(src, 'config.toml'), 'model = "src"\n', 'utf8')
    await fs.writeFile(path.join(src, 'auth.json'), '{"tokens":{"id_token":"SRC"}}', 'utf8')
    await fs.mkdir(path.join(src, 'sessions'), { recursive: true })
    await fs.writeFile(path.join(src, 'sessions', 's.jsonl'), 'src session', 'utf8')
    await fs.writeFile(path.join(dst, 'auth.json'), '{"tokens":{"id_token":"DST"}}', 'utf8')

    await syncCodexSettings(src, dst, { capabilities: true })
    expect(await fs.readFile(path.join(dst, 'auth.json'), 'utf8')).toBe('{"tokens":{"id_token":"DST"}}')
    await expect(fs.access(path.join(dst, 'sessions'))).rejects.toThrow()
  })

  // Codex plugin sharing C6: once a plugin is shared, Astera manages the two plugin tables of every Codex account
  const sourcePluginTables =
    'model = "src"\n' +
    '[plugins."q@astera-shared"]\nenabled = true\n' +
    '[plugins."own@elsewhere"]\nenabled = true\n' +
    '[marketplaces.astera-shared]\nsource_type = "local"\nsource = "C:/src/extensions/codex-plugins"\n' +
    '[marketplaces.elsewhere]\nsource_type = "git"\nsource = "https://example.com/m.git"\n'
  const targetPluginTables =
    'model = "old"\n' +
    '[plugins."p@astera-shared"]\nenabled = true\n' +
    '[marketplaces.astera-shared]\nsource_type = "local"\nsource = "C:/dst/extensions/codex-plugins"\n'

  it('keepTargetKeys 로 plugins 와 marketplaces 를 지정하면 대상의 두 표가 그대로 남고 원본의 것은 오지 않는다', async () => {
    await fs.writeFile(path.join(src, 'config.toml'), sourcePluginTables, 'utf8')
    await fs.writeFile(path.join(dst, 'config.toml'), targetPluginTables, 'utf8')
    await syncCodexSettings(src, dst, { capabilities: true, keepTargetKeys: ['plugins', 'marketplaces'] })
    const merged = readTomlObject(await fs.readFile(path.join(dst, 'config.toml'), 'utf8'))
    expect(merged.model).toBe('src')
    expect(Object.keys(merged.plugins as object)).toEqual(['p@astera-shared'])
    expect(Object.keys(merged.marketplaces as object)).toEqual(['astera-shared'])
    expect((merged.marketplaces as Record<string, { source: string }>)['astera-shared'].source).toBe('C:/dst/extensions/codex-plugins')
  })

  it('keepTargetKeys 로 지정한 표가 대상에 없으면 원본의 것도 만들어지지 않는다', async () => {
    await fs.writeFile(path.join(src, 'config.toml'), sourcePluginTables, 'utf8')
    await fs.writeFile(path.join(dst, 'config.toml'), 'model = "old"\n', 'utf8')
    await syncCodexSettings(src, dst, { capabilities: true, keepTargetKeys: ['plugins', 'marketplaces'] })
    const merged = readTomlObject(await fs.readFile(path.join(dst, 'config.toml'), 'utf8'))
    expect(merged.model).toBe('src')
    expect('plugins' in merged).toBe(false)
    expect('marketplaces' in merged).toBe(false)
  })

  it('keepTargetKeys 가 비어 있으면 원본의 plugins 와 marketplaces 가 지금처럼 이긴다', async () => {
    await fs.writeFile(path.join(src, 'config.toml'), sourcePluginTables, 'utf8')
    await fs.writeFile(path.join(dst, 'config.toml'), targetPluginTables, 'utf8')
    await syncCodexSettings(src, dst, { capabilities: true, keepTargetKeys: [] })
    const merged = readTomlObject(await fs.readFile(path.join(dst, 'config.toml'), 'utf8'))
    expect(Object.keys(merged.plugins as object).sort()).toEqual(['own@elsewhere', 'q@astera-shared'])
    expect(Object.keys(merged.marketplaces as object).sort()).toEqual(['astera-shared', 'elsewhere'])
  })

  it('lock 이 주어지면 config.toml 을 고치는 일이 그 안에서 일어난다', async () => {
    await fs.writeFile(path.join(src, 'config.toml'), 'model = "src"\n', 'utf8')
    await fs.writeFile(path.join(dst, 'config.toml'), 'model = "old"\n', 'utf8')
    const events: string[] = []
    const lock = async <T>(fn: () => Promise<T>): Promise<T> => {
      events.push(`enter:${readTomlObject(await fs.readFile(path.join(dst, 'config.toml'), 'utf8')).model}`)
      try {
        return await fn()
      } finally {
        events.push(`exit:${readTomlObject(await fs.readFile(path.join(dst, 'config.toml'), 'utf8')).model}`)
      }
    }
    const r = await syncCodexSettings(src, dst, { capabilities: true, lock })
    expect(r.settingsApplied).toBe(true)
    expect(events).toEqual(['enter:old', 'exit:src'])
  })

  // Codex plugin sharing §5.3 and the final review (D5): a dotfile manager's link stays a link, as Codex writes through it
  it('대상 config.toml 이 링크면 링크로 남기고 링크가 가리키는 파일을 고친다', async (ctx) => {
    await fs.writeFile(path.join(src, 'config.toml'), 'model = "src"\n', 'utf8')
    const real = path.join(home, 'dotfiles', 'codex.toml')
    await fs.mkdir(path.dirname(real), { recursive: true })
    await fs.writeFile(real, '# mine\nmodel = "old"\n', 'utf8')
    try {
      await fs.symlink(real, path.join(dst, 'config.toml'), 'file')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EPERM') return ctx.skip()
      throw e
    }
    const r = await syncCodexSettings(src, dst, { capabilities: true })
    expect(r.settingsApplied).toBe(true)
    expect((await fs.lstat(path.join(dst, 'config.toml'))).isSymbolicLink()).toBe(true)
    const text = await fs.readFile(real, 'utf8')
    expect(text).toContain('# mine')
    expect(readTomlObject(text).model).toBe('src')
  })

  it('원본에 config.toml 이 없으면 lock 을 잡지도 않는다', async () => {
    let entered = false
    const lock = async <T>(fn: () => Promise<T>): Promise<T> => {
      entered = true
      return fn()
    }
    const r = await syncCodexSettings(src, dst, { capabilities: true, lock })
    expect(r.settingsApplied).toBe(false)
    expect(entered).toBe(false)
  })
})

// Copilot's settings are JSON with comments (its documentation)
describe('syncHomeSettings', () => {
  it('reads both sides with their comments, and keeps what only the account has', async () => {
    const src = path.join(home, '.copilot')
    await fs.mkdir(src, { recursive: true })
    await fs.writeFile(path.join(src, 'settings.json'), '{\n  "theme": "dark", // at night\n}\n', 'utf8')
    await fs.writeFile(path.join(target, 'settings.json'), '{\n  // ask me\n  "defaultPermissionMode": "manual",\n  "theme": "light"\n}\n', 'utf8')
    expect(await syncHomeSettings('copilot', src, target)).toBe(true)
    expect(await readTarget('settings.json')).toEqual({ defaultPermissionMode: 'manual', theme: 'dark' })
  })

  it.each([
    ['grok', ['AGENTS.md', 'pager.toml', 'skills/a/SKILL.md', 'agents/r.md', 'commands/c.md'], ['config.toml', 'auth.json', 'mcp_credentials.json', 'trusted_folders.toml', 'sessions/x/y/summary.json']],
    ['kimi', ['AGENTS.md', 'tui.toml', 'mcp.json', 'skills/a/SKILL.md'], ['config.toml', 'credentials/kimi-code.json', 'session_index.jsonl', 'workspace-trust/a.json']],
    ['qwen', ['QWEN.md', 'settings.json', 'skills/a/SKILL.md', 'agents/r.md', 'commands/c.md'], ['oauth_creds.json', '.env', 'trustedFolders.json', 'projects/x/chats/a.jsonl']],
    ['pi', ['AGENTS.md', 'settings.json', 'skills/a/SKILL.md', 'extensions/e.ts', 'prompts/p.md', 'themes/t.json'], ['auth.json', 'models.json', 'trust.json', 'mcp-auth.json', 'sessions/x/a.jsonl']],
    // A profile's cordis.patch.yml names the person's own providers, an apiKey among them as in Pi's models.json
    ['deepseek-harness', ['AGENTS.md', 'skills/a/SKILL.md'], ['.credentials.yaml', '.env', '.anonymous-user-id', 'profiles/acp/cordis.patch.yml', 'profiles/dsh-tui/node_modules/x/package.json', 'storages/workspace.json', 'sessions/--x--/a/session.v4.jsonl.zstd']],
    // Hermes's personality, memories and skills; its config.yaml names a provider and may hold a key, so a sign-in would follow it
    ['hermes', ['SOUL.md', 'memories/MEMORY.md', 'memories/USER.md', 'skills/a/SKILL.md'], ['config.yaml', '.env', 'auth.json', '.anthropic_oauth.json', 'state.db', 'sessions/x.json', 'active_profile', 'profiles/work/config.yaml', 'memories/notes.md']]
  ] as const)('%s: its settings, instructions and personal content, and none of its sign-in, keys, trust or conversations', async (preset, copied, left) => {
    const src = path.join(home, 'pc')
    for (const f of [...copied, ...left]) {
      await fs.mkdir(path.dirname(path.join(src, f)), { recursive: true })
      await fs.writeFile(path.join(src, f), f.endsWith('.json') ? '{"a":1}' : 'x', 'utf8')
    }
    expect(await syncHomeSettings(preset, src, target)).toBe(true)
    const there = (await fs.readdir(target, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => path.relative(target, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    expect(there.sort()).toEqual([...copied].sort())
  })

  it('Qwen: the sign-in, keys and models in its settings file stay behind, and the account’s own stay as they are', async () => {
    const src = path.join(home, '.qwen')
    await fs.mkdir(src, { recursive: true })
    await fs.writeFile(path.join(src, 'settings.json'), JSON.stringify({
      security: { auth: { selectedType: 'openai', apiKey: 'pc' } }, env: { KEY: 'pc' }, modelProviders: { openai: [] }, model: { name: 'pc' }, ui: { theme: 'dark' }, mcpServers: { a: {} },
      channels: { slack: { clientSecret: 'pc' } }, experimental: { liveVoice: { apiKey: 'pc' } }, advanced: { runtimeOutputDir: 'D:/runs', other: 1 }
    }), 'utf8')
    await fs.writeFile(path.join(target, 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'qwen-oauth' } }, mcpServers: { b: {} } }), 'utf8')
    expect(await syncHomeSettings('qwen', src, target)).toBe(true)
    expect(await readTarget('settings.json')).toEqual({ security: { auth: { selectedType: 'qwen-oauth' } }, ui: { theme: 'dark' }, mcpServers: { a: {}, b: {} }, advanced: { other: 1 } })
  })

  it('Pi: an account keeps its conversations in its own folder, wherever the PC keeps its', async () => {
    const src = path.join(home, '.pi', 'agent')
    await fs.mkdir(src, { recursive: true })
    await fs.writeFile(path.join(src, 'settings.json'), JSON.stringify({ sessionDir: 'D:/pi', theme: 'dark' }), 'utf8')
    expect(await syncHomeSettings('pi', src, target)).toBe(true)
    expect(await readTarget('settings.json')).toEqual({ theme: 'dark' })
  })
})
