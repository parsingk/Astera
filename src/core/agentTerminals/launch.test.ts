import { describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { REVIEWER_PRESETS, type ExternalReviewer } from '../settings/externalReviewers'
import { captureCommand } from '../sessions/statusline'
import { AGY_CAPTURE_SCRIPT, AGY_STATUS_FIELDS, opencodeMajor, terminalLaunchOf, type TerminalLaunch } from './launch'
import { OPENCODE_STATUS_PLUGIN } from './opencodePlugin'

const reviewer = (key: string): ExternalReviewer => {
  const p = REVIEWER_PRESETS.find((x) => x.key === key)!
  return { id: 'ext_00000001', name: p.name, command: p.command, args: p.args, preset: p.key }
}
const dir = path.join(os.tmpdir(), 'sess')
const base = {
  sessionDir: dir,
  nodePath: 'node',
  captureScriptPath: path.join(dir, 'cap.cjs'),
  opencodeConfigDir: path.join(os.tmpdir(), 'shared-oc'),
  ask: false,
  opencodeVersion: null as string | null,
  opencodeSessionId: 'ses_base',
  hostEnv: {},
  platform: 'linux' as NodeJS.Platform
}
const ok = (r: TerminalLaunch | { error: string }): TerminalLaunch => {
  if ('error' in r) throw new Error(r.error)
  return r
}
/** The statusLine command an agy launch's settings file holds. */
const statusLineOf = (l: TerminalLaunch): string => (JSON.parse(l.files[0].content) as { statusLine: { command: string } }).statusLine.command

describe('terminalLaunchOf', () => {
  it('agy launch: args, env and settings file, asking and not asking', () => {
    const l = ok(terminalLaunchOf(reviewer('antigravity'), base))
    expect(l.args).toEqual(['--settings', path.join(dir, 'agy-settings.json')])
    expect(l.env).toEqual({ AGY_CLI_OSC7501: 'on', ASTERA_AGENT_STATUS_OUT: path.join(dir, 'status.json') })
    expect(l.status).toBe('osc7501')
    expect(l.files).toHaveLength(1)
    expect(l.files[0].path).toBe(path.join(dir, 'agy-settings.json'))
    const command = captureCommand('node', base.captureScriptPath)
    expect(JSON.parse(l.files[0].content)).toEqual({ statusLine: { type: 'command', command, stack_with_default: true } })
    const asking = ok(terminalLaunchOf(reviewer('antigravity'), { ...base, ask: true }))
    expect(JSON.parse(asking.files[0].content)).toEqual({ statusLine: { type: 'command', command, stack_with_default: true }, agentMode: '' })
  })

  it("off Windows agy's statusLine is captureCommand's form, as before, and the launch adds no variable for it", () => {
    for (const platform of ['linux', 'darwin'] as const) {
      const nodePath = '/Users/a b/.nvm/versions/node/v24/bin/node'
      const script = '/Users/a b/Library/Application Support/astera/agent-terminals/astera-agy-status.cjs'
      const l = ok(terminalLaunchOf(reviewer('antigravity'), { ...base, platform, nodePath, captureScriptPath: script }))
      expect(statusLineOf(l)).toBe(captureCommand(nodePath, script))
      expect(l.env).toEqual({ AGY_CLI_OSC7501: 'on', ASTERA_AGENT_STATUS_OUT: path.join(dir, 'status.json') })
    }
  })

  // Measured with agy 1.5.28 (S5b Task 11): on Windows agy runs its statusLine through `cmd /C` as one argument, quoted as
  // Go quotes one, so a double quote reaches cmd as \" and a single quote stays literal. No quoting survives: the
  // command holds none, and the paths go through the environment, which agy hands the command
  describe('on Windows', () => {
    const W = String.fromCharCode(92)
    const win = (...parts: string[]): string => parts.join(W)
    const script = win('C:', 'Users', '홍 길동', 'AppData', 'Roaming', 'astera', 'agent-terminals', 'astera-agy-status.cjs')
    const launchOf = (nodePath: string): TerminalLaunch =>
      ok(terminalLaunchOf(reviewer('antigravity'), { ...base, platform: 'win32', nodePath, captureScriptPath: script }))
    const statusEnv = { AGY_CLI_OSC7501: 'on', ASTERA_AGENT_STATUS_OUT: path.join(dir, 'status.json') }

    it('a node at a path runs from its own folder, named by ASTERA_AGY_NODE_DIR, with no quote in the command', () => {
      const folder = win('C:', 'Users', '홍 길동', 'AppData', 'Local', 'astera', 'host-runtime', 'node-24.15.0 (x86)')
      const l = launchOf(win(folder, 'astera-host.exe'))
      const command = statusLineOf(l)
      expect(command).toBe(`cd /d %ASTERA_AGY_NODE_DIR%&&.${W}astera-host.exe -e require(process.env.ASTERA_AGY_CAPTURE)`)
      expect(command).not.toMatch(/["']/)
      expect(l.env).toEqual({ ...statusEnv, ASTERA_AGY_CAPTURE: script, ASTERA_AGY_NODE_DIR: folder })
      // A path written with forward slashes names the same folder, as cmd's cd reads it
      const fwd = launchOf('C:/Program Files/nodejs/node.exe')
      expect(statusLineOf(fwd)).toBe(`cd /d %ASTERA_AGY_NODE_DIR%&&.${W}node.exe -e require(process.env.ASTERA_AGY_CAPTURE)`)
      expect(fwd.env.ASTERA_AGY_NODE_DIR).toBe(win('C:', 'Program Files', 'nodejs'))
    })

    it('a bare node is looked up on PATH, and only the script goes through the environment', () => {
      const l = launchOf('node')
      expect(statusLineOf(l)).toBe('node -e require(process.env.ASTERA_AGY_CAPTURE)')
      expect(l.env).toEqual({ ...statusEnv, ASTERA_AGY_CAPTURE: script })
    })

    it("falls back to the bare node for a path cmd would act on or cannot cd to, and for a program name that is not a plain one", () => {
      for (const nodePath of [
        win('C:', 'a&b', 'node.exe'),
        win('C:', 'a^b', 'node.exe'),
        win('C:', 'a%b', 'node.exe'),
        win('C:', 'a|b', 'node.exe'),
        win('C:', 'a!b', 'node.exe'),
        win('C:', 'tools', 'my node.exe'),
        win('C:', 'tools', '노드.exe'),
        win('', '', 'server', 'share', 'node.exe'),
        win('tools', 'node.exe')
      ]) {
        const l = launchOf(nodePath)
        expect(statusLineOf(l), nodePath).toBe('node -e require(process.env.ASTERA_AGY_CAPTURE)')
        expect(l.env, nodePath).toEqual({ ...statusEnv, ASTERA_AGY_CAPTURE: script })
      }
    })
  })

  it('agy resume adds --conversation <id>', () => {
    const l = ok(terminalLaunchOf(reviewer('antigravity'), { ...base, resume: 'c-1' }))
    expect(l.args).toEqual(['--settings', path.join(dir, 'agy-settings.json'), '--conversation', 'c-1'])
  })

  // An account of its own (agyAccount.ts): its folder is in the registration's ACP args, which a terminal launch ignores otherwise
  it('agy on an account of its own runs on that account\'s folder, a resume too; the PC login names none', () => {
    const own = { ...reviewer('antigravity'), args: ['acp', '--gemini_dir=/h/me/.antigravity-accounts/work'] }
    const settings = path.join(dir, 'agy-settings.json')
    expect(ok(terminalLaunchOf(own, base)).args).toEqual(['--gemini_dir=/h/me/.antigravity-accounts/work', '--settings', settings])
    expect(ok(terminalLaunchOf(own, { ...base, resume: 'c-1' })).args).toEqual(['--gemini_dir=/h/me/.antigravity-accounts/work', '--settings', settings, '--conversation', 'c-1'])
  })

  // Measured on Copilot CLI 1.0.128 and 1.0.106: `--session-id` opens a conversation and starts a new one under that id
  describe('Copilot', () => {
    const ID = '0b6f2c1e-9a4d-4e53-8c1a-7d2f5e9b3a10'
    const facts = { sessionId: ID, signedIn: true, asksByDefault: true }
    const of = (o: Partial<Parameters<typeof terminalLaunchOf>[1]> = {}): TerminalLaunch => ok(terminalLaunchOf(reviewer('copilot'), { ...base, copilot: facts, ...o }))

    it('starts a conversation under an id of Astera\'s, says its state itself and has no file written', () => {
      expect(of()).toEqual({ args: ['--session-id', ID], env: {}, files: [], status: 'osc7501', conversationId: ID })
      expect(of({ ask: true, guideDir: 'G', initialPrompt: 'go' }).args).toEqual(['--session-id', ID, '--add-dir', 'G', '-i', 'go'])
      expect(of({ skipPermissions: true }).args).toEqual(['--session-id', ID, '--allow-all'])
    })

    it('a conversation that ran without asking asks again when the session is to ask', () => {
      expect(of({ ask: true, resume: 'c-1' })).toMatchObject({ args: ['--session-id', 'c-1', '-i', '/permissions default'], conversationId: 'c-1' })
      expect(of({ resume: 'c-1', skipPermissions: true }).args).toEqual(['--session-id', 'c-1', '--allow-all'])
      expect(of({ resume: 'c-1' }).args).toEqual(['--session-id', 'c-1'])
    })

    it('so does every new one; with a first prompt it cannot, and is refused unless its settings ask', () => {
      const copilot = { ...facts, asksByDefault: false }
      for (const c of [facts, copilot]) expect(of({ ask: true, copilot: c }).args).toEqual(['--session-id', ID, '-i', '/permissions default'])
      expect(of({ copilot, initialPrompt: 'go' }).args).toEqual(['--session-id', ID, '-i', 'go'])
      expect(terminalLaunchOf(reviewer('copilot'), { ...base, ask: true, copilot, initialPrompt: 'go' })).toMatchObject({ error: expect.stringContaining('defaultPermissionMode') })
    })

    it('an account nobody signed in to is kept off the PC\'s GitHub sign-in', () => {
      expect(of({ copilot: { ...facts, signedIn: false } }).args).toEqual(['--no-auto-login', '--session-id', ID])
    })
  })

  it('adds the guide folder to an agy session as a workspace folder', () => {
    const l = ok(terminalLaunchOf(reviewer('antigravity'), { ...base, guideDir: 'G' }))
    expect(l.args).toEqual(['--settings', path.join(dir, 'agy-settings.json'), '--add-dir', 'G'])
    const r = ok(terminalLaunchOf(reviewer('antigravity'), { ...base, guideDir: 'G', resume: 'c1' }))
    expect(r.args).toEqual(['--settings', path.join(dir, 'agy-settings.json'), '--add-dir', 'G', '--conversation', 'c1'])
  })

  it('starts agy with no --add-dir when there is no guide folder', () => {
    expect(ok(terminalLaunchOf(reviewer('antigravity'), base)).args).not.toContain('--add-dir')
  })

  it('gives OpenCode no guide argument', () => {
    const plain = ok(terminalLaunchOf(reviewer('opencode'), base))
    const guided = ok(terminalLaunchOf(reviewer('opencode'), { ...base, guideDir: 'G' }))
    expect(guided.args).toEqual(plain.args)
    expect(guided.env).toEqual(plain.env)
  })

  it('opencode launch sets OPENCODE_CONFIG_DIR to the shared folder and lists no plugin file; OPENCODE_PERMISSION only when ask; --session <id> to resume', () => {
    const l = ok(terminalLaunchOf(reviewer('opencode'), base))
    expect(l.args).toEqual([])
    expect(l.status).toBe('plugin')
    expect(l.env).toEqual({ OPENCODE_CONFIG_DIR: base.opencodeConfigDir, ASTERA_AGENT_STATUS_OUT: path.join(dir, 'status.json') })
    expect(l.files).toEqual([])
    const r = ok(terminalLaunchOf(reviewer('opencode'), { ...base, ask: true, resume: 's-9' }))
    expect(r.args).toEqual(['--session', 's-9'])
    expect(r.env.OPENCODE_PERMISSION).toBe('{"edit":"ask","bash":"ask","webfetch":"ask"}')
  })

  it('a user-set OPENCODE_CONFIG_DIR gives status none with a reason and no plugin file', () => {
    const l = ok(terminalLaunchOf(reviewer('opencode'), { ...base, hostEnv: { OPENCODE_CONFIG_DIR: '/mine' } }))
    expect(l.status).toBe('none')
    expect(l.statusReason).toContain('OPENCODE_CONFIG_DIR')
    expect(l.files).toEqual([])
    expect(l.env.OPENCODE_CONFIG_DIR).toBeUndefined()
  })

  describe('OpenCode 2.x', () => {
    const v2 = { ...base, opencodeVersion: '2.5.1', opencodeSessionId: 'ses_A' }

    it('opens OpenCode 2.x on a private server under a session id Astera names', () => {
      const l = ok(terminalLaunchOf(reviewer('opencode'), v2))
      expect(l.args).toEqual(['--standalone', '--session', 'ses_A'])
      expect(l.status).toBe('osc7501')
      expect(l.conversationId).toBe('ses_A')
      expect(l.env.OPENCODE_CONFIG_DIR).toBe(base.opencodeConfigDir)
      expect(l.env.ASTERA_AGENT_STATUS_OUT).toBe(path.join(dir, 'status.json'))
      expect(l.env).not.toHaveProperty('AGY_CLI_OSC7501')
      expect(l.files).toEqual([])
    })

    const ASK = { edit: 'ask', bash: 'ask', webfetch: 'ask' }
    const configOf = (l: TerminalLaunch): unknown => JSON.parse(l.env.OPENCODE_CONFIG_CONTENT)

    it('asks through inline config on OpenCode 2.x, which does not read OPENCODE_PERMISSION', () => {
      const l = ok(terminalLaunchOf(reviewer('opencode'), { ...v2, ask: true }))
      expect(configOf(l)).toEqual({ permission: ASK })
      expect(l.env.OPENCODE_PERMISSION).toBeUndefined()
    })

    it("keeps a person's own inline config on 2.x and sets only its permission", () => {
      const hostEnv = { OPENCODE_CONFIG_CONTENT: '{"model":"x/y","permission":{"bash":"allow"}}' }
      expect(configOf(ok(terminalLaunchOf(reviewer('opencode'), { ...v2, ask: true, hostEnv })))).toEqual({ model: 'x/y', permission: ASK })
    })

    it('replaces inline config it cannot read on 2.x', () => {
      for (const v of ['not json', '[1]', '', 'null', '5']) {
        expect(configOf(ok(terminalLaunchOf(reviewer('opencode'), { ...v2, ask: true, hostEnv: { OPENCODE_CONFIG_CONTENT: v } })))).toEqual({ permission: ASK })
      }
    })

    it('sets no inline config on 2.x under bypass', () => {
      const l = ok(terminalLaunchOf(reviewer('opencode'), { ...v2, ask: false, hostEnv: { OPENCODE_CONFIG_CONTENT: '{"model":"x/y"}' } }))
      expect(l.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
      expect(l.env).not.toHaveProperty('OPENCODE_PERMISSION')
    })

    it('leaves OpenCode 1.x asking through OPENCODE_PERMISSION', () => {
      const l = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: '1.19.6', ask: true, hostEnv: { OPENCODE_CONFIG_CONTENT: '{"model":"x/y"}' } }))
      expect(l.env.OPENCODE_PERMISSION).toBe('{"edit":"ask","bash":"ask","webfetch":"ask"}')
      expect(l.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    })

    it('asks on either major when the version cannot be read: both variables, the 1.x args and status', () => {
      const l = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: null, ask: true }))
      expect(l.env.OPENCODE_PERMISSION).toBe('{"edit":"ask","bash":"ask","webfetch":"ask"}')
      expect(configOf(l)).toEqual({ permission: ASK })
      expect(l.args).toEqual([])
      expect(l.status).toBe('plugin')
      const own = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: null, ask: true, hostEnv: { OPENCODE_CONFIG_CONTENT: '{"model":"x/y"}' } }))
      expect(configOf(own)).toEqual({ model: 'x/y', permission: ASK })
    })

    it('sets neither permission variable under bypass when the version cannot be read', () => {
      const l = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: null, ask: false }))
      expect(l.env).not.toHaveProperty('OPENCODE_PERMISSION')
      expect(l.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    })

    it('resumes OpenCode 2.x on the conversation it was started on', () => {
      const l = ok(terminalLaunchOf(reviewer('opencode'), { ...v2, resume: 'ses_A', opencodeSessionId: 'ses_other' }))
      expect(l.args).toEqual(['--standalone', '--session', 'ses_A'])
      expect(l.conversationId).toBe('ses_A')
    })

    it("keeps a person's own OPENCODE_CONFIG_DIR on 2.x and still reads its state", () => {
      const l = ok(terminalLaunchOf(reviewer('opencode'), { ...v2, hostEnv: { OPENCODE_CONFIG_DIR: 'X' } }))
      expect(l.status).toBe('osc7501')
      expect(l.env.OPENCODE_CONFIG_DIR).toBeUndefined()
      expect(l.args).toContain('--standalone')
    })

    it("takes today's launch for OpenCode 1.x and for a version it cannot read", () => {
      for (const opencodeVersion of ['1.19.6', null]) {
        const l = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion, opencodeSessionId: 'ses_A' }))
        expect(l.args).toEqual([])
        expect(l.status).toBe('plugin')
        expect(l).not.toHaveProperty('conversationId')
        expect(ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion, resume: 's-9' })).args).toEqual(['--session', 's-9'])
      }
    })

    it('reads the major version', () => {
      expect(opencodeMajor('2.5.1')).toBe(2)
      expect(opencodeMajor('1.19.6')).toBe(1)
      expect(opencodeMajor(null)).toBeNull()
      expect(opencodeMajor('v')).toBeNull()
    })
  })

  // Release step 2, Task 3: an agent coordinator's first prompt, the one-line launch prompt, goes on its command line
  describe('the initial prompt', () => {
    const P = 'Read C:/x/orch/specs/coordinator-run_1.md and follow the instructions in it'
    const settings = path.join(dir, 'agy-settings.json')

    it('agy gets the initial prompt with -i', () => {
      expect(ok(terminalLaunchOf(reviewer('antigravity'), { ...base, initialPrompt: P })).args).toEqual(['--settings', settings, '-i', P])
      expect(ok(terminalLaunchOf(reviewer('antigravity'), { ...base, guideDir: 'G', initialPrompt: P })).args).toEqual(['--settings', settings, '--add-dir', 'G', '-i', P])
      // None given, the launch is today's
      expect(ok(terminalLaunchOf(reviewer('antigravity'), base)).args).toEqual(['--settings', settings])
    })

    it('OpenCode 2.x and 1.x get the initial prompt with --prompt', () => {
      const v2 = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: '2.5.1', opencodeSessionId: 'ses_A', initialPrompt: P }))
      expect(v2.args).toEqual(['--standalone', '--session', 'ses_A', '--prompt', P])
      expect(v2.conversationId).toBe('ses_A')
      for (const opencodeVersion of ['1.19.6', null]) {
        const v1 = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion, initialPrompt: P }))
        expect(v1.args, String(opencodeVersion)).toEqual(['--prompt', P])
        expect(v1.status).toBe('plugin')
      }
    })

    it('a resume gets no initial prompt', () => {
      expect(ok(terminalLaunchOf(reviewer('antigravity'), { ...base, resume: 'c-1', initialPrompt: P })).args).toEqual(['--settings', settings, '--conversation', 'c-1'])
      expect(ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: '2.5.1', resume: 'ses_A', initialPrompt: P })).args).toEqual(['--standalone', '--session', 'ses_A'])
      expect(ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: '1.19.6', resume: 's-9', initialPrompt: P })).args).toEqual(['--session', 's-9'])
    })
  })

  // Release step 5, Task 7a: the start form's "권한 확인 없이 실행", ticked for this session, is the agent's own flag that
  // approves without asking. Unticked, today's ask levers. A bypass of the app-wide mode alone (no tick) stays the agent's
  // own mode, as the tests above pin (ADR-UA-16, ADR-UA-17)
  describe("the session's own skip of permission checks", () => {
    const settings = path.join(dir, 'agy-settings.json')
    const settingsOf = (l: TerminalLaunch): Record<string, unknown> => JSON.parse(l.files[0].content) as Record<string, unknown>

    it('agy takes --dangerously-skip-permissions after its settings, and its settings name no agentMode', () => {
      const l = ok(terminalLaunchOf(reviewer('antigravity'), { ...base, skipPermissions: true }))
      expect(l.args).toEqual(['--settings', settings, '--dangerously-skip-permissions'])
      expect(settingsOf(l)).not.toHaveProperty('agentMode')
      // On a resume, with the guide and a first prompt, the flag stays where it is
      const resumed = ok(terminalLaunchOf(reviewer('antigravity'), { ...base, skipPermissions: true, guideDir: 'G', resume: 'c-1' }))
      expect(resumed.args).toEqual(['--settings', settings, '--dangerously-skip-permissions', '--add-dir', 'G', '--conversation', 'c-1'])
      const prompted = ok(terminalLaunchOf(reviewer('antigravity'), { ...base, skipPermissions: true, initialPrompt: 'P' }))
      expect(prompted.args).toEqual(['--settings', settings, '--dangerously-skip-permissions', '-i', 'P'])
    })

    it('agy asking keeps agentMode "" and takes no flag, and asking wins over a skip given beside it', () => {
      for (const o of [{ ask: true }, { ask: true, skipPermissions: true }, { ask: true, skipPermissions: false }]) {
        const l = ok(terminalLaunchOf(reviewer('antigravity'), { ...base, ...o }))
        expect(l.args).toEqual(['--settings', settings])
        expect(settingsOf(l).agentMode).toBe('')
      }
    })

    it('OpenCode 1.x, 2.x and a version that cannot be read take --auto and no permission variable', () => {
      const hostEnv = { OPENCODE_CONFIG_CONTENT: '{"model":"x/y"}' }
      const v2 = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: '2.5.1', opencodeSessionId: 'ses_A', skipPermissions: true, hostEnv }))
      expect(v2.args).toEqual(['--standalone', '--session', 'ses_A', '--auto'])
      for (const opencodeVersion of ['1.19.6', null]) {
        const v1 = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion, skipPermissions: true, hostEnv }))
        expect(v1.args, String(opencodeVersion)).toEqual(['--auto'])
        expect(ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion, skipPermissions: true, resume: 's-9', initialPrompt: 'P' })).args).toEqual(['--session', 's-9', '--auto'])
        expect(ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion, skipPermissions: true, initialPrompt: 'P' })).args).toEqual(['--auto', '--prompt', 'P'])
      }
      for (const opencodeVersion of ['2.5.1', '1.19.6', null]) {
        const l = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion, skipPermissions: true, hostEnv }))
        expect(l.env, String(opencodeVersion)).not.toHaveProperty('OPENCODE_PERMISSION')
        expect(l.env, String(opencodeVersion)).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
      }
    })

    it('OpenCode asking takes no --auto, and asking wins over a skip given beside it', () => {
      for (const opencodeVersion of ['2.5.1', '1.19.6', null]) {
        const l = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion, ask: true, skipPermissions: true }))
        expect(l.args, String(opencodeVersion)).not.toContain('--auto')
        expect(Boolean(l.env.OPENCODE_PERMISSION ?? l.env.OPENCODE_CONFIG_CONTENT), String(opencodeVersion)).toBe(true)
      }
    })
  })

  // Model profiles (design 3.3): the profile's inline config, which both majors read (measured), merged with the person's
  // own and with what the ask rule writes there; nothing else of the launch moves
  describe('a model profile', () => {
    const ASK = { edit: 'ask', bash: 'ask', webfetch: 'ask' }
    const modelConfig = {
      provider: { ollama: { npm: '@ai-sdk/openai-compatible', name: 'Ollama', options: { baseURL: 'http://127.0.0.1:11434/v1' }, models: { 'gpt-oss:20b': { name: 'gpt-oss:20b' } } } },
      model: 'ollama/gpt-oss:20b',
      disabled_providers: ['opencode']
    }
    const configOf = (l: TerminalLaunch): Record<string, unknown> => JSON.parse(l.env.OPENCODE_CONFIG_CONTENT) as Record<string, unknown>
    const withoutConfig = (l: TerminalLaunch): TerminalLaunch => {
      const env = { ...l.env }
      delete env.OPENCODE_CONFIG_CONTENT
      return { ...l, env }
    }

    it('sets the profile inline on a 1.x launch, which otherwise writes no inline config, and leaves the rest as it was', () => {
      const v1 = { ...base, opencodeVersion: '1.19.6' }
      for (const ask of [false, true]) {
        const plain = ok(terminalLaunchOf(reviewer('opencode'), { ...v1, ask }))
        const l = ok(terminalLaunchOf(reviewer('opencode'), { ...v1, ask, modelConfig }))
        // 1.x asks through OPENCODE_PERMISSION alone, as before: no permission inline
        expect(configOf(l), String(ask)).toEqual(modelConfig)
        expect(withoutConfig(l), String(ask)).toEqual(plain)
        if (ask) expect(l.env.OPENCODE_PERMISSION).toBe('{"edit":"ask","bash":"ask","webfetch":"ask"}')
      }
    })

    it("merges the profile with the person's own inline config on 1.x", () => {
      const hostEnv = { OPENCODE_CONFIG_CONTENT: '{"provider":{"x":{}},"theme":"dark"}' }
      const l = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: '1.19.6', hostEnv, modelConfig }))
      expect(configOf(l)).toEqual({ provider: { x: {}, ollama: modelConfig.provider.ollama }, theme: 'dark', model: 'ollama/gpt-oss:20b', disabled_providers: ['opencode'] })
    })

    it('holds both the permission and the profile on 2.x when it asks, and the profile alone under bypass', () => {
      const v2 = { ...base, opencodeVersion: '2.5.1', opencodeSessionId: 'ses_A' }
      const asking = ok(terminalLaunchOf(reviewer('opencode'), { ...v2, ask: true, modelConfig }))
      expect(configOf(asking)).toEqual({ permission: ASK, ...modelConfig })
      expect(asking.env.OPENCODE_PERMISSION).toBeUndefined()
      expect(withoutConfig(asking)).toEqual(withoutConfig(ok(terminalLaunchOf(reviewer('opencode'), { ...v2, ask: true }))))
      const skipping = ok(terminalLaunchOf(reviewer('opencode'), { ...v2, ask: false, skipPermissions: true, modelConfig }))
      expect(configOf(skipping)).toEqual(modelConfig)
      expect(skipping.args).toEqual(['--standalone', '--session', 'ses_A', '--auto'])
    })

    // Review Focus 5: an OpenCode whose version could not be read gets the profile inline, and asks as it did
    it('sets the profile when the version cannot be read, keeping both permission variables when it asks', () => {
      const asking = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: null, ask: true, modelConfig }))
      expect(configOf(asking)).toEqual({ permission: ASK, ...modelConfig })
      expect(asking.env.OPENCODE_PERMISSION).toBe('{"edit":"ask","bash":"ask","webfetch":"ask"}')
      expect(asking.status).toBe('plugin')
      expect(asking.args).toEqual([])
      const bypass = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: null, ask: false, modelConfig }))
      expect(configOf(bypass)).toEqual(modelConfig)
      expect(bypass.env).not.toHaveProperty('OPENCODE_PERMISSION')
    })

    // Review Focus 1, through the launch: a person's malformed inline config, ask mode and a profile
    it('gives valid JSON holding both over a malformed inline config of the person', () => {
      const l = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: '2.5.1', ask: true, hostEnv: { OPENCODE_CONFIG_CONTENT: '{not json' }, modelConfig }))
      expect(configOf(l)).toEqual({ permission: ASK, ...modelConfig })
    })

    it('keeps the config folder and status rules as they are', () => {
      const own = ok(terminalLaunchOf(reviewer('opencode'), { ...base, opencodeVersion: '1.19.6', hostEnv: { OPENCODE_CONFIG_DIR: '/mine' }, modelConfig }))
      expect(own.status).toBe('none')
      expect(own.env.OPENCODE_CONFIG_DIR).toBeUndefined()
      expect(configOf(own)).toEqual(modelConfig)
    })

    it('gives an agy launch nothing of it', () => {
      expect(ok(terminalLaunchOf(reviewer('antigravity'), { ...base, modelConfig }))).toEqual(ok(terminalLaunchOf(reviewer('antigravity'), base)))
    })
  })

  // Measured on 2026-12-17 with Grok Build 1.0.112 and 2.0.21, Kimi Code 2.10.1, Qwen Code 0.30.5 and Pi 1.10.0
  describe('Grok Build, Kimi Code, Qwen Code and Pi', () => {
    const ID = '11111111-2222-4333-8444-555555555555'
    const guideDir = path.join(os.tmpdir(), 'guide')
    const facts = { sessionId: ID, resumeToken: 'tok', kimiMode: 'manual', piAsk: '/p/ask.js' }
    const of = (key: string, o: Partial<Parameters<typeof terminalLaunchOf>[1]> = {}): TerminalLaunch => ok(terminalLaunchOf(reviewer(key), { ...base, home: facts, ...o }))

    it('say their state themselves and need no file', () => {
      for (const key of ['grok', 'kimi', 'qwen', 'pi']) expect(of(key), key).toMatchObject({ status: 'osc7501', files: [] })
      expect(of('grok').env).toEqual({ REX_SESSION: ID, REX_BLOCK: ID, GROK_CLIPBOARD_NO_OSC52: '1' })
      expect(of('grok', { ask: true }).env).toMatchObject({ GROK_SANDBOX_AUTO_ALLOW_BASH: '0' })
      expect(of('kimi').env).toEqual({ PI_PROGRAM_STATUS: '1', OSC7577_TOKEN: 'tok' })
      expect(of('qwen').env).toEqual({})
      expect(of('pi').env).toEqual({ PI_PROGRAM_STATUS: '1', OSC7577_TOKEN: 'tok' })
    })

    it('start a conversation under an id Astera chose, but for Kimi, which says its own', () => {
      for (const key of ['grok', 'qwen', 'pi']) {
        expect(of(key).args.slice(0, 2), key).toEqual(['--session-id', ID])
        expect(of(key).conversationId).toBe(ID)
      }
      expect(of('kimi').args).toEqual([])
      expect(of('kimi').conversationId).toBeUndefined()
    })

    it('go back into the one named, without a first prompt', () => {
      const back = { resume: 'old', initialPrompt: 'go' }
      expect(of('grok', back).args).toEqual(['--resume', 'old'])
      expect(of('kimi', back).args).toEqual(['--session', 'old'])
      expect(of('qwen', back).args).toEqual(['--resume', 'old'])
      expect(of('pi', back).args).toEqual(['--session', 'old'])
      for (const key of ['grok', 'kimi', 'qwen', 'pi']) {
        expect(of(key, back).conversationId, key).toBe('old')
        expect(of(key, back).typed, key).toBeUndefined()
      }
    })

    it('ask before they act when the session is to ask', () => {
      expect(of('grok', { ask: true }).args).toEqual(['--session-id', ID, '--permission-mode', 'default'])
      expect(of('qwen', { ask: true }).args).toEqual(['--session-id', ID, '--approval-mode', 'default'])
      expect(of('kimi', { ask: true }).args).toEqual([])
      expect(of('pi', { ask: true }).args).toEqual(['--session-id', ID, '-e', '/p/ask.js'])
    })

    it('do not when they are told to go on without asking', () => {
      const skip = { skipPermissions: true }
      expect(of('grok', skip).args).toEqual(['--session-id', ID, '--always-approve'])
      expect(of('qwen', skip).args).toEqual(['--session-id', ID, '--approval-mode', 'yolo'])
      expect(of('kimi', skip).args).toEqual(['--auto'])
      expect(of('pi', skip).args).toEqual(['--session-id', ID])
      // ask wins over it
      expect(of('grok', { ...skip, ask: true }).args).toEqual(of('grok', { ask: true }).args)
    })

    it('Kimi is not opened to ask where it would not, since no argument makes it', () => {
      for (const kimiMode of ['auto', 'yolo', null]) {
        const o = { ...base, ask: true, home: { ...facts, kimiMode } }
        expect(terminalLaunchOf(reviewer('kimi'), o), String(kimiMode)).toMatchObject({ error: expect.stringContaining('default_permission_mode') })
        expect(terminalLaunchOf(reviewer('kimi'), { ...o, resume: 'old' }), String(kimiMode)).toMatchObject({ error: expect.stringContaining('conversation') })
        expect(of('kimi', { home: { ...facts, kimiMode }, skipPermissions: true }).args).toEqual(['--auto'])
      }
    })

    it('Pi is not opened to ask without what asks', () => {
      expect(terminalLaunchOf(reviewer('pi'), { ...base, ask: true, home: { ...facts, piAsk: undefined } })).toHaveProperty('error')
    })

    it('take a first prompt, which Kimi is given once it is open', () => {
      const o = { initialPrompt: '-go "now"', guideDir }
      // These two read skills in their own folder alone, where the Host puts the guide (homeGuideOf)
      expect(of('grok', o).args).toEqual(['--session-id', ID, '--', '-go "now"'])
      expect(of('kimi', o)).toMatchObject({ args: [], typed: { text: '-go "now"', after: 'Welcome to Kimi Code' } })
      // In one word: Qwen takes the next one for an option when it begins with a dash
      expect(of('qwen', o).args).toEqual(['--session-id', ID, '--add-dir', guideDir, '--prompt-interactive=-go "now"'])
      expect(of('pi', o).args).toEqual(['--session-id', ID, '--skill', path.join(guideDir, '.agents', 'skills', 'astera-orchestration'), '--', '-go "now"'])
      expect(of('pi', { initialPrompt: '@a.txt' }).args.at(-1)).toBe(' @a.txt')
    })

    it('are refused without what their start depends on', () => {
      for (const key of ['grok', 'kimi', 'qwen', 'pi']) expect(terminalLaunchOf(reviewer(key), base), key).toHaveProperty('error')
    })
  })

  // dsh-tui 0.21.3 on DeepSeek Harness 0.3.0-rc.2 (measured 2026-12-18, a stand-in model, no DeepSeek account)
  describe('DeepSeek Harness', () => {
    const tui = path.join(os.tmpdir(), 'npm', 'dsh-tui')
    const guideDir = path.join(os.tmpdir(), 'guide')
    const of = (o: Partial<Parameters<typeof terminalLaunchOf>[1]> = {}) => terminalLaunchOf(reviewer('deepseek-harness'), { ...base, dshTui: tui, dshTuiFound: (p) => p === tui, ...o })

    it('opens dsh-tui on DeepSeek in the folder, in English, asking before it leaves the folder', () => {
      expect(ok(of({ ask: true }))).toEqual({
        command: tui,
        args: ['.', '--backend=dsh'],
        env: { DSH_TUI_LANG: 'en', DSH_PERMISSION_MODE: 'workspace-write' },
        files: [],
        status: 'osc7501',
        ready: 'Say something, or type / for commands'
      })
    })
    it('runs without asking when the session says so, and is given the guide', () => {
      const l = ok(of({ skipPermissions: true, guideDir }))
      expect(l.env).toEqual({ DSH_TUI_LANG: 'en', DSH_PERMISSION_MODE: 'danger-full-access', DSH_BUNDLED_SKILL_DIR: path.join(guideDir, '.agents', 'skills') })
    })
    it('takes a first prompt after --, and goes back into a conversation without one', () => {
      expect(ok(of({ initialPrompt: '--help me' })).args).toEqual(['.', '--backend=dsh', '--', '--help me'])
      const back = ok(of({ resume: 'b22754b4-3b34-4497-b8a7-e48dea1aa51c', initialPrompt: 'ignored' }))
      expect(back.args).toEqual(['.', '--backend=dsh', '--resume', 'b22754b4-3b34-4497-b8a7-e48dea1aa51c'])
      expect(back.conversationId).toBe('b22754b4-3b34-4497-b8a7-e48dea1aa51c')
      expect(ok(of()).conversationId).toBeUndefined()
    })
    it('is not opened where dsh-tui is not beside dsh', () => {
      expect(of({ dshTui: undefined })).toMatchObject({ code: 'DSH_TUI_MISSING' })
      expect(of({ dshTuiFound: () => false })).toMatchObject({ code: 'DSH_TUI_MISSING' })
    })
    it('on Windows, where dsh-tui never asks, is opened only without asking', () => {
      expect(of({ platform: 'win32', ask: true })).toMatchObject({ code: 'DSH_TUI_ASKS_NEVER' })
      expect(of({ platform: 'win32', ask: true, resume: 'b22754b4-3b34-4497-b8a7-e48dea1aa51c' })).toMatchObject({ code: 'DSH_TUI_ASKS_NEVER' })
      expect(ok(of({ platform: 'win32', skipPermissions: true })).env.DSH_PERMISSION_MODE).toBe('danger-full-access')
    })
  })

  // Hermes Agent 1.0.7 (measured 2026-12-18): its TUI is `hermes chat --tui`, takes a first prompt only as --query=, says its
  // state with OSC 7501 itself, and is handed none of Astera's session, only the mark of an agent's shell
  describe('Hermes Agent', () => {
    const of = (o: Partial<Parameters<typeof terminalLaunchOf>[1]> = {}) => terminalLaunchOf(reviewer('hermes'), { ...base, ...o })

    it('opens its TUI asking as its profile says, even where the session is to ask', () => {
      expect(ok(of({ ask: true }))).toEqual({ args: ['chat', '--tui'], env: { ASTERA_AGENT_SHELL: '1' }, files: [], status: 'osc7501' })
      expect(ok(of({ platform: 'win32', ask: true })).args).toEqual(['chat', '--tui'])
    })
    it('takes a first prompt as one --query= word, quotes and spaces kept', () => {
      expect(ok(of({ initialPrompt: 'fix "the" coupon --now' })).args).toEqual(['chat', '--tui', '--query=fix "the" coupon --now'])
    })
    it('runs without asking when the session says so', () => {
      expect(ok(of({ skipPermissions: true, initialPrompt: 'go' })).args).toEqual(['chat', '--tui', '--yolo', '--query=go'])
      expect(ok(of({ skipPermissions: true, ask: true })).args).toEqual(['chat', '--tui'])
    })
    it('goes back into a conversation by its id, without the first prompt', () => {
      const back = ok(of({ resume: 'local-' + 'a'.repeat(64), initialPrompt: 'ignored', skipPermissions: true }))
      expect(back.args).toEqual(['chat', '--tui', '--yolo', '--resume', 'local-' + 'a'.repeat(64)])
      expect(back.conversationId).toBe('local-' + 'a'.repeat(64))
      expect(ok(of()).conversationId).toBeUndefined()
    })
  })

  it('a copilot or custom registration is refused', () => {
    expect(terminalLaunchOf(reviewer('copilot'), base)).toHaveProperty('error')
    expect(terminalLaunchOf({ id: 'ext_00000002', name: 'x', command: 'mine', args: [] }, base)).toHaveProperty('error')
  })
})

const runNode = (script: string, input: string, env: Record<string, string>, nodeArgs: string[] = []): Promise<string> =>
  new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [...nodeArgs, script], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] })
    let out = ''
    c.stdout.on('data', (d) => { out += d })
    c.on('error', reject)
    c.on('close', () => resolve(out))
    c.stdin.end(input)
  })

describe('AGY_CAPTURE_SCRIPT', () => {
  it('a payload with an email and unknown fields writes only allowlisted keys', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-agy-'))
    try {
      const script = path.join(root, 'cap.cjs')
      await fs.writeFile(script, AGY_CAPTURE_SCRIPT)
      const payload = {
        agent_state: 'idle', tool_confirmation_pending: false, conversation_id: 'c-1', version: '1.5.27',
        session_id: 's', conversation_title: 'secret title', transcript_path: '/t', cwd: '/w', workspace: { current_dir: '/w' },
        email: 'x@y', user: { email: 'x@y' }, plan_tier: 'pro', terminal_width: 80, product: 'agy', cycle_mode: 'x',
        exceeds_200k_tokens: false, sandbox: { enabled: true }, vcs: { type: 'git' },
        model: { id: 'm', display_name: 'M', effort: 'high' },
        context_window: { context_window_size: 1000, used_percentage: 12.4, total_input_tokens: 124, total_output_tokens: 5, remaining_percentage: 87, current_usage: { input_tokens: 1 } },
        quota: { weekly: { remaining_fraction: 0.75, reset_time: '2026-12-12T00:00:00Z', reset_in_seconds: 5, email: 'x@y' } }
      }
      const outFile = path.join(root, 'status.json')
      const stdout = await runNode(script, JSON.stringify(payload), { ASTERA_AGENT_STATUS_OUT: outFile })
      expect(stdout).toBe('')
      const text = await fs.readFile(outFile, 'utf8')
      expect(text).not.toContain('@')
      const j = JSON.parse(text)
      const at = j.at
      delete j.at
      expect(typeof at).toBe('number')
      expect(j).toEqual({
        agent_state: 'idle', tool_confirmation_pending: false, conversation_id: 'c-1', version: '1.5.27',
        model: { id: 'm', display_name: 'M' },
        context_window: { context_window_size: 1000, used_percentage: 12.4, total_input_tokens: 124, total_output_tokens: 5 },
        quota: { weekly: { remaining_fraction: 0.75, reset_time: '2026-12-12T00:00:00Z' } }
      })
      expect(AGY_STATUS_FIELDS).toContain('quota.<bucket>.reset_time')
      // bad JSON and a missing env do nothing and print nothing
      expect(await runNode(script, 'not json', { ASTERA_AGENT_STATUS_OUT: path.join(root, 'b.json') })).toBe('')
      expect(existsSync(path.join(root, 'b.json'))).toBe(false)
      expect(await runNode(script, '{}', { ASTERA_AGENT_STATUS_OUT: '' })).toBe('')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  // Controller ruling R7: on Windows the Host reading the file refuses a rename over it for a moment. A preload makes
  // the script's own `fs.renameSync` refuse the first REFUSE_RENAMES calls with `code`, and counts every call.
  it("retries a rename the Host's read refuses, gives up quietly after five, and never retries another error", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-agy-retry-'))
    try {
      const script = path.join(root, 'cap.cjs')
      await fs.writeFile(script, AGY_CAPTURE_SCRIPT)
      const preload = path.join(root, 'refuse.cjs')
      await fs.writeFile(
        preload,
        [
          "const fs = require('fs')",
          'const real = fs.renameSync',
          'let calls = 0',
          'fs.renameSync = (from, to) => {',
          '  calls++',
          "  fs.appendFileSync(process.env.REFUSE_LOG, 'x')",
          '  if (calls <= Number(process.env.REFUSE_RENAMES)) throw Object.assign(new Error(process.env.REFUSE_CODE), { code: process.env.REFUSE_CODE })',
          '  return real(from, to)',
          '}'
        ].join('\n')
      )
      const run = async (name: string, times: number, code: string): Promise<{ stdout: string; calls: number; out: string }> => {
        const out = path.join(root, `${name}.json`)
        const log = path.join(root, `${name}.log`)
        const stdout = await runNode(script, '{"agent_state":"idle"}', { ASTERA_AGENT_STATUS_OUT: out, REFUSE_LOG: log, REFUSE_RENAMES: String(times), REFUSE_CODE: code }, [
          '--require',
          preload
        ])
        return { stdout, calls: (await fs.readFile(log, 'utf8')).length, out }
      }
      const twice = await run('twice', 2, 'EPERM')
      expect(twice).toMatchObject({ stdout: '', calls: 3 })
      expect(JSON.parse(await fs.readFile(twice.out, 'utf8'))).toMatchObject({ agent_state: 'idle' })
      const always = await run('always', 99, 'EBUSY')
      expect(always).toMatchObject({ stdout: '', calls: 5 })
      expect(existsSync(always.out)).toBe(false)
      const other = await run('other', 99, 'ENOENT')
      expect(other).toMatchObject({ stdout: '', calls: 1 })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  // Final review, Task 2 and Task 5 minors: two statusLine runs that overlap must not rename each other's half-written
  // file, and one that gives up leaves no temp file behind. The preload logs each rename's source and the process's pid.
  it('writes through a temp file of its own process, and removes it when the rename gives up', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-agy-tmp-'))
    try {
      const script = path.join(root, 'cap.cjs')
      await fs.writeFile(script, AGY_CAPTURE_SCRIPT)
      const preload = path.join(root, 'watch.cjs')
      await fs.writeFile(
        preload,
        [
          "const fs = require('fs')",
          'const real = fs.renameSync',
          'let calls = 0',
          'fs.renameSync = (from, to) => {',
          '  calls++',
          "  fs.appendFileSync(process.env.REFUSE_LOG, JSON.stringify({ pid: process.pid, from }) + '\\n')",
          '  if (calls <= Number(process.env.REFUSE_RENAMES)) throw Object.assign(new Error(process.env.REFUSE_CODE), { code: process.env.REFUSE_CODE })',
          '  return real(from, to)',
          '}'
        ].join('\n')
      )
      const run = async (name: string, times: number): Promise<{ out: string; renames: Array<{ pid: number; from: string }> }> => {
        const out = path.join(root, `${name}.json`)
        const log = path.join(root, `${name}.log`)
        await runNode(script, '{"agent_state":"idle"}', { ASTERA_AGENT_STATUS_OUT: out, REFUSE_LOG: log, REFUSE_RENAMES: String(times), REFUSE_CODE: 'EBUSY' }, ['--require', preload])
        const renames = (await fs.readFile(log, 'utf8'))
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { pid: number; from: string })
        return { out, renames }
      }
      const once = await run('once', 0)
      expect(once.renames).toHaveLength(1)
      expect(once.renames[0].from).toBe(`${once.out}.${once.renames[0].pid}.tmp`)
      expect(JSON.parse(await fs.readFile(once.out, 'utf8'))).toMatchObject({ agent_state: 'idle' })
      const gaveUp = await run('gave-up', 99)
      expect(gaveUp.renames).toHaveLength(5)
      expect(existsSync(gaveUp.out)).toBe(false)
      // Nothing of that write is left: no temp file beside where the status would have gone
      expect((await fs.readdir(root)).filter((n) => n.startsWith('gave-up.json'))).toEqual([])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  // Final review, Task 2 minor: a quota bucket's name is the one key the statusLine chooses that reaches the disk. Only a
  // plain key is written: never one that could carry an address or other free text, and never __proto__, which would
  // walk `put` onto Object.prototype.
  it('writes a quota bucket only under a plain key name', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-agy-bucket-'))
    try {
      const script = path.join(root, 'cap.cjs')
      await fs.writeFile(script, AGY_CAPTURE_SCRIPT)
      const outFile = path.join(root, 'status.json')
      const bucket = { remaining_fraction: 0.5, reset_time: '2026-12-12T00:00:00Z' }
      const long = 'k'.repeat(65)
      const payload = {
        agent_state: 'idle',
        quota: { weekly: bucket, 'gemini-2.5_pro.v1': bucket, 'x@y.com': bucket, 'a b': bucket, [long]: bucket, '': bucket, constructor: bucket, prototype: bucket }
      }
      await runNode(script, JSON.stringify(payload), { ASTERA_AGENT_STATUS_OUT: outFile })
      const j = JSON.parse(await fs.readFile(outFile, 'utf8'))
      expect(Object.keys(j.quota).sort()).toEqual(['gemini-2.5_pro.v1', 'weekly'])
      expect(JSON.stringify(j)).not.toContain('@')
      // A __proto__ bucket, as JSON can carry one: nothing is written for it
      await runNode(script, '{"agent_state":"idle","quota":{"__proto__":{"remaining_fraction":0.5}}}', { ASTERA_AGENT_STATUS_OUT: outFile })
      const p = JSON.parse(await fs.readFile(outFile, 'utf8'))
      delete p.at
      expect(p).toEqual({ agent_state: 'idle' })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

// The statusLine command run as agy runs it on Windows: `cmd /C <command>`, one argument, which node's spawn quotes as
// Go's does. The capture script sits under a folder with a space, Hangul and parentheses; the node is this runner's own
// (C:\Program Files\nodejs has a space) and the bare `node` on PATH. NoDefaultCurrentDirectoryInExePath is the agent
// environment's (agentChildEnv), so a program in the current folder runs only through `.\`.
describe.runIf(process.platform === 'win32')('the capture command through cmd, as agy runs it on Windows', () => {
  for (const [name, nodePath] of [
    ["this runner's node at its path", process.execPath],
    ['the bare node', 'node']
  ] as const) {
    it(`runs the capture for ${name}`, async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-agy-cmd-'))
      try {
        const profile = path.join(root, '홍 길동 (x86)', 'agent-terminals')
        await fs.mkdir(profile, { recursive: true })
        const script = path.join(profile, 'astera-agy-status.cjs')
        await fs.writeFile(script, AGY_CAPTURE_SCRIPT)
        const work = path.join(root, 'work folder')
        await fs.mkdir(work)
        const l = ok(terminalLaunchOf(reviewer('antigravity'), { ...base, platform: 'win32', sessionDir: path.join(root, 'sess'), nodePath, captureScriptPath: script }))
        const command = statusLineOf(l)
        expect(command).not.toMatch(/["']/)
        // The runner's node is at a plain path, so this is the `cd /d` form, not the fallback
        if (nodePath !== 'node') expect(l.env.ASTERA_AGY_NODE_DIR).toBe(path.dirname(process.execPath))
        const out = path.join(root, 'status.json')
        const r = spawnSync('cmd', ['/C', command], {
          cwd: work,
          env: { ...process.env, ...l.env, NoDefaultCurrentDirectoryInExePath: '1', ASTERA_AGENT_STATUS_OUT: out },
          input: '{"conversation_id":"한글","email":"x@y"}',
          encoding: 'utf8'
        })
        expect(r.status, r.stderr).toBe(0)
        expect(r.stdout).toBe('')
        const j = JSON.parse(await fs.readFile(out, 'utf8'))
        expect(j.conversation_id).toBe('한글')
        expect(j.email).toBeUndefined()
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    })
  }
})
