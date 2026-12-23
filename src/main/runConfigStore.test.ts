import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunConfigStore } from './runConfigStore'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-runcfg-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('RunConfigStore', () => {
  it('프로젝트별 구성을 저장·조회하고 파일로 영속한다', async () => {
    const file = path.join(dir, 'run.json')
    const store = new RunConfigStore(file)
    await store.load()
    expect(store.get('D:/proj')).toEqual([])
    await store.save('D:/proj', [{ id: 'u1', name: '내 dev', type: 'shell', command: 'pnpm run dev' }])
    // 새 인스턴스가 파일에서 다시 읽어도 남아 있어야 한다
    const store2 = new RunConfigStore(file)
    await store2.load()
    expect(store2.get('D:/proj')).toEqual([
      { id: 'u1', name: '내 dev', type: 'shell', command: 'pnpm run dev' }
    ])
  })
  it('손상 파일은 빈 상태로 복구한다', async () => {
    const file = path.join(dir, 'run.json')
    await fs.writeFile(file, '{ broken', 'utf8')
    const store = new RunConfigStore(file)
    const r = await store.load()
    expect(r.recovered).toBe(true)
    expect(store.get('x')).toEqual([])
  })

  // 읽기와 쓰기는 같은 관문을 지나야 한다. ＋ 는 종류를 고르는 순간 구성을 저장하는데, 그때 그
  // 종류의 필수 필드는 아직 비어 있다 — 읽기만 엄격하면 앱이 자기가 쓴 파일을 못 읽어, 다음 실행에서
  // 그 구성이 말없이 사라진다. 느슨해지는 것은 "비었다" 하나뿐이라는 것도 함께 건다
  describe('아직 덜 채운 구성', () => {
    const write = (file: string, configs: unknown): Promise<void> =>
      fs.writeFile(file, JSON.stringify({ 'D:/proj': configs }), 'utf8')

    it('필수 필드가 빈 구성도 다시 읽어 온다 — 저장이 허용한 것은 읽기도 허용한다', async () => {
      const file = path.join(dir, 'run.json')
      const configs = [
        { id: 'u1', name: 'Node.js', type: 'node', file: '' },
        { id: 'u2', name: 'Dockerfile', type: 'dockerfile', imageTag: '' }
      ]
      await write(file, configs)
      const store = new RunConfigStore(file)
      const r = await store.load()
      expect(r.recovered).toBe(false)
      expect(store.get('D:/proj')).toEqual(configs)
    })

    it('그래도 필수 필드가 아예 없거나 문자열이 아니면 그 항목만 버린다', async () => {
      const file = path.join(dir, 'run.json')
      await write(file, [
        { id: 'u1', name: 'no field', type: 'node' },
        { id: 'u2', name: 'wrong type', type: 'node', file: 3 },
        { id: 'u3', name: 'ok', type: 'node', file: '' }
      ])
      const store = new RunConfigStore(file)
      const r = await store.load()
      expect(r.recovered).toBe(false)
      expect(store.get('D:/proj').map((c) => c.id)).toEqual(['u3'])
    })
  })

  describe('env 스키마 검증', () => {
    const write = (file: string, configs: unknown): Promise<void> =>
      fs.writeFile(file, JSON.stringify({ 'D:/proj': configs }), 'utf8')

    it('env 없는 기존 구성은 계속 유효하다', async () => {
      const file = path.join(dir, 'run.json')
      await write(file, [{ id: 'u1', name: '내 dev', command: 'pnpm run dev' }])
      const store = new RunConfigStore(file)
      const r = await store.load()
      expect(r.recovered).toBe(false)
      expect(store.get('D:/proj')).toEqual([
        { id: 'u1', name: '내 dev', type: 'shell', command: 'pnpm run dev' }
      ])
    })

    it('값이 모두 문자열인 env는 유효하다', async () => {
      const file = path.join(dir, 'run.json')
      const configs = [{ id: 'u1', name: 'boot', command: './gradlew bootRun', env: { JAVA_HOME: 'C:/jdk-21' } }]
      await write(file, configs)
      const store = new RunConfigStore(file)
      const r = await store.load()
      expect(r.recovered).toBe(false)
      expect(store.get('D:/proj')).toEqual([{ ...configs[0], type: 'shell' }])
    })

    // 손 편집한 항목 하나가 저장소 전체를 날리면 안 된다 — migrateRunConfigs 가 그 항목만 버린다
    it('env 값이 숫자인 항목만 버리고 나머지는 유지한다', async () => {
      const file = path.join(dir, 'run.json')
      await write(file, [
        { id: 'u1', name: 'boot', command: 'x', env: { PORT: 8080 } },
        { id: 'u2', name: 'ok', command: 'y' }
      ])
      const store = new RunConfigStore(file)
      const r = await store.load()
      expect(r.recovered).toBe(false)
      expect(store.get('D:/proj').map((c) => c.id)).toEqual(['u2'])
    })

    it('env 값이 객체인 항목만 버리고 나머지는 유지한다', async () => {
      const file = path.join(dir, 'run.json')
      await write(file, [
        { id: 'u1', name: 'boot', command: 'x', env: { NESTED: { a: 1 } } },
        { id: 'u2', name: 'ok', command: 'y' }
      ])
      const store = new RunConfigStore(file)
      const r = await store.load()
      expect(r.recovered).toBe(false)
      expect(store.get('D:/proj').map((c) => c.id)).toEqual(['u2'])
    })

    it('env 자체가 배열인 항목만 버리고 나머지는 유지한다', async () => {
      const file = path.join(dir, 'run.json')
      await write(file, [
        { id: 'u1', name: 'boot', command: 'x', env: ['A=1'] },
        { id: 'u2', name: 'ok', command: 'y' }
      ])
      const store = new RunConfigStore(file)
      const r = await store.load()
      expect(r.recovered).toBe(false)
      expect(store.get('D:/proj').map((c) => c.id)).toEqual(['u2'])
    })
  })

  describe('cwd 스키마 검증', () => {
    const write = (file: string, configs: unknown): Promise<void> =>
      fs.writeFile(file, JSON.stringify({ 'D:/proj': configs }), 'utf8')

    it('cwd 없는 구성은 유효하다 (선택 필드)', async () => {
      const file = path.join(dir, 'run.json')
      const configs = [{ id: 'u1', name: 'boot', command: './gradlew bootRun' }]
      await write(file, configs)
      const store = new RunConfigStore(file)
      const r = await store.load()
      expect(r.recovered).toBe(false)
      expect(store.get('D:/proj')).toEqual([{ ...configs[0], type: 'shell' }])
    })

    it('문자열 cwd는 유효하다 — 허용 루트 판정은 run.start가 실행 직전에 한다', async () => {
      const file = path.join(dir, 'run.json')
      const configs = [{ id: 'u1', name: 'api', command: 'mvnw.cmd spring-boot:run', cwd: 'services/api' }]
      await write(file, configs)
      const store = new RunConfigStore(file)
      const r = await store.load()
      expect(r.recovered).toBe(false)
      expect(store.get('D:/proj')).toEqual([{ ...configs[0], type: 'shell' }])
    })

    it('cwd가 문자열이 아닌 항목만 버리고 나머지는 유지한다', async () => {
      const file = path.join(dir, 'run.json')
      await write(file, [
        { id: 'u1', name: 'boot', command: 'x', cwd: 123 },
        { id: 'u2', name: 'ok', command: 'y' }
      ])
      const store = new RunConfigStore(file)
      const r = await store.load()
      expect(r.recovered).toBe(false)
      expect(store.get('D:/proj').map((c) => c.id)).toEqual(['u2'])
    })

    it('cwd가 객체인 항목만 버리고 나머지는 유지한다', async () => {
      const file = path.join(dir, 'run.json')
      await write(file, [
        { id: 'u1', name: 'boot', command: 'x', cwd: { path: 'D:/x' } },
        { id: 'u2', name: 'ok', command: 'y' }
      ])
      const store = new RunConfigStore(file)
      const r = await store.load()
      expect(r.recovered).toBe(false)
      expect(store.get('D:/proj').map((c) => c.id)).toEqual(['u2'])
    })
  })
})

// The server's Host writes one project's key of this file for a paired computer (server runs design §5.4): an app
// running on that server without being attached must neither drop that change at its next save nor keep showing the
// old list. With no other writer nothing it does or shows changes.
describe('RunConfigStore beside another writer', () => {
  const a = { id: 'u1', name: 'a', type: 'shell' as const, command: 'echo a' }
  const a2 = { id: 'u1', name: 'a2', type: 'shell' as const, command: 'echo a2' }
  const a3 = { id: 'u1', name: 'a3', type: 'shell' as const, command: 'echo a3' }
  const b = { id: 'u2', name: 'b', type: 'shell' as const, command: 'echo b' }
  const later = async (file: string): Promise<void> => {
    const t = new Date(Date.now() + 5_000)
    await fs.utimes(file, t, t)
  }

  it('a save keeps the projects another writer added since the load', async () => {
    const file = path.join(dir, 'run.json')
    await fs.writeFile(file, JSON.stringify({ A: [a] }), 'utf8')
    const store = new RunConfigStore(file)
    await store.load()
    await fs.writeFile(file, JSON.stringify({ A: [a], B: [b] }), 'utf8')
    await store.save('A', [a2])
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ A: [a2], B: [b] })
    expect(store.get('B')).toEqual([b])
  })

  it('refresh takes the file again when it changed since the last read', async () => {
    const file = path.join(dir, 'run.json')
    await fs.writeFile(file, JSON.stringify({ A: [a] }), 'utf8')
    const store = new RunConfigStore(file)
    await store.load()
    await fs.writeFile(file, JSON.stringify({ A: [a3] }), 'utf8')
    await later(file)
    await store.refresh()
    expect(store.get('A')).toEqual([a3])
  })

  it('refresh keeps what it holds when the file is damaged, and copies nothing aside', async () => {
    const file = path.join(dir, 'run.json')
    await fs.writeFile(file, JSON.stringify({ A: [a] }), 'utf8')
    const store = new RunConfigStore(file)
    await store.load()
    await fs.writeFile(file, 'not json', 'utf8')
    await later(file)
    await store.refresh()
    expect(store.get('A')).toEqual([a])
    await expect(fs.stat(file + '.bak')).rejects.toThrow()
  })

  it('a save over a damaged file writes what it holds, as before', async () => {
    const file = path.join(dir, 'run.json')
    await fs.writeFile(file, JSON.stringify({ A: [a] }), 'utf8')
    const store = new RunConfigStore(file)
    await store.load()
    await fs.writeFile(file, '{ broken', 'utf8')
    await store.save('A', [a2])
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ A: [a2] })
  })

  // Final review (server runs), Minor 5: save and refresh read the file, waited, then put their map in place, so two at
  // once each wrote the map it read and the later one dropped the earlier one's project
  it('takes two saves at once one after the other, and keeps both', async () => {
    const file = path.join(dir, 'run.json')
    await fs.writeFile(file, JSON.stringify({}), 'utf8')
    const store = new RunConfigStore(file)
    await store.load()
    await Promise.all([store.save('A', [a]), store.save('B', [b])])
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ A: [a], B: [b] })
    expect([store.get('A'), store.get('B')]).toEqual([[a], [b]])
  })

  it('a refresh sent beside a save leaves the save in what the store holds', async () => {
    const file = path.join(dir, 'run.json')
    await fs.writeFile(file, JSON.stringify({ A: [a] }), 'utf8')
    const store = new RunConfigStore(file)
    await store.load()
    await fs.writeFile(file, JSON.stringify({ A: [a], B: [b] }), 'utf8')
    await later(file)
    await Promise.all([store.refresh(), store.save('A', [a2])])
    expect([store.get('A'), store.get('B')]).toEqual([[a2], [b]])
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ A: [a2], B: [b] })
  })
})

// registerIpc cannot run without Electron, so the wiring is guarded by its text, as the *.wiring.test.ts files do
describe('run.list reads the configurations again when another writer changed them', () => {
  it('refreshes the store before it reads a project', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ipc.ts'), 'utf8')
    const handler = src.slice(src.indexOf("ipcMain.handle('run.list'"), src.indexOf("ipcMain.handle('run.listActive'"))
    expect(handler).toMatch(/await core\.runConfig\.refresh\(\)[\s\S]*core\.runConfig\.get\(projectPath\)/)
  })
})
