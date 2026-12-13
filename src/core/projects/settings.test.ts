import { describe, it, expect, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProjectSettings } from './settings'
import { absPath } from '../testPaths'

let tmp: string

/** A resolved absolute path whose only upper case is the one in name. On win32 the drive letter is
 *  lower-cased too, so the lower spelling really is the all-lower-case key an older build would have
 *  written, and the linux rule is tested on the platform most runs happen on. */
const caseDir = (name: string): string => path.join(path.resolve(absPath('home', 'u')).toLowerCase(), name)
let settings: ProjectSettings

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-projects-'))
  settings = new ProjectSettings(path.join(tmp, 'projects.json'))
  await settings.load()
})

describe('ProjectSettings', () => {
  it('설정 없는 프로젝트는 null', () => {
    expect(settings.getDefaultAccount('D:\\some\\proj')).toBeNull()
  })

  it('set 후 get, 대소문자 무시(win32)', async () => {
    const s = new ProjectSettings(path.join(tmp, 'win.json'), 'win32')
    await s.load()
    await s.setDefaultAccount(absPath('Some', 'Proj'), 'acc-1')
    expect(s.getDefaultAccount(absPath('some', 'proj'))).toBe('acc-1')
  })

  it('linux 에서는 대소문자만 다른 두 폴더가 서로 다른 설정을 갖는다', async () => {
    const s = new ProjectSettings(path.join(tmp, 'linux.json'), 'linux')
    await s.load()
    await s.setDefaultAccount(absPath('home', 'u', 'Proj'), 'acc-1')
    expect(s.getDefaultAccount(absPath('home', 'u', 'proj'))).toBeNull()
  })

  // 반대 방향: 소문자 폴더의 설정은 그 폴더의 것이다. 대문자 형제가 소문자 키로 되짚으면 그 값을
  // 읽고, 형제를 지울 때 소문자 폴더 자신의 설정이 지워진다 — 다시 불러온 뒤에도 마찬가지다.
  it('linux: 이 빌드가 적은 소문자 폴더의 설정을 대문자 형제가 읽거나 지우지 않는다 (재로드 후에도)', async () => {
    const file = path.join(tmp, 'fresh.json')
    const lower = caseDir('proj')
    const upper = caseDir('Proj')
    const s = new ProjectSettings(file, 'linux')
    await s.load()
    await s.setDefaultAccount(lower, 'acc-y')
    expect(s.getDefaultAccount(upper)).toBeNull()
    await s.setDefaultAccount(upper, null)
    expect(s.getDefaultAccount(lower)).toBe('acc-y')

    const again = new ProjectSettings(file, 'linux')
    await again.load()
    expect(again.getDefaultAccount(upper)).toBeNull()
    await again.setDefaultAccount(upper, null)
    expect(again.getDefaultAccount(lower)).toBe('acc-y')
  })

  // 받아들인 대가를 고정한다: linux 에서는 예전 빌드가 소문자로 적은 키를 대문자가 든 경로로 찾지 않는다.
  // 새 세션 대화상자가 미리 고르는 계정을 한 번 잊을 뿐이고, 옛 항목은 파일에 그대로 남는다
  it('linux: 예전 빌드가 소문자로 적은 키는 대문자가 든 경로로 찾지 않는다 (옛 항목은 그대로 둔다)', async () => {
    const file = path.join(tmp, 'legacy.json')
    const upper = caseDir('Proj')
    const legacy = upper.toLowerCase()
    await fs.writeFile(file, JSON.stringify({ [legacy]: 'acc-old' }), 'utf8')
    const s = new ProjectSettings(file, 'linux')
    await s.load()
    expect(s.getDefaultAccount(upper)).toBeNull()
    await s.setDefaultAccount(upper, 'acc-new')
    await s.setDefaultAccount(upper, null)
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ [legacy]: 'acc-old' })
  })

  it('null로 설정하면 제거된다', async () => {
    await settings.setDefaultAccount('D:\\p', 'acc-1')
    await settings.setDefaultAccount('D:\\p', null)
    expect(settings.getDefaultAccount('D:\\p')).toBeNull()
  })

  it('재로드 후 유지된다', async () => {
    await settings.setDefaultAccount('D:\\p', 'acc-9')
    const again = new ProjectSettings(path.join(tmp, 'projects.json'))
    await again.load()
    expect(again.getDefaultAccount('D:\\p')).toBe('acc-9')
  })

  it('손상 JSON 파일 → load 후 빈 맵 + .bak 파일에 원본 보존', async () => {
    const filePath = path.join(tmp, 'corrupt.json')
    await fs.writeFile(filePath, '{invalid json', 'utf8')
    const s = new ProjectSettings(filePath)
    const result = await s.load()
    expect(result.recovered).toBe(true)
    expect(s.getDefaultAccount('D:\\any')).toBeNull()
    const bakContent = await fs.readFile(filePath + '.bak', 'utf8')
    expect(bakContent).toBe('{invalid json')
  })

  it('배열 JSON ([1,2]) → 손상 취급(빈 맵 + .bak)', async () => {
    const filePath = path.join(tmp, 'array.json')
    await fs.writeFile(filePath, '[1,2]', 'utf8')
    const s = new ProjectSettings(filePath)
    const result = await s.load()
    expect(result.recovered).toBe(true)
    expect(s.getDefaultAccount('D:\\any')).toBeNull()
    const bakContent = await fs.readFile(filePath + '.bak', 'utf8')
    expect(bakContent).toBe('[1,2]')
  })
  describe('default agent', () => {
    const V = { id: 'ext_0a1b2c3d', kind: 'terminal' as const }
    const winSettings = async (name: string): Promise<{ s: ProjectSettings; file: string }> => {
      const file = path.join(tmp, name)
      const s = new ProjectSettings(file, 'win32')
      await s.load()
      return { s, file }
    }

    it('getDefaultAgent is null for a folder with none', () => {
      expect(settings.getDefaultAgent('D:\\some\\proj')).toBeNull()
    })

    it('setDefaultAgent then getDefaultAgent, case folded on win32', async () => {
      const { s } = await winSettings('a.json')
      await s.setDefaultAgent(absPath('Some', 'Proj'), V)
      expect(s.getDefaultAgent(absPath('some', 'proj'))).toEqual(V)
    })

    it('the agent default is a string entry an older build keeps', async () => {
      const { s, file } = await winSettings('b.json')
      const p = absPath('Some', 'Proj')
      await s.setDefaultAccount(p, 'acc-1')
      await s.setDefaultAgent(p, V)
      const raw = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>
      expect(Object.values(raw).every((v) => typeof v === 'string')).toBe(true)
      const accountKey = Object.keys(raw).find((k) => !k.startsWith('agent:'))!
      expect(raw['agent:' + accountKey]).toBe('terminal:ext_0a1b2c3d')
      expect(s.getDefaultAccount(p)).toBe('acc-1')
    })

    it('an agent entry is never read as an account default', async () => {
      const { s } = await winSettings('b2.json')
      const p = absPath('Some', 'Proj')
      await s.setDefaultAgent(p, V)
      expect(s.getDefaultAccount(p)).toBeNull()
    })

    it('an invalid stored agent value reads as null', async () => {
      const file = path.join(tmp, 'c.json')
      const a = absPath('a'), b = absPath('b'), c = absPath('c')
      const s0 = new ProjectSettings(file, 'linux')
      await fs.writeFile(
        file,
        JSON.stringify({
          ['agent:' + path.resolve(a)]: 'terminal:not-an-id',
          ['agent:' + path.resolve(b)]: 'chat:ext_zz',
          ['agent:' + path.resolve(c)]: 'agent:ext_0a1b2c3d'
        }),
        'utf8'
      )
      expect(await s0.load()).toEqual({ recovered: false })
      for (const p of [a, b, c]) expect(s0.getDefaultAgent(p)).toBeNull()
    })

    it('setDefaultAgent writes nothing for an invalid value', async () => {
      const { s, file } = await winSettings('d.json')
      const p = absPath('x')
      await s.setDefaultAccount(p, 'acc-1')
      const before = await fs.readFile(file, 'utf8')
      await s.setDefaultAgent(p, { id: 'bad', kind: 'terminal' })
      await s.setDefaultAgent(p, { id: 'ext_0a1b2c3d', kind: 'agent' } as never)
      expect(await fs.readFile(file, 'utf8')).toBe(before)
      expect(s.getDefaultAgent(p)).toBeNull()
    })

    it("saving an account default clears the folder's agent default; clearing the account default leaves it", async () => {
      const { s } = await winSettings('e.json')
      const p = absPath('x')
      await s.setDefaultAgent(p, V)
      await s.setDefaultAccount(p, 'acc-1')
      expect(s.getDefaultAgent(p)).toBeNull()
      await s.setDefaultAgent(p, V)
      await s.setDefaultAccount(p, null)
      expect(s.getDefaultAgent(p)).toEqual(V)
    })

    it('setDefaultAgent(p, null) removes only the agent entry', async () => {
      const { s } = await winSettings('f.json')
      const p = absPath('x')
      await s.setDefaultAccount(p, 'acc-1')
      await s.setDefaultAgent(p, V)
      await s.setDefaultAgent(p, null)
      expect(s.getDefaultAgent(p)).toBeNull()
      expect(s.getDefaultAccount(p)).toBe('acc-1')
    })

    it('a chat agent default round-trips', async () => {
      const { s } = await winSettings('g.json')
      await s.setDefaultAgent(absPath('x'), { id: 'ext_0a1b2c3d', kind: 'chat' })
      expect(s.getDefaultAgent(absPath('x'))).toEqual({ id: 'ext_0a1b2c3d', kind: 'chat' })
    })
  })

  describe('default model profile', () => {
    const MP = 'mp_0a1b2c3d4e5f'
    const winSettings = async (name: string): Promise<{ s: ProjectSettings; file: string }> => {
      const file = path.join(tmp, name)
      const s = new ProjectSettings(file, 'win32')
      await s.load()
      return { s, file }
    }

    it('is null for a folder with none, and round-trips folded on win32', async () => {
      const { s } = await winSettings('mp1.json')
      expect(s.getDefaultModelProfile(absPath('Some', 'Proj'))).toBeNull()
      await s.setDefaultModelProfile(absPath('Some', 'Proj'), MP)
      expect(s.getDefaultModelProfile(absPath('some', 'proj'))).toBe(MP)
    })

    it('is its own string entry: the agent and account entries are untouched, and it is never read as either', async () => {
      const { s, file } = await winSettings('mp2.json')
      const p = absPath('x')
      await s.setDefaultAgent(p, { id: 'ext_0a1b2c3d', kind: 'terminal' })
      await s.setDefaultModelProfile(p, MP)
      const raw = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, string>
      expect(Object.values(raw).every((v) => typeof v === 'string')).toBe(true)
      expect(Object.keys(raw).some((k) => k.startsWith('modelProfile:') && raw[k] === MP)).toBe(true)
      expect(s.getDefaultAgent(p)).toEqual({ id: 'ext_0a1b2c3d', kind: 'terminal' })
      expect(s.getDefaultAccount(p)).toBeNull()
      await s.setDefaultModelProfile(p, null)
      expect(s.getDefaultModelProfile(p)).toBeNull()
      expect(s.getDefaultAgent(p)).toEqual({ id: 'ext_0a1b2c3d', kind: 'terminal' })
    })

    it('a stored value that is not a profile id reads as null, and one that is not an id is not stored', async () => {
      const { s, file } = await winSettings('mp3.json')
      const p = absPath('y')
      await s.setDefaultModelProfile(p, 'not-an-id')
      expect(s.getDefaultModelProfile(p)).toBeNull()
      // The entry is built by the setter itself, then its value is corrupted, so the key is the real one
      await s.setDefaultModelProfile(p, MP)
      const stored = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, string>
      const key = Object.keys(stored).find((k) => k.startsWith('modelProfile:'))!
      expect(stored[key]).toBe(MP)
      await fs.writeFile(file, JSON.stringify({ [key]: 'bad' }), 'utf8')
      const again = new ProjectSettings(file, 'win32')
      await again.load()
      expect(again.getDefaultModelProfile(p)).toBeNull()
    })
  })
})
