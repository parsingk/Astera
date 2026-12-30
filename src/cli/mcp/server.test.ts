import { describe, it, expect, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { PassThrough } from 'node:stream'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hostAddress } from '../../host/address'
import { startHostServer } from '../../host/server'
import { ensureHostKey } from '../../core/host/hostKey'
import { HOST_PROTOCOL } from '../../core/host/protocol'
import { createMcpServer, serveMcp } from './server'
import type { HostLink } from './hostLink'
import { DELEGATION_KEY_MAX } from '../../core/orchestration/types'

const TOOLS = [
  'list_projects', 'get_project', 'list_accounts', 'list_jobs', 'get_job', 'create_job', 'run_job',
  'list_runs', 'get_run', 'stop_run', 'resume_run', 'list_tasks', 'get_task', 'list_questions', 'answer_question',
  'get_completion', 'create_task', 'list_run_configs',
  'list_sessions', 'get_session', 'send_message', 'create_session', 'get_check_output', 'get_task_output',
  'get_pr_status', 'get_ci', 'get_issue', 'create_pr', 'retry_ci', 'create_job_from_issue', 'reconverge_run',
  'list_work_records', 'get_work_record', 'wait_for_run', 'regenerate_work_record',
  'list_job_sources', 'list_source_items', 'get_source_item', 'create_job_from_source',
  'list_agent_profiles', 'list_plugin_tools', 'call_plugin_tool', 'list_agents', 'list_eligible_agents', 'delegate_task', 'get_task_result', 'request_revision', 'request_review', 'cancel_task',
  'list_model_profiles', 'start_run', 'reply_to_worker', 'ask_person', 'start_worker'
]

/** The list tools MCP does not page itself. list_runtimes answers this machine's few pairings whole (remote runtime
 *  design §2.8); list_job_sources answers the few sources whole, and list_source_items is paged by the source, with the
 *  source's own cursor (plugin 4b R4). */
// list_agent_profiles answers this machine's few profiles whole (Agent Profiles design §6), list_plugin_tools the few tools
// the running plugins offer (at most 20 a plugin, plugin agent tools design §1), list_agents the seven catalog agents and at
// most ten registered ones (universal agents Task 6).
// list_model_profiles answers this machine's few model profiles whole, as list_agent_profiles does (model profiles design 3.7).
const UNPAGED = new Set(['list_runtimes', 'list_job_sources', 'list_source_items', 'list_agent_profiles', 'list_plugin_tools', 'list_agents', 'list_eligible_agents', 'list_model_profiles'])

async function connected(link: HostLink) {
  const server = createMcpServer({ link, version: '1.4.1', log: () => {} })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test-client', version: '0' })
  await Promise.all([server.connect(a), client.connect(b)])
  return client
}

const answering = (answers: Record<string, { status: number; body: unknown }>) => {
  const calls: Array<{ cmd: string; args: Record<string, unknown>; request?: string }> = []
  const link: HostLink = {
    call: async (cmd, args, request) => {
      calls.push({ cmd, args, request })
      return answers[cmd] ?? { status: 200, body: {} }
    },
    close: () => {}
  }
  return { link, calls }
}

/** Feeds JSON-RPC lines to `serveMcp` over its own streams and collects what it writes back. */
function served(link: HostLink, drainCapMs?: number) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const lines: string[] = []
  stdout.on('data', (c: Buffer) => lines.push(...c.toString('utf8').split('\n').filter(Boolean)))
  const done = serveMcp({
    env: { ASTERA_PROFILE_DIR: '/nonexistent-astera-mcp-test' },
    platform: process.platform,
    home: '/nonexistent',
    version: '1.4.1',
    stdin,
    stdout,
    link,
    ...(drainCapMs === undefined ? {} : { drainCapMs })
  })
  const send = (m: unknown): void => void stdin.write(JSON.stringify(m) + '\n')
  return { stdin, lines, done, send }
}

/** The one text block a result carries: its sentence, a newline, then its structured data as JSON. */
const textOf = (r: unknown): string => {
  const content = (r as { content: Array<{ type: string; text: string }> }).content
  expect(content).toHaveLength(1)
  return content[0].text
}

/** An error result's data: the JSON after its code/message line. Errors carry no structuredContent. */
const errorOf = (r: unknown): Record<string, unknown> => JSON.parse(textOf(r).split('\n')[1])

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } }
}

describe('the MCP server', () => {
  it('lists exactly the forty-nine tools (a server with no Runtimes behind it)', async () => {
    const client = await connected(answering({}).link)
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort())
  })

  it('marks the reads read-only', async () => {
    const client = await connected(answering({}).link)
    const { tools } = await client.listTools()
    for (const t of tools.filter((t) => t.name.startsWith('list_') || t.name.startsWith('get_')))
      expect(t.annotations?.readOnlyHint).toBe(true)
  })

  it('create_job reads the project and sends its path as cwd, with the coordinator and request id', async () => {
    const { link, calls } = answering({
      'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } },
      'jobs-create': { status: 200, body: { id: 'job_1', objective: 'o' } }
    })
    const client = await connected(link)
    const r = await client.callTool({
      name: 'create_job',
      arguments: { projectId: 'p1', objective: 'o', coordinatorAccountId: 'acc_1', requestId: 'req-1' }
    })
    expect(calls[0]).toMatchObject({ cmd: 'projects-get', args: { id: 'p1' } })
    // `coordinatorAccount`, not `coordinator-account`: the CLI's parser camel-cases every flag
    // (cliArgs.ts `camel`), and run-create reads `args.coordinatorAccount`.
    expect(calls.at(-1)).toEqual({
      cmd: 'jobs-create',
      args: { objective: 'o', cwd: 'D:/repo', coordinatorAccount: 'acc_1' },
      request: 'req-1'
    })
    expect(r.structuredContent).toMatchObject({ id: 'job_1' })
  })

  // G7a: the same bounds run-create holds, refused before anything is sent
  it('create_job refuses more than 20 check names, or one over 100 characters', async () => {
    const { link, calls } = answering({})
    const client = await connected(link)
    const many = Array.from({ length: 21 }, (_, i) => `check-${i}`)
    for (const githubChecks of [many, ['x'.repeat(101)]]) {
      const r = await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', githubLifecycle: true, githubChecks } })
      expect(r.isError).toBe(true)
    }
    expect(calls).toEqual([])
  })

  // G7a final review M9: counted as run-create counts them, once each
  it('create_job counts check names once each, as run-create does', async () => {
    const { link, calls } = answering({
      'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } },
      'jobs-create': { status: 200, body: { id: 'job_1', objective: 'o' } }
    })
    const client = await connected(link)
    const names = [...Array.from({ length: 20 }, (_, i) => `check-${i}`), 'check-0']
    const r = await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', coordinatorAccountId: 'acc_1', githubLifecycle: true, githubChecks: names } })
    expect(r.isError).toBeFalsy()
    expect(calls.at(-1)?.cmd).toBe('jobs-create')
  })

  it('create_job stops at a project the Host does not know', async () => {
    const { link, calls } = answering({ 'projects-get': { status: 404, body: { error: 'unknown project: p9' } } })
    const r = await (await connected(link)).callTool({
      name: 'create_job',
      arguments: { projectId: 'p9', objective: 'o', coordinatorAccountId: 'a' }
    })
    expect(r.isError).toBe(true)
    expect(errorOf(r)).toMatchObject({ code: 'NOT_FOUND', message: 'unknown project: p9' })
    expect(calls.map((c) => c.cmd)).toEqual(['projects-get'])
  })

  it('create_job without an account sends coordinatorProvider, claude unless another is given', async () => {
    const { link, calls } = answering({
      'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } }
    })
    const client = await connected(link)
    await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o' } })
    expect(calls.at(-1)).toMatchObject({ cmd: 'jobs-create', args: { objective: 'o', cwd: 'D:/repo', coordinatorProvider: 'claude' } })
    await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', coordinatorProvider: 'codex' } })
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorProvider: 'codex' })
    // An explicit account wins, and is the only coordinator that reaches the Host.
    await client.callTool({
      name: 'create_job',
      arguments: { projectId: 'p1', objective: 'o', coordinatorAccountId: 'acc_1', coordinatorProvider: 'codex' }
    })
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorAccount: 'acc_1' })
  })

  // Release step 2: a registered Antigravity or OpenCode agent coordinates instead of an account, its work on one account
  it('create_job with coordinatorAgentId sends coordinatorAgent and workerAccount and no provider', async () => {
    const { link, calls } = answering({
      'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } }
    })
    const client = await connected(link)
    const r = await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', coordinatorAgentId: 'ext_0a1b2c3d', workerAccountId: 'acc_w' } })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    expect(calls.at(-1)).toMatchObject({ cmd: 'jobs-create' })
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorAgent: 'ext_0a1b2c3d', workerAccount: 'acc_w' })
    await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', coordinatorAgentId: 'ext_0a1b2c3d' } })
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorAgent: 'ext_0a1b2c3d' })
    // An account or a provider beside it goes too, for the Host to refuse: dropping either would hide the conflict
    await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', coordinatorAgentId: 'ext_0a1b2c3d', coordinatorAccountId: 'acc_1', coordinatorProvider: 'codex' } })
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorAgent: 'ext_0a1b2c3d', coordinatorAccount: 'acc_1', coordinatorProvider: 'codex' })
    // The tools that make a Job from an issue or a source item take the same two fields
    const { tools } = await client.listTools()
    for (const name of ['create_job', 'create_job_from_issue', 'create_job_from_source']) {
      const props = Object.keys((tools.find((t) => t.name === name)?.inputSchema as { properties: Record<string, unknown> }).properties)
      expect(props, name).toEqual(expect.arrayContaining(['coordinatorAgentId', 'workerAccountId']))
    }
    await client.callTool({ name: 'create_job_from_source', arguments: { source: 'github', itemId: '12', projectId: 'p1', coordinatorAgentId: 'ext_0a1b2c3d', workerAccountId: 'acc_w' } })
    expect(calls.at(-1)).toMatchObject({ cmd: 'jobs-create-from-source' })
    expect(calls.at(-1)?.args).toEqual({ source: 'github', item: '12', project: 'p1', coordinatorAgent: 'ext_0a1b2c3d', workerAccount: 'acc_w' })
  })

  it('create_job sends coordinatorKind beside coordinatorAgent, and even without an agent so the Host refuses it', async () => {
    const { link, calls } = answering({
      'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } }
    })
    const client = await connected(link)
    const r = await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', coordinatorAgentId: 'ext_0a1b2c3d', coordinatorAgentKind: 'chat' } })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorAgent: 'ext_0a1b2c3d', coordinatorKind: 'chat' })
    await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', coordinatorAgentKind: 'chat' } })
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorProvider: 'claude', coordinatorKind: 'chat' })
    await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', coordinatorAgentId: 'ext_0a1b2c3d' } })
    expect(calls.at(-1)?.args).not.toHaveProperty('coordinatorKind')
  })

  it('create_job_from_source and create_job_from_issue send coordinatorKind as create_job does', async () => {
    const { link, calls } = answering({
      'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } }
    })
    const client = await connected(link)
    const { tools } = await client.listTools()
    for (const name of ['create_job_from_issue', 'create_job_from_source'])
      expect(Object.keys((tools.find((t) => t.name === name)?.inputSchema as { properties: Record<string, unknown> }).properties), name).toContain('coordinatorAgentKind')
    await client.callTool({ name: 'create_job_from_source', arguments: { source: 'github', itemId: '12', projectId: 'p1', coordinatorAgentId: 'ext_0a1b2c3d', coordinatorAgentKind: 'chat' } })
    expect(calls.at(-1)).toMatchObject({ cmd: 'jobs-create-from-source' })
    expect(calls.at(-1)?.args).toEqual({ source: 'github', item: '12', project: 'p1', coordinatorAgent: 'ext_0a1b2c3d', coordinatorKind: 'chat' })
    await client.callTool({ name: 'create_job_from_issue', arguments: { projectId: 'p1', number: 7, coordinatorAgentId: 'ext_0a1b2c3d', coordinatorAgentKind: 'chat' } })
    expect(calls.at(-1)).toMatchObject({ cmd: 'jobs-create-from-issue' })
    expect(calls.at(-1)?.args).toMatchObject({ coordinatorAgent: 'ext_0a1b2c3d', coordinatorKind: 'chat' })
  })

  it('marks the Host calls of a tools/call as tool calls, and the ones a resources listing makes as not', async () => {
    const seen: Array<{ cmd: string; tool: boolean }> = []
    const link: HostLink = {
      call: async (cmd, _args, _request, opts) => {
        seen.push({ cmd, tool: opts?.tool === true })
        return { status: 200, body: cmd === 'jobs-list' || cmd === 'runs-list' ? [] : { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } }
      },
      close: () => {}
    }
    const client = await connected(link)
    await client.listResources()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((s) => !s.tool)).toBe(true)
    seen.length = 0
    await client.callTool({ name: 'get_project', arguments: { projectId: 'p1' } })
    expect(seen).toEqual([{ cmd: 'projects-get', tool: true }])
  })

  it('create_job with neither still defaults coordinatorProvider to claude', async () => {
    const { link, calls } = answering({
      'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } }
    })
    const client = await connected(link)
    await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o' } })
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorProvider: 'claude' })
    // A worker account alone is sent as it is, for the Host to refuse: it goes with an agent coordinator only
    await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', workerAccountId: 'acc_w' } })
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorProvider: 'claude', workerAccount: 'acc_w' })
  })

  it('create_job with convergence sends it and its knobs to jobs-create as the CLI parser would', async () => {
    const { link, calls } = answering({
      'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } }
    })
    const client = await connected(link)
    const r = await client.callTool({
      name: 'create_job',
      arguments: {
        projectId: 'p1',
        objective: 'o',
        coordinatorAccountId: 'acc_1',
        convergence: true,
        maxFixAttempts: 3,
        maxReviewRounds: 2,
        blockingSeverity: 'medium',
        maxTotalMinutes: 90
      }
    })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    // `--max-fix-attempts` arrives as `maxFixAttempts` (cliArgs.ts `camel`), `--convergence` as true.
    expect(calls.at(-1)?.args).toEqual({
      objective: 'o',
      cwd: 'D:/repo',
      coordinatorAccount: 'acc_1',
      convergence: true,
      maxFixAttempts: 3,
      maxReviewRounds: 2,
      blockingSeverity: 'medium',
      maxTotalMinutes: 90
    })
    // convergence alone turns it on with the default policy; convergence: false sends nothing.
    await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', convergence: true } })
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorProvider: 'claude', convergence: true })
    await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', convergence: false } })
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorProvider: 'claude' })
  })

  it('create_job refuses a convergence knob without convergence: true as INVALID_ARGUMENTS, before calling the Host', async () => {
    const { link, calls } = answering({})
    const client = await connected(link)
    for (const extra of [{ maxFixAttempts: 3 }, { blockingSeverity: 'high' }, { convergence: false, maxTotalMinutes: 30 }]) {
      const r = await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', ...extra } })
      expect(r.isError).toBe(true)
      expect(errorOf(r)).toMatchObject({ code: 'INVALID_ARGUMENTS', message: expect.stringContaining('convergence: true') })
    }
    expect(calls).toEqual([])
  })

  // The same values the Host's run-create takes (command.ts posInt, an integer >= 1), so MCP and the CLI agree.
  it('create_job takes the convergence knobs the Host takes, and refuses the rest before calling it', async () => {
    const { link, calls } = answering({})
    const client = await connected(link)
    for (const knob of [
      { maxFixAttempts: 0 },
      { maxFixAttempts: 1.5 },
      { maxReviewRounds: -1 },
      { maxTotalMinutes: 0 },
      { blockingSeverity: 'low' }
    ]) {
      const r = await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', convergence: true, ...knob } })
      expect(r.isError, JSON.stringify(knob)).toBe(true)
    }
    expect(calls).toEqual([])
    for (const knob of [{ maxFixAttempts: 1 }, { maxFixAttempts: 50 }, { maxReviewRounds: 21 }, { maxTotalMinutes: 5000 }]) {
      const r = await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', convergence: true, ...knob } })
      expect(r.isError, JSON.stringify(knob)).toBeFalsy()
      expect(calls.at(-1)?.args).toMatchObject(knob)
    }
  })

  it('create_job says what convergence does', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    const createJob = tools.find((t) => t.name === 'create_job')!
    expect(createJob.description).toMatch(/convergence/)
    expect(Object.keys(createJob.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(['convergence', 'maxFixAttempts', 'maxReviewRounds', 'blockingSeverity', 'maxTotalMinutes'])
    )
  })

  it('list_accounts marks each provider\'s default and passes no other field', async () => {
    const accounts = [
      { id: 'a1', label: 'one', provider: 'claude', default: true, configDir: 'C:/secret' },
      { id: 'a2', label: 'two', provider: 'claude' }
    ]
    const r = await (await connected(answering({ 'accounts-list': { status: 200, body: accounts } }).link)).callTool({
      name: 'list_accounts',
      arguments: {}
    })
    expect(r.structuredContent).toEqual({
      accounts: [
        { id: 'a1', label: 'one', provider: 'claude', default: true },
        { id: 'a2', label: 'two', provider: 'claude' }
      ]
    })
  })

  it('rejects an objective over the limit before calling the Host', async () => {
    const { link, calls } = answering({})
    const client = await connected(link)
    const r = await client.callTool({
      name: 'create_job',
      arguments: { projectId: 'p1', objective: 'x'.repeat(20_001), coordinatorAccountId: 'a' }
    })
    expect(r.isError).toBe(true)
    expect(calls).toEqual([])
  })

  it('rejects an id over 200 characters and a provider outside claude and codex', async () => {
    const { link, calls } = answering({})
    const client = await connected(link)
    expect((await client.callTool({ name: 'get_run', arguments: { runId: 'r'.repeat(201) } })).isError).toBe(true)
    expect((await client.callTool({ name: 'list_accounts', arguments: { provider: 'gemini' } })).isError).toBe(true)
    expect(calls).toEqual([])
  })

  it('list_jobs with a projectId reads the project and filters by its folder', async () => {
    const { link, calls } = answering({
      'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } },
      'jobs-list': { status: 200, body: [] }
    })
    const r = await (await connected(link)).callTool({ name: 'list_jobs', arguments: { projectId: 'p1', status: 'running' } })
    expect(r.isError).toBeFalsy()
    expect(calls).toEqual([
      { cmd: 'projects-get', args: { id: 'p1' }, request: undefined },
      { cmd: 'jobs-list', args: { status: 'running', project: 'D:/repo' }, request: undefined }
    ])
  })

  it('list_jobs with an unknown projectId answers the projects-get NOT_FOUND and lists nothing', async () => {
    const { link, calls } = answering({ 'projects-get': { status: 404, body: { error: 'unknown project: p9' } } })
    const r = await (await connected(link)).callTool({ name: 'list_jobs', arguments: { projectId: 'p9' } })
    expect(r.isError).toBe(true)
    expect(errorOf(r)).toMatchObject({ code: 'NOT_FOUND', message: 'unknown project: p9' })
    expect(calls.map((c) => c.cmd)).toEqual(['projects-get'])
  })

  it('sends each tool as its Host command with the flags its handler reads', async () => {
    const cases: Array<[string, Record<string, unknown>, string, Record<string, unknown>]> = [
      ['list_projects', {}, 'projects-list', {}],
      ['get_project', { projectId: 'p1' }, 'projects-get', { id: 'p1' }],
      ['list_accounts', {}, 'accounts-list', {}],
      ['list_accounts', { provider: 'codex' }, 'accounts-list', { agent: 'codex' }],
      ['list_jobs', {}, 'jobs-list', {}],
      ['list_jobs', { status: 'running' }, 'jobs-list', { status: 'running' }],
      ['get_job', { jobId: 'job_1' }, 'jobs-get', { id: 'job_1' }],
      ['run_job', { jobId: 'job_1' }, 'jobs-run', { id: 'job_1' }],
      ['list_runs', {}, 'runs-list', {}],
      ['list_runs', { jobId: 'job_1' }, 'runs-list', { job: 'job_1' }],
      ['get_run', { runId: 'run_1' }, 'runs-get', { id: 'run_1' }],
      ['stop_run', { runId: 'run_1' }, 'runs-stop', { id: 'run_1' }],
      ['resume_run', { runId: 'run_1' }, 'runs-resume', { id: 'run_1' }],
      // `brief`: the Host bounds each spec to 160 characters (command.ts tasks-list).
      ['list_tasks', { runId: 'run_1' }, 'tasks-list', { run: 'run_1', brief: true }],
      ['get_task', { taskId: 'task_1' }, 'tasks-get', { id: 'task_1' }],
      ['list_questions', {}, 'questions-list', {}],
      ['list_questions', { runId: 'run_1', status: 'open' }, 'questions-list', { run: 'run_1', status: 'open' }],
      ['answer_question', { questionId: 'gat_1', answer: 'yes' }, 'questions-answer', { id: 'gat_1', answer: 'yes' }],
      ['get_completion', { runId: 'run_1' }, 'runs-completion', { id: 'run_1' }]
    ]
    const { link, calls } = answering({})
    const client = await connected(link)
    for (const [name, input, cmd, args] of cases) {
      await client.callTool({ name, arguments: input })
      expect(calls.at(-1), name).toEqual({ cmd, args, request: undefined })
    }
  })

  it('passes a requestId on to the Host', async () => {
    const { link, calls } = answering({})
    await (await connected(link)).callTool({ name: 'run_job', arguments: { jobId: 'job_1', requestId: 'req-9' } })
    expect(calls.at(-1)).toEqual({ cmd: 'jobs-run', args: { id: 'job_1' }, request: 'req-9' })
  })

  it('maps a Host refusal to its CLI code, message and next steps', async () => {
    const client = await connected(
      answering({ 'jobs-run': { status: 409, body: { error: 'job job_1 is already running (run run_2)' } } }).link
    )
    const r = await client.callTool({ name: 'run_job', arguments: { jobId: 'job_1' } })
    expect(r.isError).toBe(true)
    expect(errorOf(r)).toMatchObject({ code: 'CONFLICT', message: 'job job_1 is already running (run run_2)' })
    expect(Array.isArray(errorOf(r).nextSteps)).toBe(true)
  })

  it('a refusal naming a request in flight points at requests show and carries the id as details', async () => {
    const client = await connected(
      answering({ 'jobs-run': { status: 409, body: { error: 'request rq-1 is already running', requestId: 'rq-1' } } }).link
    )
    const r = await client.callTool({ name: 'run_job', arguments: { jobId: 'job_1', requestId: 'rq-1' } })
    const data = errorOf(r) as { nextSteps: string[]; details?: Record<string, unknown> }
    expect(data.details).toEqual({ requestId: 'rq-1' })
    expect(data.nextSteps.some((s) => s.includes('requests show') && s.includes('rq-1'))).toBe(true)
  })

  // Agent Profiles follow-up: a refusal that says why in a word carries the word, as the CLI's envelope does
  it("a refusal with a reason carries it as details, an agent profile's included", async () => {
    const error = 'agent profile Unattended runs without permission checks'
    const client = await connected(
      answering({ 'tasks-add': { status: 403, body: { error, reason: 'agent-profile-bypass-refused' } } }).link
    )
    const r = await client.callTool({ name: 'create_task', arguments: { jobId: 'job_1', spec: 's', agentProfileId: 'Unattended' } })
    expect(errorOf(r)).toMatchObject({ code: 'PERMISSION_DENIED', message: error, details: { reason: 'agent-profile-bypass-refused' } })
  })

  it('a refusal naming no ids carries no details', async () => {
    const client = await connected(answering({ 'runs-get': { status: 404, body: { error: 'unknown run: run_9' } } }).link)
    const r = await client.callTool({ name: 'get_run', arguments: { runId: 'run_9' } })
    expect('details' in errorOf(r)).toBe(false)
  })

  it('run_job hides the Run fields get_run hides', async () => {
    const run = {
      id: 'run_1',
      jobId: 'job_1',
      ordinal: 1,
      coordinatorStop: { at: 'T' },
      coordinatorStartingAt: 'T',
      coordinatorStopPending: true,
      externalCoordinatorSessionId: 'sess-drv'
    }
    const client = await connected(answering({ 'jobs-run': { status: 200, body: run } }).link)
    const data = (await client.callTool({ name: 'run_job', arguments: { jobId: 'job_1' } })).structuredContent as object
    expect(data).toMatchObject({ id: 'run_1', jobId: 'job_1' })
    for (const hidden of ['coordinatorStop', 'coordinatorStartingAt', 'coordinatorStopPending', 'externalCoordinatorSessionId'])
      expect(hidden in data).toBe(false)
  })

  // Read only: the count and the mark say a person must answer a prompt in Astera; no tool answers it.
  it('get_run carries waitingForApproval and get_task carries it on the attempt', async () => {
    const client = await connected(
      answering({
        'runs-get': { status: 200, body: { id: 'run_1', jobId: 'job_1', waitingForApproval: 2 } },
        'tasks-get': { status: 200, body: { id: 't1', attempts: [{ id: 'd1' }, { id: 'd2', waitingForApproval: true }] } }
      }).link
    )
    const run = await client.callTool({ name: 'get_run', arguments: { runId: 'run_1' } })
    expect(run.structuredContent).toMatchObject({ id: 'run_1', waitingForApproval: 2 })
    const task = await client.callTool({ name: 'get_task', arguments: { taskId: 't1' } })
    expect((task.structuredContent as { attempts: unknown[] }).attempts).toEqual([{ id: 'd1' }, { id: 'd2', waitingForApproval: true }])
  })

  it('carries the data in content too: the sentence, a newline, then the structured data as JSON', async () => {
    const client = await connected(answering({ 'runs-get': { status: 200, body: { id: 'run_1', jobId: 'job_1' } } }).link)
    const ok = await client.callTool({ name: 'get_run', arguments: { runId: 'run_1' } })
    const [sentence, json] = textOf(ok).split('\n')
    expect(sentence).toBe('Get a Run.')
    expect(JSON.parse(json)).toEqual(ok.structuredContent)

    const failing = await connected(answering({ 'runs-get': { status: 404, body: { error: 'unknown run: run_1' } } }).link)
    const err = await failing.callTool({ name: 'get_run', arguments: { runId: 'run_1' } })
    const [line, errJson] = textOf(err).split('\n')
    expect(line).toBe('NOT_FOUND: unknown run: run_1')
    expect(JSON.parse(errJson)).toMatchObject({ code: 'NOT_FOUND', message: 'unknown run: run_1' })
    expect(Array.isArray(JSON.parse(errJson).nextSteps)).toBe(true)
    // Cursor validates structuredContent even on an error, so an error carries none (Task 12 U6).
    expect(err.structuredContent).toBeUndefined()
  })

  it('redacts free text but leaves ids and paths alone', async () => {
    const token = 'sk-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const client = await connected(
      answering({
        'jobs-get': { status: 200, body: { id: 'job_1', objective: `use ${token}`, cwd: `D:/repo/${token}` } }
      }).link
    )
    const data = (await client.callTool({ name: 'get_job', arguments: { jobId: 'job_1' } })).structuredContent as Record<
      string,
      unknown
    >
    expect(data.cwd).toBe(`D:/repo/${token}`)
    expect(String(data.objective)).not.toContain(token)
  })

  it('maps a link failure to its code', async () => {
    const link: HostLink = { call: async () => ({ code: 'HOST_NOT_RUNNING', message: 'm' }), close: () => {} }
    const r = await (await connected(link)).callTool({ name: 'list_jobs', arguments: {} })
    expect(r.isError).toBe(true)
    expect(errorOf(r)).toMatchObject({ code: 'HOST_NOT_RUNNING' })
  })

  it('shapes results through the public allowlist and redacts free text', async () => {
    const client = await connected(
      answering({
        'questions-list': {
          status: 200,
          body: [{ id: 'gat_1', question: 'use token sk-abcdefghijklmnopqrstuvwxyz0123456789?', internal: 1 }]
        }
      }).link
    )
    const r = await client.callTool({ name: 'list_questions', arguments: { runId: 'run_1' } })
    const q = (r.structuredContent as { questions: Array<Record<string, unknown>> }).questions[0]
    expect('internal' in q).toBe(false)
    expect(String(q.question)).not.toContain('sk-abcdefghijklmnopqrstuvwxyz0123456789')
  })

  it('returns no raw check output from list_tasks or get_task, at any depth', async () => {
    const check = { configId: 'c1', name: 'test', status: 'failed', exitCode: 1, outputTail: 'raw validator log', diagnostics: [{ message: 'a > b', detail: 'raw validator words' }] }
    const task = { id: 't1', runId: 'run_1', title: 'x', status: 'failed', checks: [check] }
    const client = await connected(
      answering({
        'tasks-list': { status: 200, body: [task] },
        'tasks-get': { status: 200, body: { ...task, attempts: [{ id: 'd1', nested: { checks: [check] } }] } }
      }).link
    )
    const listed = await client.callTool({ name: 'list_tasks', arguments: { runId: 'run_1' } })
    const got = await client.callTool({ name: 'get_task', arguments: { taskId: 't1' } })
    for (const r of [listed, got]) {
      expect(JSON.stringify(r.structuredContent)).not.toContain('outputTail')
      expect(textOf(r)).not.toContain('raw validator log')
      expect(JSON.stringify(r.structuredContent) + textOf(r)).not.toContain('raw validator words')
    }
    const t = (listed.structuredContent as { tasks: Array<{ checks: Array<Record<string, unknown>> }> }).tasks[0]
    expect(t.checks[0]).toMatchObject({ configId: 'c1', status: 'failed', exitCode: 1 })
  })

  it('redacts review issue descriptions, suggested fixes and retryOnceFailed', async () => {
    const token = 'sk-abcdefghijklmnopqrstuvwxyz0123456789'
    const client = await connected(
      answering({
        'tasks-get': {
          status: 200,
          body: {
            id: 't1',
            reviewIssues: [{ id: 'i1', title: 't', description: `leaks ${token}`, suggestedFix: `drop ${token}` }],
            retryOnceFailed: `failed with ${token}`
          }
        }
      }).link
    )
    const r = await client.callTool({ name: 'get_task', arguments: { taskId: 't1' } })
    expect(JSON.stringify(r.structuredContent)).not.toContain(token)
  })

  it('resume_run takes a requestId, hides the Run fields get_run hides, and stop_run points at it', async () => {
    const run = { id: 'run_1', jobId: 'job_1', ordinal: 1, coordinatorStop: { at: 'T' }, coordinatorStartingAt: 'T' }
    const { link, calls } = answering({ 'runs-resume': { status: 200, body: run } })
    const client = await connected(link)
    const r = await client.callTool({ name: 'resume_run', arguments: { runId: 'run_1', requestId: 'rq-2' } })
    expect(calls.at(-1)).toEqual({ cmd: 'runs-resume', args: { id: 'run_1' }, request: 'rq-2' })
    expect(r.structuredContent).toEqual({ id: 'run_1', jobId: 'job_1', ordinal: 1 })
    const { tools } = await client.listTools()
    expect(tools.find((t) => t.name === 'stop_run')?.description).toContain('Use resume_run to continue it.')
    expect(tools.find((t) => t.name === 'resume_run')?.annotations?.readOnlyHint).toBe(false)
  })

  it('get_completion redacts a secret in a failure summary and keeps the rest of the line', async () => {
    const token = 'sk-abcdefghijklmnopqrstuvwxyz0123456789'
    const body = {
      runId: 'run_1',
      jobId: 'job_1',
      state: 'failed',
      tasks: [{ taskId: 't1', title: 'x', state: 'failed', attempt: 0, maxAttempts: null, detail: null, failureSummary: `build failed (exit 2): key ${token}` }]
    }
    const r = await (await connected(answering({ 'runs-completion': { status: 200, body } }).link)).callTool({
      name: 'get_completion',
      arguments: { runId: 'run_1' }
    })
    const summary = String((r.structuredContent as { tasks: Array<{ failureSummary: string }> }).tasks[0].failureSummary)
    expect(summary).not.toContain(token)
    expect(summary).toContain('build failed (exit 2): key ')
    expect(textOf(r)).not.toContain(token)
  })

  it('get_completion redacts a secret in lastFailure', async () => {
    const token = 'sk-abcdefghijklmnopqrstuvwxyz0123456789'
    const body = {
      runId: 'run_1',
      jobId: 'job_1',
      state: 'converged',
      tasks: [{ taskId: 't1', title: 'x', state: 'converged', attempt: 1, maxAttempts: 3, detail: null, failureSummary: null, lastFailure: `build failed (exit 2): key ${token}` }]
    }
    const r = await (await connected(answering({ 'runs-completion': { status: 200, body } }).link)).callTool({
      name: 'get_completion',
      arguments: { runId: 'run_1' }
    })
    const last = String((r.structuredContent as { tasks: Array<{ lastFailure: string }> }).tasks[0].lastFailure)
    expect(last).not.toContain(token)
    expect(last).toContain('build failed (exit 2): key ')
    expect(textOf(r)).not.toContain(token)
  })

  // Plugin Phase 5 C13: a plugin check's words, its findings and its link are the plugin's text, as a check's output is
  it('get_completion redacts a secret in a plugin check’s summary, findings and link, and keeps the rest', async () => {
    const token = 'sk-abcdefghijklmnopqrstuvwxyz0123456789'
    const check = {
      configId: 'plugin:x',
      name: 'Debug leftovers',
      status: 'failed',
      summary: `leaked ${token}`,
      diagnostics: [{ file: `src/${token}.js`, line: 2, message: `adds ${token}`, severity: 'error' }],
      externalUrl: `https://ci.example/r?key=${token}`
    }
    const detail = { taskId: 't1', checks: [check], blockingIssues: [], otherIssueCount: 0, suspiciousFiles: [], policyChanged: false }
    const body = { runId: 'run_1', jobId: 'job_1', state: 'failed', tasks: [{ taskId: 't1', title: 'x', state: 'failed', attempt: 0, maxAttempts: null, detail, failureSummary: null }] }
    const r = await (await connected(answering({ 'runs-completion': { status: 200, body } }).link)).callTool({ name: 'get_completion', arguments: { runId: 'run_1' } })
    expect(textOf(r)).not.toContain(token)
    const kept = (r.structuredContent as { tasks: Array<{ detail: { checks: Array<Record<string, unknown>> } }> }).tasks[0].detail.checks[0]
    expect(kept).toMatchObject({ configId: 'plugin:x', name: 'Debug leftovers', status: 'failed', diagnostics: [{ line: 2, severity: 'error' }] })
    expect(String(kept.summary)).toContain('leaked ')
    expect(JSON.stringify(kept.diagnostics)).toContain('src/')
    expect(String(kept.externalUrl)).toContain('https://ci.example/r?key=')
  })

  // Plugin Phase 5 C6, C7: the id goes as it is, and a missing plugin is a refusal a client can branch on
  // Phase 5 A1
  it('create_task passes an external agent as tasks add takes it', async () => {
    const { link, calls } = answering({ 'tasks-add': { status: 200, body: { id: 'tsk_1' } } })
    await (await connected(link)).callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 'Fix', externalAgentId: 'ext_0a1b2c3d' } })
    expect(calls.some((c) => c.cmd === 'jobs-get')).toBe(false)
    expect(calls.find((c) => c.cmd === 'tasks-add')).toMatchObject({ args: { run: 'run_1', externalAgent: 'ext_0a1b2c3d' } })
  })

  // Universal agents Task 18: a Task names its own reviewer when it is made, as `tasks add --reviewer` takes it
  it('create_task names the computer it runs on, and defaults no account of this one there', async () => {
    const { link, calls } = answering({ 'tasks-add': { status: 200, body: { id: 'tsk_1' } } })
    await (await connected(link)).callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 'Fix', on: 'build-box' } })
    expect(calls.some((c) => c.cmd === 'jobs-get')).toBe(false)
    const { args } = calls.find((c) => c.cmd === 'tasks-add')!
    expect(args).toMatchObject({ on: 'build-box' })
    expect(args).not.toHaveProperty('account')
  })

  it('create_task passes its reviewer as tasks add takes it, and sends none when none is given', async () => {
    const { link, calls } = answering({ 'tasks-add': { status: 200, body: { id: 'tsk_1' } } })
    const client = await connected(link)
    await client.callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 'Fix', accountId: 'acc_1', review: true, reviewer: 'ext_0a1b2c3d' } })
    expect(calls.filter((c) => c.cmd === 'tasks-add').at(-1)).toMatchObject({ args: { run: 'run_1', account: 'acc_1', review: true, reviewer: 'ext_0a1b2c3d' } })
    await client.callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 'Fix', accountId: 'acc_1' } })
    expect(calls.filter((c) => c.cmd === 'tasks-add').at(-1)?.args).not.toHaveProperty('reviewer')
    const { tools } = await client.listTools()
    expect(JSON.stringify(tools.find((t) => t.name === 'create_task')?.inputSchema)).toContain('list_eligible_agents')
  })

  it('create_task passes a plugin check’s id as it is, and a missing plugin comes back as PLUGIN_CAPABILITY_MISSING with its step', async () => {
    const { link, calls } = answering({
      'tasks-add': { status: 409, body: { error: 'no plugin astera-x is installed', code: 'PLUGIN_CAPABILITY_MISSING' } }
    })
    const r = await (await connected(link)).callTool({
      name: 'create_task',
      arguments: { jobId: 'job_1', spec: 'Fix', accountId: 'acc_1', validate: ['npm-test', 'plugin:astera-x'] }
    })
    expect(calls.at(-1)).toMatchObject({ cmd: 'tasks-add', args: { validate: 'npm-test,plugin:astera-x' } })
    expect(r.isError).toBe(true)
    expect(errorOf(r)).toMatchObject({ code: 'PLUGIN_CAPABILITY_MISSING', message: 'no plugin astera-x is installed', nextSteps: ['astera plugins list'] })
  })

  it('tells a client the plugin check ids create_task takes, what a plugin check carries, and that a question with options takes one', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    const of = (n: string) => tools.find((t) => t.name === n)!
    expect(JSON.stringify(of('create_task').inputSchema)).toContain('plugin:<pluginId>')
    expect(of('create_task').description).toContain('plugin:<pluginId>')
    // 5b final review M9: only a check-unavailable question refuses an answer that is not one of its options
    expect(of('answer_question').description).toContain('A check that could not be made (kind check-unavailable) refuses any answer but retry, skip-check or mark-failed.')
    // GitHub lifecycle G3b2
    expect(of('answer_question').description).toContain('A question about a GitHub lifecycle round (kind github-*) takes only the options it lists, among wait, no-ci, continue, retry, rerun, mark-failed and pr-<n>.')
    expect(of('answer_question').description).not.toContain('takes one of them')
    expect(of('get_completion').description).toMatch(/diagnostics.*externalUrl.*check-unavailable/)
    // 5b final review M10: a plugin's check has no output; its findings are in get_completion
    expect(of('get_check_output').description).toContain("A plugin's check (plugin:<pluginId>) has no output: read its findings in get_completion.")
  })

  it('every list tool takes a limit of 1 to 200', async () => {
    const client = await connected(answering({}).link)
    const { tools } = await client.listTools()
    for (const t of tools.filter((t) => t.name.startsWith('list_') && !UNPAGED.has(t.name)))
      expect(t.inputSchema.properties?.limit, t.name).toMatchObject({ minimum: 1, maximum: 200 })
    expect((await client.callTool({ name: 'list_jobs', arguments: { limit: 201 } })).isError).toBe(true)
    expect((await client.callTool({ name: 'list_jobs', arguments: { limit: 0 } })).isError).toBe(true)
  })

  it('list_jobs comes newest first, cut to the limit, and says it was cut', async () => {
    const jobs = [1, 2, 3].map((i) => ({ id: `job_${i}`, objective: 'o', createdAt: `2026-10-0${i}T00:00:00.000Z` }))
    const { link, calls } = answering({ 'jobs-list': { status: 200, body: jobs } })
    const client = await connected(link)
    const cut = await client.callTool({ name: 'list_jobs', arguments: { limit: 2 } })
    expect(calls.at(-1)).toEqual({ cmd: 'jobs-list', args: {}, request: undefined })
    expect(cut.structuredContent).toEqual({ jobs: [jobs[2], jobs[1]], truncated: true, total: 3, nextCursor: expect.any(String) })
    expect(textOf(cut).split('\n')[0]).toBe('List Jobs (2 of 3).')
    const whole = await client.callTool({ name: 'list_jobs', arguments: {} })
    expect(whole.structuredContent).toEqual({ jobs: [jobs[2], jobs[1], jobs[0]] })
  })

  // Spec §48: every list tool pages with an opaque cursor; the cursor never reaches the Host.
  it('every list tool takes a cursor, and a cut list pages through it in the same order', async () => {
    const jobs = [1, 2, 3, 4, 5].map((i) => ({ id: `job_${i}`, objective: 'o', createdAt: `2026-10-0${i}T00:00:00.000Z` }))
    const { link, calls } = answering({ 'jobs-list': { status: 200, body: jobs } })
    const client = await connected(link)
    const { tools } = await client.listTools()
    for (const t of tools.filter((t) => t.name.startsWith('list_') && !UNPAGED.has(t.name))) {
      expect(t.inputSchema.properties?.cursor, t.name).toMatchObject({ type: 'string' })
      // What an agent reads to know when to stop paging, and what truncated and total mean.
      const limitText = String((t.inputSchema.properties?.limit as { description?: string }).description)
      const cursorText = String((t.inputSchema.properties?.cursor as { description?: string }).description)
      expect(limitText, t.name).toContain('truncated: true and total mean the list is not whole')
      for (const text of [limitText, cursorText]) expect(text, t.name).toContain('No nextCursor means this is the last page')
    }
    const seen: string[] = []
    let cursor: string | undefined
    for (let page = 0; page < 3; page++) {
      const r = await client.callTool({ name: 'list_jobs', arguments: { limit: 2, ...(cursor ? { cursor } : {}) } })
      const data = r.structuredContent as { jobs: Array<{ id: string }>; truncated?: boolean; total?: number; nextCursor?: string }
      seen.push(...data.jobs.map((j) => j.id))
      expect(data).toMatchObject({ truncated: true, total: 5 })
      cursor = data.nextCursor
      expect(JSON.parse(textOf(r).split('\n')[1])).toEqual(data)
    }
    expect(seen).toEqual(['job_5', 'job_4', 'job_3', 'job_2', 'job_1'])
    expect(cursor).toBeUndefined()
    for (const c of calls) expect(c.args).toEqual({})
  })

  it("refuses another tool's cursor and a malformed one as INVALID_ARGUMENTS, before calling the Host", async () => {
    const runs = [1, 2, 3].map((i) => ({ id: `run_${i}`, jobId: 'job_1', ordinal: i, createdAt: `2026-10-0${i}T00:00:00.000Z` }))
    const { link, calls } = answering({ 'runs-list': { status: 200, body: runs } })
    const client = await connected(link)
    const first = await client.callTool({ name: 'list_runs', arguments: { limit: 1 } })
    const runsCursor = (first.structuredContent as { nextCursor: string }).nextCursor
    const before = calls.length
    const foreign = await client.callTool({ name: 'list_jobs', arguments: { cursor: runsCursor } })
    expect(foreign.isError).toBe(true)
    expect(errorOf(foreign)).toMatchObject({ code: 'INVALID_ARGUMENTS', message: expect.stringContaining('list_runs') })
    const junk = await client.callTool({ name: 'list_jobs', arguments: { cursor: 'not-a-cursor' } })
    expect(errorOf(junk)).toMatchObject({ code: 'INVALID_ARGUMENTS', message: expect.stringContaining('cursor') })
    // list_jobs with a projectId reads the project first; a bad cursor stops it before that too.
    const withProject = await client.callTool({ name: 'list_jobs', arguments: { projectId: 'p1', cursor: 'not-a-cursor' } })
    expect(errorOf(withProject)).toMatchObject({ code: 'INVALID_ARGUMENTS' })
    expect(calls.length).toBe(before)
  })

  // Flow B (brief P2): an external agent lays the Tasks out itself. The Host's tasks-add reads the
  // CLI parser's shapes: `--deps` arrives as a JSON array (cliArgs.ts JSON_ARRAY), `--validate` and
  // `--account` as comma lists, `--review` as true.
  it('create_task sends tasks-add with the keys the handler reads', async () => {
    const { link, calls } = answering({ 'tasks-add': { status: 200, body: { id: 'tsk_2', spec: 's', status: 'pending' } } })
    const client = await connected(link)
    const r = await client.callTool({
      name: 'create_task',
      arguments: {
        runId: 'run_1',
        spec: 's',
        title: 't',
        deps: ['tsk_1'],
        accountId: 'acc_1',
        validate: ['test', 'lint'],
        review: true,
        requestId: 'rq-t'
      }
    })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    expect(calls).toEqual([
      {
        cmd: 'tasks-add',
        args: { run: 'run_1', spec: 's', title: 't', deps: ['tsk_1'], account: 'acc_1', validate: 'test,lint', review: true },
        request: 'rq-t'
      }
    ])
    expect(r.structuredContent).toMatchObject({ id: 'tsk_2' })
    await client.callTool({ name: 'create_task', arguments: { jobId: 'job_1', spec: 's', accountId: 'acc_1' } })
    expect(calls.at(-1)?.args).toEqual({ job: 'job_1', spec: 's', account: 'acc_1' })
  })

  // Agent Profiles design §6: a Job, a Task and a session may run as an agent profile, by its id or its name
  it('create_job, create_task and create_session pass agentProfileId as the CLI flag --agent-profile', async () => {
    const { link, calls } = answering({
      'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } },
      'jobs-get': { status: 200, body: { id: 'job_1', coordinatorAccountId: 'coord_1' } }
    })
    const client = await connected(link)
    await client.callTool({ name: 'create_job', arguments: { projectId: 'p1', objective: 'o', coordinatorAccountId: 'acc_1', agentProfileId: 'Reviewer' } })
    expect(calls.at(-1)?.args).toEqual({ objective: 'o', cwd: 'D:/repo', coordinatorAccount: 'acc_1', agentProfile: 'Reviewer' })
    await client.callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 's', accountId: 'acc_1', agentProfileId: 'Reviewer' } })
    expect(calls.at(-1)?.args).toEqual({ run: 'run_1', spec: 's', account: 'acc_1', agentProfile: 'Reviewer' })
    // With a profile and no account, the profile's accounts are the Task's: no coordinator account is read
    calls.length = 0
    await client.callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 's', agentProfileId: 'ap_000000000001' } })
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([['tasks-add', { run: 'run_1', spec: 's', agentProfile: 'ap_000000000001' }]])
    // A session from a profile with no account starts on the profile's first account: no default is looked up
    calls.length = 0
    await client.callTool({ name: 'create_session', arguments: { projectId: 'p1', agentProfileId: 'Reviewer' } })
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['projects-get', { id: 'p1' }],
      ['sessions-create', { cwd: 'D:/repo', agentProfile: 'Reviewer' }]
    ])
  })

  it("create_task without an accountId on a Job that runs as a profile takes the profile's accounts, not the coordinator's", async () => {
    const { link, calls } = answering({ 'jobs-get': { status: 200, body: { id: 'job_1', coordinatorAccountId: 'coord_1', agentProfileId: 'ap_000000000001' } } })
    await (await connected(link)).callTool({ name: 'create_task', arguments: { jobId: 'job_1', spec: 's' } })
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['jobs-get', { id: 'job_1' }],
      ['tasks-add', { job: 'job_1', spec: 's' }]
    ])
  })

  it('list_agent_profiles reads the profiles whole, in the public shape, and is a read', async () => {
    const profile = { id: 'ap_000000000001', name: 'Reviewer', status: 'active', accountIds: ['acc_1'], mcpExclude: [], permission: 'ask', createdAt: 'T', updatedAt: 'T', internal: 1 }
    const { link, calls } = answering({ 'agent-profiles-list': { status: 200, body: { profiles: [profile] } } })
    const client = await connected(link)
    const r = await client.callTool({ name: 'list_agent_profiles', arguments: {} })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    expect(calls).toEqual([{ cmd: 'agent-profiles-list', args: {}, request: undefined }])
    const { internal: _i, ...shaped } = profile
    expect(r.structuredContent).toEqual({ profiles: [shaped] })
    const { tools } = await client.listTools()
    expect(tools.find((t) => t.name === 'list_agent_profiles')?.annotations?.readOnlyHint).toBe(true)
    // No tool changes a profile: they change only from the app and the CLI (model profiles only from the app)
    expect(tools.map((t) => t.name).filter((n) => n.includes('profile'))).toEqual(['list_agent_profiles', 'list_model_profiles'])
  })

  // Model profiles design 3.7: the model profiles a Task may name, read only, as the Host answers model-profiles-list
  // Fix round 1: each profile by its listed fields alone, its endpoint as baseUrl, so a field the store gains later (a
  // credential's reference) never reaches an MCP client
  it('list_model_profiles reads model-profiles-list whole, each profile by its listed fields alone, and is a read', async () => {
    const shown = { id: 'mp_0123456789ab', name: 'GPT OSS', agentProviderId: 'opencode', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', status: 'active', allowInCollaboration: true }
    const stored = {
      ...shown,
      revision: 3,
      runtimeId: 'local',
      authKind: 'local-no-auth',
      endpoint: { baseUrl: 'http://127.0.0.1:11434', headers: { authorization: 'Bearer x' } },
      billingKind: 'local',
      credentialRef: 'cred_secret',
      createdAt: '2026-12-13T00:00:00.000Z',
      updatedAt: '2026-12-13T00:00:00.000Z'
    }
    const { link, calls } = answering({ 'model-profiles-list': { status: 200, body: { profiles: [stored], allowedEndpoints: ['http://10.0.0.5:11434'], secret: 'x' } } })
    const client = await connected(link)
    const r = await client.callTool({ name: 'list_model_profiles', arguments: {} })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    expect(calls).toEqual([{ cmd: 'model-profiles-list', args: {}, request: undefined }])
    expect(r.structuredContent).toEqual({ profiles: [{ ...shown, baseUrl: 'http://127.0.0.1:11434' }], allowedEndpoints: ['http://10.0.0.5:11434'] })
    expect(JSON.stringify(r.content)).not.toContain('cred_secret')
    expect(JSON.stringify(r.content)).not.toContain('Bearer')
    const { tools } = await client.listTools()
    const tool = tools.find((t) => t.name === 'list_model_profiles')
    expect(tool?.annotations?.readOnlyHint).toBe(true)
    expect(tool?.description).toContain('modelProfileId')
  })

  it('create_task and delegate_task send a model profile id as --model-profile and --reviewer-model-profile, ids only', async () => {
    const task = { id: 'tsk_1', runId: 'run_1', title: 'o', spec: 'o', deps: [], status: 'ready' }
    const { link, calls } = answering({ 'tasks-add': { status: 200, body: task }, 'tasks-delegate': { status: 201, body: { task, placedBy: 'astera' } } })
    const client = await connected(link)
    const made = await client.callTool({
      name: 'create_task',
      arguments: { runId: 'run_1', spec: 'Fix', externalAgentId: 'ext_0000c0de', modelProfileId: 'mp_0123456789ab', reviewer: 'ext_0000c0de', reviewerModelProfileId: 'mp_aaaaaaaaaaaa' }
    })
    expect(made.isError, JSON.stringify(made.content)).toBeFalsy()
    expect(calls.find((c) => c.cmd === 'tasks-add')?.args).toEqual({
      run: 'run_1', spec: 'Fix', externalAgent: 'ext_0000c0de', reviewer: 'ext_0000c0de', modelProfile: 'mp_0123456789ab', reviewerModelProfile: 'mp_aaaaaaaaaaaa'
    })
    const delegated = await client.callTool({
      name: 'delegate_task',
      arguments: { runId: 'run_1', objective: 'o', agent: 'ext_0000c0de', modelProfileId: 'mp_0123456789ab', reviewer: 'ext_0000c0de', reviewerModelProfileId: 'mp_aaaaaaaaaaaa' }
    })
    expect(delegated.isError, JSON.stringify(delegated.content)).toBeFalsy()
    expect(calls.find((c) => c.cmd === 'tasks-delegate')?.args).toEqual({
      run: 'run_1', objective: 'o', agent: 'ext_0000c0de', reviewer: 'ext_0000c0de', modelProfile: 'mp_0123456789ab', reviewerModelProfile: 'mp_aaaaaaaaaaaa'
    })
    // None given: none sent
    await client.callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 'Fix', externalAgentId: 'ext_0000c0de' } })
    expect(calls.filter((c) => c.cmd === 'tasks-add').at(-1)?.args).not.toHaveProperty('modelProfile')
    const before = calls.length
    // A name is not an id: refused before anything is sent
    for (const [name, args] of [
      ['create_task', { runId: 'run_1', spec: 'Fix', externalAgentId: 'ext_0000c0de', modelProfileId: 'GPT OSS' }],
      ['create_task', { runId: 'run_1', spec: 'Fix', reviewer: 'ext_0000c0de', reviewerModelProfileId: 'mp_123' }],
      ['delegate_task', { runId: 'run_1', objective: 'o', agent: 'ext_0000c0de', modelProfileId: 'gpt' }],
      ['delegate_task', { runId: 'run_1', objective: 'o', agent: 'ext_0000c0de', reviewerModelProfileId: 'MP_0123456789AB' }]
    ] as const)
      expect((await client.callTool({ name, arguments: args })).isError, `${name} ${JSON.stringify(args)}`).toBe(true)
    expect(calls).toHaveLength(before)
  })

  // Model profiles design 3.11: a Task may require its reviews to be by a different model, sent as the bare
  // --require-different-model; false or absent sends nothing
  it('create_task and delegate_task send requireDifferentModel as the bare flag, and only when true', async () => {
    const task = { id: 'tsk_1', runId: 'run_1', title: 'o', spec: 'o', deps: [], status: 'ready', requireDifferentModel: true }
    const { link, calls } = answering({ 'tasks-add': { status: 200, body: task }, 'tasks-delegate': { status: 201, body: { task, placedBy: 'astera' } } })
    const client = await connected(link)
    const made = await client.callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 'Fix', accountId: 'acc1', review: true, requireDifferentModel: true } })
    expect(made.isError, JSON.stringify(made.content)).toBeFalsy()
    expect(calls.find((c) => c.cmd === 'tasks-add')?.args).toEqual({ run: 'run_1', spec: 'Fix', account: 'acc1', review: true, requireDifferentModel: true })
    const delegated = await client.callTool({ name: 'delegate_task', arguments: { runId: 'run_1', objective: 'o', agent: 'acc1', requireDifferentModel: true } })
    expect(delegated.isError, JSON.stringify(delegated.content)).toBeFalsy()
    expect(calls.find((c) => c.cmd === 'tasks-delegate')?.args).toEqual({ run: 'run_1', objective: 'o', agent: 'acc1', requireDifferentModel: true })
    await client.callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 'Fix', accountId: 'acc1', requireDifferentModel: false } })
    expect(calls.filter((c) => c.cmd === 'tasks-add').at(-1)?.args).not.toHaveProperty('requireDifferentModel')
    await client.callTool({ name: 'delegate_task', arguments: { runId: 'run_1', objective: 'o', agent: 'acc1' } })
    expect(calls.filter((c) => c.cmd === 'tasks-delegate').at(-1)?.args).not.toHaveProperty('requireDifferentModel')
    const { tools } = await client.listTools()
    for (const name of ['create_task', 'delegate_task'])
      expect(JSON.stringify(tools.find((t) => t.name === name)?.inputSchema), name).toContain('requireDifferentModel')
  })

  // Universal agents Task 6: the agents and the roles each may take, read only; an `agent` reads one with its evidence
  it('list_agents reads agents-list, and with an agent agents-inspect, and is a read', async () => {
    const row = { agentId: 'opencode', name: 'OpenCode', kind: 'acp', stage: 'stable', source: 'builtin', instances: [], roles: {} }
    const { link, calls } = answering({
      'agents-list': { status: 200, body: [row] },
      'agents-inspect': { status: 200, body: { ...row, capabilities: {}, evidence: [] } }
    })
    const client = await connected(link)
    const listed = await client.callTool({ name: 'list_agents', arguments: {} })
    expect(listed.isError, JSON.stringify(listed.content)).toBeFalsy()
    expect(listed.structuredContent).toEqual({ agents: [row] })
    const one = await client.callTool({ name: 'list_agents', arguments: { agent: 'opencode' } })
    expect(one.isError, JSON.stringify(one.content)).toBeFalsy()
    expect(one.structuredContent).toEqual({ ...row, capabilities: {}, evidence: [] })
    expect(calls).toEqual([
      { cmd: 'agents-list', args: {}, request: undefined },
      { cmd: 'agents-inspect', args: { agent: 'opencode' }, request: undefined }
    ])
    const { tools } = await client.listTools()
    expect(tools.find((t) => t.name === 'list_agents')?.annotations?.readOnlyHint).toBe(true)
    // agents doctor starts a program: no tool sends it
    expect(tools.map((t) => t.name).filter((n) => n.includes('agent') && !n.includes('profile'))).toEqual(['list_agents', 'list_eligible_agents'])
    expect(tools.find((t) => t.name === 'list_agents')?.description).toContain('DeepSeek Harness, Hermes Agent, OpenCode')
  })

  // Universal agents Task 9: who may take which role in a Run, read only
  it('list_eligible_agents reads agents-eligible with the Run and role as the command names them, and is a read', async () => {
    const entry = { agentId: 'claude', instance: { kind: 'account', provider: 'claude', accountIds: ['a1'] }, role: 'worker', eligible: true, status: 'supported', ref: 'a1' }
    const { link, calls } = answering({ 'agents-eligible': { status: 200, body: [entry] } })
    const client = await connected(link)
    const r = await client.callTool({ name: 'list_eligible_agents', arguments: { runId: 'run_1', role: 'worker' } })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    expect(r.structuredContent).toEqual({ eligible: [entry] })
    await client.callTool({ name: 'list_eligible_agents', arguments: {} })
    expect(calls).toEqual([
      { cmd: 'agents-eligible', args: { run: 'run_1', role: 'worker' }, request: undefined },
      { cmd: 'agents-eligible', args: {}, request: undefined }
    ])
    expect((await client.callTool({ name: 'list_eligible_agents', arguments: { role: 'interactive' } })).isError).toBe(true)
    const { tools } = await client.listTools()
    expect(tools.find((t) => t.name === 'list_eligible_agents')?.annotations?.readOnlyHint).toBe(true)
  })

  // ACP chat coordinator Task 3: the chat that calls these coordinates the Run itself
  it('start_run reads the project folder as create_job does and sends run-create with cwd', async () => {
    const { link, calls } = answering({
      'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } },
      'run-create': { status: 200, body: { id: 'run_1', jobId: 'job_1' } }
    })
    const client = await connected(link)
    const r = await client.callTool({
      name: 'start_run',
      arguments: { projectId: 'p1', objective: 'o', concurrency: 2, convergence: true, maxFixAttempts: 3, requestId: 'req-1' }
    })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    expect(calls[0]).toMatchObject({ cmd: 'projects-get', args: { id: 'p1' } })
    expect(calls.at(-1)).toEqual({
      cmd: 'run-create',
      args: { objective: 'o', cwd: 'D:/repo', concurrency: 2, convergence: true, maxFixAttempts: 3 },
      request: 'req-1'
    })
  })

  it('maps reply_to_worker, ask_person and start_worker to reply, gate-create and worker-start', async () => {
    const { link, calls } = answering({})
    const client = await connected(link)
    await client.callTool({ name: 'reply_to_worker', arguments: { id: 'msg_1', body: 'yes', requestId: 'r1' } })
    await client.callTool({ name: 'ask_person', arguments: { task: 'tsk_1', question: 'which?', options: ['a', 'b'], requestId: 'r2' } })
    await client.callTool({ name: 'start_worker', arguments: { task: 'tsk_1', agent: 'claude', account: 'acc_1', retryOf: 'dsp_1', name: 'w', worktree: 'current', requestId: 'r3' } })
    await client.callTool({ name: 'start_worker', arguments: { task: 'tsk_1', agent: 'codex', account: 'acc_2' } })
    expect(calls).toEqual([
      { cmd: 'reply', args: { id: 'msg_1', body: 'yes' }, request: 'r1' },
      { cmd: 'gate-create', args: { task: 'tsk_1', question: 'which?', options: ['a', 'b'] }, request: 'r2' },
      { cmd: 'worker-start', args: { task: 'tsk_1', agent: 'claude', account: 'acc_1', retryOf: 'dsp_1', name: 'w', worktree: 'current' }, request: 'r3' },
      { cmd: 'worker-start', args: { task: 'tsk_1', agent: 'codex', account: 'acc_2' }, request: undefined }
    ])
  })

  // Universal agents Task 10: a Task for any eligible agent, which Astera places; a control tool with a request id
  it('delegate_task sends tasks-delegate with the Run, objective, agent and the rest as the command names them', async () => {
    const task = { id: 'tsk_1', runId: 'run_1', title: 'Fix it', spec: 'Fix it', deps: [], status: 'ready', delegation: { by: 'ses-a', key: 'k-1', at: 'T' }, hostPlaced: true }
    const { link, calls } = answering({ 'tasks-delegate': { status: 201, body: { task, placedBy: 'astera' } } })
    const client = await connected(link)
    const r = await client.callTool({
      name: 'delegate_task',
      arguments: { runId: 'run_1', objective: 'Fix it', agent: 'ext_0a1b2c3d', acceptance: ['tests pass'], deps: [], review: true, reviewer: 'acc_1', key: 'k-1', requestId: 'req-1' }
    })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    // The public shape: the key and the Host's placement mark stay on the Host
    expect(r.structuredContent).toEqual({ task: { id: 'tsk_1', runId: 'run_1', title: 'Fix it', spec: 'Fix it', deps: [], status: 'ready', delegation: { by: 'ses-a', at: 'T' } }, placedBy: 'astera' })
    expect(calls).toEqual([
      {
        cmd: 'tasks-delegate',
        args: { run: 'run_1', objective: 'Fix it', agent: 'ext_0a1b2c3d', acceptance: ['tests pass'], review: true, reviewer: 'acc_1', key: 'k-1' },
        request: 'req-1'
      }
    ])
    // 21 criteria, or one over 500 characters, are refused before anything is sent
    const many = Array.from({ length: 21 }, (_, i) => `c${i}`)
    for (const acceptance of [many, ['x'.repeat(501)]])
      expect((await client.callTool({ name: 'delegate_task', arguments: { runId: 'run_1', objective: 'o', agent: 'acc_1', acceptance } })).isError).toBe(true)
    expect(calls).toHaveLength(1)
    // Fix round 1: two account ids in failover order, and a key as long as the Host takes, pass as they are; one longer
    // than the Host takes is refused before anything is sent
    const key = 'k'.repeat(DELEGATION_KEY_MAX)
    const two = await client.callTool({ name: 'delegate_task', arguments: { runId: 'run_1', objective: 'o', agent: 'acc_1,acc_2', reviewer: 'acc_3,acc_4', key } })
    expect(two.isError, JSON.stringify(two.content)).toBeFalsy()
    expect(calls[1]).toEqual({ cmd: 'tasks-delegate', args: { run: 'run_1', objective: 'o', agent: 'acc_1,acc_2', reviewer: 'acc_3,acc_4', key }, request: undefined })
    expect((await client.callTool({ name: 'delegate_task', arguments: { runId: 'run_1', objective: 'o', agent: 'acc_1', key: `${key}k` } })).isError).toBe(true)
    expect(calls).toHaveLength(2)
    // Universal agents Task 20: the checks its result must pass go as tasks add's --validate list
    const checked = await client.callTool({ name: 'delegate_task', arguments: { runId: 'run_1', objective: 'o', agent: 'acc_1', validate: ['unit', 'plugin:lint'] } })
    expect(checked.isError, JSON.stringify(checked.content)).toBeFalsy()
    expect(calls[2]).toEqual({ cmd: 'tasks-delegate', args: { run: 'run_1', objective: 'o', agent: 'acc_1', validate: 'unit,plugin:lint' }, request: undefined })
    expect((await client.callTool({ name: 'delegate_task', arguments: { runId: 'run_1', objective: 'o', agent: 'acc_1', validate: [] } })).isError).toBe(true)
    expect(calls).toHaveLength(3)
    const { tools } = await client.listTools()
    const tool = tools.find((t) => t.name === 'delegate_task')
    expect(tool?.annotations?.readOnlyHint).toBe(false)
    // A client that passes no session is told before it calls that it will be refused
    expect(tool?.description).toContain('a client that passes no session')
  })

  // Universal agents Task 11: what a Task came to; a read
  it('get_task_result sends tasks-result with the Task and the revision, and is read only', async () => {
    const result = { taskId: 'tsk_1', status: 'unknown', report: { text: 'hi', untrusted: true }, observed: { changedPaths: [], checks: [] }, limitations: [] }
    const { link, calls } = answering({ 'tasks-result': { status: 200, body: result } })
    const client = await connected(link)
    const r = await client.callTool({ name: 'get_task_result', arguments: { taskId: 'tsk_1', revision: 2 } })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    expect(r.structuredContent).toEqual(result)
    await client.callTool({ name: 'get_task_result', arguments: { taskId: 'tsk_1' } })
    expect(calls).toEqual([
      { cmd: 'tasks-result', args: { task: 'tsk_1', revision: 2 }, request: undefined },
      { cmd: 'tasks-result', args: { task: 'tsk_1' }, request: undefined }
    ])
    expect((await client.callTool({ name: 'get_task_result', arguments: { taskId: 'tsk_1', revision: 0 } })).isError).toBe(true)
    const { tools } = await client.listTools()
    expect(tools.find((x) => x.name === 'get_task_result')?.annotations?.readOnlyHint).toBe(true)
  })

  // Universal agents Task 12: a finished Task back to its agent with an instruction; a control tool with a request id
  // Universal agents Task 13: a Task's current revision before a chosen reviewer; a control tool with a request id
  it('request_review sends tasks-review with the Task, the reviewer, the revision and the independence ask, and is not read only', async () => {
    const task = { id: 'tsk_1', runId: 'run_1', title: 'Fix it', spec: 'Fix it', deps: [], status: 'reviewing', hostPlaced: true, reviewer: { accountIds: ['acc_x1'] } }
    const review = { reviewer: 'acc_x1', independence: { sameAgent: false, sameProvider: false, label: 'cross-agent' } }
    const { link, calls } = answering({ 'tasks-review': { status: 200, body: { task, review } } })
    const client = await connected(link)
    const r = await client.callTool({ name: 'request_review', arguments: { taskId: 'tsk_1', reviewer: 'acc_x1', revision: 2, requireIndependent: true, requestId: 'req-1' } })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    // The public shape: what stays on the Host does not leave it
    const { hostPlaced: _hidden, ...shown } = task
    expect(r.structuredContent).toEqual({ task: shown, review })
    expect(calls).toEqual([{ cmd: 'tasks-review', args: { task: 'tsk_1', reviewer: 'acc_x1', revision: 2, requireIndependent: true }, request: 'req-1' }])
    await client.callTool({ name: 'request_review', arguments: { taskId: 'tsk_1', reviewer: 'ext_0000000b', requireIndependent: false } })
    expect(calls[1]).toEqual({ cmd: 'tasks-review', args: { task: 'tsk_1', reviewer: 'ext_0000000b' } })
    // Fix round 1, minor 6: the reviewer is an id, bound as every other id is
    for (const args of [{ taskId: 'tsk_1', reviewer: '' }, { taskId: 'tsk_1', reviewer: 'a'.repeat(201) }, { taskId: 'tsk_1', reviewer: 'acc_x1', revision: 0 }, { taskId: 'tsk_1' }])
      expect((await client.callTool({ name: 'request_review', arguments: args })).isError, JSON.stringify(args)).toBe(true)
    expect(calls).toHaveLength(2)
    const { tools } = await client.listTools()
    const tool = tools.find((x) => x.name === 'request_review')
    expect(tool?.annotations?.readOnlyHint).toBe(false)
    expect(tool?.description).toContain('a client that passes no session')
  })

  // Universal agents Task 14: a Task's work stopped; a control tool with a request id, sent with the session
  it('cancel_task sends tasks-cancel with the Task and the reason, and is not read only', async () => {
    const record = { by: 'ses-a', at: 'T', reason: 'not needed', confirmed: true }
    const task = { id: 'tsk_1', runId: 'run_1', title: 'Fix it', spec: 'Fix it', deps: [], status: 'failed', hostPlaced: true, cancelled: record }
    const { link, calls } = answering({ 'tasks-cancel': { status: 200, body: { task, cancelled: record, dependents: ['tsk_2'] } } })
    const client = await connected(link)
    const r = await client.callTool({ name: 'cancel_task', arguments: { taskId: 'tsk_1', reason: 'not needed', requestId: 'req-1' } })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    // The public shape: what stays on the Host does not leave it
    const { hostPlaced: _hidden, ...shown } = task
    expect(r.structuredContent).toEqual({ task: shown, cancelled: record, dependents: ['tsk_2'] })
    expect(calls).toEqual([{ cmd: 'tasks-cancel', args: { task: 'tsk_1', reason: 'not needed' }, request: 'req-1' }])
    await client.callTool({ name: 'cancel_task', arguments: { taskId: 'tsk_1' } })
    expect(calls[1]).toEqual({ cmd: 'tasks-cancel', args: { task: 'tsk_1' } })
    for (const args of [{ taskId: '' }, { taskId: 'tsk_1', reason: '' }, { taskId: 'tsk_1', reason: 'r'.repeat(2001) }, {}])
      expect((await client.callTool({ name: 'cancel_task', arguments: args })).isError, JSON.stringify(args)).toBe(true)
    expect(calls).toHaveLength(2)
    const { tools } = await client.listTools()
    const tool = tools.find((x) => x.name === 'cancel_task')
    expect(tool?.annotations?.readOnlyHint).toBe(false)
    expect(tool?.description).toContain('a client that passes no session')
  })

  it('request_revision sends tasks-revise with the Task, the instruction and the key, and is not read only', async () => {
    const task = { id: 'tsk_1', runId: 'run_1', title: 'Fix it', spec: 'Fix it', deps: [], status: 'ready', revision: 2, revisionRequests: [{ revision: 2, instruction: 'smaller', by: 'ses-a', at: 'T', key: 'k-1' }] }
    const { link, calls } = answering({ 'tasks-revise': { status: 200, body: { task, revision: 2 } } })
    const client = await connected(link)
    const r = await client.callTool({ name: 'request_revision', arguments: { taskId: 'tsk_1', instruction: 'smaller', key: 'k-1', requestId: 'req-1' } })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    // The public shape: the key stays on the Host
    expect(r.structuredContent).toEqual({ task: { ...task, revisionRequests: [{ revision: 2, instruction: 'smaller', by: 'ses-a', at: 'T' }] }, revision: 2 })
    expect(calls).toEqual([{ cmd: 'tasks-revise', args: { task: 'tsk_1', instruction: 'smaller', key: 'k-1' }, request: 'req-1' }])
    for (const args of [{ taskId: 'tsk_1', instruction: '' }, { taskId: 'tsk_1', instruction: 'x'.repeat(20_001) }, { taskId: 'tsk_1', instruction: 'x', key: 'k'.repeat(201) }])
      expect((await client.callTool({ name: 'request_revision', arguments: args })).isError, JSON.stringify(args).slice(0, 60)).toBe(true)
    expect(calls).toHaveLength(1)
    const { tools } = await client.listTools()
    const tool = tools.find((x) => x.name === 'request_revision')
    expect(tool?.annotations?.readOnlyHint).toBe(false)
    expect(tool?.description).toContain('a client that passes no session')
  })

  it('list_agents names the command it sent in a refusal', async () => {
    const { link } = answering({ 'agents-inspect': { status: 404, body: { error: 'unknown agent: nope' } } })
    const r = await (await connected(link)).callTool({ name: 'list_agents', arguments: { agent: 'nope' } })
    expect(r.isError).toBe(true)
    expect(errorOf(r)).toMatchObject({ code: 'NOT_FOUND' })
  })

  it("create_task without an accountId uses the Job's coordinator account", async () => {
    const { link, calls } = answering({ 'jobs-get': { status: 200, body: { id: 'job_1', coordinatorAccountId: 'coord_1' } } })
    const client = await connected(link)
    const r = await client.callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 's' } })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['jobs-get', { id: 'run_1' }],
      ['tasks-add', { run: 'run_1', spec: 's', account: 'coord_1' }]
    ])
  })

  it("create_task defaults to the Job's worker account when it has no coordinator account", async () => {
    const { link, calls } = answering({
      'jobs-get': { status: 200, body: { id: 'job_1', coordinatorAgentId: 'ext_0a1b2c3d', workerAccountId: 'acc_w' } }
    })
    const client = await connected(link)
    const r = await client.callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 's' } })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['jobs-get', { id: 'run_1' }],
      ['tasks-add', { run: 'run_1', spec: 's', account: 'acc_w' }]
    ])
    // An agent coordinator with no worker account leaves nothing to default to: today's error
    const bare = answering({ 'jobs-get': { status: 200, body: { id: 'job_1', coordinatorAgentId: 'ext_0a1b2c3d' } } })
    const refused = await (await connected(bare.link)).callTool({ name: 'create_task', arguments: { jobId: 'job_1', spec: 's' } })
    expect(errorOf(refused)).toMatchObject({ code: 'INVALID_ARGUMENTS', message: 'accountId is required: this Job has no coordinator account to default to' })
    expect(bare.calls.map((c) => c.cmd)).toEqual(['jobs-get'])
  })

  it('create_task without an accountId on a Job with no coordinator account is INVALID_ARGUMENTS', async () => {
    const { link, calls } = answering({ 'jobs-get': { status: 200, body: { id: 'job_1' } } })
    const r = await (await connected(link)).callTool({ name: 'create_task', arguments: { jobId: 'job_1', spec: 's' } })
    expect(r.isError).toBe(true)
    expect(errorOf(r)).toMatchObject({ code: 'INVALID_ARGUMENTS', message: expect.stringContaining('accountId') })
    expect(calls.map((c) => c.cmd)).toEqual(['jobs-get'])
  })

  it('create_task takes exactly one of jobId or runId, and a spec within 50 000 characters, before calling the Host', async () => {
    const { link, calls } = answering({})
    const client = await connected(link)
    for (const input of [
      { spec: 's', accountId: 'a' },
      { jobId: 'job_1', runId: 'run_1', spec: 's', accountId: 'a' },
      { runId: 'run_1', spec: 'x'.repeat(50_001), accountId: 'a' },
      { runId: 'run_1', spec: 's', title: 't'.repeat(201), accountId: 'a' },
      { runId: 'run_1', spec: '', accountId: 'a' }
    ]) {
      const r = await client.callTool({ name: 'create_task', arguments: input })
      expect(r.isError, JSON.stringify(input).slice(0, 80)).toBe(true)
    }
    expect(calls).toEqual([])
    const r = await client.callTool({ name: 'create_task', arguments: { runId: 'run_1', spec: 'x'.repeat(50_000), accountId: 'a' } })
    expect(r.isError).toBeFalsy()
  })

  it('list_run_configs sends run-configs-list for the Job and passes only id, name and type', async () => {
    const configs = [{ id: 'test', name: 'test', type: 'npm', command: 'node test.js', env: { SECRET: 'x' } }]
    const { link, calls } = answering({ 'run-configs-list': { status: 200, body: configs } })
    const r = await (await connected(link)).callTool({ name: 'list_run_configs', arguments: { jobId: 'job_1' } })
    expect(calls.at(-1)).toEqual({ cmd: 'run-configs-list', args: { job: 'job_1' }, request: undefined })
    expect(r.structuredContent).toEqual({ runConfigs: [{ id: 'test', name: 'test', type: 'npm' }] })
  })

  it('marks create_task as a change and list_run_configs as a read', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    expect(tools.find((t) => t.name === 'create_task')?.annotations?.readOnlyHint).toBe(false)
    expect(tools.find((t) => t.name === 'list_run_configs')?.annotations?.readOnlyHint).toBe(true)
  })

  it('stop_run and resume_run say the coordinator is stopped and brought back', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    expect(tools.find((t) => t.name === 'stop_run')?.description).toMatch(/coordinator is asked to stop/)
    expect(tools.find((t) => t.name === 'resume_run')?.description).toMatch(/new coordinator/)
  })

  it('stop_run sends runs-stop', async () => {
    const { link, calls } = answering({})
    await (await connected(link)).callTool({ name: 'stop_run', arguments: { runId: 'run_1' } })
    expect(calls.at(-1)?.cmd).toBe('runs-stop')
  })

  it('writes nothing to process.stdout while serving over its own streams', async () => {
    const write = vi.spyOn(process.stdout, 'write')
    const s = served(answering({ 'jobs-list': { status: 200, body: [{ id: 'job_1', objective: 'o' }] } }).link)
    s.send(INITIALIZE)
    s.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    s.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_jobs', arguments: {} } })
    await new Promise((r) => setTimeout(r, 50))
    s.stdin.end()
    await s.done
    expect(write).not.toHaveBeenCalled()
    const messages = s.lines.map((l) => JSON.parse(l))
    for (const m of messages) expect(m).toHaveProperty('jsonrpc', '2.0')
    expect(messages.map((m) => m.id)).toEqual([1, 2])
    expect(messages[1].result.structuredContent).toEqual({ jobs: [{ id: 'job_1', objective: 'o' }] })
    write.mockRestore()
  })

  // MCP spec §29: the link opens at the first tool call, after initialize, so its hello can name the
  // client the initialize request named. Its own link to a real Host server whose command layer records
  // who called.
  it("names the client from initialize in the Host hello, so the Host's command layer hears it", async () => {
    const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-mcp-client-'))
    const addr = hostAddress({ profileDir, platform: process.platform, tmpDir: os.tmpdir(), protocol: HOST_PROTOCOL })
    const heard: unknown[] = []
    const host = await startHostServer({
      address: addr.address,
      dirToPrepare: addr.dirToPrepare,
      version: '9.9.9',
      idleMs: 60_000,
      onIdle: () => {},
      hostKey: await ensureHostKey(profileDir),
      log: { write: () => {}, close: () => {} },
      orch: {
        call: async (c) => {
          heard.push({ role: c.from?.role, client: c.from?.client })
          return { status: 200, body: { id: 'run_1' } }
        }
      }
    })
    try {
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const lines: string[] = []
      stdout.on('data', (c: Buffer) => lines.push(...c.toString('utf8').split('\n').filter(Boolean)))
      const done = serveMcp({ env: { ASTERA_PROFILE_DIR: profileDir }, platform: process.platform, home: os.tmpdir(), version: '1.4.1', stdin, stdout })
      const send = (m: unknown): void => void stdin.write(JSON.stringify(m) + '\n')
      send({ ...INITIALIZE, params: { ...INITIALIZE.params, clientInfo: { name: 'claude-code', version: '1.2.3' } } })
      send({ jsonrpc: '2.0', method: 'notifications/initialized' })
      send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_run', arguments: { runId: 'run_1' } } })
      await vi.waitFor(() => expect(lines.map((l) => JSON.parse(l)).some((m) => m.id === 2)).toBe(true), { timeout: 5000 })
      stdin.end()
      await done
      expect(heard).toEqual([{ role: 'mcp', client: { name: 'claude-code', version: '1.2.3' } }])
    } finally {
      await host.close()
      await fs.rm(profileDir, { recursive: true, force: true })
    }
  })

  it('stops waiting for a call that never answers once the drain cap passes', async () => {
    let closed = false
    const link: HostLink = { call: () => new Promise(() => {}), close: () => void (closed = true) }
    const s = served(link, 50)
    s.send(INITIALIZE)
    s.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    s.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_run', arguments: { runId: 'run_1' } } })
    s.stdin.end()
    await s.done
    expect(closed).toBe(true)
  })

  it('answers a call still in flight when stdin ends, then closes the link', async () => {
    let closed = false
    const link: HostLink = {
      call: () => new Promise((r) => setTimeout(() => r({ status: 200, body: { id: 'run_1' } }), 30)),
      close: () => void (closed = true)
    }
    const s = served(link)
    s.send(INITIALIZE)
    s.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    s.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_run', arguments: { runId: 'run_1' } } })
    s.stdin.end()
    await s.done
    const answer = s.lines.map((l) => JSON.parse(l)).find((m) => m.id === 2)
    expect(answer?.result?.structuredContent).toMatchObject({ id: 'run_1' })
    expect(closed).toBe(true)
  })
})

// Phase 4 review M8: a call to a paired Runtime still in flight when stdin ends is answered too.
describe('serveMcp drains remote calls as well', () => {
  it('answers a remote call still in flight when stdin ends', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const lines: string[] = []
    stdout.on('data', (c: Buffer) => lines.push(...c.toString('utf8').split('\n').filter(Boolean)))
    const remote: HostLink = { call: () => new Promise((r) => setTimeout(() => r({ status: 200, body: { id: 'run_9' } }), 40)), close: () => {} }
    const done = serveMcp({
      env: { ASTERA_PROFILE_DIR: '/nonexistent-astera-mcp-test' },
      platform: process.platform,
      home: '/nonexistent',
      version: '1.4.1',
      stdin,
      stdout,
      link: answering({}).link,
      runtimes: { list: async () => [], refusal: async () => null, linkFor: async () => remote, close: () => {} }
    })
    const send = (m: unknown): void => void stdin.write(JSON.stringify(m) + '\n')
    send(INITIALIZE)
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_run', arguments: { runId: 'run_9', runtimeId: 'rt_a' } } })
    stdin.end()
    await done
    const answer = lines.map((l) => JSON.parse(l)).find((m) => m.id === 2)
    expect(answer?.result?.structuredContent).toMatchObject({ id: 'run_9' })
  })
})

// Remote status real check S11: the command line answered a disconnected Runtime with the reconnect command as its next
// step, and the MCP server, for the same refusal, with `astera runtimes list`
describe('a tool call for a Runtime this computer disconnected from', () => {
  it('names the reconnect command as its next step', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const lines: string[] = []
    stdout.on('data', (c: Buffer) => lines.push(...c.toString('utf8').split('\n').filter(Boolean)))
    const message = 'Office is disconnected on this computer. Reconnect it with "astera runtimes reconnect --id rt_a", or with Reconnect in the app\'s Settings.'
    const done = serveMcp({
      env: { ASTERA_PROFILE_DIR: '/nonexistent-astera-mcp-test' },
      platform: process.platform,
      home: '/nonexistent',
      version: '1.4.1',
      stdin,
      stdout,
      link: answering({}).link,
      runtimes: { list: async () => [], refusal: async () => null, linkFor: async () => ({ code: 'RUNTIME_DISCONNECTED', message, details: { runtime: 'rt_a' } }), close: () => {} }
    })
    const send = (m: unknown): void => void stdin.write(JSON.stringify(m) + '\n')
    send(INITIALIZE)
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_run', arguments: { runId: 'run_9', runtimeId: 'Office' } } })
    stdin.end()
    await done
    const answer = lines.map((l) => JSON.parse(l)).find((m) => m.id === 2)
    expect(answer?.result?.isError).toBe(true)
    const text: string = answer.result.content[0].text
    expect(text.startsWith(`RUNTIME_DISCONNECTED: ${message}`)).toBe(true)
    expect(JSON.parse(text.slice(text.indexOf('\n') + 1))).toMatchObject({ code: 'RUNTIME_DISCONNECTED', nextSteps: ['astera runtimes reconnect --id rt_a'], details: { runtime: 'rt_a' } })
  })
})

describe('the session and output tools (MCP P1)', () => {
  const SK = 'sk-abcdefghijklmnopqrstuvwxyz0123456789'
  const BEARER = 'abcDEF123ghiJKL456mnoPQR789'
  const PROJECT = { 'projects-get': { status: 200, body: { id: 'p1', name: 'Astera', path: 'D:/repo', addedAt: 'x' } } }
  const ACCOUNTS = {
    'accounts-list': {
      status: 200,
      body: [
        { id: 'acc_c1', label: 'c1', provider: 'claude' },
        { id: 'acc_c2', label: 'c2', provider: 'claude', default: true },
        { id: 'acc_x1', label: 'x1', provider: 'codex', default: true }
      ]
    }
  }

  it('marks the four reads read-only and the two writes not', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    for (const name of ['list_sessions', 'get_session', 'get_check_output', 'get_task_output'])
      expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint, name).toBe(true)
    for (const name of ['send_message', 'create_session'])
      expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint, name).toBe(false)
  })

  it('says in each description what it needs, and how send_message and get_task_output behave', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    const d = (name: string): string => String(tools.find((t) => t.name === name)?.description)
    for (const name of ['list_sessions', 'get_session', 'send_message', 'create_session'])
      expect(d(name), name).toContain('Let MCP clients see and use sessions')
    for (const name of ['list_sessions', 'get_session', 'get_check_output', 'get_task_output']) expect(d(name), name).toContain('Read only')
    for (const name of ['send_message', 'create_session']) expect(d(name), name).toContain('Read and control')
    expect(d('send_message')).toMatch(/returns as soon as the text is accepted/)
    expect(d('send_message')).toContain('get_session')
    expect(d('get_task_output')).toMatch(/only while the process that started the worker runs/)
    expect(d('get_session')).toMatch(/at most 40000 characters.*truncated: true/)
    const lines = tools.find((t) => t.name === 'get_session')?.inputSchema.properties?.lines as { description?: string }
    expect(lines.description).toMatch(/scrollback.*the visible screen rows always come on top/)
  })

  it('sends each tool as its Host command with the keys its handler reads', async () => {
    const cases: Array<[string, Record<string, unknown>, string, Record<string, unknown>]> = [
      ['list_sessions', {}, 'sessions-list', {}],
      ['list_sessions', { status: 'waiting', provider: 'codex' }, 'sessions-list', { status: 'waiting', provider: 'codex' }],
      ['get_session', { sessionId: 's1', lines: 30 }, 'sessions-read', { id: 's1', lines: 30 }],
      ['get_session', { sessionId: 's1', turns: 5 }, 'sessions-read', { id: 's1', turns: 5 }],
      ['send_message', { sessionId: 's1', text: 'hello' }, 'sessions-send', { id: 's1', text: 'hello' }],
      ['get_check_output', { taskId: 't1' }, 'tasks-check-output', { id: 't1' }],
      // offset and limit page the redacted log in the server, never the Host's raw one.
      ['get_check_output', { taskId: 't1', check: 'test', offset: 10, limit: 20 }, 'tasks-check-output', { id: 't1', check: 'test' }],
      ['get_task_output', { taskId: 't1' }, 'tasks-output', { id: 't1' }],
      ['get_task_output', { taskId: 't1', skipLines: 200, lines: 50 }, 'tasks-output', { id: 't1', skipLines: 200, lines: 50 }],
      ['get_task_output', { taskId: 't1', revision: 2 }, 'tasks-output', { id: 't1', revision: 2 }]
    ]
    const { link, calls } = answering({})
    const client = await connected(link)
    for (const [name, input, cmd, args] of cases) {
      const r = await client.callTool({ name, arguments: input })
      expect(r.isError, `${name} ${JSON.stringify(r.content)}`).toBeFalsy()
      expect(calls.at(-1), name).toEqual({ cmd, args, request: undefined })
    }
  })

  it('list_sessions with a projectId filters by the project folder', async () => {
    const { link, calls } = answering(PROJECT)
    await (await connected(link)).callTool({ name: 'list_sessions', arguments: { projectId: 'p1' } })
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['projects-get', { id: 'p1' }],
      ['sessions-list', { project: 'D:/repo' }]
    ])
  })

  it('list_sessions lists live sessions first and pages like every list tool', async () => {
    const rows = [1, 2, 3].map((i) => ({ id: `s${i}`, kind: 'terminal', title: 't', accountId: 'a', cwd: 'D:/repo', alive: i !== 1, state: 'unknown' }))
    const client = await connected(answering({ 'sessions-list': { status: 200, body: rows } }).link)
    const r = await client.callTool({ name: 'list_sessions', arguments: { limit: 2 } })
    const data = r.structuredContent as { sessions: Array<{ id: string }>; truncated?: boolean; nextCursor?: string }
    expect(data.sessions.map((s) => s.id)).toEqual(['s2', 's3'])
    expect(data).toMatchObject({ truncated: true, total: 3 })
    const next = await client.callTool({ name: 'list_sessions', arguments: { limit: 2, cursor: data.nextCursor } })
    expect((next.structuredContent as { sessions: Array<{ id: string }> }).sessions.map((s) => s.id)).toEqual(['s1'])
  })

  // Task 12 real run: an OpenCode session's read carries the model profile it runs on (`model`) and its usage by model
  // (`modelUsage`), and get_session passes both on, as `sessions read` does
  it("get_session carries an OpenCode session's model profile and its usage by model", async () => {
    const model = { profileId: 'mp_0123456789ab', revision: 2, name: 'GPT OSS', modelProviderId: 'ollama', modelId: 'qwen3:4b', baseUrl: 'http://127.0.0.1:11434', runtimeId: 'local', billingKind: 'local', authKind: 'local-no-auth' }
    const modelUsage = [{ agentId: 'opencode', modelProviderId: 'ollama', modelId: 'qwen3:4b', modelProfileId: 'mp_0123456789ab', runtimeId: 'local', billingKind: 'local', attempts: 1, tokens: { input: 2046, output: 25, cachedRead: 4, total: 2075 } }]
    const { link } = answering({ 'sessions-read': { status: 200, body: { id: 'acp_0123456789ab', kind: 'chat', alive: true, model, modelUsage, turns: [], pending: null } } })
    const client = await connected(link)
    const r = await client.callTool({ name: 'get_session', arguments: { sessionId: 'acp_0123456789ab', turns: 5 } })
    expect(r.structuredContent).toMatchObject({ id: 'acp_0123456789ab', model, modelUsage })
  })

  // The Host refuses `--lines` for a chat session and defaults a terminal to 200 rows; MCP's terminal
  // default is 100, so with neither bound given the session's kind is read first.
  it('get_session with no bound reads a terminal session at 100 rows and a chat at the Host default', async () => {
    const sessions = [
      { id: 's1', kind: 'terminal', alive: true },
      { id: 's2', kind: 'chat', alive: true }
    ]
    const { link, calls } = answering({ 'sessions-list': { status: 200, body: sessions } })
    const client = await connected(link)
    await client.callTool({ name: 'get_session', arguments: { sessionId: 's1' } })
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['sessions-list', {}],
      ['sessions-read', { id: 's1', lines: 100 }]
    ])
    calls.length = 0
    await client.callTool({ name: 'get_session', arguments: { sessionId: 's2' } })
    expect(calls.at(-1)?.args).toEqual({ id: 's2' })
    // An id the list does not have is the read's own NOT_FOUND.
    calls.length = 0
    await client.callTool({ name: 'get_session', arguments: { sessionId: 's9' } })
    expect(calls.at(-1)).toEqual({ cmd: 'sessions-read', args: { id: 's9' }, request: undefined })
  })

  it('bounds get_session, send_message, get_check_output and get_task_output before calling the Host', async () => {
    const { link, calls } = answering({})
    const client = await connected(link)
    for (const [name, input] of [
      ['get_session', { sessionId: 's1', lines: 0 }],
      ['get_session', { sessionId: 's1', lines: 501 }],
      ['get_session', { sessionId: 's1', turns: 0 }],
      ['get_session', { sessionId: 's1', turns: 51 }],
      ['send_message', { sessionId: 's1', text: '' }],
      ['send_message', { sessionId: 's1', text: 'x'.repeat(50_001) }],
      ['get_check_output', { taskId: 't1', limit: 0 }],
      ['get_check_output', { taskId: 't1', limit: 4001 }],
      ['get_check_output', { taskId: 't1', offset: -1 }],
      ['get_task_output', { taskId: 't1', lines: 0 }],
      ['get_task_output', { taskId: 't1', lines: 501 }],
      ['get_task_output', { taskId: 't1', skipLines: -1 }],
      ['get_task_output', { taskId: 't1', revision: 0 }]
    ] as const) {
      const r = await client.callTool({ name, arguments: input })
      expect(r.isError, `${name} ${JSON.stringify(input).slice(0, 80)}`).toBe(true)
    }
    expect(calls).toEqual([])
    for (const [name, input] of [
      ['get_session', { sessionId: 's1', lines: 500 }],
      ['get_session', { sessionId: 's1', turns: 50 }],
      ['send_message', { sessionId: 's1', text: 'x'.repeat(50_000) }],
      ['get_check_output', { taskId: 't1', limit: 4000 }],
      ['get_task_output', { taskId: 't1', lines: 500 }]
    ] as const)
      expect((await client.callTool({ name, arguments: input })).isError, name).toBeFalsy()
  })

  it('send_message passes the requestId on and never waits or holds back Enter', async () => {
    const { link, calls } = answering({ 'sessions-send': { status: 200, body: { id: 's1', sent: true, enter: true } } })
    const r = await (await connected(link)).callTool({
      name: 'send_message',
      arguments: { sessionId: 's1', text: 'go', requestId: 'rq-s', wait: true, noEnter: true }
    })
    expect(calls).toEqual([{ cmd: 'sessions-send', args: { id: 's1', text: 'go' }, request: 'rq-s' }])
    expect(r.structuredContent).toEqual({ id: 's1', sent: true, enter: true })
  })

  it('a send refused because the session waits on a prompt comes back as CONFLICT with no structuredContent', async () => {
    const error = 's1 is waiting on a permission prompt, and text sent from an MCP client would answer it; nothing was sent.'
    const r = await (await connected(answering({ 'sessions-send': { status: 409, body: { error } } }).link)).callTool({
      name: 'send_message',
      arguments: { sessionId: 's1', text: 'yes' }
    })
    expect(r.isError).toBe(true)
    expect(r.structuredContent).toBeUndefined()
    expect(errorOf(r)).toMatchObject({ code: 'CONFLICT', message: error })
  })

  it("create_session starts in the project's folder on the provider's default account", async () => {
    const { link, calls } = answering({
      ...PROJECT,
      ...ACCOUNTS,
      'sessions-create': { status: 200, body: { id: 's9', kind: 'chat', title: 'x', accountId: 'acc_c2', cwd: 'D:/repo', alive: true, state: 'unknown' } }
    })
    const client = await connected(link)
    const r = await client.callTool({
      name: 'create_session',
      arguments: { projectId: 'p1', kind: 'chat', title: 'x', prompt: 'hi', requestId: 'rq-c' }
    })
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy()
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['projects-get', { id: 'p1' }],
      ['accounts-list', { agent: 'claude' }],
      ['sessions-create', { account: 'acc_c2', cwd: 'D:/repo', kind: 'chat', title: 'x', prompt: 'hi' }]
    ])
    expect(calls.at(-1)?.request).toBe('rq-c')
    expect(r.structuredContent).toMatchObject({ id: 's9', cwd: 'D:/repo' })
    calls.length = 0
    await client.callTool({ name: 'create_session', arguments: { projectId: 'p1', provider: 'codex' } })
    expect(calls.slice(1).map((c) => [c.cmd, c.args])).toEqual([
      ['accounts-list', { agent: 'codex' }],
      ['sessions-create', { account: 'acc_x1', cwd: 'D:/repo' }]
    ])
    // An explicit account is sent as it is; no default is looked up.
    calls.length = 0
    await client.callTool({ name: 'create_session', arguments: { projectId: 'p1', accountId: 'acc_c1', kind: 'terminal' } })
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['projects-get', { id: 'p1' }],
      ['sessions-create', { account: 'acc_c1', cwd: 'D:/repo', kind: 'terminal' }]
    ])
  })

  it('create_session with no default account for the provider is INVALID_ARGUMENTS, and starts nothing', async () => {
    const { link, calls } = answering({ ...PROJECT, 'accounts-list': { status: 200, body: [{ id: 'acc_c1', label: 'c1', provider: 'claude' }] } })
    const r = await (await connected(link)).callTool({ name: 'create_session', arguments: { projectId: 'p1' } })
    expect(r.isError).toBe(true)
    expect(errorOf(r)).toMatchObject({ code: 'INVALID_ARGUMENTS', message: expect.stringContaining('accountId') })
    expect(calls.map((c) => c.cmd)).toEqual(['projects-get', 'accounts-list'])
  })

  it('create_session with an unknown project is NOT_FOUND, and starts nothing', async () => {
    const { link, calls } = answering({ 'projects-get': { status: 404, body: { error: 'unknown project: p9' } } })
    const r = await (await connected(link)).callTool({ name: 'create_session', arguments: { projectId: 'p9' } })
    expect(errorOf(r)).toMatchObject({ code: 'NOT_FOUND', message: 'unknown project: p9' })
    expect(calls.map((c) => c.cmd)).toEqual(['projects-get'])
  })

  it('get_session redacts a token in every text field of a terminal and a chat read', async () => {
    const leak = `key ${SK} and Bearer ${BEARER}`
    // With wrap marks, as a current Host gives them. Without them a row that follows a token is
    // redacted too, since it may be the token's wrapped end (sessionText.ts).
    const terminal = {
      id: 's1',
      kind: 'terminal',
      alive: true,
      cols: 80,
      rows: 24,
      screen: ['ok', leak],
      scrollback: [leak, 'old'],
      screenWrapped: [false, false],
      scrollbackWrapped: [false, false]
    }
    const chat = {
      id: 's2',
      kind: 'chat',
      alive: true,
      turns: [
        { role: 'user', text: leak, tools: [] },
        { role: 'assistant', text: 'fine', tools: [`Bash ${leak}`, { name: 'Read', input: leak }] }
      ],
      pending: { kind: 'approval', summary: leak }
    }
    const client = await connected(
      answering({ 'sessions-read': { status: 200, body: terminal } }).link
    )
    const t = await client.callTool({ name: 'get_session', arguments: { sessionId: 's1', lines: 10 } })
    const c = await (await connected(answering({ 'sessions-read': { status: 200, body: chat } }).link)).callTool({
      name: 'get_session',
      arguments: { sessionId: 's2', turns: 5 }
    })
    for (const r of [t, c]) {
      const text = textOf(r)
      expect(text).not.toContain(SK)
      expect(text).not.toContain(BEARER)
      expect(JSON.stringify(r.structuredContent)).not.toContain(SK)
      expect(JSON.stringify(r.structuredContent)).not.toContain(BEARER)
    }
    const td = t.structuredContent as { screen: string[]; scrollback: string[] }
    expect(td.screen[0]).toBe('ok')
    expect(td.screen[1]).toContain('key ')
    expect(td.scrollback[1]).toBe('old')
    const cd = c.structuredContent as { turns: Array<{ text: string; tools: unknown[] }>; pending: { kind: string; summary: string } }
    expect(cd.turns[1].text).toBe('fine')
    expect(cd.turns[1].tools[0]).toContain('Bash key ')
    expect(cd.pending.kind).toBe('approval')
  })

  // xterm rows are visual rows: a key printed on one line wider than the tab sits on two rows.
  it('get_session redacts a key that wraps from the scrollback onto the screen, with and without wrap marks', async () => {
    const line = `export ANTHROPIC_API_KEY=${SK}`
    const [first, second] = [line.slice(0, 40), line.slice(40)]
    for (const marks of [{ scrollbackWrapped: [false, false], screenWrapped: [true, false] }, {}]) {
      const body = { id: 's1', kind: 'terminal', alive: true, cols: 40, rows: 24, scrollback: ['$ env', first], screen: [second, '$'], ...marks }
      const r = await (await connected(answering({ 'sessions-read': { status: 200, body } }).link)).callTool({
        name: 'get_session',
        arguments: { sessionId: 's1', lines: 10 }
      })
      const d = r.structuredContent as { screen: string[]; scrollback: string[] }
      expect(d.scrollback).toHaveLength(2)
      expect(d.screen).toHaveLength(2)
      const rows = [...d.scrollback, ...d.screen]
      for (const piece of [SK.slice(3, 12), SK.slice(-10), second.slice(0, 8)]) expect(rows.join('|'), JSON.stringify(marks)).not.toContain(piece)
      expect(textOf(r)).not.toContain(SK.slice(-10))
      expect(d.scrollback[0]).toBe('$ env')
      expect(d.screen[1]).toBe('$')
    }
  })

  it('get_session pads a row the Host trimmed at the width before joining, so a key after a wrapped space is caught', async () => {
    // At 20 columns the key runs over two rows, so neither row alone holds it.
    const before = 'echo ' + 'y'.repeat(14)
    const body = { id: 's1', kind: 'terminal', alive: true, cols: 20, rows: 24, scrollback: [], screen: [before, SK.slice(0, 20), SK.slice(20)], screenWrapped: [false, true, true], scrollbackWrapped: [] }
    const r = await (await connected(answering({ 'sessions-read': { status: 200, body } }).link)).callTool({
      name: 'get_session',
      arguments: { sessionId: 's1', lines: 10 }
    })
    const d = r.structuredContent as { screen: string[] }
    expect(d.screen[0]).toBe(before)
    expect(d.screen.join('|')).not.toContain(SK.slice(3, 20))
  })

  it('get_session over 40 000 characters keeps the newest rows and says to ask for fewer', async () => {
    const scrollback = Array.from({ length: 60 }, (_, i) => `${i}`.padEnd(1000, '.'))
    const body = { id: 's1', kind: 'terminal', alive: true, cols: 1000, rows: 24, scrollback, screen: ['$ prompt'] }
    const r = await (await connected(answering({ 'sessions-read': { status: 200, body } }).link)).callTool({
      name: 'get_session',
      arguments: { sessionId: 's1', lines: 500 }
    })
    const d = r.structuredContent as { screen: string[]; scrollback: string[]; truncated?: boolean }
    expect(d.truncated).toBe(true)
    expect(d.screen).toEqual(['$ prompt'])
    expect(d.scrollback).toEqual(scrollback.slice(-39))
    expect(textOf(r).split('\n')[0]).toMatch(/40000 characters.*fewer lines or turns/)
    expect(JSON.parse(textOf(r).split('\n')[1])).toEqual(d)
    // Under the cap: no truncated field at all.
    const small = await (await connected(answering({ 'sessions-read': { status: 200, body: { ...body, scrollback: ['a'] } } }).link)).callTool({
      name: 'get_session',
      arguments: { sessionId: 's1', lines: 5 }
    })
    expect('truncated' in (small.structuredContent as object)).toBe(false)
  })

  it('get_check_output and get_task_output redact their text', async () => {
    const leak = `token: ${SK} Bearer ${BEARER}`
    const client = await connected(
      answering({
        'tasks-check-output': { status: 200, body: { taskId: 't1', check: 'test', total: 99, offset: 0, text: `fail\n${leak}` } },
        'tasks-output': {
          status: 200,
          // A line after a token is redacted too when it starts with token characters, since the pair
          // check reads it as the token's wrapped end: '- c' starts with neither.
          body: { taskId: 't1', dispatchId: 'd1', recorded: true, totalLines: 3, more: false, lines: ['a', leak, '- c'] }
        }
      }).link
    )
    const check = await client.callTool({ name: 'get_check_output', arguments: { taskId: 't1' } })
    const out = await client.callTool({ name: 'get_task_output', arguments: { taskId: 't1' } })
    for (const r of [check, out]) {
      expect(textOf(r)).not.toContain(SK)
      expect(textOf(r)).not.toContain(BEARER)
    }
    const checkText = (check.structuredContent as { text: string }).text
    expect(check.structuredContent).toMatchObject({ taskId: 't1', check: 'test', total: checkText.length, offset: 0 })
    expect((check.structuredContent as { text: string }).text.startsWith('fail\n')).toBe(true)
    const lines = (out.structuredContent as { lines: string[] }).lines
    expect(lines).toHaveLength(3)
    expect([lines[0], lines[2]]).toEqual(['a', '- c'])
    expect(out.structuredContent).toMatchObject({ dispatchId: 'd1', recorded: true, totalLines: 3, more: false })
  })

  it('get_task_output after a restart answers recorded: false, not an error', async () => {
    const body = { taskId: 't1', dispatchId: 'd1', recorded: false, totalLines: 0, more: false, lines: [] }
    const r = await (await connected(answering({ 'tasks-output': { status: 200, body } }).link)).callTool({
      name: 'get_task_output',
      arguments: { taskId: 't1' }
    })
    expect(r.isError).toBeFalsy()
    expect(r.structuredContent).toEqual(body)
  })

  it('a session tool refused by the setting carries the Host message and no structuredContent', async () => {
    const error = 'sessions-list is off: turn on "Let MCP clients see and use sessions" in Astera Settings (CLI tab).'
    const r = await (await connected(answering({ 'sessions-list': { status: 403, body: { error } } }).link)).callTool({
      name: 'list_sessions',
      arguments: {}
    })
    expect(r.isError).toBe(true)
    expect(r.structuredContent).toBeUndefined()
    expect(errorOf(r)).toMatchObject({ code: 'PERMISSION_DENIED', message: error })
  })

  // Ruling R12: a launch refusal goes through the CLI's envelope builder (refusalDetailsOf, nextStepsFor), so its next
  // step is the gate's sentence, saying where in the app the person confirms, and not `astera status`
  it("a launch refusal's next step says where in the app the person confirms the agent", async () => {
    const refusal = (status: number, code: string) => ({
      status,
      body: { error: `The agent My Agent is refused (${code}).`, code, agent: 'My Agent', details: { registrationId: 'ext_0000000a', name: 'My Agent' } }
    })
    const expected: Array<[number, string, string, string]> = [
      [409, 'AGENT_UNTRUSTED', 'CONFLICT', 'Ask the person to confirm My Agent in the Astera app (Settings › Agents › Reviewers), then try again.'],
      [409, 'AGENT_SECRET_MISSING', 'CONFLICT', 'Ask the person to enter the missing secret values for My Agent in the Astera app (Settings › Agents › Reviewers › Details), then try again.'],
      [424, 'AGENT_TRUST_UNAVAILABLE', 'FAILED', 'Run astera doctor, or ask the person to open Settings › Agents › Reviewers in the Astera app.']
    ]
    for (const [status, code, envelope, step] of expected) {
      const client = await connected(answering({ ...PROJECT, ...ACCOUNTS, 'sessions-create': refusal(status, code) }).link)
      const r = await client.callTool({ name: 'create_session', arguments: { projectId: 'p1', kind: 'chat' } })
      expect(r.isError).toBe(true)
      expect(errorOf(r)).toMatchObject({ code: envelope, nextSteps: [step], details: { agent: 'My Agent', code, registrationId: 'ext_0000000a' } })
    }
  })
})

describe('the session and output tools: final review fixes', () => {
  const SK = 'sk-abcdefghijklmnopqrstuvwxyz0123456789'
  const BEARER = 'abcDEF123ghiJKL456mnoPQR789'
  const ESC = String.fromCharCode(27)
  const CR = String.fromCharCode(13)
  const LF = String.fromCharCode(10)
  const TAB = String.fromCharCode(9)

  /** A Host whose tasks-check-output slices `full` by the offset and limit it is sent, as command.ts does. */
  const checkHost = (full: string): HostLink => ({
    call: async (cmd, args) => {
      if (cmd !== 'tasks-check-output') return { status: 200, body: {} }
      const offset = typeof args.offset === 'number' ? args.offset : 0
      const limit = typeof args.limit === 'number' ? args.limit : 4000
      return { status: 200, body: { check: 'test', total: full.length, offset, text: full.slice(offset, offset + limit) } }
    },
    close: () => {}
  })

  it('get_check_output redacts the whole log before paging, so an offset inside a secret returns none of it', async () => {
    const full = `step 1\nAuthorization: Bearer ${BEARER}\ntoken=${BEARER}\nkey ${SK}\nend\n`
    const client = await connected(checkHost(full))
    for (const at of [full.indexOf(BEARER), full.indexOf(`=${BEARER}`) + 1, full.indexOf(SK) + 1, full.indexOf(SK) + 3]) {
      const r = await client.callTool({ name: 'get_check_output', arguments: { taskId: 't1', offset: at, limit: 4000 } })
      const text = (r.structuredContent as { text: string }).text
      for (const piece of [BEARER.slice(4, 14), SK.slice(5, 15)]) expect(text, `offset ${at}`).not.toContain(piece)
      expect(textOf(r)).not.toContain(BEARER.slice(4, 14))
    }
    // total and offset count the redacted log.
    const whole = await client.callTool({ name: 'get_check_output', arguments: { taskId: 't1' } })
    const w = whole.structuredContent as { text: string; total: number; offset: number }
    expect(w.total).toBe(w.text.length)
    expect(w.offset).toBe(0)
    expect(w.text).toContain('[REDACTED]')
    const page = await client.callTool({ name: 'get_check_output', arguments: { taskId: 't1', offset: 5, limit: 10 } })
    expect(page.structuredContent).toMatchObject({ total: w.total, offset: 5, text: w.text.slice(5, 15) })
  })

  it('get_session drops the leading rows that continue a line above the window, and says how many', async () => {
    // The key's head is above the window: what is returned starts on its second row.
    const tail = SK.slice(20)
    const body = {
      id: 's1', kind: 'terminal', alive: true, cols: 20, rows: 24,
      scrollback: [SK.slice(10, 20), tail, '$ ls'], screen: ['ok'],
      scrollbackWrapped: [true, true, false], screenWrapped: [false]
    }
    const r = await (await connected(answering({ 'sessions-read': { status: 200, body } }).link)).callTool({
      name: 'get_session',
      arguments: { sessionId: 's1', lines: 3 }
    })
    const d = r.structuredContent as Record<string, unknown>
    expect(d.scrollback).toEqual(['$ ls'])
    expect(d.scrollbackWrapped).toEqual([false])
    expect(d.screen).toEqual(['ok'])
    expect(d.droppedPartialRows).toBe(2)
    expect(textOf(r)).not.toContain(tail)
    expect(textOf(r).split('\n')[0]).toMatch(/2 rows/)
    // A window that starts on a line's first row keeps every row, and says nothing.
    const whole = await (await connected(answering({ 'sessions-read': { status: 200, body: { ...body, scrollbackWrapped: [false, true, false] } } }).link)).callTool({
      name: 'get_session',
      arguments: { sessionId: 's1', lines: 3 }
    })
    expect((whole.structuredContent as { scrollback: string[] }).scrollback).toHaveLength(3)
    expect('droppedPartialRows' in (whole.structuredContent as object)).toBe(false)
  })

  it('get_task_output redacts a key a worker screen split over two lines', async () => {
    const lines = ['run', `export KEY ${SK.slice(0, 20)}`, SK.slice(20), 'done']
    const body = { taskId: 't1', dispatchId: 'd1', recorded: true, totalLines: 4, more: false, lines }
    const r = await (await connected(answering({ 'tasks-output': { status: 200, body } }).link)).callTool({
      name: 'get_task_output',
      arguments: { taskId: 't1' }
    })
    const out = (r.structuredContent as { lines: string[] }).lines
    expect(out).toHaveLength(4)
    for (const piece of [SK.slice(3, 12), SK.slice(-10)]) expect(out.join('|')).not.toContain(piece)
    expect(out[0]).toBe('run')
    expect(out[3]).toBe('done')
  })

  it('send_message refuses control characters other than a line feed and a tab, before calling the Host', async () => {
    const { link, calls } = answering({ 'sessions-list': { status: 200, body: [{ id: 's1', kind: 'chat' }] } })
    const client = await connected(link)
    for (const text of [`a${ESC}[Zb`, `line${CR}more`, `stop${String.fromCharCode(3)}`, `x${String.fromCharCode(127)}`, `y${String.fromCharCode(0x9b)}Z`]) {
      const r = await client.callTool({ name: 'send_message', arguments: { sessionId: 's1', text } })
      expect(r.isError, JSON.stringify(text)).toBe(true)
      expect(errorOf(r)).toMatchObject({ code: 'INVALID_ARGUMENTS' })
      expect(String(errorOf(r).message)).toMatch(/control character.*U\+0020.*line feed.*tab/)
    }
    expect(calls.filter((c) => c.cmd === 'sessions-send')).toEqual([])
    // A CR says what to send instead.
    const cr = await client.callTool({ name: 'send_message', arguments: { sessionId: 's1', text: `one${CR}${LF}two` } })
    expect(String(errorOf(cr).message)).toContain('use LF line breaks')
    const esc = await client.callTool({ name: 'send_message', arguments: { sessionId: 's1', text: `a${ESC}b` } })
    expect(String(errorOf(esc).message)).not.toContain('use LF line breaks')
    const ok = await client.callTool({ name: 'send_message', arguments: { sessionId: 's1', text: `a${TAB}b` } })
    expect(ok.isError).toBeFalsy()
  })

  it('send_message takes a line break or a tab into a chat session only: a terminal would take them as keys', async () => {
    const sessions = [
      { id: 's1', kind: 'terminal' },
      { id: 's2', kind: 'chat' }
    ]
    const { link, calls } = answering({ 'sessions-list': { status: 200, body: sessions } })
    const client = await connected(link)
    // A tab too: Tab is a key to a Claude Code terminal, as Shift+Tab is.
    for (const sessionId of ['s1', 's9'])
      for (const text of [`one${LF}two`, `one${TAB}two`]) {
        const r = await client.callTool({ name: 'send_message', arguments: { sessionId, text } })
        expect(r.isError, `${sessionId} ${JSON.stringify(text)}`).toBe(true)
        expect(errorOf(r)).toMatchObject({ code: 'INVALID_ARGUMENTS' })
        expect(String(errorOf(r).message)).toMatch(/line break or a tab.*chat session/)
      }
    expect(calls.filter((c) => c.cmd === 'sessions-send')).toEqual([])
    const tab = await client.callTool({ name: 'send_message', arguments: { sessionId: 's2', text: `one${TAB}two` } })
    expect(tab.isError).toBeFalsy()
    const chat = await client.callTool({ name: 'send_message', arguments: { sessionId: 's2', text: `one${LF}two` } })
    expect(chat.isError).toBeFalsy()
    expect(calls.at(-1)).toMatchObject({ cmd: 'sessions-send', args: { id: 's2', text: `one${LF}two` } })
    // Text with no line break is sent without reading the list.
    calls.length = 0
    await client.callTool({ name: 'send_message', arguments: { sessionId: 's1', text: 'go' } })
    expect(calls.map((c) => c.cmd)).toEqual(['sessions-send'])
    const { tools } = await client.listTools()
    expect(String(tools.find((t) => t.name === 'send_message')?.description)).toMatch(/line break or a tab.*chat session/)
  })

  it('get_session, when its read of the session list is refused, names get_session and not sessions-list', async () => {
    const error = 'sessions-list is off: turn on "Let MCP clients see and use sessions" in Astera Settings (CLI tab).'
    const r = await (await connected(answering({ 'sessions-list': { status: 403, body: { error } } }).link)).callTool({
      name: 'get_session',
      arguments: { sessionId: 's1' }
    })
    expect(r.isError).toBe(true)
    const message = String(errorOf(r).message)
    expect(message).toMatch(/^get_session is off/)
    expect(message).not.toContain('sessions-list')
  })
})

describe('the GitHub tools (MCP P2-B)', () => {
  const PAT = 'github_pat_' + 'A1b2C3d4E5f6G7h8I9j0K1l2'
  const SK = 'sk-' + 'abcdefghijklmnopqrstuvwxyz012345'
  const call = async (name: string, args: Record<string, unknown>, answers: Record<string, { status: number; body: unknown }> = {}) => {
    const { link, calls } = answering(answers)
    const r = await (await connected(link)).callTool({ name, arguments: args })
    return { r, calls }
  }

  it('lists fifty-four tools, seven of them GitHub: the reads read-only, the writes not', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    expect(tools).toHaveLength(54)
    const by = (n: string) => tools.find((t) => t.name === n)
    for (const n of ['get_pr_status', 'get_ci', 'get_issue']) expect(by(n)?.annotations?.readOnlyHint).toBe(true)
    for (const n of ['create_pr', 'retry_ci', 'create_job_from_issue', 'reconverge_run']) expect(by(n)?.annotations?.readOnlyHint).toBe(false)
  })

  it('maps each tool to its command and exact args', async () => {
    const cases: Array<[string, Record<string, unknown>, string, Record<string, unknown>, string?]> = [
      ['get_pr_status', { runId: 'r1' }, 'github-pr', { run: 'r1' }],
      ['get_pr_status', { projectId: 'p1', branch: 'feat/x' }, 'github-pr', { project: 'p1', branch: 'feat/x' }],
      ['get_ci', { runId: 'r1' }, 'github-ci', { run: 'r1' }],
      ['get_ci', { projectId: 'p1', pr: 7, failedLogOf: 99 }, 'github-ci', { project: 'p1', pr: 7, log: 99 }],
      ['get_issue', { projectId: 'p1', number: 12 }, 'github-issue', { project: 'p1', number: 12 }],
      ['create_pr', { runId: 'r1', requestId: 'q1' }, 'github-pr-create', { run: 'r1', draft: true }, 'q1'],
      ['create_pr', { runId: 'r1', title: 'T', body: 'B', draft: false }, 'github-pr-create', { run: 'r1', title: 'T', body: 'B', draft: false }],
      ['retry_ci', { projectId: 'p1', ciRunId: 55, requestId: 'q2' }, 'github-ci-rerun', { project: 'p1', runId: 55 }, 'q2'],
      ['retry_ci', { runId: 'run_1', ciRunId: 55, requestId: 'q3' }, 'github-ci-rerun', { run: 'run_1', runId: 55 }, 'q3'],
      ['reconverge_run', { runId: 'run_1', requestId: 'q4' }, 'runs-reconverge', { id: 'run_1' }, 'q4'],
      [
        'create_job_from_issue',
        { projectId: 'p1', number: 3, requestId: 'q3' },
        'jobs-create-from-issue',
        { project: 'p1', number: 3, coordinatorProvider: 'claude' },
        'q3'
      ],
      [
        'create_job_from_issue',
        { projectId: 'p1', number: 3, coordinatorAccountId: 'acc', coordinatorProvider: 'codex', convergence: true, maxFixAttempts: 2, blockingSeverity: 'high' },
        'jobs-create-from-issue',
        { project: 'p1', number: 3, coordinatorAccount: 'acc', convergence: true, maxFixAttempts: 2, blockingSeverity: 'high' }
      ]
    ]
    for (const [name, input, cmd, args, request] of cases) {
      const { r, calls } = await call(name, input)
      expect(r.isError, name).toBeFalsy()
      expect(calls, name).toEqual([{ cmd, args, request }])
    }
  })

  it('create_job_from_issue never sends objective or cwd, and refuses a knob without convergence', async () => {
    const { calls } = await call('create_job_from_issue', { projectId: 'p1', number: 3 })
    expect(Object.keys(calls[0].args)).not.toContain('objective')
    expect(Object.keys(calls[0].args)).not.toContain('cwd')
    const bad = await call('create_job_from_issue', { projectId: 'p1', number: 3, maxFixAttempts: 2 })
    expect(bad.r.isError).toBe(true)
    expect(errorOf(bad.r)).toMatchObject({ code: 'INVALID_ARGUMENTS' })
    expect(bad.calls).toEqual([])
  })

  it('a target that is not exactly a Run or a project is INVALID_ARGUMENTS before any Host call', async () => {
    const bad: Array<[string, Record<string, unknown>]> = [
      ['get_pr_status', { runId: 'r1', projectId: 'p1', branch: 'b' }],
      ['get_pr_status', {}],
      ['get_pr_status', { projectId: 'p1' }],
      ['get_pr_status', { runId: 'r1', branch: 'b' }],
      ['get_ci', { runId: 'r1', projectId: 'p1', pr: 1 }],
      ['get_ci', {}],
      ['get_ci', { projectId: 'p1' }],
      ['get_ci', { runId: 'r1', pr: 1 }],
      // G4: retry_ci takes a Run or a project
      ['retry_ci', { runId: 'r1', projectId: 'p1', ciRunId: 5 }],
      ['retry_ci', { ciRunId: 5 }]
    ]
    for (const [name, input] of bad) {
      const { r, calls } = await call(name, input)
      expect(r.isError, `${name} ${JSON.stringify(input)}`).toBe(true)
      expect(errorOf(r)).toMatchObject({ code: 'INVALID_ARGUMENTS' })
      expect(calls).toEqual([])
    }
  })

  it('the input schema bounds the title and the body of create_pr', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    const props = (tools.find((t) => t.name === 'create_pr')?.inputSchema.properties ?? {}) as Record<string, { maxLength?: number }>
    expect(props.title.maxLength).toBe(256)
    expect(props.body.maxLength).toBe(50_000)
    const { r, calls } = await call('create_pr', { runId: 'r1', title: 'x'.repeat(257) })
    expect(r.isError).toBe(true)
    expect(calls).toEqual([])
  })

  it('descriptions name the GitHub CLI, the untrusted issue text and the write setting', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    const d = (n: string) => String(tools.find((t) => t.name === n)?.description)
    for (const n of ['get_pr_status', 'get_ci', 'get_issue']) expect(d(n)).toMatch(/GitHub CLI.*logged in.*Host/)
    expect(d('get_issue')).toMatch(/untrusted/)
    for (const n of ['create_pr', 'retry_ci', 'create_job_from_issue']) {
      expect(d(n)).toContain('"Let MCP clients act on GitHub"')
      expect(d(n)).toContain('"Read and control"')
    }
    expect(d('create_pr')).toMatch(/draft/)
    expect(d('create_pr')).toMatch(/never force push/)
  })

  it('redacts secrets in an issue, its labels and author, and in a CI log and check names', async () => {
    const issue = await call(
      'get_issue',
      { projectId: 'p1', number: 1 },
      {
        'github-issue': {
          status: 200,
          body: { number: 1, title: `t ${SK}`, body: `leak ${PAT}`, state: 'open', labels: [`l ${SK}`], author: `a ${PAT}`, authorAssociation: 'OWNER', url: 'u', isPullRequest: false }
        }
      }
    )
    const i = issue.r.structuredContent as Record<string, unknown>
    expect(JSON.stringify(i)).not.toContain(PAT)
    expect(JSON.stringify(i)).not.toContain(SK)
    expect(i.body).toBe('leak [REDACTED]')
    expect(i.labels).toEqual(['l [REDACTED]'])
    expect(i.author).toBe('a [REDACTED]')
    const ci = await call(
      'get_ci',
      { projectId: 'p1', pr: 1, failedLogOf: 9 },
      {
        'github-ci': {
          status: 200,
          body: {
            pr: 1,
            checks: [{ name: `n ${SK}`, workflow: `w ${PAT}`, state: 'FAILURE', bucket: 'fail', link: 'l', runId: 9 }],
            log: { runId: 9, text: `step ${SK} and ${PAT}`, cut: false }
          }
        }
      }
    )
    const c = JSON.stringify(ci.r.structuredContent)
    expect(c).not.toContain(PAT)
    expect(c).not.toContain(SK)
    expect(c).toContain('[REDACTED]')
    expect(textOf(ci.r)).not.toContain(PAT)
  })

  it("redacts a secret in a pull request's title, and leaves its url and branch as they are", async () => {
    const { r } = await call(
      'get_pr_status',
      { projectId: 'p1', branch: 'u/a' },
      {
        'github-pr': {
          status: 200,
          body: { branch: 'u/a', pr: { number: 12, title: `Add a ${PAT}`, state: 'open', isDraft: true, url: 'https://github.com/o/r/pull/12', checks: null } }
        }
      }
    )
    const p = r.structuredContent as { branch: string; pr: Record<string, unknown> }
    expect(JSON.stringify(p)).not.toContain(PAT)
    expect(p.pr.title).toBe('Add a [REDACTED]')
    expect(p.pr.url).toBe('https://github.com/o/r/pull/12')
    expect(p.branch).toBe('u/a')
  })

  it("redacts a secret in the Host's error text: a gh stderr echoed in a refusal", async () => {
    const { r } = await call(
      'create_pr',
      { runId: 'r1' },
      { 'github-pr-create': { status: 502, body: { error: `gh failed: remote: ${PAT} and ${SK}` } } }
    )
    expect(r.isError).toBe(true)
    expect(textOf(r)).not.toContain(PAT)
    expect(textOf(r)).not.toContain(SK)
    expect(String(errorOf(r).message)).toContain('[REDACTED]')
  })

  it('a failed create_pr says in its details whether the branch was already pushed', async () => {
    for (const pushed of [true, false]) {
      const { r } = await call('create_pr', { runId: 'r1' }, { 'github-pr-create': { status: 502, body: { error: 'gh failed', pushed } } })
      expect(r.isError).toBe(true)
      expect(errorOf(r).details, String(pushed)).toEqual({ pushed })
    }
    // Only create_pr's: another tool's refusal never gains it.
    const { r } = await call('retry_ci', { projectId: 'p1', ciRunId: 5 }, { 'github-ci-rerun': { status: 502, body: { error: 'gh failed', pushed: true } } })
    expect(errorOf(r).details).toBeUndefined()
  })
})

// Plugin Phase 4 J22: the job sources, gated as J11
describe('the job-source tools (plugin Phase 4 J22)', () => {
  const call = async (name: string, args: Record<string, unknown>, answers: Record<string, { status: number; body: unknown }> = {}) => {
    const { link, calls } = answering(answers)
    const r = await (await connected(link)).callTool({ name, arguments: args })
    return { r, calls }
  }

  it('maps each tool to its command and exact args, the reads read-only', async () => {
    const cases: Array<[string, Record<string, unknown>, string, Record<string, unknown>, string?]> = [
      ['list_job_sources', {}, 'sources-list', {}],
      ['list_source_items', { source: 'github', projectId: 'p1', query: 'login', cursor: '2' }, 'sources-items', { source: 'github', project: 'p1', query: 'login', cursor: '2' }],
      ['list_source_items', { source: 'astera-linear-source' }, 'sources-items', { source: 'astera-linear-source' }],
      ['get_source_item', { source: 'astera-linear-source', itemId: 'ENG-1' }, 'sources-show', { source: 'astera-linear-source', item: 'ENG-1' }],
      ['get_source_item', { source: 'github', itemId: '12', projectId: 'p1' }, 'sources-show', { source: 'github', item: '12', project: 'p1' }],
      [
        'create_job_from_source',
        { source: 'github', itemId: '12', projectId: 'p1', requestId: 'q4' },
        'jobs-create-from-source',
        { source: 'github', item: '12', project: 'p1', coordinatorProvider: 'claude' },
        'q4'
      ],
      [
        'create_job_from_source',
        { source: 'astera-linear-source', itemId: 'ENG-1', projectId: 'p1', coordinatorAccountId: 'acc', convergence: true, maxFixAttempts: 2 },
        'jobs-create-from-source',
        { source: 'astera-linear-source', item: 'ENG-1', project: 'p1', coordinatorAccount: 'acc', convergence: true, maxFixAttempts: 2 }
      ]
    ]
    for (const [name, input, cmd, args, request] of cases) {
      const { r, calls } = await call(name, input)
      expect(r.isError, name).toBeFalsy()
      expect(calls, name).toEqual([{ cmd, args, request }])
    }
    const { tools } = await (await connected(answering({}).link)).listTools()
    const by = (n: string) => tools.find((t) => t.name === n)
    for (const n of ['list_job_sources', 'list_source_items', 'get_source_item']) expect(by(n)?.annotations?.readOnlyHint, n).toBe(true)
    expect(by('create_job_from_source')?.annotations?.readOnlyHint).toBe(false)
  })

  // Review Focus 1: a provider's cursor is the provider's, up to 2,000 characters
  it('list_source_items passes the provider’s cursor through as it is', async () => {
    for (const cursor of ['c'.repeat(2_000), 'eyJrIjoibGlzdF9qb2JzIiwibyI6MjV9', 'a/b+c==']) {
      const { r, calls } = await call('list_source_items', { source: 'astera-linear-source', cursor })
      expect(r.isError, cursor.slice(0, 10)).toBeFalsy()
      expect(calls[0].args).toEqual({ source: 'astera-linear-source', cursor })
    }
    const { r, calls } = await call('list_source_items', { source: 's', cursor: 'c'.repeat(2_001) })
    expect(r.isError).toBe(true)
    expect(calls).toEqual([])
  })

  it('create_job_from_source never sends objective or cwd, and refuses a knob without convergence', async () => {
    const { calls } = await call('create_job_from_source', { source: 's', itemId: 'X', projectId: 'p1' })
    expect(Object.keys(calls[0].args)).not.toContain('objective')
    expect(Object.keys(calls[0].args)).not.toContain('cwd')
    const bad = await call('create_job_from_source', { source: 's', itemId: 'X', projectId: 'p1', maxFixAttempts: 2 })
    expect(bad.r.isError).toBe(true)
    expect(errorOf(bad.r)).toMatchObject({ code: 'INVALID_ARGUMENTS' })
    expect(bad.calls).toEqual([])
  })

  // Review Focus 2: an item's fields and status are someone else's text
  it('redacts a secret in an item’s title, body, fields and status', async () => {
    const secret = 'github_pat_' + 'A1b2C3d4E5f6G7h8I9j0K1l2'
    const { r } = await call(
      'get_source_item',
      { source: 's', itemId: 'X' },
      { 'sources-show': { status: 200, body: { id: 'X', title: `t ${secret}`, status: `state ${secret}`, body: `b ${secret}`, fields: { note: `key ${secret}` }, selectable: true, jobs: [] } } }
    )
    expect(r.isError).toBeFalsy()
    expect(JSON.stringify(r.structuredContent)).not.toContain(secret)
    expect(r.structuredContent).toMatchObject({ id: 'X', selectable: true })
  })

  it('descriptions say what each needs, and that the item is untrusted text', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    const d = (n: string) => String(tools.find((t) => t.name === n)?.description)
    for (const n of ['list_job_sources', 'list_source_items', 'get_source_item']) expect(d(n), n).toContain('"Read only" or "Read and control"')
    expect(d('get_source_item')).toMatch(/untrusted/)
    expect(d('create_job_from_source')).toContain('"Read and control"')
    expect(d('create_job_from_source')).toContain('"Let MCP clients act on GitHub"')
    expect(d('create_job_from_issue')).toMatch(/source/)
  })
})

describe('the How It Works tools (MCP P2-C)', () => {
  const PAT = 'github_pat_' + 'A1b2C3d4E5f6G7h8I9j0K1l2'
  const SK = 'sk-' + 'abcdefghijklmnopqrstuvwxyz012345'
  const call = async (name: string, args: Record<string, unknown>, answers: Record<string, { status: number; body: unknown }> = {}) => {
    const { link, calls } = answering(answers)
    const r = await (await connected(link)).callTool({ name, arguments: args })
    return { r, calls }
  }
  const summary = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    at: '2026-10-01T00:00:00.000Z',
    title: null,
    request: `request ${id}`,
    status: 'ready',
    source: { kind: 'session', sessionId: 's1', label: 'Terminal 1' },
    changedFiles: 1,
    verification: null,
    ...over
  })

  it('maps each tool to its command and exact args, and both are read-only', async () => {
    const cases: Array<[string, Record<string, unknown>, string, Record<string, unknown>]> = [
      ['list_work_records', { projectId: 'p1' }, 'understanding-list', { project: 'p1' }],
      ['list_work_records', { projectId: 'p1', limit: 5 }, 'understanding-list', { project: 'p1' }],
      ['get_work_record', { projectId: 'p1', recordId: 'w1' }, 'understanding-get', { project: 'p1', id: 'w1' }]
    ]
    for (const [name, input, cmd, args] of cases) {
      const { r, calls } = await call(name, input, { [cmd]: { status: 200, body: cmd === 'understanding-list' ? [] : summary('w1') } })
      expect(r.isError, name).toBeFalsy()
      expect(calls, name).toEqual([{ cmd, args, request: undefined }])
    }
    const { tools } = await (await connected(answering({}).link)).listTools()
    for (const n of ['list_work_records', 'get_work_record']) expect(tools.find((t) => t.name === n)?.annotations?.readOnlyHint).toBe(true)
  })

  it("descriptions say the records are write-ups that may be out of date, read only, with the request in the person's own words", async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    for (const n of ['list_work_records', 'get_work_record']) {
      const d = String(tools.find((t) => t.name === n)?.description)
      expect(d, n).toMatch(/How It Works/)
      expect(d, n).toMatch(/out of date/)
      expect(d, n).toMatch(/[Rr]ead only/)
      expect(d, n).toContain('These two tools only read; regenerate_work_record writes a record again.')
      expect(d, n).toMatch(/own words/)
    }
  })

  it('list_work_records puts the rows under records and pages them with limit and cursor', async () => {
    const rows = [summary('a'), summary('b'), summary('c')]
    const answers = { 'understanding-list': { status: 200, body: rows } }
    const first = await call('list_work_records', { projectId: 'p1', limit: 2 }, answers)
    const page1 = first.r.structuredContent as { records: { id: string }[]; truncated?: true; total?: number; nextCursor?: string }
    expect(page1.records.map((r) => r.id)).toEqual(['a', 'b'])
    expect(page1).toMatchObject({ truncated: true, total: 3 })
    const second = await call('list_work_records', { projectId: 'p1', limit: 2, cursor: page1.nextCursor }, answers)
    const page2 = second.r.structuredContent as { records: { id: string }[]; nextCursor?: string }
    expect(page2.records.map((r) => r.id)).toEqual(['c'])
    expect(page2.nextCursor).toBeUndefined()
    const whole = await call('list_work_records', { projectId: 'p1' }, answers)
    expect(whole.r.structuredContent).toEqual({ records: rows })
  })

  it("redacts secrets in a record's request, reason, source label and write-up; paths and ids stay", async () => {
    const list = await call('list_work_records', { projectId: 'p1' }, {
      'understanding-list': {
        status: 200,
        body: [summary('w1', { request: `use ${SK}`, title: `t ${PAT}`, reason: `r ${SK}`, source: { kind: 'session', sessionId: 's1', label: `l ${PAT}` } })]
      }
    })
    const l = JSON.stringify(list.r.structuredContent)
    expect(l).not.toContain(SK)
    expect(l).not.toContain(PAT)
    expect((list.r.structuredContent as { records: Array<{ request: string }> }).records[0].request).toBe('use [REDACTED]')
    expect(textOf(list.r)).not.toContain(SK)

    const detail = {
      id: 'w1',
      at: '2026-10-01T00:00:00.000Z',
      source: { kind: 'job', runId: 'run_1', jobName: `job ${SK}`, taskIds: ['t1'] },
      request: `deploy with ${PAT}`,
      changedFiles: ['src/a.ts'],
      git: { startHead: 'aaa', endHead: 'bbb', commits: ['bbb'] },
      verification: { status: 'partial', checks: [{ name: `npm test ${SK}`, status: 'passed' }], summary: `s ${PAT}` },
      jobTasks: [{ title: `t ${SK}`, outcome: `o ${PAT}` }],
      status: 'needs-review',
      reason: `why ${SK}`,
      explanation: {
        title: `title ${SK}`,
        overview: `overview ${SK}`,
        userVisibleChanges: [`change ${PAT}`],
        flow: [{ id: 'n1', label: `step ${SK}`, description: `d ${PAT}`, type: 'step', next: [{ targetId: 'n2', condition: `c ${SK}` }] }],
        decisions: [{ id: 'd1', title: `dt ${SK}`, reason: `dr ${PAT}`, source: 'agent', sourceLabel: `sl ${SK}` }],
        implementation: [{ role: `role ${PAT}`, path: 'src/a.ts' }],
        evidence: [{ id: 'e1', type: 'source-file', label: `ev ${SK}`, path: 'src/a.ts' }],
        userEdited: false,
        generatedAt: '2026-10-01T00:00:01.000Z'
      }
    }
    const got = await call('get_work_record', { projectId: 'p1', recordId: 'w1' }, { 'understanding-get': { status: 200, body: detail } })
    const g = got.r.structuredContent as typeof detail
    const text = JSON.stringify(g)
    expect(text).not.toContain(SK)
    expect(text).not.toContain(PAT)
    expect(textOf(got.r)).not.toContain(SK)
    expect(g.request).toBe('deploy with [REDACTED]')
    expect(g.explanation.overview).toBe('overview [REDACTED]')
    expect(g.explanation.flow[0].next[0]).toEqual({ targetId: 'n2', condition: 'c [REDACTED]' })
    expect(g.explanation.implementation[0]).toEqual({ role: 'role [REDACTED]', path: 'src/a.ts' })
    expect(g.changedFiles).toEqual(['src/a.ts'])
    expect(g.git).toEqual(detail.git)
    expect(g.source).toEqual({ kind: 'job', runId: 'run_1', jobName: 'job [REDACTED]', taskIds: ['t1'] })
  })

  it('a refusal from the Host comes back with its code', async () => {
    const r404 = await call('get_work_record', { projectId: 'p1', recordId: 'x' }, { 'understanding-get': { status: 404, body: { error: 'unknown record: x' } } })
    expect(errorOf(r404.r)).toMatchObject({ code: 'NOT_FOUND' })
    const r500 = await call('list_work_records', { projectId: 'p1' }, {
      'understanding-list': { status: 500, body: { error: 'understanding.json could not be read' } }
    })
    expect(errorOf(r500.r)).toMatchObject({ code: 'FAILED', message: 'understanding.json could not be read' })
  })

  it('regenerate_work_record sends the project id, the record id and the request id to understanding-regenerate, and is not read-only', async () => {
    const { r, calls } = await call(
      'regenerate_work_record',
      { projectId: 'p1', recordId: 'w1', requestId: 'q1' },
      { 'understanding-regenerate': { status: 200, body: { id: 'w1', status: 'generating' } } }
    )
    expect(r.isError).toBeFalsy()
    expect(calls).toEqual([{ cmd: 'understanding-regenerate', args: { project: 'p1', recordId: 'w1' }, request: 'q1' }])
    expect(r.structuredContent).toEqual({ id: 'w1', status: 'generating' })
    const { tools } = await (await connected(answering({}).link)).listTools()
    expect(tools.find((t) => t.name === 'regenerate_work_record')?.annotations?.readOnlyHint).toBe(false)
  })

  it('regenerate_work_record’s description: control access, in the background, overwrites, read get_work_record', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    const d = String(tools.find((t) => t.name === 'regenerate_work_record')?.description)
    expect(d).toMatch(/Read and control/)
    expect(d).toMatch(/background/)
    expect(d).toMatch(/overwrites/)
    expect(d).toMatch(/get_work_record/)
  })

  it('regenerate_work_record: a Host that is not the writer is CONFLICT with its sentence, an unknown record NOT_FOUND', async () => {
    const sentence = 'an older Astera app is writing How It Works records; regenerate there'
    const r409 = await call('regenerate_work_record', { projectId: 'p1', recordId: 'w1' }, { 'understanding-regenerate': { status: 409, body: { error: sentence } } })
    expect(errorOf(r409.r)).toMatchObject({ code: 'CONFLICT', message: sentence })
    const r404 = await call('regenerate_work_record', { projectId: 'p1', recordId: 'x' }, { 'understanding-regenerate': { status: 404, body: { error: 'no How It Works record x' } } })
    expect(errorOf(r404.r)).toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('wait_for_run (MCP P2-D)', () => {
  const SK = 'sk-' + 'abcdefghijklmnopqrstuvwxyz012345'
  const call = async (args: Record<string, unknown>, answers: Record<string, { status: number; body: unknown }> = {}) => {
    const { link, calls } = answering(answers)
    const r = await (await connected(link)).callTool({ name: 'wait_for_run', arguments: args })
    return { r, calls }
  }
  const event = (n: number, over: Record<string, unknown> = {}) => ({
    at: `2026-10-02T00:00:0${n}.000Z`,
    kind: 'message',
    sourceId: `m${n}`,
    taskId: 't1',
    taskTitle: 'one',
    messageType: 'progress',
    summary: `event ${n}`,
    ...over
  })
  const page = (over: Record<string, unknown> = {}) => ({
    runId: 'r1',
    jobId: 'j1',
    count: 4,
    progress: { done: 1, total: 2 },
    events: [event(1), event(2), event(3), event(4)],
    ending: null,
    ...over
  })

  it('maps runId, seen and waitSeconds to runs-follow: seen 0 and 30 s unless given, the window in milliseconds', async () => {
    const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [{ runId: 'r1' }, { id: 'r1', seen: 0, waitMs: 30_000 }],
      [{ runId: 'r1', seen: 3, waitSeconds: 5 }, { id: 'r1', seen: 3, waitMs: 5_000 }],
      [{ runId: 'r1', seen: 0, waitSeconds: 1 }, { id: 'r1', seen: 0, waitMs: 1_000 }],
      [{ runId: 'r1', waitSeconds: 40 }, { id: 'r1', seen: 0, waitMs: 40_000 }]
    ]
    for (const [input, args] of cases) {
      const { r, calls } = await call(input, { 'runs-follow': { status: 200, body: page() } })
      expect(r.isError, JSON.stringify(input)).toBeFalsy()
      expect(calls).toEqual([{ cmd: 'runs-follow', args, request: undefined }])
    }
    const { tools } = await (await connected(answering({}).link)).listTools()
    const t = tools.find((x) => x.name === 'wait_for_run')
    expect(t?.annotations?.readOnlyHint).toBe(true)
    const props = (t?.inputSchema.properties ?? {}) as Record<string, { minimum?: number; maximum?: number }>
    expect([props.waitSeconds.minimum, props.waitSeconds.maximum]).toEqual([1, 40])
    expect(props.seen.minimum).toBe(0)
  })

  it('refuses waitSeconds 0 and 41, a negative or fractional seen, and a fractional window, before calling the Host', async () => {
    for (const input of [
      { runId: 'r1', waitSeconds: 0 },
      { runId: 'r1', waitSeconds: 41 },
      { runId: 'r1', waitSeconds: 1.5 },
      { runId: 'r1', seen: -1 },
      { runId: 'r1', seen: 1.5 },
      { seen: 0 }
    ]) {
      const { r, calls } = await call(input)
      expect(r.isError, JSON.stringify(input)).toBe(true)
      // The SDK checks the input schema before the tool runs: JSON-RPC InvalidParams, the protocol's
      // invalid arguments, as for every other bounded input here.
      expect(textOf(r), JSON.stringify(input)).toMatch(/Input validation error/)
      expect(calls).toEqual([])
    }
  })

  it("returns only the events after seen, in the Host's order, with seen set to the Host's count", async () => {
    const { r } = await call({ runId: 'r1', seen: 2, waitSeconds: 5 }, { 'runs-follow': { status: 200, body: page() } })
    const data = r.structuredContent as Record<string, unknown>
    expect(data).toEqual({
      runId: 'r1',
      jobId: 'j1',
      seen: 4,
      progress: { done: 1, total: 2 },
      events: [event(3), event(4)],
      ending: null
    })
    expect(data).not.toHaveProperty('count')
    // The text carries the same data after its sentence.
    expect(JSON.parse(textOf(r).split('\n')[1])).toEqual(data)
    expect(textOf(r).split('\n')[0]).toContain('2 new events')
  })

  it('carries the public fields of an event only, as runs follow prints them: no body, no sessionId', async () => {
    const body = page({ count: 1, events: [event(1, { body: 'the long text', sessionId: 'ses_1', outcome: 'success' })] })
    const { r } = await call({ runId: 'r1' }, { 'runs-follow': { status: 200, body } })
    expect((r.structuredContent as { events: unknown[] }).events).toEqual([event(1, { outcome: 'success' })])
  })

  it('passes the ending through: a Run that needs a person says which question', async () => {
    const ending = { runId: 'r1', jobId: 'j1', progress: { done: 1, total: 2 }, state: 'waiting', questionId: 'g1', taskId: 't1' }
    const { r } = await call(
      { runId: 'r1', seen: 4 },
      { 'runs-follow': { status: 200, body: page({ count: 5, events: [...page().events, event(5, { kind: 'gate-opened', sourceId: 'g1' })], ending }) } }
    )
    const data = r.structuredContent as { seen: number; events: Array<{ sourceId: string }>; ending: unknown }
    expect(data.seen).toBe(5)
    expect(data.events.map((e) => e.sourceId)).toEqual(['g1'])
    expect(data.ending).toEqual(ending)
    expect(textOf(r).split('\n')[0]).toContain('waiting')
  })

  it('a window with nothing new: no events, ending null, seen unchanged', async () => {
    const { r } = await call({ runId: 'r1', seen: 4, waitSeconds: 1 }, { 'runs-follow': { status: 200, body: page({ events: [] }) } })
    expect(r.structuredContent).toEqual({ runId: 'r1', jobId: 'j1', seen: 4, progress: { done: 1, total: 2 }, events: [], ending: null })
    expect(textOf(r).split('\n')[0]).toContain('nothing new')
  })

  it("redacts a secret in an event's summary and its Task's title; ids and times stay", async () => {
    const leaky = event(1, { summary: `uses ${SK}`, taskTitle: `deploy ${SK}` })
    const { r } = await call({ runId: 'r1' }, { 'runs-follow': { status: 200, body: page({ count: 1, events: [leaky] }) } })
    const e = (r.structuredContent as { events: Array<Record<string, unknown>> }).events[0]
    expect(JSON.stringify(r.structuredContent)).not.toContain(SK)
    expect(textOf(r)).not.toContain(SK)
    expect(e).toEqual({ ...leaky, summary: 'uses [REDACTED]', taskTitle: 'deploy [REDACTED]' })
  })

  it('a Run the Host does not know is NOT_FOUND', async () => {
    const { r } = await call({ runId: 'r9' }, { 'runs-follow': { status: 404, body: { error: 'unknown run: r9' } } })
    expect(errorOf(r)).toMatchObject({ code: 'NOT_FOUND', message: 'unknown run: r9' })
  })

  it('the description tells the loop: pass the previous seen, ending non-null means finished or needs a person, an empty window', async () => {
    const { tools } = await (await connected(answering({}).link)).listTools()
    const d = String(tools.find((t) => t.name === 'wait_for_run')?.description)
    expect(d).toMatch(/seen/)
    expect(d).toMatch(/previous/)
    expect(d).toMatch(/ending/)
    expect(d).toMatch(/question/)
    expect(d).toMatch(/empty events and ending: null/)
    expect(d).toMatch(/NOT_FOUND means the Run was deleted, so stop/)
    // get_run no longer tells the agent to poll it instead of waiting.
    expect(String(tools.find((t) => t.name === 'get_run')?.description)).toContain('wait_for_run')
  })

  it('a late row that sorts before an event already sent still reaches the same client: the server remembers what it sent', async () => {
    const answers: Record<string, { status: number; body: unknown }> = {}
    const { link } = answering(answers)
    const client = await connected(link)
    const wait = async (args: Record<string, unknown>) =>
      (await client.callTool({ name: 'wait_for_run', arguments: args })).structuredContent as { seen: number; events: Array<{ sourceId: string }> }
    // e2 is written after e1 and e3 were sent, with a time between theirs (a journal row served late).
    answers['runs-follow'] = { status: 200, body: page({ count: 2, events: [event(1), event(3)] }) }
    const first = await wait({ runId: 'r1' })
    expect(first.events.map((e) => e.sourceId)).toEqual(['m1', 'm3'])
    answers['runs-follow'] = { status: 200, body: page({ count: 3, events: [event(1), event(2), event(3)] }) }
    const second = await wait({ runId: 'r1', seen: first.seen })
    expect(second).toMatchObject({ seen: 3, events: [event(2)] })
    // And the next new one after it, by the same memory.
    answers['runs-follow'] = { status: 200, body: page({ count: 4, events: [event(1), event(2), event(3), event(4)] }) }
    expect((await wait({ runId: 'r1', seen: 3 })).events).toEqual([event(4)])
  })

  it('a seen the server did not hand out falls back to the cut at seen, and the memory starts again from that answer', async () => {
    const answers: Record<string, { status: number; body: unknown }> = {}
    const client = await connected(answering(answers).link)
    const wait = async (args: Record<string, unknown>) =>
      (await client.callTool({ name: 'wait_for_run', arguments: args })).structuredContent as { seen: number; events: unknown[] }
    // A seen from elsewhere (another session, a restarted server): the Host's order, cut at seen.
    answers['runs-follow'] = { status: 200, body: page({ count: 3, events: [event(1), event(2), event(3)] }) }
    expect((await wait({ runId: 'r1', seen: 2 })).events).toEqual([event(3)])
    // That answer reset the memory to the whole timeline, so a late row after it is found.
    answers['runs-follow'] = { status: 200, body: page({ count: 4, events: [event(1), event(2), event(0), event(3)] }) }
    expect((await wait({ runId: 'r1', seen: 3 })).events).toEqual([event(0)])
    // A seen that disagrees with the memory is the cut again.
    expect((await wait({ runId: 'r1', seen: 1 })).events).toEqual([event(2), event(0), event(3)])
  })

  it('an empty answer leaves the memory as it was', async () => {
    const answers: Record<string, { status: number; body: unknown }> = {}
    const client = await connected(answering(answers).link)
    const wait = async (args: Record<string, unknown>) =>
      (await client.callTool({ name: 'wait_for_run', arguments: args })).structuredContent as { seen: number; events: unknown[] }
    answers['runs-follow'] = { status: 200, body: page({ count: 2, events: [event(1), event(3)] }) }
    await wait({ runId: 'r1' })
    answers['runs-follow'] = { status: 200, body: page({ count: 2, events: [] }) }
    expect((await wait({ runId: 'r1', seen: 2 })).events).toEqual([])
    answers['runs-follow'] = { status: 200, body: page({ count: 3, events: [event(1), event(2), event(3)] }) }
    expect((await wait({ runId: 'r1', seen: 2 })).events).toEqual([event(2)])
  })

  it('remembers the last 50 Runs only: an older one falls back to the cut', async () => {
    const answers: Record<string, { status: number; body: unknown }> = {}
    const client = await connected(answering(answers).link)
    const wait = async (runId: string, seen?: number) =>
      (await client.callTool({ name: 'wait_for_run', arguments: { runId, ...(seen === undefined ? {} : { seen }) } })).structuredContent as {
        events: unknown[]
      }
    const two = (runId: string) => ({ status: 200, body: page({ runId, count: 2, events: [event(1), event(3)] }) })
    const three = (runId: string) => ({ status: 200, body: page({ runId, count: 3, events: [event(1), event(2), event(3)] }) })
    answers['runs-follow'] = two('r0')
    await wait('r0')
    answers['runs-follow'] = two('keep')
    await wait('keep')
    for (let i = 1; i <= 49; i++) {
      answers['runs-follow'] = two(`r${i}`)
      await wait(`r${i}`)
      // 'keep' is used again each time, so it stays among the newest.
      if (i === 25) {
        answers['runs-follow'] = { status: 200, body: page({ runId: 'keep', count: 2, events: [] }) }
        await wait('keep', 2)
      }
    }
    answers['runs-follow'] = three('r0')
    expect((await wait('r0', 2)).events).toEqual([event(3)])
    answers['runs-follow'] = three('keep')
    expect((await wait('keep', 2)).events).toEqual([event(2)])
  })
})
