import { describe, it, expect, afterEach } from 'vitest'
import { declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'
import { acpStartRefusalMessage, agentTerminalCodeMessage, sandboxSetupAccountOf, sandboxSetupOutcome, spawnErrorMessage } from './spawnErrors'
import { t as translate } from '../../../core/i18n'

describe('spawnErrorMessage', () => {
  // 2026-09-28 화면 검증: 고른 폴더가 시작 전에 사라지면 IPC 원문이 그대로 토스트에 떴다.
  it('앱이 낸 CWD_MISSING 을 폴더 경로가 든 문구로 바꾼다', () => {
    expect(
      spawnErrorMessage("Error invoking remote method 'sessions.spawn': Error: CWD_MISSING: /tmp/a b/gone")
    ).toEqual({ key: 'session.spawn.cwdMissing', params: { path: '/tmp/a b/gone' } })
  })

  it('Host 가 낸 CWD_MISSING 의 꼬리말(does not exist)은 경로에 넣지 않는다', () => {
    expect(spawnErrorMessage('Error: CWD_MISSING: C:\\work\\gone does not exist')).toEqual({
      key: 'session.spawn.cwdMissing',
      params: { path: 'C:\\work\\gone' }
    })
  })

  // RW-25 (docs/remote-checks.md): the Host's refusal of an account whose agent is not on its computer
  it('says in the app’s words that the account’s agent is not there', () => {
    expect(spawnErrorMessage('CLI_MISSING: claude is not on the PATH the Astera Host runs with, so nothing was started.')).toEqual({ key: 'session.new.blocked.cliMissing' })
  })

  // Enforce (enforce design E5): a session that cannot be protected does not start, and says why
  it('says why an Enforce session did not start, with the CLI and its versions', () => {
    const raw = (code: string): string => `Error invoking remote method 'sessions.spawn': Error: ENFORCE_UNAVAILABLE: ${code}`
    expect(spawnErrorMessage(raw('no-interpreter'))).toEqual({ key: 'session.spawn.enforce.noInterpreter' })
    expect(spawnErrorMessage(raw('cli-too-old claude 2.1.300 2.1.306'))).toEqual({
      key: 'session.spawn.enforce.cliTooOld',
      params: { cli: 'Claude Code', found: '2.1.300', min: '2.1.306' }
    })
    expect(spawnErrorMessage(raw('cli-version-unknown codex'))).toEqual({ key: 'session.spawn.enforce.cliVersionUnknown', params: { cli: 'Codex' } })
    expect(spawnErrorMessage(raw('hook-missing'))).toEqual({ key: 'session.spawn.enforce.hookMissing' })
    // Final review C2, M2, M11
    expect(spawnErrorMessage(raw('hooks-off'))).toEqual({ key: 'session.spawn.enforce.hooksOff' })
    expect(spawnErrorMessage(raw('hook-write-failed'))).toEqual({ key: 'session.spawn.enforce.hookWriteFailed' })
    expect(spawnErrorMessage(raw('cli-missing codex'))).toEqual({ key: 'session.spawn.enforce.cliMissing', params: { cli: 'Codex' } })
    expect(spawnErrorMessage(raw('codex-daemon'))).toEqual({ key: 'session.spawn.enforce.codexDaemon' })
    // The Host's own error, through `astera`
    expect(spawnErrorMessage('ENFORCE_UNAVAILABLE: cli-too-old codex 0.159.0 0.160.0')).toMatchObject({ params: { cli: 'Codex' } })
  })

  // Sandbox design §6 (E5): a profile's sandbox that cannot be applied refuses the start, and says why in words
  it('SANDBOX_UNAVAILABLE codes become words', () => {
    const raw = (code: string): string => `Error invoking remote method 'sessions.spawn': Error: SANDBOX_UNAVAILABLE: ${code}`
    expect(spawnErrorMessage(raw('windows-setup codex acc_7f3'))).toEqual({ key: 'session.spawn.sandbox.windowsSetup', params: { accountId: 'acc_7f3' } })
    expect(spawnErrorMessage(raw('codex-daemon codex'))).toEqual({ key: 'session.spawn.sandbox.codexDaemon' })
    expect(spawnErrorMessage(raw('path-unsafe'))).toEqual({ key: 'session.spawn.sandbox.pathUnsafe' })
    // Task E fix round 3: a path the sandbox names other than the work folder (Astera's own, a login folder) has its own words
    expect(spawnErrorMessage(raw('named-path-unsafe'))).toEqual({ key: 'session.spawn.sandbox.namedPathUnsafe' })
    // Task E fix round 5: a named path through a link inside the work folder, where nothing else refuses it
    expect(spawnErrorMessage(raw('linked-path'))).toEqual({ key: 'session.spawn.sandbox.linkedPath' })
    expect(spawnErrorMessage(raw('git-layout'))).toEqual({ key: 'session.spawn.sandbox.gitLayout' })
    expect(spawnErrorMessage(raw('not-prepared'))).toEqual({ key: 'session.spawn.sandbox.notPrepared' })
    expect(spawnErrorMessage(raw('cli-too-old claude 2.1.300 2.1.306'))).toEqual({
      key: 'session.spawn.sandbox.cliTooOld',
      params: { cli: 'Claude Code', found: '2.1.300', min: '2.1.306' }
    })
    // The Host's own error, through `astera` or a Host-made session, and a code this build has no words for
    expect(spawnErrorMessage('SANDBOX_UNAVAILABLE: windows-setup codex acc_1')).toMatchObject({ key: 'session.spawn.sandbox.windowsSetup' })
    expect(spawnErrorMessage(raw('something-new'))).toEqual({ key: 'worktree.error.raw', params: { detail: raw('something-new') } })
    // Only a refusal that names an account offers the setup, for that account
    expect(sandboxSetupAccountOf(raw('windows-setup codex acc_7f3'))).toBe('acc_7f3')
    expect(sandboxSetupAccountOf(raw('path-unsafe'))).toBeNull()
    expect(sandboxSetupAccountOf('ENFORCE_UNAVAILABLE: codex-daemon')).toBeNull()
    // Task 6 fix round 1: Codex could not be asked. Its own words, and no setup offered: setting up would not help
    expect(spawnErrorMessage(raw('windows-check-failed codex acc_7f3'))).toEqual({ key: 'session.spawn.sandbox.windowsCheckFailed' })
    expect(sandboxSetupAccountOf(raw('windows-check-failed codex acc_7f3'))).toBeNull()
    // Task 7 fix round 1: a Claude whose version cannot be read or that is not there, and settings that could not be
    // written, each in its own words
    expect(spawnErrorMessage(raw('cli-version-unknown claude'))).toEqual({ key: 'session.spawn.sandbox.cliVersionUnknown', params: { cli: 'Claude Code' } })
    expect(spawnErrorMessage(raw('cli-missing claude'))).toEqual({ key: 'session.spawn.sandbox.cliMissing', params: { cli: 'Claude Code' } })
    expect(spawnErrorMessage(raw('settings-write-failed'))).toEqual({ key: 'session.spawn.sandbox.settingsWriteFailed' })
    expect(sandboxSetupAccountOf(raw('cli-missing claude'))).toBeNull()
  })

  // Task 6 fix round 1: the account id is an id's characters only, whatever quoting or JSON the error was carried in
  it('reads the account id out of quotes and JSON around the refusal', () => {
    expect(sandboxSetupAccountOf('{"error":"SANDBOX_UNAVAILABLE: windows-setup codex acc_7f3-x"}')).toBe('acc_7f3-x')
    expect(sandboxSetupAccountOf("Error: 'SANDBOX_UNAVAILABLE: windows-setup codex acc_1'.")).toBe('acc_1')
    expect(spawnErrorMessage('{"error":"SANDBOX_UNAVAILABLE: windows-setup codex acc_2"}')).toEqual({
      key: 'session.spawn.sandbox.windowsSetup',
      params: { accountId: 'acc_2' }
    })
  })

  // After 설정하기: the toast says it was set up, or shows what Codex said, on one line
  it('a setup that worked says so, and one that did not shows Codex’s output in one line', () => {
    expect(sandboxSetupOutcome({ ok: true, body: { ok: true, out: 'done' } })).toEqual({ ok: true })
    expect(sandboxSetupOutcome({ ok: true, body: { ok: false, out: 'Error: the elevation\r\n  was cancelled\n' } })).toEqual({
      ok: false,
      line: 'Error: the elevation was cancelled'
    })
    // The Host could not be asked, or refused: its sentence
    expect(sandboxSetupOutcome({ ok: false, code: 'HOST_NOT_RUNNING', message: 'the Host is not running' })).toEqual({ ok: false, line: 'the Host is not running' })
    const long = sandboxSetupOutcome({ ok: true, body: { ok: false, out: 'x'.repeat(1000) } })
    expect(long.ok === false && long.line?.length).toBe(300)
    // Codex said nothing: no line of its own, so the toast says it in the app's words (session.spawn.sandbox.setUpFailed)
    expect(sandboxSetupOutcome({ ok: true, body: { ok: false, out: '' } })).toEqual({ ok: false, line: null })
    expect(sandboxSetupOutcome({ ok: true, body: { ok: false, out: ' \n ' } })).toEqual({ ok: false, line: null })
  })

  // S5 Task 11: an ACP agent session's start. Enforce and a sandboxed caller never start one (ACP is no OS sandbox), and
  // an agent that needs a sign-in is named, in the app's words rather than the Host's English sentence
  // Hermes (spec 2026-12-19): a profile whose approvals are off is not opened in a chat that asks; the person is told why
  it('words HERMES_ASKS_NEVER with the account, and what to do about it', () => {
    const body = { error: "work's profile never asks before a dangerous command (approvals.mode: off), so it does not open in a chat that asks", code: 'HERMES_ASKS_NEVER', agent: '회사' }
    expect(acpStartRefusalMessage({ status: 424, body })).toEqual({ key: 'session.spawn.hermesAsksNever', params: { agent: '회사' } })
    expect(translate('ko', 'session.spawn.hermesAsksNever', { agent: '회사' })).toBe(
      '회사의 Hermes 프로필은 위험한 명령도 묻지 않게 되어 있어(approvals.mode: off) 묻고 실행하는 대화로 열지 않습니다. 권한 확인 없이 실행으로 열거나, 그 프로필의 config.yaml 에서 approvals.mode 를 smart 나 manual 로 바꾸세요.'
    )
  })

  it('words ENFORCE_UNAVAILABLE: acp-agent, SANDBOX_UNAVAILABLE: acp-agent and AUTH_REQUIRED with the agent name', () => {
    expect(spawnErrorMessage('ENFORCE_UNAVAILABLE: acp-agent')).toEqual({ key: 'session.spawn.enforce.acpAgent' })
    expect(spawnErrorMessage('{"error":"ENFORCE_UNAVAILABLE: acp-agent"}')).toEqual({ key: 'session.spawn.enforce.acpAgent' })
    expect(spawnErrorMessage('SANDBOX_UNAVAILABLE: acp-agent')).toEqual({ key: 'session.spawn.sandbox.acpAgent' })
    expect(spawnErrorMessage("Error: 'SANDBOX_UNAVAILABLE: acp-agent'.")).toEqual({ key: 'session.spawn.sandbox.acpAgent' })
    // The Host's answers to sessions-create --agent and sessions-resume (command.ts acpStartRefusal)
    expect(acpStartRefusalMessage({ status: 409, body: { error: 'ENFORCE_UNAVAILABLE: acp-agent', code: 'ENFORCE_UNAVAILABLE' } })).toEqual({
      key: 'session.spawn.enforce.acpAgent'
    })
    expect(acpStartRefusalMessage({ status: 409, body: { error: 'SANDBOX_UNAVAILABLE: acp-agent', code: 'SANDBOX_UNAVAILABLE' } })).toEqual({
      key: 'session.spawn.sandbox.acpAgent'
    })
    const signIn = { error: 'Gemini CLI needs you to sign in. Run its command in a terminal, sign in, then try again.', code: 'AUTH_REQUIRED', agent: 'Gemini CLI' }
    expect(acpStartRefusalMessage({ status: 424, body: signIn })).toEqual({ key: 'session.spawn.signIn', params: { agent: 'Gemini CLI' } })
    // `agy` in a terminal signs in the PC's, so an Antigravity account is sent to a session of its own
    for (const agentId of ['google-antigravity', 'github-copilot-cli']) expect(acpStartRefusalMessage({ status: 424, body: { ...signIn, agent: '회사', agentId } })).toEqual({ key: 'session.spawn.signInSession', params: { agent: '회사' } })
    // A DeepSeek account signs in with dsh web, in the tab its row in Accounts opens
    expect(acpStartRefusalMessage({ status: 424, body: { ...signIn, agent: '개인', agentId: 'deepseek-harness' } })).toEqual({ key: 'session.spawn.signInDeepSeek', params: { agent: '개인' } })
    expect(translate('ko', 'session.spawn.signInDeepSeek', { agent: '개인' })).toBe('개인에 로그인해야 합니다. 설정 › 계정에서 이 계정의 dsh web 으로 로그인을 누르고, 열린 탭에서 로그인한 뒤 다시 시도하세요.')
    // A Hermes account picks its provider and model with hermes model, in the tab its row in Accounts opens
    expect(acpStartRefusalMessage({ status: 424, body: { ...signIn, agent: '업무', agentId: 'hermes-agent' } })).toEqual({ key: 'session.spawn.signInHermes', params: { agent: '업무' } })
    expect(translate('ko', 'session.spawn.signInHermes', { agent: '업무' })).toBe('업무에 로그인해야 합니다. 설정 › 계정에서 이 계정의 hermes model 로 로그인을 누르고, 열린 탭에서 공급자와 모델을 고른 뒤 다시 시도하세요.')
    // Another start failure keeps its code and the agent's name; the Host's own words are not shown
    expect(acpStartRefusalMessage({ status: 424, body: { error: 'spawn agy ENOENT', code: 'NOT_INSTALLED', agent: 'Google Antigravity' } })).toEqual({
      key: 'session.spawn.agentFailed',
      params: { agent: 'Google Antigravity', code: 'NOT_INSTALLED' }
    })
    expect(acpStartRefusalMessage({ status: 400, body: { error: 'CWD_MISSING: D:\\gone does not exist', code: 'CWD_MISSING' } })).toEqual({
      key: 'session.spawn.cwdMissing',
      params: { path: 'D:\\gone' }
    })
    // Measured (Copilot CLI 1.0.128, signed in as a user GitHub gives no Copilot): UNKNOWN says nothing, and the agent said why
    expect(acpStartRefusalMessage({ status: 424, body: { error: '403 "unauthorized: not authorized to use this Copilot feature\\n"', code: 'UNKNOWN', agent: '회사' } })).toEqual({
      key: 'session.spawn.agentFailedWhy',
      params: { agent: '회사', reason: '403 "unauthorized: not authorized to use this Copilot feature"' }
    })
    const long = acpStartRefusalMessage({ status: 424, body: { error: `first\nsecond ${'x'.repeat(900)}`, code: 'UNKNOWN', agent: 'OpenCode' } })
    expect(String(long?.params?.reason)).toMatch(/^first second x+…$/)
    expect(String(long?.params?.reason).length).toBe(301)
    for (const error of ['', ' \n', undefined])
      expect(acpStartRefusalMessage({ status: 424, body: { error, code: 'UNKNOWN', agent: 'OpenCode' } })).toEqual({ key: 'session.spawn.agentFailed', params: { agent: 'OpenCode', code: 'UNKNOWN' } })
    // Anything else is not a start's refusal: the caller words it
    expect(acpStartRefusalMessage({ status: 409, body: { error: 'session acp_x is running' } })).toBeNull()
    expect(acpStartRefusalMessage({ status: 424, body: { error: 'x' } })).toBeNull()
  })

  // S5b Task 9, carried from Task 7's review: an agent terminal session (Antigravity, OpenCode) is refused under Enforce and
  // from a sandboxed caller with codes of its own, and its start and resume have three refusals of their own
  it('words ENFORCE_UNAVAILABLE: agent-terminal and SANDBOX_UNAVAILABLE: agent-terminal', () => {
    expect(spawnErrorMessage('ENFORCE_UNAVAILABLE: agent-terminal')).toEqual({ key: 'session.spawn.enforce.agentTerminal' })
    expect(spawnErrorMessage('SANDBOX_UNAVAILABLE: agent-terminal')).toEqual({ key: 'session.spawn.sandbox.agentTerminal' })
    expect(spawnErrorMessage("Error: 'SANDBOX_UNAVAILABLE: agent-terminal'.")).toEqual({ key: 'session.spawn.sandbox.agentTerminal' })
    expect(acpStartRefusalMessage({ status: 409, body: { error: 'ENFORCE_UNAVAILABLE: agent-terminal', code: 'ENFORCE_UNAVAILABLE' } })).toEqual({
      key: 'session.spawn.enforce.agentTerminal'
    })
    expect(acpStartRefusalMessage({ status: 409, body: { error: 'SANDBOX_UNAVAILABLE: agent-terminal', code: 'SANDBOX_UNAVAILABLE' } })).toEqual({
      key: 'session.spawn.sandbox.agentTerminal'
    })
    // The ACP agent's own words are unchanged
    expect(spawnErrorMessage('SANDBOX_UNAVAILABLE: acp-agent')).toEqual({ key: 'session.spawn.sandbox.acpAgent' })
  })

  it('words why a DeepSeek terminal is not opened: no dsh-tui beside its dsh, or Windows, where it would not ask', () => {
    expect(agentTerminalCodeMessage({ status: 400, body: { code: 'DSH_TUI_MISSING', agent: 'DeepSeek work' } }, 'x')).toEqual({ key: 'agentTerminal.dshTuiMissing' })
    expect(agentTerminalCodeMessage({ status: 400, body: { code: 'DSH_TUI_ASKS_NEVER', agent: 'DeepSeek work' } }, 'x')).toEqual({ key: 'agentTerminal.dshTuiAsksNever' })
  })

  it('words UNSUPPORTED_AGENT, NO_CONVERSATION and BUSY with the agent’s name, and nothing else', () => {
    expect(agentTerminalCodeMessage({ status: 400, body: { error: 'Gemini CLI does not open in a terminal', code: 'UNSUPPORTED_AGENT' } }, 'Gemini CLI')).toEqual({
      key: 'agentTerminal.unsupportedAgent',
      params: { agent: 'Gemini CLI' }
    })
    expect(agentTerminalCodeMessage({ status: 409, body: { code: 'NO_CONVERSATION' } }, 'OpenCode')).toEqual({ key: 'agentTerminal.noConversation', params: { agent: 'OpenCode' } })
    expect(agentTerminalCodeMessage({ status: 409, body: { code: 'BUSY' } }, 'OpenCode')).toEqual({ key: 'agentTerminal.busy' })
    // The name the Host gave wins over the one the tab knows
    expect(agentTerminalCodeMessage({ status: 409, body: { code: 'NO_CONVERSATION', agent: 'Antigravity' } }, 'x')).toEqual({ key: 'agentTerminal.noConversation', params: { agent: 'Antigravity' } })
    expect(agentTerminalCodeMessage({ status: 409, body: { code: 'ENFORCE_UNAVAILABLE' } }, 'x')).toBeNull()
    expect(agentTerminalCodeMessage({ status: 409, body: { error: 'x' } }, 'x')).toBeNull()
    expect(agentTerminalCodeMessage({ status: 409, body: null }, 'x')).toBeNull()
  })

  it('응답하지 않는 폴더(CWD_UNREACHABLE)도 경로와 함께 말한다', () => {
    expect(spawnErrorMessage('Error: CWD_UNREACHABLE: folder not reachable: \\\\nas\\share')).toEqual({
      key: 'session.spawn.cwdUnreachable',
      params: { path: '\\\\nas\\share' }
    })
  })

  // 2026-10-07: a conversation sent to the Claude background closed its tab with exit 1 on resume.
  it('says a Claude background session holds the conversation, and whether it is working', () => {
    expect(
      spawnErrorMessage("Error invoking remote method 'sessions.spawn': Error: CLAUDE_IN_BACKGROUND: busy")
    ).toEqual({ key: 'session.spawn.inBackgroundBusy' })
    expect(spawnErrorMessage('Error: CLAUDE_IN_BACKGROUND: idle')).toEqual({ key: 'session.spawn.inBackground' })
  })

  it('그 밖의 오류는 worktree 오류 해석에 맡긴다', () => {
    expect(spawnErrorMessage("Error invoking remote method 'worktrees.create': Error: NO_BASE: x")).toEqual({
      key: 'worktree.error.noBase'
    })
  })
})

// Release step 7, Task 6: a continue in another Claude or Codex account from History (main's continueSpawn, Task 5) that
// started nothing says why in the toast every failed start uses
describe('spawnErrorMessage for a continue from History', () => {
  const raw = (rest: string): string => `Error invoking remote method 'sessions.spawn': Error: ${rest}`
  it('says there was nothing of the conversation to carry, the row is gone, or the memo could not be handed to Codex', () => {
    expect(spawnErrorMessage(raw('NO_CONVERSATION: nothing of that conversation could be read, so nothing was started'))).toEqual({ key: 'session.resume.nothingToCarry' })
    expect(spawnErrorMessage(raw('NOT_FOUND: that conversation is no longer in the history, so nothing was started'))).toEqual({ key: 'session.resume.entryGone' })
    expect(
      spawnErrorMessage(raw('POINTER_MANGLED: refused, the briefing pointer would be mangled by the argv sanitizer (the tab-resume folder path contains " & | < > ^ % or a double space), so nothing was started'))
    ).toEqual({ key: 'session.resume.pointerMangled', params: { agent: 'Codex' } })
  })
  // Task 5 fix round 2: a row whose account is neither registered nor left on disk, so whether it is Claude's or Codex's
  // is not known; never said as a row the history no longer has
  it('says a conversation whose kind is not known in words of its own', () => {
    expect(
      spawnErrorMessage(raw("PROVIDER_UNKNOWN: it is not known whether that conversation is Claude's or Codex's, so nothing was started"))
    ).toEqual({ key: 'session.resume.providerUnknown' })
  })
  it('leaves another code that ends in the same words to its own reader', () => {
    expect(spawnErrorMessage(raw('LOCAL_HISTORY_NOT_FOUND: history entry not found')).key).not.toBe('session.resume.entryGone')
    expect(spawnErrorMessage(raw('WORKTREE_NO_CONVERSATION: x')).key).not.toBe('session.resume.nothingToCarry')
  })
})

describe('agentTerminalCodeMessage agent launch refusals', () => {
  it('words the three refusals of the agent confirmation in a terminal', () => {
    expect(agentTerminalCodeMessage({ status: 409, body: { code: 'AGENT_UNTRUSTED' } }, 'Mine')).toEqual({ key: 'agents.refusal.untrusted', params: { agent: 'Mine' } })
    expect(agentTerminalCodeMessage({ status: 409, body: { code: 'AGENT_SECRET_MISSING', agent: 'A', details: { missing: ['K'] } } }, 'Mine')).toEqual({ key: 'agents.refusal.secretMissing', params: { agent: 'A', names: 'K' } })
    expect(agentTerminalCodeMessage({ status: 424, body: { code: 'AGENT_TRUST_UNAVAILABLE' } }, 'Mine')).toEqual({ key: 'agents.refusal.unavailable', params: { agent: 'Mine' } })
  })
})

// Provider plugin SDK D2: a plugin's agent that wants a sign-in says so in its plugin's terms: the tab its account row
// opens with the command it declares, a session of the account's own, or, with no accounts, the PC's own sign-in
describe('acpStartRefusalMessage for a plugin\u2019s agent that wants a sign-in', () => {
  const ACCOUNT_DECL = (signIn: Record<string, unknown>) => ({ homeEnv: 'MOCK_HOME', pcDir: '.mock', secretFiles: [], secretDirs: [], clearEnv: [], signIn })
  const declare = (): void =>
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [
      { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] }, account: ACCOUNT_DECL({ in: 'terminal', args: ['login'] }) },
      { id: 'web', name: 'Web Agent', publisher: 'Acme', command: 'web-agent', roles: ['interactive'], acp: { args: ['acp'] }, account: ACCOUNT_DECL({ in: 'session', hint: 'Sign in at the page it opens.' }) },
      { id: 'echo', name: 'Echo Adapter', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } }
    ] } }] }))
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  const signIn = (agentId: string) => ({ status: 424, body: { error: 'x', code: 'AUTH_REQUIRED', agent: '회사', agentId } })
  it('names the agent and the way its plugin declares', () => {
    declare()
    expect(acpStartRefusalMessage(signIn('@acme/mock-agents:mock'))).toEqual({ key: 'session.spawn.signInPlugin', params: { agent: 'Mock Agent', command: 'mock-agent login' } })
    expect(acpStartRefusalMessage(signIn('@acme/mock-agents:web'))).toEqual({ key: 'session.spawn.signInSession', params: { agent: 'Web Agent' } })
    expect(acpStartRefusalMessage(signIn('@acme/mock-agents:echo'))).toEqual({ key: 'session.spawn.signIn', params: { agent: 'Echo Adapter' } })
    expect(translate('ko', 'session.spawn.signInPlugin', { agent: 'Mock Agent', command: 'mock-agent login' })).toBe('Mock Agent에 로그인해야 합니다. 설정 › 계정에서 이 계정의 mock-agent login 명령으로 로그인을 누르고, 열린 탭에서 로그인한 뒤 다시 시도하세요.')
  })
})

// The app check of the provider plugin SDK (Task 14): a chat of an agent whose plugin was removed, started again from its
// history, said "Echo을(를) 시작하지 못했습니다(PLUGIN_AGENT_UNAVAILABLE)"
describe('acpStartRefusalMessage for a plugin\u2019s agent its plugin cannot run now', () => {
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))
  const unavailable = (agentId: string, status = 424) => ({ status, body: { error: 'Echo comes from the plugin astera-echo-adapter, which is not installed', code: 'PLUGIN_AGENT_UNAVAILABLE', agent: 'Echo', agentId } })

  it('says why in the words of its row in Settings \u203a 에이전트 목록', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [] }))
    expect(acpStartRefusalMessage(unavailable('astera-echo-adapter:echo'))).toEqual({ key: 'agentList.orphan.not-installed', params: { plugin: 'astera-echo-adapter' } })
    // A terminal's start is refused as a chat's is
    expect(acpStartRefusalMessage(unavailable('astera-echo-adapter:echo', 409))).toEqual({ key: 'agentList.orphan.not-installed', params: { plugin: 'astera-echo-adapter' } })
  })

  it('says it cannot start now and where to look when this window sees no reason, never the code', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: 'astera-echo-adapter', displayName: 'Echo adapter', enabled: true, status: 'ready', dir: '/p/e', permissions: ['agents.register'], contributes: { agents: [
      { id: 'echo', name: 'Echo', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } }
    ] } }] }))
    const m = acpStartRefusalMessage(unavailable('astera-echo-adapter:echo'))
    expect(m).toEqual({ key: 'session.spawn.pluginAgentUnavailable', params: { agent: 'Echo' } })
    expect(translate('ko', m!.key, m!.params)).toBe('플러그인이 지금 Echo 에이전트를 시작할 수 없습니다. 설정 › 에이전트 목록에서 이유를 확인하세요.')
  })
})
