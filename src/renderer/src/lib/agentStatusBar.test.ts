// The status bar on an Antigravity or OpenCode tab (release step 7, Task 3): the Claude bar's items, item for item, with
// the agent's badge after the dot of its colour, the chips only where the Host says agy's statusLine fills them,
// and a session count that is the same words as before while no agent tab is open. Mutation: show the 5-hour chip on an
// agent tab, show chips for OpenCode or a chat, poll with no agent tab on screen, or change the Claude bar or the
// "세션 없음" bar, and this fails.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOGS, LANGS, t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'
import { agentBadgeKindOf, agentBarOf, agentChipsShown, openSessionsText, sessionCountText, sessionFactsOf, type SessionFacts } from './agentStatusBar'
import type { AgentTerminalTab } from './agentTerminals'
import { acpRowsOf, acpTabOf, sameAcpTab, type AcpTabRef } from './acpSessions'

const ko = (key: MessageKey, params?: MessageParams): string => translate('ko', key, params)
const facts = (usage: SessionFacts['sources']['usage'], over: Partial<SessionFacts> = {}): SessionFacts => ({
  id: 'agt_0123456789ab',
  alive: true,
  status: 'idle',
  prompt: null,
  usage: null,
  model: null,
  sources: { status: 'osc7501', prompt: 'osc7501', usage, conversation: 'none' },
  ...over
})

describe('the session count', () => {
  it('is the words it always was while no agent tab is open, in every language', () => {
    expect(sessionCountText(ko, 2, 0)).toBe(translate('ko', 'session.statusbar.count', { count: 2 }))
    expect(sessionCountText(ko, 2, 0)).toBe('세션 2')
    for (const lang of LANGS) {
      const words = (key: MessageKey, params?: MessageParams): string => translate(lang, key, params)
      expect(sessionCountText(words, 3, 0), lang).toBe(translate(lang, 'session.statusbar.count', { count: 3 }))
    }
  })

  it('counts the agent tabs in, and says how many of them are agents', () => {
    expect(sessionCountText(ko, 2, 2)).toBe('세션 4 (에이전트 2)')
    expect(sessionCountText(ko, 0, 1)).toBe('세션 1 (에이전트 1)')
  })

  it('is "세션 없음" only at none, whatever kind is open', () => {
    expect(openSessionsText(ko, 0, 0)).toBe('세션 없음')
    expect(openSessionsText(ko, 6, 0)).toBe('세션 6')
    expect(openSessionsText(ko, 6, 1)).toBe('세션 7 (에이전트 1)')
    expect(openSessionsText(ko, 0, 1)).toBe('세션 1 (에이전트 1)')
  })

  it('has its words in en, ko, ja and es, with both numbers, no sentence dash and no CLI', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      const w = m['session.statusbar.countWithAgents']
      expect(w?.trim(), lang).toBeTruthy()
      expect(w, lang).toContain('{count}')
      expect(w, lang).toContain('{agents}')
      expect(w, lang).not.toMatch(/\s[—–-]\s|[—–]/)
      expect(w, lang).not.toMatch(/\bCLI\b/)
    }
  })
})

describe('the chips an agent tab shows', () => {
  it('only where the Host says agy’s statusLine fills the usage', () => {
    // An Antigravity terminal
    expect(agentChipsShown(facts('agent-statusline'))).toBe(true)
    expect(agentChipsShown(facts('agent-statusline', { usage: { context: null, session: null, weekly: null } }))).toBe(true)
    // OpenCode, a chat, and nothing read yet
    expect(agentChipsShown(facts('none'))).toBe(false)
    expect(agentChipsShown(facts('chat'))).toBe(false)
    expect(agentChipsShown(null)).toBe(false)
    // A Claude terminal's source is not an agent's
    expect(agentChipsShown(facts('statusline'))).toBe(false)
  })

  it('reads facts only from a Host’s answer that has them', () => {
    const body = facts('agent-statusline')
    expect(sessionFactsOf({ status: 200, body })).toBe(body)
    expect(sessionFactsOf({ status: 404, body })).toBeNull()
    expect(sessionFactsOf({ status: 409, body: { code: 'HOST_NOT_RUNNING' } })).toBeNull()
    expect(sessionFactsOf({ status: 200, body: null })).toBeNull()
    expect(sessionFactsOf({ status: 200, body: [] })).toBeNull()
    // An answer with no sources says nothing of where its usage came from
    const { sources: _drop, ...noSources } = body
    expect(sessionFactsOf({ status: 200, body: noSources })).toBeNull()
  })
})

describe('what the bar shows of an agent tab', () => {
  const term: AgentTerminalTab = {
    key: 'session:agt_0123456789ab',
    sessionId: 'agt_0123456789ab',
    termId: 'agt_0123456789ab',
    name: 'OpenCode',
    preset: 'opencode',
    cwd: 'D:/work/app',
    title: 'Fix the login',
    alive: true,
    state: 'unknown',
    prompt: null,
    route: 'D:/work'
  }
  const chat: AcpTabRef = {
    id: 'acp_0123456789ab',
    route: 'D:/work',
    cwd: 'D:/work/app',
    title: 'Fix the login',
    agentName: 'OpenCode',
    alive: true,
    lifecycle: 'ready',
    agentId: 'opencode'
  }

  it('a terminal tab: its badge, its registration label, its title, its folder, and its calls’ folder', () => {
    expect(agentBarOf({ terminal: term }, ko)).toEqual({
      id: 'agt_0123456789ab',
      route: 'D:/work',
      badge: 'opencode',
      account: 'OpenCode',
      title: 'Fix the login',
      cwd: 'D:/work/app'
    })
    expect(agentBarOf({ terminal: { ...term, name: 'Antigravity', preset: 'antigravity' } }, ko)).toMatchObject({ badge: 'antigravity', account: 'Antigravity' })
  })

  it('names the registration whose colour the bar’s dot has, once the tab knows it', () => {
    expect(agentBarOf({ terminal: { ...term, registration: 'ext_0000000c' } }, ko)?.registration).toBe('ext_0000000c')
    expect(agentBarOf({ chat: { ...chat, registration: 'ext_0000000c' } }, ko)?.registration).toBe('ext_0000000c')
    expect(agentBarOf({ chat }, ko)).not.toHaveProperty('registration')
  })

  it('passes skipsChecks of a terminal tab or a chat tab, and has none otherwise', () => {
    expect(agentBarOf({ terminal: { ...term, skipsChecks: true } }, ko)?.skipsChecks).toBe(true)
    expect(agentBarOf({ chat: { ...chat, skipsChecks: true } }, ko)?.skipsChecks).toBe(true)
    expect(agentBarOf({ terminal: term }, ko)).not.toHaveProperty('skipsChecks')
    expect(agentBarOf({ chat }, ko)).not.toHaveProperty('skipsChecks')
  })

  it('a chat tab: the same items, its badge from the agent its row names', () => {
    expect(agentBarOf({ chat }, ko)).toEqual({
      id: 'acp_0123456789ab',
      route: 'D:/work',
      badge: 'opencode',
      account: 'OpenCode',
      title: 'Fix the login',
      cwd: 'D:/work/app'
    })
    // Its agent not known yet (a tab restored before its first look): no badge rather than a wrong one
    expect(agentBarOf({ chat: { ...chat, agentId: undefined } }, ko)?.badge).toBeNull()
    expect(agentBarOf({ chat: { ...chat, agentName: null } }, ko)?.account).toBe('')
  })

  it('the title is the tab’s name: what the person gave the session, else its own title, else its folder', () => {
    expect(agentBarOf({ terminal: { ...term, customTitle: 'README 정리' } }, ko)?.title).toBe('README 정리')
    expect(agentBarOf({ chat: { ...chat, customTitle: 'README 정리' } }, ko)?.title).toBe('README 정리')
    expect(agentBarOf({ terminal: { ...term, customTitle: null, title: null } }, ko)?.title).toBe('app')
    expect(agentBarOf({ chat: { ...chat, customTitle: '', title: null } }, ko)?.title).toBe('app')
  })

  it('nothing for no agent tab', () => {
    expect(agentBarOf({}, ko)).toBeNull()
    expect(agentBarOf({ terminal: null, chat: undefined }, ko)).toBeNull()
  })

  it('the badge of each agent a row names', () => {
    expect(agentBadgeKindOf('google-antigravity')).toBe('antigravity')
    expect(agentBadgeKindOf('opencode')).toBe('opencode')
    expect(agentBadgeKindOf('github-copilot-cli')).toBe('copilot')
    expect(['grok-build', 'kimi-code', 'qwen-code', 'pi'].map(agentBadgeKindOf)).toEqual(['grok', 'kimi', 'qwen', 'pi'])
    expect(agentBadgeKindOf('gemini-cli')).toBe('custom')
    expect(agentBadgeKindOf('custom.ext_0000abcd')).toBe('custom')
    expect(agentBadgeKindOf(undefined)).toBeNull()
    expect(agentBadgeKindOf(null)).toBeNull()
    expect(agentBadgeKindOf('')).toBeNull()
  })

  // Provider plugin SDK §11: a declared agent's badge is its plugin's, which the badge reads by the agent's key
  it('a declared agent\u2019s badge is the plugin one, and the bar names the agent it is of', () => {
    expect(agentBadgeKindOf('@acme/mock-agents:mock')).toBe('plugin')
    expect(agentBadgeKindOf('mock-agents:mock')).toBe('plugin')
    expect(agentBarOf({ terminal: { ...term, preset: 'plugin', plugin: '@acme/mock-agents:mock' } }, ko)).toMatchObject({ badge: 'plugin', agentId: '@acme/mock-agents:mock' })
    expect(agentBarOf({ chat: { ...chat, agentId: '@acme/mock-agents:mock' } }, ko)).toMatchObject({ badge: 'plugin', agentId: '@acme/mock-agents:mock' })
    // A built-in agent's bar carries no agent id: its kind is its badge
    expect(agentBarOf({ chat }, ko)).not.toHaveProperty('agentId')
  })

  it('a chat tab takes its agent from its row, and a row naming another agent is a change the tab takes', () => {
    const row = { id: 'acp_0123456789ab', kind: 'chat', title: null, cwd: 'D:/p', alive: true, state: 'unknown', agent: { id: 'opencode', instanceId: 'ext_0000abcd', name: 'OpenCode', adapter: 'acp' } }
    const [r] = acpRowsOf([row])
    expect(acpTabOf(r, 'D:/p').agentId).toBe('opencode')
    const [none] = acpRowsOf([{ ...row, agent: undefined }])
    expect('agentId' in acpTabOf(none, 'D:/p')).toBe(false)
    const tab = acpTabOf(r, 'D:/p')
    expect(sameAcpTab(tab, { ...tab, agentId: 'google-antigravity' })).toBe(false)
    expect(sameAcpTab(tab, { ...tab })).toBe(true)
    const { agentId: _drop, ...restored } = tab
    expect(sameAcpTab(restored, tab)).toBe(false)
  })
})

// App.tsx cannot run without a full React + Electron harness, so the bar's wiring is pinned by its text, as the other
// App.*.test.ts files pin theirs.
describe('App.tsx’s status bar', () => {
  const app = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'App.tsx'), 'utf8')
  const between = (from: string, to: string, src = app): string => {
    const start = src.indexOf(from)
    const end = src.indexOf(to, start + from.length)
    if (start < 0 || end < 0) throw new Error(`not found: ${from} … ${to}`)
    return src.slice(start, end)
  }
  const bar = between('<div className="statusbar">', "{/* Plugins' status items")

  // The Claude bar as it was before this step, its count line aside
  const CLAUDE = [
    ') : active ? (',
    '          <>',
    '            <span className="status-account">',
    '              <span',
    '                className="status-dot"',
    "                style={{ background: accounts.find((a) => a.id === active.accountId)?.color ?? '#888' }}",
    '              />',
    '              {accounts.find((a) => a.id === active.accountId)?.label}',
    '            </span>',
    '            <span className="status-item">{active.title}</span>',
    '            <span className="status-item status-path">{active.cwd}</span>',
    '            <span className="status-metrics">',
    '              <UsageChip',
    '                label="Context"',
    '                percent={usage?.context?.usedPercent}',
    '                title={',
    '                  usage?.context',
    '                    ? usage.context.usedTokens != null && usage.context.windowSize != null',
    "                      ? t('session.usage.contextTitleWithTokens', {",
    '                          used: usage.context.usedTokens.toLocaleString(),',
    '                          window: usage.context.windowSize.toLocaleString()',
    '                        })',
    "                      : t('session.usage.contextTitle')",
    "                    : t('session.usage.contextEmpty')",
    '                }',
    '              />',
    '              <UsageChip',
    "                label={t('session.usage.fiveHourLabel')}",
    '                percent={usage?.session?.usedPercent}',
    '                resetsAt={usage?.session?.resetsAt}',
    "                title={t('session.usage.fiveHourTitle')}",
    '              />',
    '              <UsageChip',
    "                label={t('session.usage.weekly')}",
    '                percent={usage?.weekly?.usedPercent}',
    '                resetsAt={usage?.weekly?.resetsAt}',
    "                title={t('session.usage.weekly')}",
    '              />',
    '            </span>',
    '            <span className="sp">{sessionCountText(t, sessions.length, agentTabs.length + acpTabs.length)}</span>',
    '          </>',
    '        '
  ].join('\n')

  it('keeps the Claude bar as it was, its count aside, and counts the agent tabs in only through sessionCountText', () => {
    expect(between(') : active ? (', ') : agentBar ? (', bar)).toBe(CLAUDE)
    expect(bar).not.toContain("t('session.statusbar.count'")
  })

  // Reached with sessions open too: after a restart with a file's tab in front, no session has been on screen yet
  it('says "세션 없음" only while no session is open, counting what the sidebar’s account list counts', () => {
    const none = bar.slice(bar.lastIndexOf(') : ('))
    expect(none).toContain('<span>{openSessionsText(t, sessions.length, agentTabs.length + acpTabs.length)}</span>')
    expect(none).toContain("<span className=\"sp\">{t('session.statusbar.accountCount', { count: accounts.length + agentAccounts.count })}</span>")
    expect(none).not.toContain('sessionCountText')
  })

  it('shows an agent tab with the Claude bar’s items, its colour and then its badge, and no 5-hour chip', () => {
    const agent = between(') : agentBar ? (', ') : (', bar)
    expect(agent).toContain(
      '<span className="status-account">\n              <span className="status-dot" style={{ background: agentColorOf(agentRegs, agentBar.registration) ?? \'#888\' }} />\n              {agentBar.badge && <AgentBadge kind={agentBar.badge} agentId={agentBar.agentId} />}\n              {agentBar.account}\n            </span>'
    )
    expect(agent).toContain('<span className="status-item status-path">{agentBar.cwd}</span>')
    expect(agent).toContain('{agentChipsShown(agentBarFacts) && (')
    expect(agent).toContain('<span className="status-metrics">')
    expect(agent).toContain('percent={agentBarFacts?.usage?.context?.usedPercent}')
    expect(agent).toContain("t('session.usage.contextTitleWithTokens', {")
    expect(agent).toContain("t('session.usage.contextEmpty')")
    expect(agent).toContain("label={t('session.usage.weekly')}")
    expect(agent).toContain('percent={agentBarFacts?.usage?.weekly?.usedPercent}')
    expect(agent).toContain('resetsAt={agentBarFacts?.usage?.weekly?.resetsAt}')
    // Only this tab's facts: never the facts of the agent tab shown before it
    expect(agent).not.toMatch(/\bagentFacts\b/)
    expect(agent).toContain('<span className="sp">{sessionCountText(t, sessions.length, agentTabs.length + acpTabs.length)}</span>')
    expect(agent).not.toContain('fiveHour')
    expect(agent.match(/<UsageChip/g)).toHaveLength(2)
  })

  // Its title is the tab's name, which is never empty, so it is drawn as a Claude bar draws its own
  it('draws an agent tab’s title item as a Claude bar does', () => {
    const agent = between(') : agentBar ? (', ') : (', bar)
    expect(agent).toMatch(/^\s*<span className="status-item">\{agentBar\.title\}<\/span>$/m)
  })

  it('draws one status-item after the folder, only in the agent branch and only when the bar says so', () => {
    const agent = between(') : agentBar ? (', ') : (', bar)
    expect(agent).toContain("{agentBar.skipsChecks === true && <span className=\"status-item\">{t('session.usage.agentSkipsChecks')}</span>}")
    expect(agent.match(/agentBar\.skipsChecks/g)).toHaveLength(1)
    // A state-worded key of its own, not the settings toggle's label, which reads as a command
    expect(agent).not.toContain('permission.bypass')
    expect(translate('ko', 'session.usage.agentSkipsChecks')).toBe('권한 확인 없이 실행')
    expect(translate('en', 'session.usage.agentSkipsChecks')).toBe('Running without permission checks')
    expect(translate('ja', 'session.usage.agentSkipsChecks')).toBe('権限確認なしで実行中')
    expect(translate('es', 'session.usage.agentSkipsChecks')).toBe('Se ejecuta sin comprobar permisos')
    expect(agent.indexOf('agentBar.cwd')).toBeLessThan(agent.indexOf('agentBar.skipsChecks'))
    // The Claude and Codex branch never reads it
    expect(bar.replace(agent, '')).not.toContain('skipsChecks')
  })

  it('draws the model item before the skipsChecks item, only in the agent branch and only when the bar has one', () => {
    const agent = between(') : agentBar ? (', ') : (', bar)
    expect(agent).toContain("{agentBar.model !== undefined && <span className=\"status-item\">{agentBar.model}</span>}")
    expect(agent.match(/agentBar\.model/g)).toHaveLength(2)
    expect(agent.indexOf('agentBar.model')).toBeLessThan(agent.indexOf('agentBar.skipsChecks'))
    expect(agent.indexOf('agentBar.cwd')).toBeLessThan(agent.indexOf('agentBar.model'))
    expect(bar.replace(agent, '')).not.toContain('agentBar.model')
  })

  it('takes the agent tab on screen, terminal or chat, and only the facts read for that tab', () => {
    expect(app).toContain('const agentBarTerminal = activeAgentId ? (agentTabs.find((a) => a.sessionId === activeAgentId) ?? null) : null')
    expect(app).toContain('const agentBarChat = activeAcpId ? (acpTabs.find((a) => a.id === activeAcpId) ?? null) : null')
    // The terminal first, as agentBarOf takes it
    expect(app).toContain('const agentBarId = agentBarTerminal !== null ? agentBarTerminal.sessionId : (agentBarChat?.id ?? null)')
    expect(app).toContain('const agentBarRoute = agentBarTerminal !== null ? agentBarTerminal.route : (agentBarChat?.route ?? null)')
    expect(app).toContain('const agentBarFacts = agentFacts?.id === agentBarId ? agentFacts : null')
    // Model profiles Task 9: the bar reads the model OpenCode reports and its tokens from those facts
    expect(app).toContain('const agentBar = agentBarOf({ terminal: agentBarTerminal, chat: agentBarChat, facts: agentBarFacts }, t)')
  })

  it('draws the tokens after the model item, before the skipsChecks item, only in the agent branch and only when the bar has them', () => {
    const agent = between(') : agentBar ? (', ') : (', bar)
    expect(agent).toContain("{agentBar.tokens !== undefined && <span className=\"status-item\">{t('modelProfiles.bar.tokens', { n: agentBar.tokens.toLocaleString() })}</span>}")
    expect(agent.match(/agentBar\.tokens/g)).toHaveLength(2)
    expect(agent.indexOf('agentBar.model')).toBeLessThan(agent.indexOf('agentBar.tokens'))
    expect(agent.indexOf('agentBar.tokens')).toBeLessThan(agent.indexOf('agentBar.skipsChecks'))
    expect(bar.replace(agent, '')).not.toContain('agentBar.tokens')
    expect(bar.replace(agent, '')).not.toContain('modelProfiles.bar')
    expect(translate('ko', 'modelProfiles.bar.tokens', { n: '1,234' })).toBe('1,234 토큰')
    for (const lang of LANGS) expect(translate(lang, 'modelProfiles.bar.tokens', { n: 5 }), lang).toContain('5')
  })

  it('reads its facts only while that tab is on screen and the window shows, as the Claude usage is read', () => {
    const poll = between('// The facts of the Antigravity or OpenCode tab on screen', '}, [agentBarId, agentBarRoute])')
    expect(poll).toContain('if (agentBarId === null || agentBarRoute === null) {\n      setAgentFacts(null)\n      return\n    }')
    expect(poll).toContain('const call = localAcpCall(agentBarRoute)')
    expect(poll).toContain("void call('sessions-facts', { id: agentBarId })")
    expect(poll).toContain('if (!cancelled) setAgentFacts((held) => sameOrNext(held, sessionFactsOf(r)))')
    expect(poll).toContain('const stop = pollWhileVisible(load, 3_000)')
    expect(poll).toContain("window.addEventListener('focus', onFocus)")
    expect(poll).toContain("window.removeEventListener('focus', onFocus)")
    expect(poll).toContain('cancelled = true\n      stop()')
    // The Claude usage poll is as it was
    expect(app).toContain('.session(usageSessionId)')
    expect(app).toContain('}, [usageSessionId])')
  })
})

describe('the model item', () => {
  const tab = (over: Partial<AgentTerminalTab> = {}): AgentTerminalTab => ({
    key: 'k', sessionId: 'agt_0123456789ab', termId: 'agt_0123456789ab', name: 'OpenCode', preset: 'opencode', cwd: 'D:/w', title: null, alive: true, state: 'unknown', prompt: null, route: 'D:/w', ...over
  })
  it('names the provider and the model of a terminal tab, and is absent without one', () => {
    expect(agentBarOf({ terminal: tab({ model: { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' } }) }, ko)?.model).toBe('Ollama · gpt-oss:20b')
    expect(agentBarOf({ terminal: tab() }, ko)?.model).toBeUndefined()
    expect('model' in (agentBarOf({ terminal: tab() }, ko) ?? {})).toBe(false)
  })
  it('does the same for a chat tab, and says another provider by its id', () => {
    const chat: AcpTabRef = { id: 'acp_0123456789ab', route: 'D:/w', cwd: 'D:/w', title: null, agentName: 'OpenCode', alive: true, lifecycle: 'ready', agentId: 'opencode', model: { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' } }
    expect(agentBarOf({ chat }, ko)?.model).toBe('Ollama · gpt-oss:20b')
    expect(agentBarOf({ chat: { ...chat, model: { modelProviderId: 'other', modelId: 'm' } } }, ko)?.model).toBe('other · m')
    const { model: _m, ...without } = chat
    expect(agentBarOf({ chat: without }, ko)?.model).toBeUndefined()
  })
})

// Model profiles Task 9 (design 3.6, 3.9): the model OpenCode reports it runs on, beside the profile's when they differ,
// and the session's tokens, from the facts the Host read for that tab
describe('the observed model and the tokens', () => {
  const tab = (over: Partial<AgentTerminalTab> = {}): AgentTerminalTab => ({
    key: 'k', sessionId: 'agt_0123456789ab', termId: 'agt_0123456789ab', name: 'OpenCode', preset: 'opencode', cwd: 'D:/w', title: null, alive: true, state: 'unknown', prompt: null, route: 'D:/w', ...over
  })
  const chat: AcpTabRef = { id: 'acp_0123456789ab', route: 'D:/w', cwd: 'D:/w', title: null, agentName: 'OpenCode', alive: true, lifecycle: 'ready', agentId: 'opencode' }
  const GPT = { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' }
  const QWEN = { modelProviderId: 'ollama', modelId: 'qwen3:4b' }
  const of = (id: string, over: Partial<SessionFacts>): SessionFacts => facts('none', { id, ...over })
  const row = (tokens: Record<string, number> | undefined, modelId = 'gpt-oss:20b') => ({
    agentId: 'ext_0000c0de', modelProviderId: 'ollama', modelId, modelProfileId: null, runtimeId: 'local', billingKind: 'unknown' as const, attempts: 1, ...(tokens ? { tokens } : {})
  })

  it('says the observed model and the profile’s when they differ, and the profile’s alone when they agree', () => {
    const term = tab({ model: GPT })
    expect(agentBarOf({ terminal: term, facts: of(term.sessionId, { observedModel: QWEN }) }, ko)?.model).toBe('Ollama · qwen3:4b (프로필: Ollama · gpt-oss:20b)')
    expect(translate('ko', 'modelProfiles.bar.observedDiffers', { observed: 'A', profile: 'B' })).toBe('A (프로필: B)')
    expect(agentBarOf({ terminal: term, facts: of(term.sessionId, { observedModel: GPT }) }, ko)?.model).toBe('Ollama · gpt-oss:20b')
    expect(agentBarOf({ chat: { ...chat, model: GPT }, facts: of(chat.id, { observedModel: QWEN }) }, ko)?.model).toBe('Ollama · qwen3:4b (프로필: Ollama · gpt-oss:20b)')
  })

  it('with no profile, the observed model alone; with neither, no model item', () => {
    expect(agentBarOf({ terminal: tab(), facts: of('agt_0123456789ab', { observedModel: QWEN }) }, ko)?.model).toBe('Ollama · qwen3:4b')
    expect(agentBarOf({ chat, facts: of(chat.id, { observedModel: QWEN }) }, ko)?.model).toBe('Ollama · qwen3:4b')
    const none = agentBarOf({ terminal: tab(), facts: of('agt_0123456789ab', {}) }, ko)
    expect(none?.model).toBeUndefined()
    expect('model' in (none ?? {})).toBe(false)
  })

  it('gives the tokens: each row’s total, or its input and output when it has no total', () => {
    const term = tab()
    const bar = agentBarOf({ terminal: term, facts: of(term.sessionId, { modelUsage: [row({ total: 12, input: 10, output: 2 }), row({ input: 5, output: 3 }, 'qwen3:4b')] }) }, ko)
    expect(bar?.tokens).toBe(20)
  })

  it('has no tokens when none are known, and never takes facts read for another session', () => {
    const term = tab()
    for (const f of [null, of(term.sessionId, {}), of(term.sessionId, { modelUsage: [row(undefined)] })]) {
      const bar = agentBarOf({ terminal: term, facts: f }, ko)
      expect('tokens' in (bar ?? {})).toBe(false)
    }
    const other = agentBarOf({ terminal: tab({ model: GPT }), facts: of('agt_ffffffffffff', { observedModel: QWEN, modelUsage: [row({ total: 9 })] }) }, ko)
    expect(other?.model).toBe('Ollama · gpt-oss:20b')
    expect('tokens' in (other ?? {})).toBe(false)
  })

  it('an Antigravity tab with its chips gets no model item and no tokens from its facts', () => {
    const agy = agentBarOf({ terminal: tab({ preset: 'antigravity', name: 'Google Antigravity' }), facts: facts('agent-statusline', { model: 'Gemini 3 Pro' }) }, ko)
    expect(agy).not.toHaveProperty('model')
    expect(agy).not.toHaveProperty('tokens')
  })
})

// The person's decision (2026-12-13, "표시줄에서만 숨기기"): a session whose usage is all local billing shows the model alone
// in the status bar, no count of tokens. The count shows when any row is not local (another provider picked in the chat,
// or a model OpenCode reports with no profile) or when the session has no profile (OpenCode's own settings: billing
// unknown). What is recorded, and `runs get`, `sessions read` and the facts, are unchanged: only the bar leaves it out
describe('a session whose usage is all local billing', () => {
  const tab = (over: Partial<AgentTerminalTab> = {}): AgentTerminalTab => ({
    key: 'k', sessionId: 'agt_0123456789ab', termId: 'agt_0123456789ab', name: 'OpenCode', preset: 'opencode', cwd: 'D:/w', title: null, alive: true, state: 'unknown', prompt: null, route: 'D:/w', ...over
  })
  const chat: AcpTabRef = { id: 'acp_0123456789ab', route: 'D:/w', cwd: 'D:/w', title: null, agentName: 'OpenCode', alive: true, lifecycle: 'ready', agentId: 'opencode' }
  const LOCAL = { modelProviderId: 'ollama', modelId: 'gpt-oss:20b', billingKind: 'local' as const }
  const of = (id: string, over: Partial<SessionFacts>): SessionFacts => facts('none', { id, ...over })
  const row = (billingKind: 'local' | 'unknown', total: number, over: Record<string, unknown> = {}) => ({
    agentId: 'ext_0000c0de', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', modelProfileId: billingKind === 'local' ? 'mp_0123456789ab' : null, runtimeId: 'local', billingKind, attempts: 1, tokens: { total }, ...over
  })

  it('a local profile and only local rows: the model alone, no tokens, a terminal or a chat', () => {
    const term = agentBarOf({ terminal: tab({ model: LOCAL }), facts: of('agt_0123456789ab', { modelUsage: [row('local', 2075)] }) }, ko)
    expect(term?.model).toBe('Ollama · gpt-oss:20b')
    expect('tokens' in (term ?? {})).toBe(false)
    const c = agentBarOf({ chat: { ...chat, model: LOCAL }, facts: of(chat.id, { modelUsage: [row('local', 2075), row('local', 9, { modelId: 'qwen3:4b' })] }) }, ko)
    expect(c?.model).toBe('Ollama · gpt-oss:20b')
    expect('tokens' in (c ?? {})).toBe(false)
  })

  it('a local profile with one row of unknown billing: the tokens show, all of them', () => {
    const mixed = [row('local', 2075), row('unknown', 25, { modelProviderId: 'opencode', modelId: 'big-pickle' })]
    expect(agentBarOf({ terminal: tab({ model: LOCAL }), facts: of('agt_0123456789ab', { modelUsage: mixed }) }, ko)?.tokens).toBe(2100)
    expect(agentBarOf({ chat: { ...chat, model: LOCAL }, facts: of(chat.id, { modelUsage: mixed }) }, ko)?.tokens).toBe(2100)
  })

  it("no profile (OpenCode's own settings), or one whose billing is not known: the tokens show as before", () => {
    expect(agentBarOf({ terminal: tab(), facts: of('agt_0123456789ab', { modelUsage: [row('local', 2075)] }) }, ko)?.tokens).toBe(2075)
    expect(agentBarOf({ chat, facts: of(chat.id, { modelUsage: [row('unknown', 7)] }) }, ko)?.tokens).toBe(7)
    const unbilled = { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' }
    expect(agentBarOf({ terminal: tab({ model: unbilled }), facts: of('agt_0123456789ab', { modelUsage: [row('local', 2075)] }) }, ko)?.tokens).toBe(2075)
  })

  // Final review I1: a 2.x terminal that accepted a model change goes on answering on the model it keeps; the Host keys
  // those answers under the binding it held on that model (host/agentTerminals.ts `modelHeld`), so every row is local
  it('a terminal on its new local profile, its rows on the model it left still local: the model alone, no tokens', () => {
    const moved = { modelProviderId: 'ollama', modelId: 'qwen3:4b', billingKind: 'local' as const }
    const term = agentBarOf({ terminal: tab({ model: moved }), facts: of('agt_0123456789ab', { observedModel: { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' }, modelUsage: [row('local', 2075), row('local', 9, { modelId: 'qwen3:4b' })] }) }, ko)
    expect('tokens' in (term ?? {})).toBe(false)
  })

  it('Claude and Codex tabs have no agent bar, and their bar draws no tokens', () => {
    expect(agentBarOf({ terminal: null, chat: null, facts: of('agt_0123456789ab', { modelUsage: [row('local', 2075)] }) }, ko)).toBeNull()
  })

  it('the tab keeps the billing of the profile its row names, so the bar can tell', () => {
    const [r] = acpRowsOf([{ id: 'acp_0123456789ab', cwd: 'D:/w', title: null, agent: { id: 'opencode', name: 'OpenCode' }, alive: true, lifecycle: 'ready', model: { profileId: 'mp_0123456789ab', revision: 1, name: 'GPT OSS', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434', runtimeId: 'local', billingKind: 'local', authKind: 'local-no-auth' } }])
    expect(r).toBeDefined()
    expect(acpTabOf(r!, 'D:/w').model).toEqual(LOCAL)
    expect(sameAcpTab({ ...chat, model: LOCAL }, { ...chat, model: { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' } })).toBe(false)
  })
})
