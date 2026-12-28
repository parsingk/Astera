// The install screen (agents screen design 4.4): below Claude Code and Codex, Antigravity, GitHub Copilot and OpenCode in the same row
// markup, with guidance only: the show-command link reveals the catalog's install command and docs, and there is no install
// button for them. Last on the screen, [다시 찾기] runs main's search again and asks App whether an agent can be picked now.
// This suite has no DOM, so the screen is called as a function with a stand-in for React's hooks, as
// ReviewerSettings.trust.test.ts does.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type React from 'react'
import { LANGS, t as translate, type Lang } from '../../../core/i18n'

const hooks = vi.hoisted(() => {
  let slots: unknown[] = []
  let at = 0
  return {
    reset(): void {
      slots = []
      at = 0
    },
    render<R>(component: () => R): R {
      at = 0
      return component()
    },
    useState<T>(init: T | (() => T)): [T, (v: T | ((old: T) => T)) => void] {
      const k = at++
      if (!(k in slots)) slots[k] = typeof init === 'function' ? (init as () => T)() : init
      return [slots[k] as T, (v) => void (slots[k] = typeof v === 'function' ? (v as (old: T) => T)(slots[k] as T) : v)]
    }
  }
})
const mocks = vi.hoisted(() => ({
  /** null: `t` answers the key, for the assertions; a language: the real catalog text, as the screen's own switch picks. */
  lang: null as string | null
}))

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: hooks.useState }
})
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: mocks.lang ?? 'en',
    setLang: vi.fn(),
    t: (key: string, p?: Record<string, unknown>): string => (mocks.lang !== null ? translate(mocks.lang as Lang, key as never, p as never) : key)
  })
}))
const cli = {
  phase: { state: 'idle' } as Record<string, unknown>,
  log: '',
  logOpen: false,
  setLogOpen: vi.fn(),
  logRef: { current: null },
  install: vi.fn((_cli: string) => {})
}
vi.mock('../hooks/useCliInstall', () => ({ useCliInstall: () => cli }))

const { CliMissingScreen } = await import('./CliMissingScreen')
const { AgentBadge } = await import('./ProviderBadge')

type El = React.ReactElement<Record<string, unknown>>
function elements(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}
const kids = (el: El): El[] =>
  (Array.isArray(el.props.children) ? (el.props.children as unknown[]).flat() : [el.props.children]).filter((k): k is El => k !== null && typeof k === 'object')
function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || typeof node !== 'object' || !('props' in node)) return ''
  return textOf((node as El).props.children)
}

let refreshAnswer: Promise<unknown> = Promise.resolve({ presets: {}, commandExists: {}, searchedAt: null })
const api = {
  platform: 'win32',
  agentAccounts: { refresh: vi.fn(() => refreshAnswer) },
  system: {
    openExternal: vi.fn(async (_url: string) => {}),
    relaunch: vi.fn(async () => {}),
    // Runs `claude --version` / `codex --version`: [다시 찾기] never calls it (ruling R16)
    checkCli: vi.fn(async () => ({}))
  }
}
const onFound = vi.fn()
const onSearchAgain = vi.fn(async () => false)
const onRemote = vi.fn()

const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
const draw = (): El => hooks.render(() => CliMissingScreen({ onFound, onSearchAgain, onRemote })) as El
const rowsOf = (tree: El): El[] => elements(tree).filter((e) => e.props.className === 'cli-missing-row')
const nameOf = (row: El): string => textOf(elements(row).find((e) => e.props.className === 'cli-missing-name'))
const rowOf = (tree: El, name: string): El => {
  const r = rowsOf(tree).find((x) => nameOf(x) === name)
  if (r === undefined) throw new Error(`no row ${name}`)
  return r
}
const buttonsOf = (el: El): El[] => elements(el).filter((e) => e.type === 'button')
const press = async (el: El, label: string): Promise<El> => {
  const b = buttonsOf(el).find((x) => textOf(x) === label)
  if (b === undefined) throw new Error(`no ${label} button`)
  ;(b.props.onClick as () => unknown)()
  await settle()
  return draw()
}

beforeEach(() => {
  hooks.reset()
  mocks.lang = null
  api.platform = 'win32'
  refreshAnswer = Promise.resolve({ presets: {}, commandExists: {}, searchedAt: null })
  cli.phase = { state: 'idle' }
  for (const f of [api.agentAccounts.refresh, api.system.openExternal, api.system.relaunch, api.system.checkCli, onFound, onSearchAgain, onRemote, cli.install]) f.mockClear()
  onSearchAgain.mockImplementation(async () => false)
  ;(globalThis as { window?: unknown }).window = { api }
})

describe('the install screen › the agents a person installs themselves', () => {
  it('draws them in two columns below Claude Code and Codex, each with its logo, its name and who makes it, and no install button', () => {
    const tree = draw()
    expect(rowsOf(tree).map(nameOf)).toEqual(['Claude Code', 'Codex', 'Antigravity', 'GitHub Copilot', 'Grok Build', 'Kimi Code', 'Qwen Code', 'Pi', 'DeepSeek Harness', 'Hermes Agent', 'OpenCode', 'setup.remote.name'])
    const small = elements(tree).find((e) => e.props.className === 'cli-missing-agents')!
    expect(rowsOf(small)).toHaveLength(9)
    for (const [name, kind, what] of [['Antigravity', 'antigravity', 'Google'], ['GitHub Copilot', 'copilot', 'GitHub'], ['Grok Build', 'grok', 'xAI'], ['Kimi Code', 'kimi', 'Moonshot AI'], ['Qwen Code', 'qwen', 'Alibaba'], ['Pi', 'pi', 'setup.manyModels'], ['DeepSeek Harness', 'deepseek-harness', 'DeepSeek'], ['Hermes Agent', 'hermes', 'Nous Research'], ['OpenCode', 'opencode', 'setup.manyModels']]) {
      const row = rowOf(small, name)
      expect(elements(row).find((e) => e.type === AgentBadge)?.props.kind).toBe(kind)
      expect(textOf(elements(row).find((e) => e.props.className === 'cli-missing-what'))).toBe(what)
      // The how-to-install link alone: guidance only (final fix F11: the design's own name for it, design 4.4)
      expect(buttonsOf(row).map(textOf)).toEqual(['setup.showGuide'])
      expect(buttonsOf(row)[0].props.className).toBe('cli-missing-link')
      expect(elements(row).some((e) => e.type === 'code')).toBe(false)
    }
    // The Claude Code and Codex rows keep their install button and their show-command link
    for (const name of ['Claude Code', 'Codex']) expect(buttonsOf(rowOf(tree, name)).map(textOf)).toEqual(['setup.install', 'setup.showCommand'])
  })

  it('the link reveals the install command and the docs link, which opens through the system; the other row stays shut', async () => {
    let tree = await press(rowOf(draw(), 'Antigravity'), 'setup.showGuide')
    const row = rowOf(tree, 'Antigravity')
    expect(textOf(elements(row).find((e) => e.type === 'code'))).toBe('irm https://antigravity.google/cli/install.ps1 | iex')
    expect(buttonsOf(row).map(textOf)).toEqual(['setup.hideGuide', 'agentList.docs'])
    expect(elements(rowOf(tree, 'OpenCode')).some((e) => e.type === 'code')).toBe(false)
    tree = await press(row, 'agentList.docs')
    expect(api.system.openExternal).toHaveBeenCalledWith('https://antigravity.google/docs/getting-started/')
    // Hidden again by the same link
    tree = await press(rowOf(tree, 'Antigravity'), 'setup.hideGuide')
    expect(elements(rowOf(tree, 'Antigravity')).some((e) => e.type === 'code')).toBe(false)
    expect(cli.install).not.toHaveBeenCalled()
  })

  it('the command is this platform’s; a platform with none shows the docs link alone', async () => {
    api.platform = 'darwin'
    let tree = await press(rowOf(draw(), 'OpenCode'), 'setup.showGuide')
    expect(textOf(elements(rowOf(tree, 'OpenCode')).find((e) => e.type === 'code'))).toBe('curl -fsSL https://opencode.ai/v2/install | bash')
    hooks.reset()
    api.platform = 'freebsd'
    tree = await press(rowOf(draw(), 'OpenCode'), 'setup.showGuide')
    const row = rowOf(tree, 'OpenCode')
    expect(elements(row).some((e) => e.type === 'code')).toBe(false)
    await press(row, 'agentList.docs')
    expect(api.system.openExternal).toHaveBeenCalledWith('https://opencode.ai/docs')
  })
})

// Remote verification design F5: the agents may all be on another computer
describe('the install screen › a remote computer', () => {
  it('is the last row, in the look of the two at the top, and its button leaves for Settings › Remote', async () => {
    const tree = draw()
    const row = rowsOf(tree).at(-1)!
    expect(nameOf(row)).toBe('setup.remote.name')
    expect(textOf(elements(row).find((e) => e.props.className === 'cli-missing-what'))).toBe('setup.remote.what')
    expect(buttonsOf(row).map(textOf)).toEqual(['settings.remote.connect.button'])
    expect(buttonsOf(row)[0].props.className).toBeUndefined()
    // Not one of the small ones
    expect(rowsOf(elements(tree).find((e) => e.props.className === 'cli-missing-agents')!)).toHaveLength(9)
    await press(row, 'settings.remote.connect.button')
    expect(onRemote).toHaveBeenCalledTimes(1)
    expect(cli.install).not.toHaveBeenCalled()
  })
  it('is held while something is being installed, as the install buttons are', () => {
    cli.phase = { state: 'running', cli: 'claude' }
    expect(buttonsOf(rowOf(draw(), 'setup.remote.name'))[0].props.disabled).toBe(true)
  })
  it('says it as approved, in Korean and English', () => {
    mocks.lang = 'ko'
    expect(textOf(rowsOf(draw()).at(-1))).toBe('원격 컴퓨터에서 쓰기에이전트는 원격 컴퓨터에만 있어도 됩니다연결')
    hooks.reset()
    mocks.lang = 'en'
    expect(textOf(rowsOf(draw()).at(-1))).toBe('Use a remote computerThe agents only need to be on the remote computerConnect')
  })
})

describe('the install screen › [다시 찾기]', () => {
  it('is last on the screen, and runs main’s search before it asks App', async () => {
    const tree = draw()
    const last = kids(tree).at(-1)!
    expect(last.type).toBe('button')
    expect(textOf(last)).toBe('agentList.searchAgain')
    await press(tree, 'agentList.searchAgain')
    expect(api.agentAccounts.refresh).toHaveBeenCalledTimes(1)
    expect(onSearchAgain).toHaveBeenCalledTimes(1)
    expect(api.agentAccounts.refresh.mock.invocationCallOrder[0]).toBeLessThan(onSearchAgain.mock.invocationCallOrder[0])
    // Finding programs runs no installer and no program
    expect(cli.install).not.toHaveBeenCalled()
    expect(api.system.checkCli).not.toHaveBeenCalled()
  })

  it('waits for the search: App is asked only after it answered, and the button is held meanwhile', async () => {
    let answer!: (v: unknown) => void
    refreshAnswer = new Promise((r) => (answer = r))
    let tree = await press(draw(), 'agentList.searchAgain')
    expect(onSearchAgain).not.toHaveBeenCalled()
    expect(buttonsOf(tree).find((b) => textOf(b) === 'agentList.searchAgain')?.props.disabled).toBe(true)
    answer({ presets: {}, commandExists: {}, searchedAt: null })
    await settle()
    tree = draw()
    expect(onSearchAgain).toHaveBeenCalledTimes(1)
    // Nothing found: the person may search again
    expect(buttonsOf(tree).find((b) => textOf(b) === 'agentList.searchAgain')?.props.disabled).toBe(false)
  })
})

describe('the install screen › texts', () => {
  // The screen covers the app only while there is no agent at all to use (lib/appEntry.ts), so its title is about all five,
  // and the sentence under it names the two buttons a person presses, by the words on them
  it('the title names no one program, and the sentence under it names [Install] and [Search again] as the buttons do', () => {
    for (const lang of LANGS) {
      hooks.reset()
      mocks.lang = lang
      const tree = draw()
      const title = textOf(kids(tree).find((e) => e.type === 'h1'))
      expect(title, lang).not.toMatch(/Claude|Codex|클로드|코덱스/)
      const body = textOf(kids(tree).find((e) => e.type === 'p'))
      expect(body, lang).toContain(translate(lang, 'setup.install'))
      expect(body, lang).toContain(translate(lang, 'agentList.searchAgain'))
    }
  })

  it('an install the app cannot see yet: the restart line alone, with no word of a list that is not drawn', () => {
    cli.phase = { state: 'unseen', cli: 'claude' }
    const tree = draw()
    expect(rowsOf(tree)).toEqual([])
    expect(textOf(tree)).toContain('setup.notFoundYet')
    expect(textOf(tree)).not.toContain('setup.body')
  })

  it('the new texts follow the screen’s language, in Korean as written, and nothing on screen says CLI in any language', async () => {
    mocks.lang = 'ko'
    const ko = draw()
    expect(textOf(rowOf(ko, 'Antigravity'))).toBe('AntigravityGoogle설치 방법')
    expect(textOf(rowOf(ko, 'OpenCode'))).toBe('OpenCode여러 모델설치 방법')
    expect(textOf(ko)).toContain('다시 찾기')
    expect(textOf(rowOf(ko, 'Claude Code'))).toContain('명령어 보기')
    for (const lang of LANGS) {
      hooks.reset()
      mocks.lang = lang
      let tree = draw()
      for (const name of ['Antigravity', 'Pi', 'OpenCode']) tree = await press(rowOf(tree, name), translate(lang, 'setup.showGuide'))
      const text = textOf(tree)
      for (const key of ['setup.manyModels', 'setup.hideGuide', 'agentList.searchAgain', 'agentList.docs'] as const) expect(text, lang).toContain(translate(lang, key))
      expect(text, lang).not.toMatch(/CLI/)
    }
  })
})
