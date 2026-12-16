import { describe, it, expect, afterEach, vi } from 'vitest'
import type { TestContext } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LocalHistoryStore } from './store'
import {
  MAX_AGE_MS,
  MAX_TOTAL_BYTES,
  TOO_LARGE_BYTES,
  TOO_MANY_ENTRIES,
  projectKey,
  normalizeProjectPath
} from '../files/localHistory'

// 실제 임시 디렉터리를 만들어 fs를 그대로 태운다 — src/core/worktrees/include.test.ts의 dirSize
// 테스트와 같은 방식. 각 테스트가 만든 디렉터리는 afterEach에서 정리한다.
const dirs: string[] = []
async function tmp(prefix: string): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  dirs.push(d)
  return d
}
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

// Audit U-9: the 30-day and 200 MB retention ran only when the same project deleted something again, so a project
// nobody deleted in again kept its snapshots for good. A load applies it to every project.
describe('LocalHistoryStore retention at load', () => {
  it('drops a project’s snapshots past the age limit when it loads, and their folders', async () => {
    const root = await tmp('astera-lh-age-')
    const project = path.join(root, 'proj')
    await fs.mkdir(project)
    await fs.writeFile(path.join(project, 'a.txt'), 'a', 'utf8')
    const store = new LocalHistoryStore(path.join(root, 'local-history'))
    await store.load()
    const entry = await store.snapshot(project, path.join(project, 'a.txt'), false)
    expect(entry).not.toBeNull()
    const indexFile = (await fs.readdir(path.join(root, 'local-history'))).find((n) => n.endsWith('.json')) as string
    const indexPath = path.join(root, 'local-history', indexFile)
    const index = JSON.parse(await fs.readFile(indexPath, 'utf8')) as Record<string, Array<{ deletedAt: number | string }>>
    for (const list of Object.values(index))
      for (const e of list) e.deletedAt = typeof e.deletedAt === 'number' ? Date.now() - MAX_AGE_MS - 60_000 : new Date(Date.now() - MAX_AGE_MS - 60_000).toISOString()
    await fs.writeFile(indexPath, JSON.stringify(index), 'utf8')
    const again = new LocalHistoryStore(path.join(root, 'local-history'))
    await again.load()
    expect(again.list(project)).toEqual([])
    await expect(fs.stat(path.join(root, 'local-history', projectKey(project), (entry as { id: string }).id))).rejects.toThrow()
  })
  // Audit U-1: an index it could not read was taken for damage, and the next snapshot wrote a fresh one over it.
  it('an index it could not read is not written over', async () => {
    const root = await tmp('astera-lh-unread-')
    const project = path.join(root, 'proj')
    await fs.mkdir(project)
    await fs.writeFile(path.join(project, 'a.txt'), 'a', 'utf8')
    await fs.writeFile(path.join(project, 'b.txt'), 'b', 'utf8')
    const first = new LocalHistoryStore(path.join(root, 'local-history'))
    await first.load()
    await first.snapshot(project, path.join(project, 'a.txt'), false)
    const real = fs.readFile.bind(fs)
    const spy = vi.spyOn(fs, 'readFile').mockImplementation(((p: unknown, ...rest: unknown[]) =>
      String(p).endsWith('.json') ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' })) : (real as (...a: unknown[]) => Promise<unknown>)(p, ...rest)) as typeof fs.readFile)
    const second = new LocalHistoryStore(path.join(root, 'local-history'))
    expect((await second.load()).recovered).toBe(false)
    spy.mockRestore()
    await second.snapshot(project, path.join(project, 'b.txt'), false)
    const third = new LocalHistoryStore(path.join(root, 'local-history'))
    await third.load()
    expect(third.list(project)).toHaveLength(2)
  })
})

/** symlink 생성 실패가 권한 문제(EPERM/EACCES)면 실패가 아니라 스킵으로 처리한다 —
 *  worktrees/include.test.ts의 trySymlink와 같은 이유(Windows는 보통 관리자 권한/Developer
 *  Mode가 있어야 symlink를 만들 수 있다). */
async function trySymlink(ctx: TestContext, target: string, linkPath: string, type: 'file' | 'dir'): Promise<void> {
  try {
    await fs.symlink(target, linkPath, type)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EPERM' || code === 'EACCES') {
      ctx.skip(`symlink 생성 권한 없음(${code}) — 이 환경은 관리자 권한/Developer Mode가 없습니다`)
    }
    throw err
  }
}

describe('LocalHistoryStore.load', () => {
  it('index.json이 없으면(ENOENT) 빈 상태로 시작한다', async () => {
    const root = await tmp('astera-lh-load-enoent-')
    const store = new LocalHistoryStore(path.join(root, 'local-history'))
    const r = await store.load()
    expect(r.recovered).toBe(false)
    expect(store.list('C:\\proj')).toEqual([])
  })

  it('손상된 index.json은 .bak으로 보존 후 빈 상태로 시작한다 (recovered: true)', async () => {
    const root = await tmp('astera-lh-load-corrupt-')
    const historyDir = path.join(root, 'local-history')
    await fs.mkdir(historyDir, { recursive: true })
    await fs.writeFile(path.join(historyDir, 'index.json'), '{ not json', 'utf8')
    const store = new LocalHistoryStore(historyDir)
    const r = await store.load()
    expect(r.recovered).toBe(true)
    expect(store.list('C:\\proj')).toEqual([])
    const bak = await fs.readFile(path.join(historyDir, 'index.json.bak'), 'utf8')
    expect(bak).toBe('{ not json')
  })

  it('스키마가 어긋난 index.json(entry에 필수 필드 누락)도 손상으로 취급한다', async () => {
    const root = await tmp('astera-lh-load-badschema-')
    const historyDir = path.join(root, 'local-history')
    await fs.mkdir(historyDir, { recursive: true })
    await fs.writeFile(
      path.join(historyDir, 'index.json'),
      JSON.stringify({ 'c:\\proj': [{ id: 'x' }] }),
      'utf8'
    )
    const store = new LocalHistoryStore(historyDir)
    const r = await store.load()
    expect(r.recovered).toBe(true)
  })

  it('id에 경로 구분자·..가 있으면 손상으로 취급한다 (I-5, id 경유 저장소 밖 우회 방지)', async () => {
    const root = await tmp('astera-lh-load-badid-')
    const historyDir = path.join(root, 'local-history')
    await fs.mkdir(historyDir, { recursive: true })
    await fs.writeFile(
      path.join(historyDir, 'index.json'),
      JSON.stringify({
        'c:\\proj': [{ id: '..\\..\\..\\secret', originalPath: 'c:/proj/x.txt', deletedAt: 1, size: 1, isDir: false }]
      }),
      'utf8'
    )
    const store = new LocalHistoryStore(historyDir)
    const r = await store.load()
    expect(r.recovered).toBe(true)
    expect(store.list('c:\\proj')).toEqual([])
  })

  it('size가 무한(1e400)이면 손상으로 취급한다 (I-6, 비유한 size가 전체 이력을 축출시키는 사고 방지)', async () => {
    const root = await tmp('astera-lh-load-infsize-')
    const historyDir = path.join(root, 'local-history')
    await fs.mkdir(historyDir, { recursive: true })
    // JSON.parse('1e400')는 유효한 JSON 수치 리터럴이 오버플로해 Infinity가 된다 —
    // JSON.stringify로는 만들 수 없어 원문을 직접 쓴다.
    await fs.writeFile(
      path.join(historyDir, 'index.json'),
      '{"c:\\\\proj":[{"id":"1-x.txt","originalPath":"c:/proj/x.txt","deletedAt":1,"size":1e400,"isDir":false}]}',
      'utf8'
    )
    const store = new LocalHistoryStore(historyDir)
    const r = await store.load()
    expect(r.recovered).toBe(true)
    expect(store.list('c:\\proj')).toEqual([])
  })

  it('size가 음수면 손상으로 취급한다 (I-6, 음수는 유한해 Number.isFinite만으론 못 막는다)', async () => {
    const root = await tmp('astera-lh-load-negsize-')
    const historyDir = path.join(root, 'local-history')
    await fs.mkdir(historyDir, { recursive: true })
    await fs.writeFile(
      path.join(historyDir, 'index.json'),
      JSON.stringify({
        'c:\\proj': [{ id: '1-x.txt', originalPath: 'c:/proj/x.txt', deletedAt: 1, size: -1, isDir: false }]
      }),
      'utf8'
    )
    const store = new LocalHistoryStore(historyDir)
    const r = await store.load()
    expect(r.recovered).toBe(true)
    expect(store.list('c:\\proj')).toEqual([])
  })

  it('deletedAt이 무한(1e400)이면 손상으로 취급한다 (selectEvictions의 나이·정렬 판정을 지킨다)', async () => {
    const root = await tmp('astera-lh-load-infdeletedat-')
    const historyDir = path.join(root, 'local-history')
    await fs.mkdir(historyDir, { recursive: true })
    await fs.writeFile(
      path.join(historyDir, 'index.json'),
      '{"c:\\\\proj":[{"id":"1-x.txt","originalPath":"c:/proj/x.txt","deletedAt":1e400,"size":1,"isDir":false}]}',
      'utf8'
    )
    const store = new LocalHistoryStore(historyDir)
    const r = await store.load()
    expect(r.recovered).toBe(true)
    expect(store.list('c:\\proj')).toEqual([])
  })

  it('정상 index.json은 그대로 불러온다 (recovered: false)', async () => {
    const root = await tmp('astera-lh-load-ok-')
    const historyDir = path.join(root, 'local-history')
    const store1 = new LocalHistoryStore(historyDir)
    await store1.load()
    const projDir = await tmp('astera-lh-load-ok-proj-')
    await fs.writeFile(path.join(projDir, 'a.txt'), 'hello', 'utf8')
    await store1.snapshot(projDir, path.join(projDir, 'a.txt'), false)

    const store2 = new LocalHistoryStore(historyDir)
    const r = await store2.load()
    expect(r.recovered).toBe(false)
    expect(store2.list(projDir).length).toBe(1)
  })
})

// 크기 상한만으로는 5만 개의 작은 파일(50MB 미만)이 한 개씩 복사된 뒤에야 지워진다 — 파일 수에도
// 상한을 두고, 넘으면 too-large 와 똑같이 스냅샷 없이 null 을 돌려준다(호출자가 알린다).
// Writes past 5000 real files in one case: 26 s on the full local suite (2026-12-12), near the 30 s default
describe('LocalHistoryStore.snapshot — 파일 수 상한', { timeout: 60_000 }, () => {
  it(
    `하위 항목이 TOO_MANY_ENTRIES(${TOO_MANY_ENTRIES})개를 넘으면 아무것도 복사하지 않고 null 을 돌려준다`,
    async () => {
      const root = await tmp('astera-lh-snap-many-')
      const historyDir = path.join(root, 'local-history')
      const store = new LocalHistoryStore(historyDir)
      await store.load()
      const projDir = await tmp('astera-lh-snap-many-proj-')
      const folder = path.join(projDir, 'many')
      await fs.mkdir(folder)
      const names = Array.from({ length: TOO_MANY_ENTRIES + 1 }, (_, i) => `f${i}.txt`)
      for (let i = 0; i < names.length; i += 200) {
        await Promise.all(names.slice(i, i + 200).map((n) => fs.writeFile(path.join(folder, n), 'x')))
      }
      const entry = await store.snapshot(projDir, folder, true)
      expect(entry).toBeNull()
      expect(store.list(projDir)).toEqual([])
      await expect(fs.access(path.join(historyDir, 'index.json'))).rejects.toThrow()
    },
    // 실제 파일 5,001개: 전체 테스트가 도는 바쁜 기계에서 62.5초가 걸린 적이 있다(2026-10-08).
    180_000
  )

  it('상한과 같은 수까지는 스냅샷한다(상한은 주입할 수 있다)', async () => {
    const root = await tmp('astera-lh-snap-cap-')
    const store = new LocalHistoryStore(path.join(root, 'local-history'), process.platform, { maxEntries: 3 })
    await store.load()
    const projDir = await tmp('astera-lh-snap-cap-proj-')
    const folder = path.join(projDir, 'three')
    await fs.mkdir(path.join(folder, 'sub'), { recursive: true })
    await fs.writeFile(path.join(folder, 'a.txt'), 'a')
    await fs.writeFile(path.join(folder, 'sub', 'b.txt'), 'b') // sub, a.txt, sub/b.txt = 3
    expect(await store.snapshot(projDir, folder, true)).not.toBeNull()
    await fs.writeFile(path.join(folder, 'c.txt'), 'c') // 4
    expect(await store.snapshot(projDir, folder, true)).toBeNull()
  })

  it('재는 동안 폴더를 가리키는 링크를 따라가지 않는다 — 링크는 한 항목으로만 센다', async (ctx) => {
    const root = await tmp('astera-lh-snap-linkcount-')
    const store = new LocalHistoryStore(path.join(root, 'local-history'), process.platform, { maxEntries: 3 })
    await store.load()
    const projDir = await tmp('astera-lh-snap-linkcount-proj-')
    const outside = await tmp('astera-lh-snap-linkcount-out-')
    for (let i = 0; i < 10; i++) await fs.writeFile(path.join(outside, `o${i}.txt`), 'o')
    const folder = path.join(projDir, 'folder')
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder, 'own.txt'), 'own')
    await trySymlink(ctx, outside, path.join(folder, 'link'), 'dir')
    // 링크를 따라가면 own.txt + link + 10 = 12 로 상한(3)을 넘어 null 이 된다
    const entry = await store.snapshot(projDir, folder, true)
    expect(entry).not.toBeNull()
  })

  it('복사하는 항목마다 onEntry 로 알린다', async () => {
    const root = await tmp('astera-lh-snap-progress-')
    const store = new LocalHistoryStore(path.join(root, 'local-history'))
    await store.load()
    const projDir = await tmp('astera-lh-snap-progress-proj-')
    const folder = path.join(projDir, 'p')
    await fs.mkdir(folder)
    for (let i = 0; i < 4; i++) await fs.writeFile(path.join(folder, `f${i}.txt`), 'x')
    let seen = 0
    const entry = await store.snapshot(projDir, folder, true, { onEntry: () => seen++ })
    expect(entry).not.toBeNull()
    expect(seen).toBeGreaterThanOrEqual(4)
  })
})

describe('LocalHistoryStore.snapshot', () => {
  it('50MB 초과 크기(실제 디스크 사용량)는 아무것도 쓰지 않고 null을 돌려준다', async () => {
    const root = await tmp('astera-lh-snap-toolarge-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-snap-toolarge-proj-')
    const target = path.join(projDir, 'huge.bin')
    // snapshot()이 이제 크기를 스스로 재므로(수정4), 판정을 재현하려면 실제로 50MB를 넘는
    // 내용이 있어야 한다 — size를 인자로 속일 수 없다.
    await fs.writeFile(target, Buffer.alloc(TOO_LARGE_BYTES + 1))
    const entry = await store.snapshot(projDir, target, false)
    expect(entry).toBeNull()
    expect(store.list(projDir)).toEqual([])
    // 저장소 디렉터리 자체가 생기지 않았거나, 생겼어도 안이 비어 있어야 한다
    await expect(fs.access(path.join(historyDir, 'index.json'))).rejects.toThrow()
  })

  it(
    '심볼릭 링크는 대상을 따라가지 않고 링크 자신의 크기만 센다 (I-4, dereference 기준이면 거짓 too-large가 난다)',
    async (ctx) => {
      const root = await tmp('astera-lh-snap-symlink-')
      const historyDir = path.join(root, 'local-history')
      const store = new LocalHistoryStore(historyDir)
      await store.load()
      const projDir = await tmp('astera-lh-snap-symlink-proj-')
      // 실체는 50MB 상한을 넘는 큰 파일이지만, 삭제 대상 폴더 안에는 그걸 가리키는 심볼릭
      // 링크만 있다 — fs.cp(dereference:false 기본값)는 이 링크를 그대로(작게) 복사하므로,
      // 크기 판정도 실체가 아니라 링크 자신 기준이어야 한다.
      const bigTarget = await tmp('astera-lh-snap-symlink-big-')
      const bigFile = path.join(bigTarget, 'real.bin')
      await fs.writeFile(bigFile, Buffer.alloc(TOO_LARGE_BYTES + 1))
      const folder = path.join(projDir, 'folder')
      await fs.mkdir(folder)
      await trySymlink(ctx, bigFile, path.join(folder, 'link.bin'), 'file')

      const entry = await store.snapshot(projDir, folder, true)
      expect(entry).not.toBeNull() // dereference 기준이었다면 too-large로 null이 됐을 것
      expect(entry!.size).toBeLessThan(1024) // 링크 자신의 크기(경로 문자열 길이 수준)만 집계
    }
  )

  it('파일을 스냅샷하면 내용이 복사되고 index.json에 원자적으로 반영된다', async () => {
    const root = await tmp('astera-lh-snap-file-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-snap-file-proj-')
    const target = path.join(projDir, 'note.txt')
    await fs.writeFile(target, 'contents-here', 'utf8')

    const entry = await store.snapshot(projDir, target, false)
    expect(entry).not.toBeNull()
    expect(entry!.originalPath).toBe(target)
    expect(entry!.isDir).toBe(false)
    expect(entry!.size).toBe(Buffer.byteLength('contents-here')) // 이제 store가 직접 재므로 실제 바이트와 일치
    expect(store.list(projDir)).toEqual([entry])

    // .tmp가 남지 않고 index.json만 남아야 한다 (원자적 쓰기, registry.ts 의 AccountRegistry.save와 같은 규약)
    const files = await fs.readdir(historyDir)
    expect(files).toContain('index.json')
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false)

    // 실제로 파일 내용이 저장소 디렉터리에 복사돼 있어야 한다
    const onDisk = JSON.parse(await fs.readFile(path.join(historyDir, 'index.json'), 'utf8'))
    const keys = Object.keys(onDisk)
    expect(keys.length).toBe(1)
    expect(onDisk[keys[0]][0].id).toBe(entry!.id)
  })

  it('폴더를 스냅샷하면 하위 내용까지 재귀 복사된다', async () => {
    const root = await tmp('astera-lh-snap-dir-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-snap-dir-proj-')
    const target = path.join(projDir, 'sub')
    await fs.mkdir(path.join(target, 'nested'), { recursive: true })
    await fs.writeFile(path.join(target, 'nested', 'f.txt'), 'deep', 'utf8')

    const entry = await store.snapshot(projDir, target, true)
    expect(entry).not.toBeNull()
    expect(entry!.isDir).toBe(true)
    expect(entry!.size).toBe(Buffer.byteLength('deep'))

    const projHash = (await fs.readdir(historyDir)).find((n) => n !== 'index.json')
    expect(projHash).toBeDefined()
    const copied = await fs.readFile(
      path.join(historyDir, projHash!, entry!.id, 'sub', 'nested', 'f.txt'),
      'utf8'
    )
    expect(copied).toBe('deep')
  })

  it('스냅샷 실패(대상 없음)는 예외를 던진다 — files.remove가 그 예외로 "실패" 판단을 내린다', async () => {
    const root = await tmp('astera-lh-snap-fail-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-snap-fail-proj-')
    const missing = path.join(projDir, 'gone.txt') // 실제로 만들지 않음
    await expect(store.snapshot(projDir, missing, false)).rejects.toThrow()
  })

  it('보관 정책 — 기간 초과 항목은 다음 snapshot() 때 디스크·index.json에서 함께 축출된다', async () => {
    const root = await tmp('astera-lh-snap-evict-age-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-snap-evict-age-proj-')

    const oldTarget = path.join(projDir, 'old.txt')
    await fs.writeFile(oldTarget, 'old', 'utf8')
    const oldEntry = await store.snapshot(projDir, oldTarget, false)
    expect(oldEntry).not.toBeNull()

    // index.json을 직접 열어 deletedAt을 보관 기간보다 오래 전으로 되돌린다 (Date.now() 목없이
    // 기간 초과를 재현하는 유일한 방법 — store는 시계를 주입받지 않는다)
    const idxPath = path.join(historyDir, 'index.json')
    const idx = JSON.parse(await fs.readFile(idxPath, 'utf8'))
    const key = Object.keys(idx)[0]
    idx[key][0].deletedAt = Date.now() - MAX_AGE_MS - 1000
    await fs.writeFile(idxPath, JSON.stringify(idx), 'utf8')
    const projHash = (await fs.readdir(historyDir)).find((n) => n !== 'index.json')!
    const oldSnapDir = path.join(historyDir, projHash, oldEntry!.id)
    await expect(fs.access(oldSnapDir)).resolves.toBeUndefined() // 축출 전에는 존재
    // Audit U-9: the load that reads it applies the retention now, not only the next snapshot.
    await store.load()
    await expect(fs.access(oldSnapDir)).rejects.toThrow()

    const newTarget = path.join(projDir, 'new.txt')
    await fs.writeFile(newTarget, 'new', 'utf8')
    await store.snapshot(projDir, newTarget, false) // 이 호출이 축출을 트리거한다

    const list = store.list(projDir)
    expect(list.find((e) => e.id === oldEntry!.id)).toBeUndefined() // index.json에서 빠짐
    await expect(fs.access(oldSnapDir)).rejects.toThrow() // 디스크에서도 빠짐
  })

  it('보관 정책 — 총량(200MB) 초과 시 오래된 것부터 축출된다', async () => {
    const root = await tmp('astera-lh-snap-evict-size-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-snap-evict-size-proj-')

    // snapshot()이 이제 크기를 실제 디스크 사용량으로 직접 재므로(수정4), size를 인자로 속여
    // 200MB를 재현할 수 없다 — 대신 나이 기반 축출 테스트와 같은 기법으로 index.json을 직접
    // 고쳐 이미 기록된 항목들의 size를 부풀린다. 실제 파일은 몇 바이트씩만 쓴다.
    // 단일 항목 상한(TOO_LARGE_BYTES)을 넘지 않게 정확히 MAX_TOTAL_BYTES/4씩 4개를 부풀리면
    // 딱 한도(200MB) — 아직 초과가 아니다. 5번째(실제로 몇 바이트뿐인) 항목이 더해지는 순간
    // 한도를 넘겨, selectEvictions가 가장 오래된 것 하나만 빼면 다시 한도 안에 들어온다는 걸
    // 검증할 수 있다.
    const each = MAX_TOTAL_BYTES / 4
    const entries: Array<{ id: string }> = []
    for (let i = 0; i < 4; i++) {
      const t = path.join(projDir, `f${i}.txt`)
      await fs.writeFile(t, String(i), 'utf8')
      entries.push((await store.snapshot(projDir, t, false))!)
    }
    const idxPath = path.join(historyDir, 'index.json')
    const idx = JSON.parse(await fs.readFile(idxPath, 'utf8'))
    const key = Object.keys(idx)[0]
    for (const e of idx[key]) e.size = each
    await fs.writeFile(idxPath, JSON.stringify(idx), 'utf8')
    await store.load() // 부풀린 크기를 인메모리에 반영
    expect(store.list(projDir).length).toBe(4) // 딱 한도(200MB) — 아직 초과가 아니라 전부 남는다

    const t5 = path.join(projDir, 'f4.txt')
    await fs.writeFile(t5, '4', 'utf8')
    const e5 = (await store.snapshot(projDir, t5, false))! // 몇 바이트뿐이라도 한도를 넘겨 축출을 트리거한다

    const list = store.list(projDir)
    const ids = list.map((e) => e.id).sort()
    expect(ids).toEqual([entries[1].id, entries[2].id, entries[3].id, e5.id].sort()) // 가장 오래된 entries[0]만 빠짐
    const projHash = (await fs.readdir(historyDir)).find((n) => n !== 'index.json')!
    await expect(fs.access(path.join(historyDir, projHash, entries[0].id))).rejects.toThrow()
    await expect(fs.access(path.join(historyDir, projHash, entries[1].id))).resolves.toBeUndefined()
  })
})

describe('LocalHistoryStore.list — 프로젝트 간 이력 격리', () => {
  it('다른 프로젝트의 항목은 보이지 않는다 (기본 케이스 — 해시도 우연히 다른 두 프로젝트)', async () => {
    const root = await tmp('astera-lh-list-isolation-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projA = await tmp('astera-lh-list-isolation-a-')
    const projB = await tmp('astera-lh-list-isolation-b-')

    const fa = path.join(projA, 'a.txt')
    await fs.writeFile(fa, 'a', 'utf8')
    await store.snapshot(projA, fa, false)

    const fb = path.join(projB, 'b.txt')
    await fs.writeFile(fb, 'b', 'utf8')
    await store.snapshot(projB, fb, false)

    expect(store.list(projA).length).toBe(1)
    expect(store.list(projB).length).toBe(1)
    expect(store.list(projA)[0].originalPath).toBe(fa)
    expect(store.list(projB)[0].originalPath).toBe(fb)
    // A를 지운 뒤 B의 이력을 열어도 A 항목이 보이지 않아야 한다(브리프 안전성 추적 ④)
    expect(store.list(projB).some((e) => e.originalPath === fa)).toBe(false)
    // 이 테스트는 mkdtemp의 무작위 접미사에 의존해 projA·projB의 projectKey(해시)도 우연히
    // 다르다 — 그래서 list()가 해시로 걸렀어도 통과했을 것이다. 진짜 불변식 ④(해시가 같아도
    // 안 섞인다)는 바로 아래 "해시가 충돌하는" 테스트가 검증한다 (리뷰 지적).
  })

  it('projectKey(디스크 해시)가 충돌하는 두 프로젝트도 list()가 정규화 경로로 분리한다 (불변식 ④)', async () => {
    // 브루트포스로 찾은 실제 충돌 쌍(FNV-1a 32비트, node -e로 300만개 스캔해 발견) — projectKey는
    // 같지만 normalizeProjectPath(=index.json 키)는 다르다. mkdtemp 경로는 무작위 접미사라 사실상
    // 절대 충돌하지 않으므로, 이렇게 미리 찾아 둔 고정 쌍이 아니면 이 불변식을 실제로 재현할 수
    // 없다. 전제(진짜 충돌인지)는 아래에서 직접 단정한다 — projectKey 알고리즘이
    // 나중에 바뀌어 이 쌍이 더 이상 충돌하지 않으면, 이 단정이 먼저 실패해 테스트가 조용히
    // 무의미해지는 것을 막는다.
    const projA = 'C:\\proj-229599'
    const projB = 'C:\\proj-432382'
    expect(projectKey(projA)).toBe(projectKey(projB)) // 전제: 두 경로가 실제로 해시 충돌한다
    expect(normalizeProjectPath(projA)).not.toBe(normalizeProjectPath(projB)) // 전제: 그래도 다른 프로젝트다

    const root = await tmp('astera-lh-list-collide-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()

    // store.snapshot()은 targetPath가 projectPath 하위에 실존하는지 검사하지 않는다(그 검사는
    // ipc.ts의 신뢰 경계 몫 — files.remove가 isPathWithin(projectRoot, targetPath)로 한다).
    // 그래서 실제 파일은 store가 요구하는 대로(fs.cp가 읽을 수 있게) 디스크에 두되, 그 파일이
    // 어느 "논리적 프로젝트"에 속하는지는 여기서 넘기는 projA/projB 문자열이 정한다.
    const filesDir = await tmp('astera-lh-list-collide-files-')
    const fa = path.join(filesDir, 'a.txt')
    await fs.writeFile(fa, 'a', 'utf8')
    await store.snapshot(projA, fa, false)

    const fb = path.join(filesDir, 'b.txt')
    await fs.writeFile(fb, 'b', 'utf8')
    await store.snapshot(projB, fb, false)

    // 두 스냅샷이 실제로 같은 해시 디렉터리를 공유하는지 확인 — 이게 이 테스트의 전제다
    const hashDirs = (await fs.readdir(historyDir)).filter((n) => n !== 'index.json')
    expect(hashDirs.length).toBe(1)

    // 그런데도 list()는 서로를 보지 못해야 한다
    expect(store.list(projA).length).toBe(1)
    expect(store.list(projB).length).toBe(1)
    expect(store.list(projA)[0].originalPath).toBe(fa)
    expect(store.list(projB)[0].originalPath).toBe(fb)
    expect(store.list(projA).some((e) => e.originalPath === fb)).toBe(false)
    expect(store.list(projB).some((e) => e.originalPath === fa)).toBe(false)
  })

  it('win32 에서는 같은 경로를 대소문자·구분자만 다르게 줘도 같은 프로젝트로 취급한다', async () => {
    const root = await tmp('astera-lh-list-norm-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir, 'win32')
    await store.load()
    const projDir = await tmp('astera-lh-list-norm-proj-')
    const f = path.join(projDir, 'x.txt')
    await fs.writeFile(f, 'x', 'utf8')
    await store.snapshot(projDir, f, false)

    const upper = projDir.toUpperCase() + '\\' // 대소문자 다르고 끝 구분자 추가
    expect(store.list(upper).length).toBe(1)
  })

  it('linux 에서는 대소문자만 다른 두 폴더가 서로의 이력을 보지 않는다', async () => {
    const root = await tmp('astera-lh-list-linux-')
    const store = new LocalHistoryStore(path.join(root, 'local-history'), 'linux')
    await store.load()
    const projDir = path.join(await tmp('astera-lh-list-linux-proj-'), 'Proj')
    await fs.mkdir(projDir)
    const f = path.join(projDir, 'x.txt')
    await fs.writeFile(f, 'x', 'utf8')
    await store.snapshot(projDir, f, false)

    expect(store.list(projDir).length).toBe(1)
    expect(store.list(path.join(path.dirname(projDir), 'proj'))).toEqual([])
  })
})

describe('LocalHistoryStore — 예전 빌드가 소문자로 적은 index.json 키 (linux)', () => {
  /** 예전 빌드의 키 규칙을 일부러 그대로 옮겨 둔다 — 디스크에 이미 있는 형식을 흉내 내는 것이라
   *  모듈에서 가져오면 모듈이 바뀔 때 같이 바뀌어 버린다. */
  const legacyKeyOf = (p: string): string => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()

  async function seedLegacy(): Promise<{ historyDir: string; projDir: string; target: string }> {
    const root = await tmp('astera-lh-legacy-')
    const historyDir = path.join(root, 'local-history')
    const projDir = path.join(await tmp('astera-lh-legacy-proj-'), 'Proj')
    await fs.mkdir(projDir)
    const target = path.join(projDir, 'old.txt')
    // 예전 빌드가 남긴 스냅샷: 해시 디렉터리 밑의 사본과, 소문자 키로 적힌 index.json
    const id = '00000000000001-old.txt'
    const snapDir = path.join(historyDir, projectKey(projDir), id)
    await fs.mkdir(snapDir, { recursive: true })
    await fs.writeFile(path.join(snapDir, 'old.txt'), 'old contents', 'utf8')
    const entry = { id, originalPath: target, deletedAt: Date.now(), size: 12, isDir: false }
    await fs.writeFile(path.join(historyDir, 'index.json'), JSON.stringify({ [legacyKeyOf(projDir)]: [entry] }), 'utf8')
    return { historyDir, projDir, target }
  }

  it('옛 키의 항목은 그 폴더에서 보이고 복구되며, 대소문자만 다른 다른 폴더에서는 보이지 않는다', async () => {
    const { historyDir, projDir, target } = await seedLegacy()
    const store = new LocalHistoryStore(historyDir, 'linux')
    await store.load()
    expect(store.list(path.join(path.dirname(projDir), 'PROJ'))).toEqual([])
    const listed = store.list(projDir)
    expect(listed.map((e) => e.originalPath)).toEqual([target])
    expect(await store.restore(projDir, listed[0].id)).toBe(target)
    expect(await fs.readFile(target, 'utf8')).toBe('old contents')
  })

  it('다음 snapshot 이 옛 항목을 원래 철자의 키로 옮겨 적는다', async () => {
    const { historyDir, projDir } = await seedLegacy()
    const store = new LocalHistoryStore(historyDir, 'linux')
    await store.load()
    const f = path.join(projDir, 'new.txt')
    await fs.writeFile(f, 'new', 'utf8')
    await store.snapshot(projDir, f, false)

    const onDisk = JSON.parse(await fs.readFile(path.join(historyDir, 'index.json'), 'utf8')) as Record<string, unknown[]>
    const exactKey = projDir.replace(/\//g, '\\').replace(/\\+$/, '')
    expect(Object.keys(onDisk)).toEqual([exactKey])
    expect(onDisk[exactKey]).toHaveLength(2)
  })

})

describe('LocalHistoryStore.restore', () => {
  it('없는 id는 LOCAL_HISTORY_NOT_FOUND 코드로 던진다', async () => {
    const root = await tmp('astera-lh-restore-notfound-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-restore-notfound-proj-')
    await expect(store.restore(projDir, 'no-such-id')).rejects.toThrow(
      'LOCAL_HISTORY_NOT_FOUND: history entry not found'
    )
  })

  it('원래 경로로 복구하고, 원래 자리에 같은 이름이 있으면 uniqueName으로 회피한다', async () => {
    const root = await tmp('astera-lh-restore-ok-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-restore-ok-proj-')
    const target = path.join(projDir, 'doc.txt')
    await fs.writeFile(target, 'original content', 'utf8')
    const entry = await store.snapshot(projDir, target, false)
    await fs.rm(target) // files.remove가 스냅샷 후 실제로 지우는 것을 흉내낸다

    const dest1 = await store.restore(projDir, entry!.id)
    expect(dest1).toBe(target)
    expect(await fs.readFile(dest1, 'utf8')).toBe('original content')

    // 같은 자리에 이미 파일이 생겨 있으면(같은 이력을 두 번 복구하는 경우 포함) 새 이름으로 회피
    const dest2 = await store.restore(projDir, entry!.id)
    expect(dest2).not.toBe(target)
    expect(dest2).toContain('copy')
    expect(await fs.readFile(dest2, 'utf8')).toBe('original content')
  })

  it('validateDest 콜백이 던지면 mkdir 전에 막혀 목적지 부모 디렉터리조차 생기지 않는다 (C1, 쓰기 전에 검사)', async () => {
    // destParent가 이미 있는 경로로 테스트하면 mkdir(recursive:true)가 no-op이라 fs.cp만 막힌
    // 것을 증명할 뿐 mkdir가 검증보다 먼저 도는 회귀(C1)는 못 잡는다 — 그래서 originalPath를
    // 아직 존재하지 않는 깊은 부모 체인 아래에 두고, 콜백이 던진 뒤 그 체인 전체가 여전히 없는지
    // 확인한다.
    const root = await tmp('astera-lh-restore-validate-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-restore-validate-proj-')
    const nestedParent = path.join(projDir, 'not', 'yet', 'created')
    await fs.mkdir(nestedParent, { recursive: true }) // snapshot() 시점엔 실존해야 fs.cp가 읽을 수 있다
    const target = path.join(nestedParent, 'secret.txt')
    await fs.writeFile(target, 'secret', 'utf8')
    const entry = await store.snapshot(projDir, target, false)
    // 부모 체인 전체를 지운다 — files.remove가 대상을 지운 뒤(그리고 이 케이스에선 빈 상위
    // 폴더까지 사라진) 상태를 흉내낸다. restore()가 이 체인을 되살리기 전에 콜백이 막아야 한다.
    await fs.rm(path.join(projDir, 'not'), { recursive: true, force: true })

    await expect(
      store.restore(projDir, entry!.id, async () => {
        throw new Error('허용되지 않은 경로입니다')
      })
    ).rejects.toThrow('허용되지 않은 경로입니다')

    // 콜백이 mkdir보다 먼저 걸렸다면, 검증 전 상태(부모 체인 전체가 없음)가 그대로여야 한다.
    // C1을 고치기 전(mkdir가 validateDest보다 앞)이라면 nestedParent가 생겨 이 단정이 깨진다.
    await expect(fs.access(nestedParent)).rejects.toThrow()
    await expect(fs.access(target)).rejects.toThrow()
  })

  it('복구해도 스냅샷은 지우지 않는다 — list()에 계속 남고 다시 복구할 수 있다', async () => {
    const root = await tmp('astera-lh-restore-keep-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-restore-keep-proj-')
    const target = path.join(projDir, 'keep.txt')
    await fs.writeFile(target, 'keep-me', 'utf8')
    const entry = await store.snapshot(projDir, target, false)
    await fs.rm(target)

    await store.restore(projDir, entry!.id)
    expect(store.list(projDir).find((e) => e.id === entry!.id)).toBeDefined()

    // 두 번째 복구도 성공해야 한다(스냅샷이 지워졌다면 여기서 ENOENT)
    const dest2 = await store.restore(projDir, entry!.id)
    expect(await fs.readFile(dest2, 'utf8')).toBe('keep-me')
  })

  it('손편집된 originalPath가 ".."로 프로젝트 밖을 가리키면 복구를 거절한다 (I-5)', async () => {
    // isSubPath(문자열 접두 비교)는 '..'를 해석하지 않아 'projDir\..\evil.txt'가 정규화된 문자열상
    // 'projDir\'로 시작한다는 이유만으로 통과했다 — 실제로는 projDir의 부모(=projDir 밖)를
    // 가리킨다. isPathWithin(path.resolve 기반)으로 바뀌었으니 이 값은 거절돼야 한다.
    const root = await tmp('astera-lh-restore-traversal-')
    const historyDir = path.join(root, 'local-history')
    const projDir = await tmp('astera-lh-restore-traversal-proj-')
    const escapedPath = path.join(projDir, '..', 'evil.txt') // projDir의 부모 — projDir 밖
    const idxPath = path.join(historyDir, 'index.json')
    await fs.mkdir(historyDir, { recursive: true })
    await fs.writeFile(
      idxPath,
      JSON.stringify({
        [normalizeProjectPath(projDir)]: [
          { id: '00000000000001-evil.txt', originalPath: escapedPath, deletedAt: 1, size: 1, isDir: false }
        ]
      }),
      'utf8'
    )
    const store = new LocalHistoryStore(historyDir)
    await store.load()

    await expect(store.restore(projDir, '00000000000001-evil.txt')).rejects.toThrow(
      'LOCAL_HISTORY_NOT_FOUND: history entry not found'
    )
    // 검증에서 막혔으니 당연히 아무것도 쓰이지 않았어야 한다
    await expect(fs.access(escapedPath)).rejects.toThrow()
  })
})

describe('LocalHistoryStore.discard', () => {
  it('커밋된 스냅샷을 index와 디스크에서 함께 지운다 (I-3, fs.rm 실패 시 files.remove가 쓴다)', async () => {
    const root = await tmp('astera-lh-discard-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-discard-proj-')
    const target = path.join(projDir, 'a.txt')
    await fs.writeFile(target, 'a', 'utf8')
    const entry = await store.snapshot(projDir, target, false)
    const projHash = (await fs.readdir(historyDir)).find((n) => n !== 'index.json')!
    const snapDir = path.join(historyDir, projHash, entry!.id)
    await expect(fs.access(snapDir)).resolves.toBeUndefined() // discard 전에는 존재

    await store.discard(projDir, entry!.id)

    expect(store.list(projDir)).toEqual([]) // index에서 빠짐
    await expect(fs.access(snapDir)).rejects.toThrow() // 디스크에서도 빠짐
    // index.json 자체에도 반영돼야 한다(재시작 후에도 유지)
    const onDisk = JSON.parse(await fs.readFile(path.join(historyDir, 'index.json'), 'utf8'))
    expect(onDisk[normalizeProjectPath(projDir)] ?? []).toEqual([])
  })

  it('없는 id는 조용히 무시한다 — index.json을 건드리지 않는다', async () => {
    const root = await tmp('astera-lh-discard-noop-')
    const historyDir = path.join(root, 'local-history')
    const store = new LocalHistoryStore(historyDir)
    await store.load()
    const projDir = await tmp('astera-lh-discard-noop-proj-')
    const target = path.join(projDir, 'a.txt')
    await fs.writeFile(target, 'a', 'utf8')
    await store.snapshot(projDir, target, false)
    const before = await fs.readFile(path.join(historyDir, 'index.json'), 'utf8')

    await store.discard(projDir, 'no-such-id') // 던지지 않아야 한다

    expect(store.list(projDir).length).toBe(1) // 기존 항목은 그대로
    const after = await fs.readFile(path.join(historyDir, 'index.json'), 'utf8')
    expect(after).toBe(before) // save()조차 부르지 않았어야 한다
  })
})

// Stage 4 T1: the snapshot's walk and copy, and the restore's copy, run outside the probe budget. The
// project folder is asked once through it first; one that does not answer is refused before any call.
describe('LocalHistoryStore — the project folder is asked through the probe budget first', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('snapshot refuses a target that did not answer, and copies nothing', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-lh-gate-'))
    try {
      const target = path.join(root, 'proj', 'a.txt')
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, 'a')
      const asked: string[] = []
      const store = new LocalHistoryStore(path.join(root, 'local-history'), process.platform, {
        gate: async (p) => {
          asked.push(p)
          return 'timeout'
        }
      })
      const cp = vi.spyOn(fs, 'cp')
      await expect(store.snapshot(path.join(root, 'proj'), target, false)).rejects.toThrow(/ROOT_UNREACHABLE/)
      expect(asked).toEqual([target])
      expect(cp).not.toHaveBeenCalled()
    } finally {
      vi.restoreAllMocks()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('restore refuses a destination that did not answer, and writes nothing', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-lh-gate-restore-'))
    try {
      const proj = path.join(root, 'proj')
      const target = path.join(proj, 'a.txt')
      await fs.mkdir(proj, { recursive: true })
      await fs.writeFile(target, 'a')
      let reach: 'present' | 'timeout' = 'present'
      const store = new LocalHistoryStore(path.join(root, 'local-history'), process.platform, { gate: async () => reach })
      const entry = await store.snapshot(proj, target, false)
      await fs.rm(target)
      reach = 'timeout'
      const cp = vi.spyOn(fs, 'cp')
      const mkdir = vi.spyOn(fs, 'mkdir')
      await expect(store.restore(proj, entry!.id)).rejects.toThrow(/ROOT_UNREACHABLE/)
      expect(cp).not.toHaveBeenCalled()
      expect(mkdir).not.toHaveBeenCalled()
    } finally {
      vi.restoreAllMocks()
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
