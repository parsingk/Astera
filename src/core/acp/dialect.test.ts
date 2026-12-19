import { afterEach, describe, it, expect } from 'vitest'
import type { AcpConfigOption } from './connection'
import { dialectOf, heldBack, shownCommands, shownOptions, withheldCommandIn } from './dialect'
import { agentDialectOf } from './dialect'
import { declaredAgentsOf, setDeclaredAgents } from '../agents/declared'

const copilot = dialectOf('copilot')!
const MODE = 'https://agentclientprotocol.com/protocol/session-modes#'
const select = (id: string, currentValue: string, values: string[]): AcpConfigOption => ({ id, name: id, type: 'select', currentValue, options: values.map((value) => ({ value, name: value })) })
const mode = (now: string): AcpConfigOption => select('mode', MODE + now, [`${MODE}agent`, `${MODE}plan`, `${MODE}autopilot`])
const allowAll = (now: string): AcpConfigOption => select('allow_all', now, ['off', 'auto', 'on'])
const MODEL = select('model', 'a', ['a', 'b'])

describe('the Copilot dialect', () => {
  it('is Copilot\'s alone', () => {
    expect(dialectOf('opencode')).toBeUndefined()
    expect(dialectOf(null)).toBeUndefined()
  })

  it('shows neither the approvals option nor the mode that turns approvals on', () => {
    const shown = shownOptions(copilot, [mode('agent'), MODEL, allowAll('off')])
    expect(shown.map((o) => o.id)).toEqual(['mode', 'model'])
    expect(shown[0].options?.map((o) => o.value)).toEqual([`${MODE}agent`, `${MODE}plan`])
    expect(shown[1]).toEqual(MODEL)
  })

  it('puts back what would approve by itself, and nothing else', () => {
    expect(heldBack(copilot, [mode('agent'), MODEL, allowAll('off')])).toEqual([])
    expect(heldBack(copilot, [mode('plan')])).toEqual([])
    expect(heldBack(copilot, [mode('autopilot'), allowAll('on')])).toEqual([{ id: 'mode', value: `${MODE}agent` }, { id: 'allow_all', value: 'off' }])
    expect(heldBack(copilot, [allowAll('auto')])).toEqual([{ id: 'allow_all', value: 'off' }])
    // A value this build does not know may approve by itself too
    expect(heldBack(copilot, [allowAll('always')])).toEqual([{ id: 'allow_all', value: 'off' }])
  })

  it('leaves the commands that turn approvals on out of the list', () => {
    const c = (name: string): { name: string; description: string } => ({ name, description: '' })
    expect(shownCommands(copilot, [c('allow-all'), c('compact'), c('permissions'), c('autopilot')]).map((x) => x.name)).toEqual(['compact'])
  })

  it('reads such a command however it is typed, an alias the list leaves out included', () => {
    for (const text of ['/allow-all', '/allow-all on', '  /ALLOW-ALL on', '/yolo', '/permissions allow-all', '/autopilot\nfix it', '/goal fix it']) expect(withheldCommandIn(copilot, text)).toMatch(/^\/(allow-all|yolo|permissions|autopilot|goal)$/)
    for (const text of ['/compact', 'what does /allow-all do?', '/allow-all-the-things', 'allow-all', '']) expect(withheldCommandIn(copilot, text)).toBeNull()
    expect(withheldCommandIn(undefined, '/allow-all')).toBeNull()
  })

  it('reads a command that exited with a code other than 0 as failed', () => {
    const done = (exitCode: number): Record<string, unknown> & { sessionUpdate: string } => ({
      sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed',
      rawOutput: { content: `boom\n<shellId: 0 completed with exit code ${exitCode}>`, contents: [{ type: 'shell_exit', shellId: '0', exitCode, cwd: 'x', outputPreview: 'boom\n' }] }
    })
    expect(copilot.update!(done(3)).status).toBe('failed')
    expect(copilot.update!(done(0))).toEqual(done(0))
    const other = { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed', rawOutput: { content: 'No files matched' } }
    expect(copilot.update!(other)).toEqual(other)
  })
})

const ALLOW = { optionId: 'approve_once', name: 'Approve once', kind: 'allow_once' }
const REJECT = { optionId: 'reject', name: 'Reject', kind: 'reject_once' }
const title = (p: Record<string, unknown>): unknown => (p.toolCall as Record<string, unknown>).title

// What follows is what Grok Build 1.0.112 and 2.0.21, Kimi Code 2.10.1, Qwen Code 0.30.5 and Pi 1.10.0 (through pi-acp 0.0.36) sent on 2026-12-17
describe('the Grok Build dialect', () => {
  const grok = dialectOf('grok')!
  it('takes none of the commands that turn approvals on', () => {
    for (const text of ['/always-approve', '/auto-review', '/auto', '/yolo']) expect(withheldCommandIn(grok, text), text).toBe(text)
    expect(withheldCommandIn(grok, '/compact')).toBeNull()
  })
  it('reads a command that exited with a code other than 0 as failed', () => {
    const done = (exit_code: number): Record<string, unknown> & { sessionUpdate: string } => ({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed', rawOutput: { type: 'Bash', exit_code, command: 'x' } })
    expect(grok.update!(done(1)).status).toBe('failed')
    expect(grok.update!(done(0))).toEqual(done(0))
  })
  // Its other allow_always is kept for the project in Grok's own folder, and the card calls the choice "in this session"
  it('offers for the session only what lasts for the session', () => {
    const lasting = { optionId: 'always-allow', name: "Yes, and don't ask again for bash commands", kind: 'allow_always' }
    const session = { optionId: 'allow-edits-session', name: 'Allow edits', kind: 'allow_always' }
    const p = grok.permission!({ sessionId: 's', toolCall: { title: 'Execute `x`' }, options: [lasting, session, ALLOW, REJECT, { optionId: 'reject-always', kind: 'reject_always' }] })
    expect((p.options as { optionId: string }[]).map((o) => o.optionId)).toEqual(['allow-edits-session', 'approve_once', 'reject', 'reject-always'])
    expect(title(p)).toBe('Execute `x`')
  })
})

describe('the Kimi Code dialect', () => {
  const kimi = dialectOf('kimi')!
  const text = (t: string): unknown => ({ type: 'content', content: { type: 'text', text: t } })
  it('stands on asking or planning, and goes back to asking', () => {
    const m = (now: string): AcpConfigOption => select('mode', now, ['default', 'plan', 'auto', 'yolo'])
    expect(shownOptions(kimi, [m('default')])[0].options?.map((o) => o.value)).toEqual(['default', 'plan'])
    expect(heldBack(kimi, [m('plan')])).toEqual([])
    for (const v of ['auto', 'yolo', 'new-one']) expect(heldBack(kimi, [m(v)]), v).toEqual([{ id: 'mode', value: 'default' }])
    for (const c of ['/auto', '/yolo', '/permission']) expect(withheldCommandIn(kimi, c)).toBe(c)
  })
  it('names what is asked, which its title does not', () => {
    const bash = { toolCallId: '0:1', title: 'Bash', content: [text('mkdir made-dir'), text('Working directory\nF:\\x'), text('Requesting approval to Running: mkdir made-dir')] }
    const p = kimi.permission!({ sessionId: 's', options: [ALLOW, { optionId: 'approve_always', kind: 'allow_always' }, REJECT], toolCall: bash })
    expect(p.toolCall).toMatchObject({ toolCallId: '0:1', title: 'mkdir made-dir', kind: 'execute' })
    expect(p.options).toHaveLength(3)
    expect(kimi.permission!({ toolCall: { title: 'Write', content: [text('Requesting approval to Writing note.txt')] }, options: [] }).toolCall).toMatchObject({ title: 'Writing note.txt', kind: 'edit' })
    const bare = { toolCall: { title: 'Agent' }, options: [] }
    expect(kimi.permission!(bare)).toEqual(bare)
    expect(kimi.permission!({ options: [] })).toEqual({ options: [] })
  })
  it('calls a command by itself in its row too, refused or run', () => {
    const asked = kimi.update!({ sessionUpdate: 'tool_call', toolCallId: '0:1', title: 'Bash', kind: 'execute', status: 'pending', content: [text('{"command":"mkdir made-dir","description":"run it"}')] })
    expect(asked.title).toBe('mkdir made-dir')
    expect(kimi.update!({ sessionUpdate: 'tool_call_update', toolCallId: '0:1', title: 'Running: mkdir made-dir', kind: 'execute' }).title).toBe('mkdir made-dir')
    const write = { sessionUpdate: 'tool_call', toolCallId: '0:2', title: 'Write', kind: 'edit', content: [text('{"path":"a"}')] }
    expect(kimi.update!(write)).toEqual(write)
    const broken = { sessionUpdate: 'tool_call', toolCallId: '0:3', title: 'Bash', kind: 'execute', content: [text('{"comm')] }
    expect(kimi.update!(broken)).toEqual(broken)
  })
})

describe('the Qwen Code dialect', () => {
  const qwen = dialectOf('qwen')!
  it('stands on asking or planning, and goes back to asking', () => {
    const m = (now: string): AcpConfigOption => select('mode', now, ['plan', 'default', 'auto-edit', 'auto', 'yolo'])
    expect(shownOptions(qwen, [m('default')])[0].options?.map((o) => o.value)).toEqual(['plan', 'default'])
    for (const v of ['auto', 'auto-edit', 'yolo']) expect(heldBack(qwen, [m(v)]), v).toEqual([{ id: 'mode', value: 'default' }])
  })
  it('takes neither the command that sets the mode nor those that start another conversation in the place of this one', () => {
    for (const c of ['/approval-mode', '/clear', '/reset', '/new']) expect(withheldCommandIn(qwen, `${c} x`)).toBe(c)
    expect(shownCommands(qwen, [{ name: 'clear' }, { name: 'compress' }])).toEqual([{ name: 'compress' }])
  })
  it('offers no rule that outlives the session, which is all its allow_always are', () => {
    const p = qwen.permission!({ toolCall: { title: 'node -e 1 (run it)' }, options: [{ optionId: 'proceed_always_project', kind: 'allow_always' }, { optionId: 'proceed_always_user', kind: 'allow_always' }, ALLOW, REJECT] })
    expect(p.options).toEqual([ALLOW, REJECT])
  })
  it('reads a command that exited with a code other than 0 as failed', () => {
    const done = (exitCode: number | null): Record<string, unknown> & { sessionUpdate: string } => ({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed', rawOutput: { type: 'shell_result', version: 1, exitCode, text: 'x' } })
    expect(qwen.update!(done(3)).status).toBe('failed')
    for (const ok of [0, null]) expect(qwen.update!(done(ok))).toEqual(done(ok))
  })
})

describe('the Pi dialect', () => {
  const pi = dialectOf('pi')!
  /** A question of Astera's own extension, as pi-acp hands it on. */
  const asked = (what: unknown): Record<string, unknown> => ({
    sessionId: 's',
    toolCall: { toolCallId: 'pi-ui-1', title: `astera-ask ${JSON.stringify(what)}`, kind: 'other', status: 'pending' },
    options: [{ optionId: 'choice-0', name: 'Allow', kind: 'allow_once' }, { optionId: 'choice-1', name: 'Allow for this session', kind: 'allow_once' }, { optionId: 'choice-2', name: 'Reject', kind: 'reject_once' }]
  })
  it('reads what is asked about, and which choice is for the session', () => {
    const p = pi.permission!(asked({ id: 'call_1', tool: 'bash', what: 'mkdir made-dir' }))
    expect(p.toolCall).toEqual({ toolCallId: 'call_1', title: 'mkdir made-dir', kind: 'execute' })
    expect((p.options as { kind: string }[]).map((o) => o.kind)).toEqual(['allow_once', 'allow_always', 'reject_once'])
    expect(pi.permission!(asked({ id: 'c', tool: 'write', what: 'note.txt' })).toolCall).toEqual({ toolCallId: 'c', title: 'write note.txt', kind: 'edit' })
    expect(pi.permission!(asked({ id: 'c', tool: 'deploy', what: '{"to":"prod"}' })).toolCall).toEqual({ toolCallId: 'c', title: 'deploy {"to":"prod"}', kind: 'other' })
  })
  it('leaves a question of another extension as it is', () => {
    for (const t of ['Deploy now?', 'astera-ask {broken', 'astera-ask []']) {
      const p = { toolCall: { toolCallId: 'pi-ui-2', title: t, kind: 'other' }, options: [{ optionId: 'choice-0', name: 'Allow for this session', kind: 'allow_once' }] }
      expect(pi.permission!(p)).toEqual(p)
    }
  })
})

// DeepSeek Harness 0.3.0-rc.2 titles a tool call by the tool's name and calls every kind `other` (measured 2026-12-18); the
// tools and their inputs are those of its tool catalog
describe('the DeepSeek Harness dialect', () => {
  const dsh = dialectOf('deepseek-harness')!
  const call = (title: string, rawInput: Record<string, unknown>) => dsh.update!({ sessionUpdate: 'tool_call', toolCallId: 'c', title, kind: 'other', status: 'in_progress', rawInput })

  it('holds nothing back: its mode is set when it starts', () => {
    expect(dsh.held).toEqual([])
    expect(dsh.withheldCommands).toEqual([])
  })
  it('names a command by its text, a file by its path and a search by its pattern', () => {
    expect(call('pwsh', { command: 'Set-Content -Path e.txt -Value x', description: 'run it' })).toMatchObject({ title: 'Set-Content -Path e.txt -Value x', kind: 'execute' })
    expect(call('bash', { command: 'git status --short' })).toMatchObject({ title: 'git status --short', kind: 'execute' })
    for (const tool of ['write', 'edit']) expect(call(tool, { file_path: 'b.txt', content: 'x' }), tool).toMatchObject({ title: 'b.txt', kind: 'edit', locations: [{ path: 'b.txt' }] })
    expect(call('read', { file_path: 'a.txt' })).toMatchObject({ title: 'a.txt', kind: 'read', locations: [{ path: 'a.txt' }] })
    for (const tool of ['grep', 'glob']) expect(call(tool, { pattern: 'TODO', path: 'src' }), tool).toMatchObject({ title: 'TODO', kind: 'search' })
    expect(call('web_fetch', { url: 'https://example.com' })).toMatchObject({ title: 'https://example.com', kind: 'fetch' })
    expect(call('apply_patch', { input: '*** Begin Patch' })).toMatchObject({ title: 'apply_patch', kind: 'edit' })
  })
  it('adds the reason it gave for asking more than the sandbox allows', () => {
    expect(call('pwsh', { command: 'Set-Content -Path f.txt -Value x', sandbox_permissions: 'danger-full-access', justification: 'The sandbox blocked this.' }).title).toBe('Set-Content -Path f.txt -Value x: The sandbox blocked this.')
  })
  it('leaves a tool it does not know, a title that is already words, and every other update as they are', () => {
    const other = { sessionUpdate: 'tool_call', toolCallId: 'c', title: 'todo_write', kind: 'other', status: 'in_progress', rawInput: { todos: [] } }
    expect(dsh.update!(other)).toEqual(other)
    const done = { sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed' }
    expect(dsh.update!(done)).toEqual(done)
    const chunk = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'pwsh' } }
    expect(dsh.update!(chunk)).toEqual(chunk)
  })
  it('reads a missing key as a sign-in, and a limit as none', () => {
    expect(dsh.signIn!.test('Internal error: turn failed: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY through the credentials service')).toBe(true)
    expect(dsh.signIn!.test('Internal error: turn failed: 429: {"message":"You have exceeded your usage limit."}')).toBe(false)
  })
})

// Measured on Hermes Agent 1.0.7 in the test folder (2026-12-18): a command's result is markdown, its exit code inside
describe('the Hermes Agent dialect', () => {
  const hermes = dialectOf('hermes')!
  const result = (text: string) => ({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', kind: 'execute', status: 'completed', content: [{ type: 'content', content: { type: 'text', text } }] })

  it('calls a command that exited with another code than 0 failed, and leaves its words', () => {
    const failed = result('terminal result\n- **output:** nope\n- **exit_code:** 1')
    expect(hermes.update!(failed)).toEqual({ ...failed, status: 'failed' })
    const approved = result('terminal result\n- **exit_code:** 2\n- **approval:** Command required approval (recursive delete) and was approved by the user.')
    expect(hermes.update!(approved).status).toBe('failed')
  })
  it('leaves a command that exited 0, a result whose output names an exit code too, and every other update', () => {
    const ok = result('terminal result\n- **output:** marker=chatA\n- **exit_code:** 0')
    expect(hermes.update!(ok)).toEqual(ok)
    const twice = result('terminal result\n- **output:** a\n- **exit_code:** 1\n- **exit_code:** 0')
    expect(hermes.update!(twice)).toEqual(twice)
    const notTerminal = result('write_file result\n- **exit_code:** 1')
    expect(hermes.update!(notTerminal)).toEqual(notTerminal)
    const running = { ...result('terminal result\n- **exit_code:** 1'), status: 'in_progress' }
    expect(hermes.update!(running)).toEqual(running)
  })
  it('asks before every edit: the edit policy stays ask, and the chat offers no choice of it', () => {
    const policy = select('edit_approval_policy', 'workspace_session', ['ask', 'workspace_session', 'session'])
    expect(heldBack(hermes, [policy, MODEL])).toEqual([{ id: 'edit_approval_policy', value: 'ask' }])
    expect(heldBack(hermes, [{ ...policy, currentValue: 'ask' }])).toEqual([])
    expect(shownOptions(hermes, [policy, MODEL])).toEqual([MODEL])
  })
  it('withholds the commands that stop it asking or put another conversation in its place, and keeps /compress', () => {
    for (const c of ['/yolo', '/approvals off', '/reset', '/new', '/clear']) expect(withheldCommandIn(hermes, c), c).toBe(c.split(' ')[0])
    expect(withheldCommandIn(hermes, '/compress')).toBeNull()
  })
  it('reads both of its sign-in words as a sign-in, and a limit as none', () => {
    expect(hermes.signIn!.test("⚠️ Profile 'p2' has no model provider set. Provider selection is per profile: run `hermes -p p2 model` or set model.provider in ~/AppData/Local/hermes/profiles/p2/config.yaml.")).toBe(true)
    expect(hermes.signIn!.test('⚠️ Hermes is not connected to any AI provider yet. Run `hermes model` to choose one.')).toBe(true)
    expect(hermes.signIn!.test('custom rate-limited every one of 3 attempts — its usage limit resets in ~3h.\n\nProvider said: HTTP 429: You have exceeded your usage limit.')).toBe(false)
  })
  it('waits three minutes for its gateway to open a chat, and gives it time to close by itself', () => {
    expect(hermes.openMs).toBe(180_000)
    expect(hermes.closeGraceMs).toBeGreaterThan(0)
  })
  it('waits for a cancel well past the 3 s it takes when idle', () => {
    expect(hermes.cancelMs).toBe(15_000)
  })
  it('says it gives a chat its MCP servers 5 s to answer', () => {
    expect(hermes.mcpConnectMs).toBe(5_000)
  })
})

const DECLARED_ROW = (agents: unknown[], over: Record<string, unknown> = {}) => ({
  id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: 'C:\\Users\\\ud64d \uae38\ub3d9\\p\\installed\\@acme+mock-agents',
  permissions: ['agents.register'], contributes: { agents }, ...over
})
const MOCK_DECL = { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive', 'worker', 'reviewer'], acp: { args: ['acp'] }, version: { args: ['--version'], min: '1.2.0' } }
const ECHO_DECL = { id: 'echo', name: 'Echo', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: ['--x'] } }

// Provider plugin SDK §7: a declared agent's dialect is data only, its sign-in phrases matched as plain words
describe('agentDialectOf', () => {
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))
  it('gives a declared agent its waits and its sign-in phrases, escaped, and a built-in one its preset dialect', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [DECLARED_ROW([{ ...MOCK_DECL, acp: { args: ['acp'], openMs: 90000, cancelMs: 20000, signIn: ['not signed in', 'run (login)+'] } }])] }))
    const d = agentDialectOf({ command: '', args: [], plugin: '@acme/mock-agents:mock' })!
    expect(d).toMatchObject({ held: [], withheldCommands: [], openMs: 90000, cancelMs: 20000 })
    expect(d).not.toHaveProperty('closeGraceMs')
    expect(d.signIn?.test('Error: Not Signed In')).toBe(true)
    expect(d.signIn?.test('please run (login)+ first')).toBe(true)
    expect(d.signIn?.test('run loginloginlogin')).toBe(false)
    expect(agentDialectOf({ command: 'hermes', args: ['acp'], preset: 'hermes' })).toBe(dialectOf('hermes'))
    expect(agentDialectOf({ command: 'my-agent', args: [] })).toBeUndefined()
    expect(agentDialectOf({ command: '', args: [], plugin: '@acme/gone:mock' })).toBeUndefined()
  })
})
