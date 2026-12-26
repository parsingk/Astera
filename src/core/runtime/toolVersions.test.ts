import { describe, expect, it } from 'vitest'
import { createToolVersions, versionIn } from './toolVersions'

const rig = (o: { platform?: NodeJS.Platform; at?: Record<string, string>; says?: Record<string, string | null>; cli?: Record<string, string | null> } = {}) => {
  const ran: string[] = []
  let stamp = 1
  let now = 0
  const read = createToolVersions({
    platform: o.platform ?? 'linux',
    providers: async () => ({ claude: true, codex: false }),
    cli: async (p) => o.cli?.[p] ?? null,
    find: async (name) => (o.at ?? { git: '/usr/bin/git', node: '/usr/bin/node', ffmpeg: '/usr/bin/ffmpeg', 'google-chrome': '/usr/bin/google-chrome' })[name] ?? null,
    run: async (file, args) => {
      ran.push(`${file} ${args.join(' ')}`)
      return (o.says ?? { '/usr/bin/git': 'git version 2.43.0\n', '/usr/bin/node': 'v24.3.0\n', '/usr/bin/ffmpeg': 'ffmpeg version 6.1.1-3ubuntu5 Copyright (c)', '/usr/bin/google-chrome': 'Google Chrome 131.0.6778.85 \n' })[file] ?? null
    },
    identity: async (file) => `${file}|${stamp}`,
    now: () => now
  })
  return { read, ran, change: () => void stamp++, wait: (ms: number) => void (now += ms) }
}

describe('createToolVersions (remote logs and diagnosis design §5.9)', () => {
  it('names the tools in one order, the agents only when an account uses them', async () => {
    const r = rig({ cli: { claude: '2.1.4' } })
    expect(await r.read()).toEqual([
      { name: 'Claude', version: '2.1.4' },
      { name: 'Git', version: '2.43.0' },
      { name: 'Node', version: '24.3.0' },
      { name: 'ffmpeg', version: '6.1.1' },
      { name: 'Chromium', version: '131.0.6778.85' }
    ])
  })
  it('null is not there, and one that does not say its version is a question mark', async () => {
    const r = rig({ at: { git: '/usr/bin/git' }, says: { '/usr/bin/git': null } })
    expect(await r.read()).toEqual([
      { name: 'Claude', version: null },
      { name: 'Git', version: '?' },
      { name: 'Node', version: null },
      { name: 'ffmpeg', version: null },
      { name: 'Chromium', version: null }
    ])
  })
  it('runs a tool once for as long as it is the same file', async () => {
    const r = rig()
    await r.read()
    await r.read()
    expect(r.ran).toHaveLength(4)
    r.change()
    await r.read()
    expect(r.ran).toHaveLength(8)
  })
  // Final review, minor 13: a computer under load answers late once, and is not marked for as long as its Host lives
  it('one that did not answer is asked again after a minute, and one that says no version is not', async () => {
    const says: Record<string, string | null> = { '/usr/bin/git': null, '/usr/bin/node': 'hello' }
    const r = rig({ at: { git: '/usr/bin/git', node: '/usr/bin/node' }, says })
    await r.read()
    await r.read()
    expect(r.ran).toHaveLength(2)
    says['/usr/bin/git'] = 'git version 2.43.0'
    r.wait(61_000)
    expect((await r.read()).filter((t) => t.version !== null).slice(-2)).toEqual([{ name: 'Git', version: '2.43.0' }, { name: 'Node', version: '?' }])
    expect(r.ran).toHaveLength(3)
  })
  it('a browser is asked on Linux only: elsewhere --version may open a window', async () => {
    for (const platform of ['win32', 'darwin'] as const) expect((await rig({ platform }).read()).map((t) => t.name)).not.toContain('Chromium')
  })
})

describe('versionIn', () => {
  it('reads the first version a tool prints', () => {
    expect(versionIn('ffmpeg version n7.0.2-6 Copyright')).toBe('7.0.2')
    expect(versionIn('Chromium 131.0.6778.85 snap')).toBe('131.0.6778.85')
    expect(versionIn('ffmpeg version N-109542-gab12 Copyright')).toBeNull()
  })
})
