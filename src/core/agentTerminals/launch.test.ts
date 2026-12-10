import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { REVIEWER_PRESETS, type ExternalReviewer } from '../settings/externalReviewers'
import { captureCommand } from '../sessions/statusline'
import { AGY_CAPTURE_SCRIPT, AGY_STATUS_FIELDS, terminalLaunchOf, type TerminalLaunch } from './launch'
import { OPENCODE_STATUS_PLUGIN } from './opencodePlugin'

const reviewer = (key: string): ExternalReviewer => {
  const p = REVIEWER_PRESETS.find((x) => x.key === key)!
  return { id: 'ext_00000001', name: p.name, command: p.command, args: p.args, preset: p.key }
}
const dir = path.join(os.tmpdir(), 'sess')
const base = { sessionDir: dir, nodePath: 'node', captureScriptPath: path.join(dir, 'cap.cjs'), ask: false, hostEnv: {} }
const ok = (r: TerminalLaunch | { error: string }): TerminalLaunch => {
  if ('error' in r) throw new Error(r.error)
  return r
}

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

  it('agy resume adds --conversation <id>', () => {
    const l = ok(terminalLaunchOf(reviewer('antigravity'), { ...base, resume: 'c-1' }))
    expect(l.args).toEqual(['--settings', path.join(dir, 'agy-settings.json'), '--conversation', 'c-1'])
  })

  it('opencode launch writes plugins/astera-status.js under <dir>/opencode and sets OPENCODE_CONFIG_DIR; OPENCODE_PERMISSION only when ask; --session <id> to resume', () => {
    const l = ok(terminalLaunchOf(reviewer('opencode'), base))
    expect(l.args).toEqual([])
    expect(l.status).toBe('plugin')
    expect(l.env).toEqual({ OPENCODE_CONFIG_DIR: path.join(dir, 'opencode'), ASTERA_AGENT_STATUS_OUT: path.join(dir, 'status.json') })
    expect(l.files).toEqual([{ path: path.join(dir, 'opencode', 'plugins', 'astera-status.js'), content: OPENCODE_STATUS_PLUGIN }])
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

describe.runIf(process.platform === 'win32')('the capture command through the shells agy uses on Windows', () => {
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe'
  const shells: Array<[string, string, (cmd: string) => string[]]> = [
    ['PowerShell', 'powershell.exe', (cmd) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd]],
    ...(existsSync(bash) ? [['Git Bash', bash, (cmd: string) => ['-c', cmd]] as [string, string, (cmd: string) => string[]]] : [])
  ]
  for (const [name, file, args] of shells) {
    it(`the capture command for a profile with a space and Hangul runs through ${name}`, async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-agy-sh-'))
      try {
        const profile = path.join(root, '홍 길동')
        await fs.mkdir(profile, { recursive: true })
        const script = path.join(profile, 'astera-agy-status.cjs')
        await fs.writeFile(script, AGY_CAPTURE_SCRIPT)
        const out = path.join(root, 'status.json')
        const cmd = captureCommand(process.execPath, script)
        await new Promise<void>((resolve, reject) => {
          const c = spawn(file, args(cmd), { env: { ...process.env, ASTERA_AGENT_STATUS_OUT: out }, stdio: ['pipe', 'ignore', 'ignore'] })
          c.on('error', reject)
          c.on('close', () => resolve())
          c.stdin.end('{"conversation_id":"한글","email":"x@y"}')
        })
        const j = JSON.parse(await fs.readFile(out, 'utf8'))
        expect(j.conversation_id).toBe('한글')
        expect(j.email).toBeUndefined()
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    })
  }
})
