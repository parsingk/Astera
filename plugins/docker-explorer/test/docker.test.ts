// Reading Docker (PE-04 stage 1): the CLI's JSON output read into what the panel shows, each failure told apart, and
// every read within the time a panel call allows.
import { describe, it, expect } from 'vitest'
import { fakeRunner, lines, VERSION, CONTEXTS, PS, IMAGES, COMPOSE_LS, STATS } from './fakeRunner'

const { READ_TIMEOUT_MS, problemOf, status, containers, images, composeProjects, inspect, stats, parseLabels } = await import('../lib/docker.mjs')
const { MASK } = await import('../lib/mask.mjs')

const healthy = () =>
  fakeRunner([
    [/^version /, { stdout: JSON.stringify(VERSION) }],
    [/^context ls /, { stdout: lines(CONTEXTS) }],
    [/^ps /, { stdout: lines(PS) }],
    [/^images /, { stdout: lines(IMAGES) }],
    [/^compose ls /, { stdout: JSON.stringify(COMPOSE_LS) + '\n' }],
    [/^stats /, { stdout: lines(STATS) }]
  ])

describe('reading Docker', () => {
  it('reads the status', async () => {
    const s = await status(healthy(), {})
    expect(s).toEqual({
      ok: true,
      client: '27.5.1',
      server: '27.5.1',
      context: { name: 'desktop-linux', endpoint: 'npipe:////./pipe/dockerDesktopLinuxEngine', local: true },
      contexts: [
        { name: 'default', endpoint: 'npipe:////./pipe/docker_engine', local: true, current: false, error: '' },
        { name: 'desktop-linux', endpoint: 'npipe:////./pipe/dockerDesktopLinuxEngine', local: true, current: true, error: '' }
      ],
      overriddenBy: []
    })
  })

  it('says the daemon is down but keeps the client', async () => {
    const r = fakeRunner([
      [/^version /, { code: 1, stdout: JSON.stringify({ Client: VERSION.Client, Server: null }), stderr: 'error during connect: Get "http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.47/version": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.' }],
      [/^context ls /, { stdout: lines(CONTEXTS) }]
    ])
    const s = await status(r, {})
    expect(s).toMatchObject({ ok: true, client: '27.5.1', server: null, problem: { problem: 'daemon' } })
  })

  it('tells not found, permission and timeout apart', async () => {
    expect(await status(fakeRunner([[/./, { code: null, failure: 'not-found' }]]), {})).toMatchObject({ ok: false, problem: 'not-found' })
    expect(problemOf({ code: 1, stdout: '', stderr: 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock' })).toMatchObject({ problem: 'permission' })
    expect(problemOf({ code: null, stdout: '', stderr: '', failure: 'timeout' })).toMatchObject({ problem: 'timeout' })
    expect(problemOf({ code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' })).toMatchObject({ problem: 'daemon' })
    expect(problemOf({ code: 1, stdout: '', stderr: 'line one\nError: No such container: abc\n' })).toEqual({ problem: 'failed', detail: 'Error: No such container: abc' })
    expect(problemOf({ code: 0, stdout: '', stderr: '' })).toBeNull()
    // Final review I2: a Windows user outside docker-users is refused the pipe, which is no daemon being down
    expect(
      problemOf({ code: 1, stdout: '', stderr: 'error during connect: Get "http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.47/containers/json": open //./pipe/dockerDesktopLinuxEngine: Access is denied.' })
    ).toMatchObject({ problem: 'permission' })
    expect(problemOf({ code: 1, stdout: '', stderr: 'x'.repeat(2000) })?.detail.length).toBeLessThanOrEqual(500)
  })

  it('names DOCKER_HOST and DOCKER_CONTEXT when they are set', async () => {
    expect(await status(healthy(), { DOCKER_HOST: 'tcp://10.0.0.5:2376', DOCKER_CONTEXT: 'x', OTHER: '1' })).toMatchObject({ overriddenBy: ['DOCKER_HOST', 'DOCKER_CONTEXT'] })
    expect(await status(healthy(), { DOCKER_HOST: '' })).toMatchObject({ overriddenBy: [] })
  })

  it('lists containers with their Compose project and a masked command', async () => {
    const r = await containers(healthy())
    expect(r.ok).toBe(true)
    expect(r.items[0]).toEqual({
      id: PS[0].ID,
      name: 'shop-cache-1',
      image: 'redis:7-alpine',
      command: `"redis-server --requirepass ${MASK} --appendonly yes"`,
      state: 'running',
      status: 'Up 3 days',
      ports: '0.0.0.0:6379->6379/tcp',
      created: '2026-11-16 14:56:37 +0900 KST',
      project: 'shop',
      workingDir: 'C:\\Work\\Shop'
    })
    expect(r.items[1]).toMatchObject({ name: 'lonely', project: null, workingDir: null })
    // Final review M5: an inline script as a command (or a huge port list) must not make one item larger than a page
    const huge = await containers(fakeRunner([[/^ps /, { stdout: lines([{ ...PS[1], Command: `"sh -c '${'echo x; '.repeat(20_000)}'"`, Ports: '0.0.0.0:1->1/tcp, '.repeat(5000) }]) }]]))
    expect(huge.ok && huge.items[0].command.length).toBeLessThanOrEqual(2000)
    expect(huge.ok && huge.items[0].ports.length).toBeLessThanOrEqual(2000)
    expect(huge.ok && huge.items[0].command.endsWith('…')).toBe(true)
    expect(parseLabels('a=1,note=x,y,b=2')).toEqual({ a: '1', note: 'x,y', b: '2' })
    expect(parseLabels('')).toEqual({})
  })

  it('reads images, Compose projects and stats', async () => {
    const run = healthy()
    expect(await images(run)).toEqual({ ok: true, items: [{ id: '329bb78715a6', repository: 'redis', tag: '7-alpine', size: '41MB', created: '2026-11-09 19:38:38 +0900 KST' }] })
    expect(await composeProjects(run)).toEqual({ ok: true, items: [{ name: 'shop', status: 'running(1)', configFiles: ['C:\\Work\\Shop\\compose.yaml', 'C:\\Work\\Shop\\compose.override.yaml'] }] })
    expect(await stats(run, null)).toEqual({ ok: true, items: [{ id: '0b06a13e5c56', name: 'shop-cache-1', cpu: '0.40%', memUsage: '176.7MiB / 2.898GiB', memPerc: '5.95%', netIO: '3kB / 0B', blockIO: '808MB / 286MB', pids: '11' }] })
    await stats(run, '0b06a13e5c56')
    expect(run.calls.at(-1)?.args).toEqual(['stats', '--no-stream', '--format', '{{json .}}', '0b06a13e5c56'])
  })

  it('masks inspect, and cuts a large one and says so', async () => {
    const small = await inspect(fakeRunner([[/^inspect /, { stdout: JSON.stringify([{ Id: 'a', Config: { Env: ['TOKEN=abc'] } }]) }]]), 'a')
    expect(small).toMatchObject({ ok: true, truncated: false })
    expect(small.text).toContain(`TOKEN=${MASK}`)
    expect(small.text).not.toContain('abc')
    const big = await inspect(fakeRunner([[/^inspect /, { stdout: JSON.stringify([{ Id: 'a', Config: { Labels: { note: 'n'.repeat(200_000) } } }]) }]]), 'a')
    expect(big.ok && big.truncated).toBe(true)
    expect(big.text.length).toBeLessThanOrEqual(50_000)
    // Measured as JSON writes it into the answer: quotes and line ends take two bytes there
    const labels = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`l${i}`, 'a "quoted" value\nwith a line']))
    const quoted = await inspect(fakeRunner([[/^inspect /, { stdout: JSON.stringify([{ Id: 'a', Config: { Labels: labels } }]) }]]), 'a')
    expect(quoted.ok && quoted.truncated).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(quoted.text))).toBeLessThanOrEqual(50_000)
    expect(quoted.text.length).toBeGreaterThan(30_000)
  })

  it('answers failed for output that is not JSON', async () => {
    expect(await containers(fakeRunner([[/^ps /, { stdout: 'not json\n' }]]))).toMatchObject({ ok: false, problem: 'failed' })
    expect(await composeProjects(fakeRunner([[/^compose ls /, { stdout: '{' }]]))).toMatchObject({ ok: false, problem: 'failed' })
    expect(await status(fakeRunner([[/^version /, { stdout: 'garbage' }], [/^context ls /, { stdout: lines(CONTEXTS) }]]), {})).toMatchObject({ ok: false, problem: 'failed' })
  })

  it('passes every call the read time limit', async () => {
    const run = healthy()
    await status(run, {})
    await containers(run)
    await images(run)
    await composeProjects(run)
    await stats(run, null)
    expect(READ_TIMEOUT_MS).toBe(12_000)
    expect(run.calls.length).toBe(6)
    for (const c of run.calls) expect(c.timeoutMs, c.args.join(' ')).toBe(12_000)
  })
})
