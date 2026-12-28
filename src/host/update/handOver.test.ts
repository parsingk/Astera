// Who starts the new version once this Host is gone (remote update design §5.5).
import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { handOver } from './handOver'

const rig = (o: { served?: boolean; orphaned?: boolean; launchedAs?: string | null; cli?: { exec: string; entry: string } | null; fails?: boolean; throws?: boolean } = {}) => {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
  const spawn = vi.fn((..._a: unknown[]) => {
    if (o.throws) throw new Error('EMFILE')
    setImmediate(() => (o.fails ? child.emit('error', new Error('ENOENT')) : child.emit('spawn')))
    return child
  })
  const logs: string[] = []
  return {
    spawn, child, logs,
    done: () =>
      handOver({
        served: o.served ?? false,
        orphaned: o.orphaned ?? false,
        launchedAs: o.launchedAs === undefined ? '/home/u/.local/bin/astera' : o.launchedAs,
        cli: o.cli ?? null,
        profileDir: '/home/u/.config/astera',
        pid: 4242,
        env: { HOME: '/home/u', PATH: '/usr/bin', ASTERA_HOST_VERSION: '1.5.12', ASTERA_HOST_SERVED: '1', ELECTRON_RUN_AS_NODE: '1' },
        spawn: spawn as never,
        log: (m) => void logs.push(m)
      })
  }
}

describe('handing over to the new version', () => {
  it('under `astera runtime serve` nothing is started here: serve’s supervisor does it', async () => {
    const r = rig({ served: true })
    expect(await r.done()).toBe(true)
    expect(r.spawn).not.toHaveBeenCalled()
  })

  it('a `serve` that is gone starts nothing any more: the installed program is started as with none', async () => {
    const r = rig({ served: true, orphaned: true })
    expect(await r.done()).toBe(true)
    expect(r.spawn).toHaveBeenCalledTimes(1)
  })

  it('otherwise the installed program is started apart from this process, for this profile, to wait for it', async () => {
    const r = rig()
    expect(await r.done()).toBe(true)
    const [file, args, options] = r.spawn.mock.calls[0] as [string, string[], { detached: boolean; stdio: string; env: Record<string, string>; cwd: string }]
    expect(file).toBe('/home/u/.local/bin/astera')
    expect(args).toEqual(['host', 'start', '--after', '4242', '--json'])
    expect(options).toMatchObject({ detached: true, stdio: 'ignore', cwd: '/home/u/.config/astera' })
    expect(options.env).toEqual({ HOME: '/home/u', PATH: '/usr/bin', ASTERA_PROFILE_DIR: '/home/u/.config/astera' })
    expect(r.child.unref).toHaveBeenCalled()
  })

  // An older `serve` starts the new host.js a deb put in its place, and says neither how it was launched nor that it serves
  it('with no launch path, its own command line is started: a package replaced in place is the new version there', async () => {
    const r = rig({ launchedAs: null, cli: { exec: '/opt/astera-host/node/bin/node', entry: '/opt/astera-host/app/out/main/cli.js' } })
    expect(await r.done()).toBe(true)
    expect(r.spawn.mock.calls[0].slice(0, 2)).toEqual(['/opt/astera-host/node/bin/node', ['/opt/astera-host/app/out/main/cli.js', 'host', 'start', '--after', '4242', '--json']])
  })

  it('says false when the program cannot be started, or is not known', async () => {
    for (const o of [{ fails: true }, { throws: true }, { launchedAs: null }]) {
      const r = rig(o)
      expect(await r.done()).toBe(false)
      expect(r.logs).toHaveLength(1)
    }
  })
})
