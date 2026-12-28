import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { probeReviewer } from './probe'
import { nodeProcFactory } from '../sessions/nodeProcFactory'
import type { ProcFactory, ProcLike } from '../sessions/proc'
import { JSONRPC_LINE_MAX_CHARS } from './jsonRpc'
import { fakeAgent } from './__fixtures__/fakeAcpV1.js'
import { rememberSecretValues } from '../remote/redact'

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'fakeAgent.mjs')
const base = { cwd: os.tmpdir(), spawn: nodeProcFactory, baseEnv: process.env, platform: process.platform, clientVersion: 't' }
const fake = (mode: string) => ({ command: process.execPath, args: [fixture, mode] })

describe('probeReviewer', () => {
  it('answers the agent info after initialize and session/new', async () => {
    const r = await probeReviewer({ ...base, reviewer: fake('approve') })
    expect(r).toEqual({ ok: true, agent: { name: 'fake-agent', title: 'Fake Agent', version: '0.0.1' } })
  }, 20_000)

  // UA-48: the answer reaches Settings, agent-checks.json and `agents doctor --probe`, so the agent's words about itself are
  // redacted there as a chat's handshake is (acpResume.ts shownHandshake)
  it('redacts a secret the agent puts in its own name and version', async () => {
    const secret = 'probe-secret-7f3a9c2e1b'
    rememberSecretValues([secret])
    const agent = fakeAgent({ agentInfo: { name: `fake ${secret}`, version: `1.0.0-${secret}` }, turns: [] }, mkdtempSync(path.join(os.tmpdir(), 'astera-probe-')))
    const r = await probeReviewer({ ...base, reviewer: { command: agent.command, args: agent.args } })
    expect(r).toEqual({ ok: true, agent: { name: 'fake [redacted]', version: '1.0.0-[redacted]' } })
  }, 20_000)

  it('maps a sign-in request to sign-in', async () => {
    const r = await probeReviewer({ ...base, reviewer: fake('auth-required') })
    expect(r).toMatchObject({ ok: false, kind: 'sign-in' })
  }, 20_000)

  it('maps an unsupported protocol version', async () => {
    const r = await probeReviewer({ ...base, reviewer: fake('bad-version') })
    expect(r).toMatchObject({ ok: false, kind: 'unsupported-version' })
  }, 20_000)

  it('answers not-found for a command that never got a pid', async () => {
    const r = await probeReviewer({ ...base, reviewer: { command: 'astera-no-such-reviewer-command', args: [] } })
    expect(r).toMatchObject({ ok: false, kind: 'not-found' })
  }, 20_000)

  it('answers timeout when initialize is not answered, and kills the process it started', async () => {
    const pids: number[] = []
    const kills: number[] = []
    const spy: ProcFactory = (f, a, o): ProcLike => {
      const p = nodeProcFactory(f, a, o)
      pids.push(p.pid)
      const kill = p.kill
      return { ...p, get pid() { return p.pid }, onLine: p.onLine, onExit: p.onExit, write: p.write, kill: () => { kills.push(p.pid); kill() } }
    }
    const r = await probeReviewer({ ...base, spawn: spy, reviewer: fake('hang-initialize'), timeouts: { initializeMs: 300 } })
    expect(r).toMatchObject({ ok: false, kind: 'timeout' })
    expect(pids.length).toBe(1)
    // once, though the client's timeout and the probe's own cleanup both end it (follow-up R4)
    expect(kills.length).toBe(1)
    expect(new Set(kills)).toEqual(new Set(pids))
  }, 20_000)

  // S5 Task 12 follow-up: a line that never ends is cut at the protocol line cap by the process, as in a review
  it('spawns the agent with the protocol line cap', async () => {
    const caps: Array<number | undefined> = []
    const spy: ProcFactory = (f, a, o) => {
      caps.push(o.maxLineChars)
      return nodeProcFactory(f, a, o)
    }
    const r = await probeReviewer({ ...base, spawn: spy, reviewer: fake('approve') })
    expect(r).toMatchObject({ ok: true })
    expect(caps).toEqual([JSONRPC_LINE_MAX_CHARS])
  }, 20_000)

  it("gives the agent the variables its start needs, over the registration's", async () => {
    let env: Record<string, string | undefined> | undefined
    const spy: ProcFactory = (f, a, o) => ((env = o.env), nodeProcFactory(f, a, o))
    const r = await probeReviewer({ ...base, baseEnv: { ...process.env, START: 'registered' }, spawn: spy, reviewer: fake('approve'), resolve: async (x) => ({ ok: true, file: x.command, args: x.args, env: { START: 'needed' } }) })
    expect(r).toMatchObject({ ok: true })
    expect(env?.START).toBe('needed')
  }, 20_000)

  it('never throws when the spawn itself throws', async () => {
    const r = await probeReviewer({ ...base, spawn: () => { throw new Error('boom') }, reviewer: fake('approve') })
    expect(r).toMatchObject({ ok: false, kind: 'protocol', message: expect.stringContaining('boom') })
  })

  it('kills the process after a success', async () => {
    const kills: number[] = []
    const spy: ProcFactory = (f, a, o): ProcLike => {
      const p = nodeProcFactory(f, a, o)
      const kill = p.kill
      return { ...p, onLine: p.onLine, onExit: p.onExit, write: p.write, get pid() { return p.pid }, kill: () => { kills.push(p.pid); kill() } }
    }
    await probeReviewer({ ...base, spawn: spy, reviewer: fake('approve') })
    expect(kills.length).toBe(1)
  }, 20_000)

  // Hermes's dialect: a cold gateway's open limit, and the close grace that spares the gateway every Hermes window shares
  // (spec 2026-12-19; final review M10). The close shows the dialect was handed: its input closed, nothing killed.
  it('lets a Hermes agent end by itself after a success, killing nothing', async () => {
    const calls = { kills: 0, inputEnded: 0, exited: false }
    const spy: ProcFactory = (f, a, o): ProcLike => {
      const p = nodeProcFactory(f, a, o)
      return {
        get pid() {
          return p.pid
        },
        onLine: (cb) => p.onLine(cb),
        write: (line, by) => p.write(line, by),
        onExit: (cb) => p.onExit((e) => ((calls.exited = true), cb(e))),
        kill: () => (calls.kills++, p.kill()),
        ...(p.endInput ? { endInput: () => (calls.inputEnded++, p.endInput?.()) } : {})
      }
    }
    const r = await probeReviewer({
      ...base,
      spawn: spy,
      reviewer: { command: 'hermes', args: ['acp'], preset: 'hermes' },
      resolve: async () => ({ ok: true, file: process.execPath, args: [fixture, 'approve'], env: {} }),
      version: async () => null
    })
    expect(r.ok).toBe(true)
    for (let i = 0; i < 100 && !calls.exited; i++) await new Promise((done) => setTimeout(done, 50))
    expect(calls).toEqual({ kills: 0, inputEnded: 1, exited: true })
  }, 20_000)

  it('refuses an agent older than its preset’s minimum with both versions, and starts nothing', async () => {
    const spawned: string[] = []
    const r = await probeReviewer({
      ...base,
      spawn: (f, a, o) => (spawned.push(f), nodeProcFactory(f, a, o)),
      reviewer: { ...fake('approve'), preset: 'opencode' },
      version: async () => ({ version: '0.0.1', min: '1.0.0', refusal: 'OpenCode 0.0.1 is older than 1.0.0' })
    })
    expect(r).toEqual({ ok: false, kind: 'too-old', message: 'OpenCode 0.0.1 is older than 1.0.0', version: '0.0.1', min: '1.0.0' })
    expect(spawned).toEqual([])
  })

  it('answers the version it found beside the agent info', async () => {
    const r = await probeReviewer({ ...base, reviewer: fake('approve'), version: async () => ({ version: '2.0.0', min: '1.0.0', refusal: null }) })
    expect(r).toEqual({ ok: true, agent: { name: 'fake-agent', title: 'Fake Agent', version: '0.0.1' }, cliVersion: '2.0.0' })
  }, 20_000)

  it('names Pi and its own version, not the adapter that answers for it', async () => {
    const pi = { ...fake('approve'), command: 'pi', preset: 'pi' as const, args: ['acp'] }
    const resolve = async (): Promise<{ ok: true; file: string; args: string[] }> => ({ ok: true, file: fake('approve').command, args: fake('approve').args })
    const r = await probeReviewer({ ...base, reviewer: pi, resolve, version: async () => ({ version: '1.10.0', min: '1.6.1', refusal: null }) })
    expect(r).toEqual({ ok: true, agent: { name: 'pi', title: 'Pi', version: '1.10.0' }, cliVersion: '1.10.0' })
  }, 20_000)

  it('starts the agent as the leader of its own process group', async () => {
    const groups: (boolean | undefined)[] = []
    await probeReviewer({ ...base, spawn: (f, a, o) => (groups.push(o.group), nodeProcFactory(f, a, o)), reviewer: fake('approve') })
    expect(groups).toEqual([true])
  }, 20_000)

  it('passes the preset to the version check, asks afresh and with the environment the agent gets', async () => {
    const seen: unknown[] = []
    await probeReviewer({ ...base, reviewer: { ...fake('approve'), preset: 'opencode' }, version: async (agent, o) => (seen.push(agent, o), null) })
    // Test is how a person sees an update: it never answers from what an earlier start learnt
    expect(seen).toEqual([{ ...fake('approve'), preset: 'opencode' }, { platform: process.platform, fresh: true, env: base.baseEnv }])
  }, 20_000)
})
