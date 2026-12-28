// A server project's run configurations, read and written by its Host for a paired computer (server runs design §5.4).
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RunConfig } from '../../core/run/config'
import { configsRevision, readServerConfigs, saveServerConfigs, serverPathGuard } from './configs'

let dir: string
let root: string
let file: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-srvcfg-'))
  root = path.join(dir, 'proj')
  await fs.mkdir(path.join(root, 'src'), { recursive: true })
  await fs.writeFile(path.join(root, 'package.json'), '{"scripts":{"test":"vitest","dev":"vite"}}', 'utf8')
  file = path.join(dir, 'run-configs.json')
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const npmA: RunConfig = { id: 'user:a', name: 'test', type: 'npm', script: 'test' }
const npmA2: RunConfig = { id: 'user:a', name: 'test all', type: 'npm', script: 'test' }
const composeB: RunConfig = { id: 'user:b', name: 'stack', type: 'compose', services: 'db' }
const stored = async (): Promise<Record<string, unknown>> => JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>
const store = async (list: RunConfig[], others: Record<string, unknown> = {}): Promise<void> =>
  fs.writeFile(file, JSON.stringify({ ...others, [root]: list }), 'utf8')
const save = (o: Partial<Parameters<typeof saveServerConfigs>[0]> = {}): ReturnType<typeof saveServerConfigs> =>
  saveServerConfigs({ file, root, platform: 'linux', appAttached: false, revision: configsRevision([]), configs: [], ...o })

/** A link out of the project, or null where this machine may not make one (Windows without the right). */
async function linkOut(name: string): Promise<boolean> {
  const away = path.join(dir, 'elsewhere')
  await fs.mkdir(away, { recursive: true })
  try {
    await fs.symlink(away, path.join(root, name), 'junction')
    return true
  } catch {
    return false
  }
}

describe('readServerConfigs', () => {
  it('reads detected and stored configurations with the server context and the Docker ones read-only', async () => {
    await store([npmA, composeB])
    const r = await readServerConfigs({ file, root, platform: 'linux', appAttached: true })
    expect(r.configs.map((c) => c.id)).toEqual(expect.arrayContaining(['user:a', 'user:b']))
    expect(r.configs.some((c) => c.id.startsWith('seed:'))).toBe(true)
    expect(r.readOnlyIds).toEqual(['user:b'])
    expect(r.revision).toBe(configsRevision([npmA, composeB]))
    expect(r.context.platform).toBe('linux')
    expect(r.appAttached).toBe(true)
    expect(r.isPythonProject).toBe(false)
  })
})

describe('saveServerConfigs', () => {
  it('refuses while an app is attached on the server, and writes nothing', async () => {
    const r = await save({ appAttached: true, configs: [npmA] })
    expect(r).toMatchObject({ status: 409, body: { code: 'APP_ATTACHED' } })
    await expect(fs.stat(file)).rejects.toThrow()
  })

  it('refuses a list applied over a revision someone else changed', async () => {
    await store([npmA])
    const r = await save({ revision: configsRevision([]), configs: [npmA2] })
    expect(r).toMatchObject({ status: 409, body: { code: 'CONFIGS_CHANGED' } })
    expect((await stored())[root]).toEqual([npmA])
  })

  it('refuses a new or changed Docker configuration and keeps the file', async () => {
    await store([npmA, composeB])
    const rev = configsRevision([npmA, composeB])
    const added = await save({ revision: rev, configs: [npmA, composeB, { id: 'user:c', name: 'img', type: 'dockerfile', imageTag: 'x' }] })
    expect(added).toMatchObject({ status: 400, body: { code: 'KIND_UNSUPPORTED' } })
    const changed = await save({ revision: rev, configs: [npmA, { ...composeB, services: 'web' }] })
    expect(changed).toMatchObject({ status: 400, body: { code: 'KIND_UNSUPPORTED' } })
    expect((await stored())[root]).toEqual([npmA, composeB])
  })

  // Final review (server runs), Minor 6: deleting a configuration, or editing a detected one, rewrites every reference to
  // it, a Docker configuration's before-launch list included, and the whole Apply was refused for a Docker change
  it("takes a Docker configuration whose before-launch list only follows a deletion or a detected one's promotion", async () => {
    const withRefs = { ...composeB, beforeLaunch: ['user:a', 'seed:npm:dev'] } as RunConfig
    await store([npmA, withRefs])
    const promoted: RunConfig = { id: 'user:n', name: 'dev', type: 'npm', script: 'dev' }
    const followed = { ...composeB, beforeLaunch: ['user:n'] } as RunConfig
    const r = await save({ revision: configsRevision([npmA, withRefs]), configs: [promoted, followed] })
    expect(r).toMatchObject({ status: 200, body: { ok: true } })
    expect((await stored())[root]).toEqual([promoted, followed])
  })

  it('still refuses a Docker before-launch list changed any other way', async () => {
    const withRefs = { ...composeB, beforeLaunch: ['user:a'] } as RunConfig
    const other: RunConfig = { id: 'user:x', name: 'x', type: 'npm', script: 'x' }
    await store([npmA, other, withRefs])
    const rev = configsRevision([npmA, other, withRefs])
    const added = await save({ revision: rev, configs: [npmA, other, { ...composeB, beforeLaunch: ['user:a', 'user:x'] } as RunConfig] })
    expect(added).toMatchObject({ status: 400, body: { code: 'KIND_UNSUPPORTED' } })
    const swapped = await save({ revision: rev, configs: [npmA, other, { ...composeB, beforeLaunch: ['user:x'] } as RunConfig] })
    expect(swapped).toMatchObject({ status: 400, body: { code: 'KIND_UNSUPPORTED' } })
    const droppedLive = await save({ revision: rev, configs: [npmA, other, composeB] })
    expect(droppedLive).toMatchObject({ status: 400, body: { code: 'KIND_UNSUPPORTED' } })
    expect((await stored())[root]).toEqual([npmA, other, withRefs])
  })

  it('puts a stored Docker configuration back when the list left it out', async () => {
    await store([npmA, composeB])
    const r = await save({ revision: configsRevision([npmA, composeB]), configs: [npmA2] })
    expect(r).toMatchObject({ status: 200, body: { ok: true } })
    expect((await stored())[root]).toEqual([npmA2, composeB])
    expect((r.body as { revision: string }).revision).toBe(configsRevision([npmA2, composeB]))
  })

  it('refuses configurations past 256 KiB', async () => {
    const big: RunConfig = { id: 'user:big', name: 'big', type: 'shell', command: 'x'.repeat(256 * 1024) }
    expect(await save({ configs: [big] })).toMatchObject({ status: 413 })
  })

  it('refuses a body that is not a list', async () => {
    expect(await save({ configs: { not: 'a list' } })).toMatchObject({ status: 400 })
  })

  it('refuses a working folder that is a link out of the project', async () => {
    if (!(await linkOut('out'))) return
    const r = await save({ configs: [{ ...npmA, cwd: 'out' }] })
    expect(r).toMatchObject({ status: 200, body: { ok: false, errors: [{ id: 'user:a', reason: 'INVALID_CWD' }] } })
  })

  it('accepts a working folder inside the project', async () => {
    const r = await save({ configs: [{ ...npmA, cwd: 'src' }] })
    expect(r).toMatchObject({ status: 200, body: { ok: true } })
  })

  // Final review (server runs), Important 4: the check joined an absolute folder onto the project path, so a folder the
  // server's own app saved as an absolute path inside the project was refused here, and with it every save of the list
  it('accepts an absolute working folder inside the project, as the start does', async () => {
    const r = await save({ configs: [{ ...npmA, cwd: path.join(root, 'src') }] })
    expect(r).toMatchObject({ status: 200, body: { ok: true } })
  })

  it('refuses an absolute working folder outside the project', async () => {
    const r = await save({ configs: [{ ...npmA, cwd: dir }] })
    expect(r).toMatchObject({ status: 200, body: { ok: false, errors: [{ id: 'user:a', reason: 'INVALID_CWD' }] } })
  })

  // Final review (server runs), Minor 4: the revision check and the write were apart by awaits, so two Applies at once
  // (two projects, or two computers on one) read the same file and the later rename dropped the other's change
  it('takes two saves at once one after the other: both projects kept, and a second save over one revision refused', async () => {
    const other = path.join(dir, 'other')
    await fs.mkdir(other, { recursive: true })
    const rev = configsRevision([])
    const [a, b, c] = await Promise.all([
      save({ configs: [npmA] }),
      saveServerConfigs({ file, root: other, platform: 'linux', appAttached: false, revision: rev, configs: [{ ...npmA, id: 'user:o', name: 'o' }] }),
      save({ configs: [npmA2] })
    ])
    expect(a).toMatchObject({ status: 200, body: { ok: true } })
    expect(b).toMatchObject({ status: 200, body: { ok: true } })
    expect(c).toMatchObject({ status: 409, body: { code: 'CONFIGS_CHANGED' } })
    const all = await stored()
    expect(all[root]).toEqual([npmA])
    expect(all[other]).toEqual([{ ...npmA, id: 'user:o', name: 'o' }])
  })

  it('writes the project key only, keeping every other project', async () => {
    await store([npmA], { elsewhere: [composeB] })
    await save({ revision: configsRevision([npmA]), configs: [npmA2] })
    const all = await stored()
    expect(all.elsewhere).toEqual([composeB])
    expect(all[root]).toEqual([npmA2])
  })
})

describe('serverPathGuard', () => {
  it('passes the root and a folder inside it, and refuses one outside or a link out', async () => {
    const guard = serverPathGuard(root)
    await expect(guard(root)).resolves.toBe(root)
    await expect(guard(path.join(root, 'src'))).resolves.toBe(path.join(root, 'src'))
    await expect(guard(path.join(dir, 'other'))).rejects.toThrow()
    if (await linkOut('away')) await expect(guard(path.join(root, 'away'))).rejects.toThrow()
  })
})
