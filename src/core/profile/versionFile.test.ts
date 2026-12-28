// Which version last ran on a profile, read before anything of the profile is opened (remote update design §5.6).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { OPENING_MAX_MS, beingOpened, doneOpening, openProfileVersion, profileVersionFile, readProfileVersion, versionStep, writeProfileVersion } from './versionFile'

describe('what a Host does about the version that last ran here', () => {
  const step = (file: string | null, mine: string, o: { records?: boolean; package?: boolean } = {}) =>
    versionStep({ file, mine, records: o.records ?? true, package: o.package ?? true })

  it('an older one: a copy first, then the file is raised', () => {
    expect(step('1.5.12', '1.6.0')).toEqual({ kind: 'raise', copy: true })
  })
  it('the same one: nothing', () => {
    expect(step('1.6.0', '1.6.0')).toEqual({ kind: 'equal' })
  })
  it('a newer one: refused, naming it', () => {
    expect(step('1.6.0', '1.5.12')).toEqual({ kind: 'refuse', writtenBy: '1.6.0' })
    expect(step('1.6.0', '1.6.0-beta.1')).toEqual({ kind: 'refuse', writtenBy: '1.6.0' })
  })
  it('none yet: a copy when there are records, since an earlier version wrote them; no copy of nothing', () => {
    expect(step(null, '1.6.0')).toEqual({ kind: 'raise', copy: true })
    expect(step(null, '1.6.0', { records: false })).toEqual({ kind: 'raise', copy: false })
  })
  it('a Host that is no Host package only raises the file: no copy, no refusal, and never lower', () => {
    expect(step('1.5.12', '1.6.0', { package: false })).toEqual({ kind: 'raise', copy: false })
    expect(step(null, '1.6.0', { package: false })).toEqual({ kind: 'raise', copy: false })
    expect(step('1.6.0', '1.5.12', { package: false })).toEqual({ kind: 'equal' })
  })
})

describe('opening a profile', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-version-'))
    await fs.writeFile(path.join(dir, 'orchestration.json'), '{"runs":[]}')
  })
  afterEach(() => fs.rm(dir, { recursive: true, force: true }))

  const open = (o: Partial<Parameters<typeof openProfileVersion>[0]> = {}) => {
    const copy = vi.fn(async () => {})
    const logs: string[] = []
    return {
      copy, logs,
      done: openProfileVersion({ profileDir: dir, mine: '1.6.0', package: true, pid: process.pid, hostAnswers: async () => false, records: async () => true, copy, log: (m) => void logs.push(m), ...o })
    }
  }

  it('copies what the older version wrote, then says its own version', async () => {
    await writeProfileVersion(dir, '1.5.12')
    const seen: Array<string | null> = []
    const r = open({ copy: async (from) => void seen.push(from, await readProfileVersion(dir)) })
    expect(await r.done).toEqual({ ok: true })
    // The copy is made while the file still names the older version
    expect(seen).toEqual(['1.5.12', '1.5.12'])
    expect(await readProfileVersion(dir)).toBe('1.6.0')
  })

  it('with no file the copy says that no version is known', async () => {
    const r = open()
    await r.done
    expect(r.copy).toHaveBeenCalledWith(null)
  })

  it('refuses a newer version’s profile and changes nothing in it', async () => {
    await writeProfileVersion(dir, '1.7.0')
    const before = await fs.readFile(profileVersionFile(dir), 'utf8')
    const r = open()
    expect(await r.done).toEqual({ ok: false, writtenBy: '1.7.0' })
    expect(r.copy).not.toHaveBeenCalled()
    expect(await fs.readFile(profileVersionFile(dir), 'utf8')).toBe(before)
  })

  it('two at once make one copy', async () => {
    await writeProfileVersion(dir, '1.5.12')
    const copy = vi.fn(async () => void (await new Promise((r) => setTimeout(r, 30))))
    expect(await Promise.all([open({ copy }).done, open({ copy }).done])).toEqual([{ ok: true }, { ok: true }])
    expect(copy).toHaveBeenCalledTimes(1)
  })

  it('where a Host already answers, nothing is read or written: this one is about to lose its address', async () => {
    await writeProfileVersion(dir, '1.7.0')
    const r = open({ hostAnswers: async () => true })
    expect(await r.done).toEqual({ ok: true })
    expect(r.copy).not.toHaveBeenCalled()
    expect(await readProfileVersion(dir)).toBe('1.7.0')
  })

  it('a copy that cannot be made is said in the log and does not keep the Host down', async () => {
    await writeProfileVersion(dir, '1.5.12')
    const r = open({ copy: async () => { throw new Error('ENOSPC: no space left on device') } })
    expect(await r.done).toEqual({ ok: true })
    expect(r.logs.join('\n')).toMatch(/no copy.*ENOSPC/)
    expect(await readProfileVersion(dir)).toBe('1.6.0')
  })

  it('a file that cannot be written does not keep the Host down either', async () => {
    await fs.mkdir(profileVersionFile(dir), { recursive: true })
    const r = open()
    expect(await r.done).toEqual({ ok: true })
    expect(r.logs.join('\n')).toMatch(/profile-version\.json/)
  })

  // Final review I1: a Host of any kind goes through here, the desktop app's too
  it('a lock that cannot be taken is said and keeps no Host down, and a newer version’s records are refused all the same', async () => {
    await fs.mkdir(path.join(dir, 'host'), { recursive: true })
    await fs.writeFile(path.join(dir, 'host', '.profile-version'), 'a file where the lock’s folder belongs')
    const r = open()
    expect(await r.done).toEqual({ ok: true })
    expect(r.copy).not.toHaveBeenCalled()
    expect(r.logs.join('\n')).toMatch(/could not be locked/)
    expect(await open({ package: false }).done).toEqual({ ok: true })
    await writeProfileVersion(dir, '1.7.0')
    expect(await open().done).toEqual({ ok: false, writtenBy: '1.7.0' })
  })

  // Final review minor 1: it opens its stores long before it answers at its address
  it('is marked as being opened from here until its Host answers, so that no copy is put back under it', async () => {
    await open({ pid: process.pid }).done
    expect(await beingOpened(dir)).toBe(true)
    await doneOpening(dir)
    expect(await beingOpened(dir)).toBe(false)
  })

  it('a mark of a process that is gone, or of long ago, says nothing', async () => {
    await open({ pid: 2 ** 22 - 1 }).done
    expect(await beingOpened(dir)).toBe(false)
    await open({ pid: process.pid }).done
    expect(await beingOpened(dir, Date.now() + OPENING_MAX_MS + 1)).toBe(false)
  })

  it('a file that is not one reads as none, and is written anew', async () => {
    await fs.mkdir(path.dirname(profileVersionFile(dir)), { recursive: true })
    for (const text of ['{', '[]', '{"version":7}', '{"version":"new"}']) {
      await fs.writeFile(profileVersionFile(dir), text)
      expect(await readProfileVersion(dir)).toBeNull()
    }
    await open().done
    expect(await readProfileVersion(dir)).toBe('1.6.0')
  })

  it('a Host whose own version says nothing (a source run with none given) leaves the file alone', async () => {
    const r = open({ mine: '0.0.0', package: false })
    expect(await r.done).toEqual({ ok: true })
    expect(await readProfileVersion(dir)).toBeNull()
  })
})
