// Planning an action (PE-04 stage 2): the exact command the person approves is the one that runs, checked before any
// process starts, pinned to the context the person saw, and refused when that context changed.
import { describe, it, expect } from 'vitest'
import { fakeRunner, lines, VERSION, CONTEXTS } from './fakeRunner'

const { createPlanner, ACTIONS, ACTION_TIMEOUT_MS } = await import('../lib/actions.mjs')

const ID = '0b06a13e5c56'
/** Paths as given; `present` lists the files that exist. */
const fsWith = (present: string[]) => ({
  realpath: async (p: string) => p,
  stat: async (p: string) => {
    if (!present.includes(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return { isFile: () => true }
  }
})
const contextsWith = (name: string, endpoint: string) => lines([{ Name: name, DockerEndpoint: endpoint, Current: true, Error: '' }])

function rig(o: { contexts?: () => string; present?: string[] } = {}) {
  let clock = 0
  let n = 0
  const run = fakeRunner([
    [/^version /, { stdout: JSON.stringify(VERSION) }],
    [/^context ls /, () => ({ stdout: o.contexts ? o.contexts() : lines(CONTEXTS) })]
  ])
  const planner = createPlanner({
    runner: run,
    env: {},
    fs: fsWith(o.present ?? ['C:\\Work\\App\\compose.yaml', 'C:\\Work\\My App\\compose.yaml', 'C:\\Work\\Shop\\compose.yaml']),
    platform: 'win32',
    now: () => clock,
    newId: () => `plan-${++n}`,
    emptyDir: async () => 'C:\\Temp\\astera-docker-explorer-empty'
  })
  return { run, planner, tick: (ms: number) => void (clock += ms) }
}
const container = { kind: 'container', id: ID, name: 'web-1' }

describe('planning an action', () => {
  it('knows its actions and their time limits', () => {
    expect([...ACTIONS]).toEqual(['start', 'stop', 'restart', 'up', 'down'])
    expect(ACTION_TIMEOUT_MS).toEqual({ start: 120_000, stop: 120_000, restart: 120_000, up: 1_800_000, down: 300_000 })
  })

  it('plans the exact command for each action', async () => {
    const { planner } = rig()
    const stop = await planner.plan({ action: 'stop', target: container, root: null })
    expect(stop).toMatchObject({
      ok: true,
      plan: {
        id: 'plan-1',
        action: 'stop',
        args: ['--context', 'desktop-linux', 'stop', ID],
        command: `docker --context desktop-linux stop ${ID}`,
        context: { name: 'desktop-linux', endpoint: 'npipe:////./pipe/dockerDesktopLinuxEngine', local: true },
        remote: false,
        expiresAt: 120_000
      }
    })
    const up = await planner.plan({ action: 'up', target: { kind: 'file', file: 'C:\\Work\\App\\compose.yaml' }, root: 'C:\\Work\\App' })
    expect(up.ok && up.plan.args).toEqual(['--context', 'desktop-linux', 'compose', '-f', 'C:\\Work\\App\\compose.yaml', '--project-directory', 'C:\\Work\\App', 'up', '-d'])
    const down = await planner.plan({ action: 'down', target: { kind: 'project', name: 'shop', configFiles: [] }, root: null })
    expect(down.ok && down.plan.args).toEqual(['--context', 'desktop-linux', 'compose', '-p', 'shop', 'down'])
    const upProject = await planner.plan({ action: 'up', target: { kind: 'project', name: 'shop', configFiles: ['C:\\Work\\Shop\\compose.yaml'] }, root: null })
    expect(upProject.ok && upProject.plan.args).toEqual(['--context', 'desktop-linux', 'compose', '-p', 'shop', '-f', 'C:\\Work\\Shop\\compose.yaml', 'up', '-d'])
    const spaced = await planner.plan({ action: 'down', target: { kind: 'file', file: 'C:\\Work\\My App\\compose.yaml' }, root: 'C:\\Work\\My App' })
    expect(spaced.ok && spaced.plan.command).toBe('docker --context desktop-linux compose -f "C:\\Work\\My App\\compose.yaml" --project-directory "C:\\Work\\My App" down')
  })

  it('never gives down a flag that removes volumes or images', async () => {
    const { planner } = rig()
    const plans = [
      await planner.plan({ action: 'down', target: { kind: 'project', name: 'shop', configFiles: ['C:\\Work\\Shop\\compose.yaml'] }, root: null }),
      await planner.plan({ action: 'down', target: { kind: 'file', file: 'C:\\Work\\App\\compose.yaml' }, root: 'C:\\Work\\App' })
    ]
    for (const p of plans) {
      expect(p.ok).toBe(true)
      for (const flag of ['-v', '--volumes', '--rmi', '--remove-orphans']) expect(p.ok && p.plan.args, flag).not.toContain(flag)
    }
  })

  it('refuses unchecked input before any process starts', async () => {
    const { planner, run } = rig()
    const bad: Array<{ action: unknown; target: unknown; root: unknown }> = [
      { action: 'stop', target: { kind: 'container', id: '--privileged', name: 'x' }, root: null },
      { action: 'stop', target: { kind: 'container', id: 'abc; rm -rf /', name: 'x' }, root: null },
      { action: 'stop', target: { kind: 'container', id: '0b06', name: 'x' }, root: null },
      { action: 'stop', target: { kind: 'container', id: '0B06A13E5C56', name: 'x' }, root: null },
      { action: 'stop', target: { kind: 'container', id: 7, name: 'x' }, root: null },
      { action: 'down', target: { kind: 'project', name: '-p', configFiles: [] }, root: null },
      { action: 'down', target: { kind: 'project', name: 'Shop', configFiles: [] }, root: null },
      { action: 'down', target: { kind: 'project', name: 'a b', configFiles: [] }, root: null },
      { action: 'rm', target: container, root: null },
      { action: 'prune', target: container, root: null },
      { action: 'up', target: container, root: null },
      { action: 'stop', target: { kind: 'file', file: 'C:\\Work\\App\\compose.yaml' }, root: 'C:\\Work\\App' },
      { action: 'up', target: { kind: 'file', file: 'C:\\Work\\Other\\compose.yaml' }, root: 'C:\\Work\\App' },
      { action: 'up', target: { kind: 'file', file: 'C:\\Work\\App\\evil.yaml' }, root: 'C:\\Work\\App' },
      { action: 'up', target: { kind: 'file', file: 'compose.yaml' }, root: 'C:\\Work\\App' },
      { action: 'up', target: { kind: 'file', file: 'C:\\Work\\App\\compose.yaml' }, root: null },
      { action: 'up', target: { kind: 'project', name: 'shop', configFiles: ['relative\\compose.yaml'] }, root: null },
      { action: 'up', target: { kind: 'project', name: 'shop', configFiles: 'C:\\x.yaml' }, root: null },
      { action: 'stop', target: null, root: null },
      { action: 'stop', target: { kind: 'volume', name: 'v' }, root: null }
    ]
    for (const input of bad) expect(await planner.plan(input), JSON.stringify(input)).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(run.calls).toEqual([])
  })

  it('marks another computer’s endpoint for a second approval', async () => {
    const { planner } = rig({ contexts: () => contextsWith('build', 'ssh://me@build') })
    const p = await planner.plan({ action: 'restart', target: container, root: null })
    expect(p).toMatchObject({ ok: true, plan: { remote: true, context: { name: 'build', endpoint: 'ssh://me@build', local: false } } })
  })

  it('refuses a plan whose context changed', async () => {
    let now = contextsWith('desktop-linux', 'npipe:////./pipe/dockerDesktopLinuxEngine')
    const { planner } = rig({ contexts: () => now })
    const a = await planner.plan({ action: 'stop', target: container, root: null })
    now = contextsWith('default', 'npipe:////./pipe/docker_engine')
    expect(await planner.take(a.ok && a.plan.id)).toMatchObject({ ok: false, problem: 'context-changed', now: { name: 'default', endpoint: 'npipe:////./pipe/docker_engine' } })
    // The same name pointed at another endpoint (DOCKER_HOST set, or the context edited) is a change too
    now = contextsWith('desktop-linux', 'npipe:////./pipe/dockerDesktopLinuxEngine')
    const b = await planner.plan({ action: 'stop', target: container, root: null })
    now = contextsWith('desktop-linux', 'tcp://10.0.0.5:2376')
    expect(await planner.take(b.ok && b.plan.id)).toMatchObject({ ok: false, problem: 'context-changed', now: { name: 'desktop-linux', endpoint: 'tcp://10.0.0.5:2376' } })
  })

  it('takes a plan once, and not after two minutes', async () => {
    const { planner, tick } = rig()
    const a = await planner.plan({ action: 'stop', target: container, root: null })
    const id = a.ok && a.plan.id
    expect(await planner.take(id)).toMatchObject({ ok: true, plan: { id } })
    expect(await planner.take(id)).toMatchObject({ ok: false, problem: 'no-plan' })
    const b = await planner.plan({ action: 'stop', target: container, root: null })
    tick(120_001)
    expect(await planner.take(b.ok && b.plan.id)).toMatchObject({ ok: false, problem: 'no-plan' })
    expect(await planner.take('nope')).toMatchObject({ ok: false, problem: 'no-plan' })
    expect(await planner.take(undefined)).toMatchObject({ ok: false, problem: 'no-plan' })
  })

  // Final review M7: with no -f, Compose looks for a file in the folder it runs in and the ones above it, and would take
  // a stray one there as the project's model
  it('runs a project’s down with its files, or in an empty folder when any of them is gone', async () => {
    const { planner } = rig({ present: ['C:\\Work\\Shop\\compose.yaml', 'C:\\Work\\Shop\\compose.override.yaml'] })
    const both = await planner.plan({ action: 'down', target: { kind: 'project', name: 'shop', configFiles: ['C:\\Work\\Shop\\compose.yaml', 'C:\\Work\\Shop\\compose.override.yaml'] }, root: null })
    expect(both.ok && both.plan.args).toEqual(['--context', 'desktop-linux', 'compose', '-p', 'shop', '-f', 'C:\\Work\\Shop\\compose.yaml', '-f', 'C:\\Work\\Shop\\compose.override.yaml', 'down'])
    expect(both.ok && both.plan.cwd).toBeUndefined()
    const partly = await planner.plan({ action: 'down', target: { kind: 'project', name: 'shop', configFiles: ['C:\\Work\\Shop\\compose.yaml', 'D:\\Else\\gone.yaml'] }, root: null })
    expect(partly.ok && partly.plan.args).toEqual(['--context', 'desktop-linux', 'compose', '-p', 'shop', 'down'])
    expect(partly.ok && partly.plan.cwd).toBe('C:\\Temp\\astera-docker-explorer-empty')
    const none = await planner.plan({ action: 'down', target: { kind: 'project', name: 'shop', configFiles: [] }, root: null })
    expect(none.ok && none.plan.cwd).toBe('C:\\Temp\\astera-docker-explorer-empty')
  })

  it('says a project’s files are elsewhere', async () => {
    const { planner } = rig({ present: [] })
    expect(await planner.plan({ action: 'up', target: { kind: 'project', name: 'shop', configFiles: ['C:\\Work\\Shop\\compose.yaml'] }, root: null })).toMatchObject({ ok: false, problem: 'elsewhere' })
  })

  it('does not plan against a daemon that is not answering', async () => {
    const run = fakeRunner([
      [/^version /, { code: 1, stdout: JSON.stringify({ Client: VERSION.Client, Server: null }), stderr: 'error during connect: open //./pipe/dockerDesktopLinuxEngine' }],
      [/^context ls /, { stdout: lines(CONTEXTS) }]
    ])
    const planner = createPlanner({ runner: run, env: {}, fs: fsWith([]), platform: 'win32', now: () => 0, newId: () => 'p', emptyDir: async () => 'C:\\Temp\\e' })
    expect(await planner.plan({ action: 'stop', target: container, root: null })).toMatchObject({ ok: false, problem: 'daemon' })
  })
})
