// `astera agents capabilities` (Phase 5 A1) and its JSON view (universal agents Task 6). The output without `--json` is
// pinned byte for byte as it was before the per-agent role matrix was added; `--json` keeps it and adds `agents`.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderOk } from './run'
import { agentsCapabilities } from './agentsCapabilities'
import { capabilityTable } from '../core/providers/capabilities'

/** What the command printed before Task 6, captured from that build: the default (JSON), `--human` (no table of its
 *  own, so the envelope) and `--quiet` (no ids, so nothing). */
const PINNED_JSON =
  '{"ok":true,"data":{"items":[{"worker":"claude","resume":true,"toolApproval":"interactive","structuredStream":true,"limits":true,"usageMeter":true,"accountRolling":true,"cancel":true,"models":true,"sandbox":true},{"worker":"codex","resume":true,"toolApproval":"interactive","structuredStream":true,"limits":true,"usageMeter":false,"accountRolling":true,"cancel":true,"models":true,"sandbox":true},{"worker":"external-agent","resume":false,"toolApproval":"astera","structuredStream":true,"limits":false,"usageMeter":false,"accountRolling":false,"cancel":true,"models":false,"sandbox":false}]}}'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-agentscaps-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('agents capabilities: the output it had stays byte-identical', () => {
  it('prints the same envelope by default, with --human and with --quiet, and reads no profile for it', async () => {
    // A profile folder that does not exist: nothing is read without --json
    const done = await agentsCapabilities({ json: false, profileDir: path.join(dir, 'absent'), platform: 'win32' })
    if (!done.ok) throw new Error(done.error.message)
    expect(renderOk('agents-capabilities', done.body, 'json')).toBe(PINNED_JSON)
    expect(renderOk('agents-capabilities', done.body, 'human')).toBe(PINNED_JSON)
    expect(renderOk('agents-capabilities', done.body, 'quiet')).toBe('')
    expect(done.body).toEqual(capabilityTable())
  })
})

describe('agents capabilities --json: the per-agent role matrix beside the table', () => {
  it('keeps items as they were and adds agents, read from the profile with no Host', async () => {
    await fs.writeFile(
      path.join(dir, 'accounts.json'),
      JSON.stringify({ version: 1, accounts: [{ id: 'acc_c', label: 'Work', configDir: path.join(dir, 'c'), color: '#111', createdAt: 'T' }], dismissedDirs: [] }),
      'utf8'
    )
    await fs.writeFile(
      path.join(dir, 'app-settings.json'),
      JSON.stringify({ externalReviewers: [{ id: 'ext_0a1b2c3d', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }] }),
      'utf8'
    )
    const done = await agentsCapabilities({ json: true, profileDir: dir, platform: 'win32' })
    if (!done.ok) throw new Error(done.error.message)
    const printed = JSON.parse(renderOk('agents-capabilities', done.body, 'json')) as {
      ok: boolean
      data: { items: unknown; agents: Array<{ agentId: string; instances: unknown[]; roles: Record<string, { eligible: boolean; status: string }> }> }
    }
    expect(Object.keys(printed.data)).toEqual(['items', 'agents'])
    expect(printed.data.items).toEqual((JSON.parse(PINNED_JSON) as { data: { items: unknown } }).data.items)
    expect(printed.data.agents.map((a) => a.agentId)).toEqual(['claude', 'codex', 'google-antigravity', 'deepseek-harness', 'hermes-agent', 'opencode', 'gemini-cli', 'github-copilot-cli', 'grok-build', 'kimi-code', 'qwen-code', 'pi'])
    expect(printed.data.agents[0].instances).toEqual([{ kind: 'account', provider: 'claude', accountIds: ['acc_c'] }])
    expect(printed.data.agents[0].roles.coordinator).toEqual({ role: 'coordinator', eligible: true, status: 'supported' })
    // Antigravity's worker role rests on a real-account record (PoC-A); its interactive role on the S5 real run
    expect(printed.data.agents[2].roles.worker).toEqual({ role: 'worker', eligible: true, status: 'supported' })
  })

  it('is the whole catalog with no instances on a profile with no files', async () => {
    const done = await agentsCapabilities({ json: true, profileDir: dir, platform: 'linux' })
    if (!done.ok) throw new Error(done.error.message)
    const body = done.body as { agents: Array<{ instances: unknown[] }> }
    expect(body.agents).toHaveLength(12)
    expect(body.agents.every((a) => a.instances.length === 0)).toBe(true)
  })

  it('refuses with CONFLICT naming the file when app-settings.json cannot be read, as skills does', async () => {
    await fs.writeFile(path.join(dir, 'app-settings.json'), '{not json', 'utf8')
    const done = await agentsCapabilities({ json: true, profileDir: dir, platform: 'win32' })
    expect(done.ok).toBe(false)
    if (done.ok) return
    expect(done.error.code).toBe('CONFLICT')
    expect(done.error.details).toEqual({ repair: 'app-settings.json' })
  })
})
