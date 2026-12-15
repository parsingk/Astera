import { describe, it, expect } from 'vitest'
import path from 'node:path'
import {
  sortEntries,
  isPathWithin,
  isSamePath,
  renamePlan,
  projectRootOf,
  resolveProjectRootFrom,
  buildIgnoreMatcher,
  buildIndexIgnoreMatcher,
  type DirEntry
} from './tree'
import { absPath, foldsCaseHere } from '../testPaths'

const e = (name: string, isDir: boolean): DirEntry => ({ name, path: `D:\\p\\${name}`, isDir })

describe('sortEntries', () => {
  it('폴더를 파일보다 먼저, 각 그룹은 이름순으로 정렬한다', () => {
    const sorted = sortEntries([e('b.ts', false), e('src', true), e('a.ts', false), e('docs', true)])
    expect(sorted.map((x) => x.name)).toEqual(['docs', 'src', 'a.ts', 'b.ts'])
  })

  it('이름 비교는 대소문자를 무시한다', () => {
    const sorted = sortEntries([e('Zeta', true), e('alpha', true), e('README.md', false), e('index.ts', false)])
    expect(sorted.map((x) => x.name)).toEqual(['alpha', 'Zeta', 'index.ts', 'README.md'])
  })

  // Plain lexicographic order reads episode_11 as smaller than episode_2, which scrambles
  // any numbered series — the shape a chapter or episode folder almost always has.
  it('compares digit runs as numbers, so episode_2 comes before episode_11', () => {
    const names = ['episode_11.md', 'episode_2.md', 'episode_1.md', 'episode_200.md', 'episode_20.md']
    const sorted = sortEntries(names.map((n) => e(n, false)))
    expect(sorted.map((x) => x.name)).toEqual([
      'episode_1.md', 'episode_2.md', 'episode_11.md', 'episode_20.md', 'episode_200.md'
    ])
  })

  it('원본 배열을 변경하지 않는다', () => {
    const input = [e('b', false), e('a', true)]
    sortEntries(input)
    expect(input.map((x) => x.name)).toEqual(['b', 'a'])
  })
})

describe('isPathWithin', () => {
  const base = absPath('work', 'proj')

  it('동일 경로와 하위 경로를 허용한다', () => {
    expect(isPathWithin(base, absPath('work', 'proj'))).toBe(true)
    expect(isPathWithin(base, absPath('work', 'proj', 'src', 'a.ts'))).toBe(true)
  })

  // 대소문자는 플랫폼마다 답이 다르다 — platform 을 넘겨 어느 OS 에서든 세 가지를 다 본다
  it('win32 와 darwin 에서는 대소문자 차이를 무시한다', () => {
    expect(isPathWithin(base, absPath('WORK', 'proj', 'src'), 'win32')).toBe(true)
    expect(isPathWithin(base, absPath('WORK', 'proj', 'src'), 'darwin')).toBe(true)
    expect(isSamePath(base, absPath('work', 'PROJ'), 'win32')).toBe(true)
  })

  it('linux 에서는 대소문자만 다른 형제가 안에 있지 않다', () => {
    // /home/u/proj 와 /home/u/PROJ 는 linux 에서 서로 다른 두 폴더다
    expect(isPathWithin(absPath('home', 'u', 'proj'), absPath('home', 'u', 'PROJ', 'x'), 'linux')).toBe(false)
    expect(isSamePath(absPath('home', 'u', 'Proj'), absPath('home', 'u', 'proj'), 'linux')).toBe(false)
    expect(isPathWithin(absPath('home', 'u', 'proj'), absPath('home', 'u', 'proj', 'x'), 'linux')).toBe(true)
  })

  it('win32 에서는 대소문자만 다른 형제가 여전히 안에 있다', () => {
    expect(isPathWithin(absPath('home', 'u', 'proj'), absPath('home', 'u', 'PROJ', 'x'), 'win32')).toBe(true)
  })

  // 구분자 무시는 win32에서만 의미가 있다 — POSIX에서 `\`는 구분자가 아니라 이름에 쓸 수 있는 글자다
  it.runIf(process.platform === 'win32')('win32에서는 구분자 차이도 무시한다', () => {
    expect(isPathWithin(base, 'd:\\WORK\\proj\\src')).toBe(true)
    expect(isPathWithin(base, 'D:/work/proj/src')).toBe(true)
  })

  it('형제 prefix 경로를 거부한다 (…/proj2)', () => {
    expect(isPathWithin(base, absPath('work', 'proj2'))).toBe(false)
    expect(isPathWithin(base, absPath('work', 'proj2', 'a.ts'))).toBe(false)
  })

  // 루트(드라이브·공유·/)는 resolve 뒤에도 끝 구분자를 가진다 — 그 아래 경로도 안에 있어야 한다
  it.runIf(process.platform === 'win32')('win32 의 드라이브 루트와 UNC 공유 루트는 아래 경로를 담는다', () => {
    expect(isPathWithin('E:\\', 'E:\\notes\\a.md', 'win32')).toBe(true)
    expect(isPathWithin('E:\\', 'e:\\NOTES', 'win32')).toBe(true)
    expect(isPathWithin('\\\\srv\\share', '\\\\srv\\share\\notes\\a.md', 'win32')).toBe(true)
    expect(isPathWithin('\\\\srv\\share', '\\\\srv\\share2\\a.md', 'win32')).toBe(false)
    expect(isPathWithin('E:\\', 'F:\\notes', 'win32')).toBe(false)
  })

  it.runIf(process.platform !== 'win32')('POSIX 의 / 루트는 아래 경로를 담는다', () => {
    expect(isPathWithin('/', '/home/x', 'linux')).toBe(true)
    expect(isPathWithin('/', '/', 'linux')).toBe(true)
  })

  it('상위 경로와 .. 탈출을 거부한다', () => {
    expect(isPathWithin(base, 'D:\\work')).toBe(false)
    expect(isPathWithin(base, path.join(base, '..', 'other'))).toBe(false)
  })
})

describe('projectRootOf', () => {
  it('후보 중 target을 담는 것으로 되돌린다', () => {
    const roots = [absPath('work', 'proj')]
    expect(projectRootOf(roots, absPath('work', 'proj', 'src', 'main'))).toBe(absPath('work', 'proj'))
  })

  // 중첩된 후보가 있을 때 바깥으로 올라가면, 중첩 프로젝트의 Run이 부모 프로젝트 목록에
  // 섞여 든다 — 소유 판정을 '동일'로 좁혀서 막아 둔 바로 그 누수가 저장 시점에서 되살아난다
  it('중첩된 후보 중 가장 긴 것을 고른다', () => {
    const roots = [absPath('work'), absPath('work', 'proj'), absPath('work', 'proj', 'nested')]
    expect(projectRootOf(roots, absPath('work', 'proj', 'nested', 'src'))).toBe(
      absPath('work', 'proj', 'nested')
    )
  })

  it('target 자신이 후보면 그것을 돌려준다', () => {
    const roots = [absPath('work', 'proj')]
    expect(projectRootOf(roots, absPath('work', 'proj'))).toBe(absPath('work', 'proj'))
  })

  // 앱이 아직 모르는 경로에도 Run은 만들어질 수 있다. 여기서 던지거나 빈 값을 주면
  // 오케스트레이션이 멈춘다 — 정규화는 최선 노력이지 검증이 아니다
  it('담는 후보가 없으면 target을 그대로 돌려준다', () => {
    const roots = [absPath('other')]
    expect(projectRootOf(roots, absPath('work', 'proj'))).toBe(absPath('work', 'proj'))
  })

  it('후보가 비어 있으면 target을 그대로 돌려준다', () => {
    expect(projectRootOf([], absPath('work', 'proj'))).toBe(absPath('work', 'proj'))
  })

  // 형제 접두사 — D:\proj 가 D:\proj2 를 담는 것으로 오인되면 안 된다
  it('이름이 접두사인 형제 디렉터리는 담는 것으로 보지 않는다', () => {
    const roots = [absPath('work', 'proj')]
    expect(projectRootOf(roots, absPath('work', 'proj2', 'src'))).toBe(absPath('work', 'proj2', 'src'))
  })

  // 돌려주는 값은 정규화된 문자열이 아니라 roots 에 들어온 원본이어야 한다 —
  // 이 값이 Run.cwd 로 저장되므로 실제로 존재하는 경로 표기를 유지해야 한다
  it.runIf(process.platform === 'win32')('win32에서 대소문자 차이를 무시하고, 후보의 원본 표기를 돌려준다', () => {
    expect(projectRootOf(['D:\\Work\\Proj'], 'd:\\work\\proj\\src')).toBe('D:\\Work\\Proj')
  })
})

// 앱(ipc.ts)과 Host 가 같이 부르는 해석기. 앱 쪽 주석의 두 경우 — 저장소 경계와 중첩 저장소 — 가
// 여기서 규칙으로 고정된다.
describe('resolveProjectRootFrom', () => {
  const rootIs = (root: string | null) => {
    const asked: string[] = []
    return {
      asked,
      repoRoot: async (dir: string): Promise<string | null> => {
        asked.push(dir)
        return root
      }
    }
  }

  it('알려진 프로젝트의 하위 폴더는 그 프로젝트로 올린다', async () => {
    const git = rootIs(absPath('work', 'proj'))
    const cwd = absPath('work', 'proj', 'src', 'main')
    expect(
      await resolveProjectRootFrom({ cwd, repoPaths: [], projectPaths: [absPath('work', 'proj')], repoRoot: git.repoRoot })
    ).toBe(absPath('work', 'proj'))
    // git 은 target 에 대해 한 번만 부른다 — 후보마다 부르지 않는다
    expect(git.asked).toEqual([cwd])
  })

  // 세션을 연 적 없는 중첩 저장소(서브모듈, 벤더링된 클론). 그 저장소는 후보가 아니고 부모만
  // 후보다 — 경계가 없으면 정규화가 저장소 밖으로 올라가 워커가 엉뚱한 저장소에서 돈다.
  it('후보가 cwd 의 저장소 루트 밖이면 올리지 않는다', async () => {
    const cwd = absPath('work', 'proj', 'vendor', 'lib', 'src')
    const git = rootIs(absPath('work', 'proj', 'vendor', 'lib'))
    expect(
      await resolveProjectRootFrom({ cwd, repoPaths: [], projectPaths: [absPath('work', 'proj')], repoRoot: git.repoRoot })
    ).toBe(cwd)
  })

  it('중첩 저장소 자신이 후보면 부모가 아니라 그것으로 올린다', async () => {
    const cwd = absPath('work', 'proj', 'vendor', 'lib', 'src')
    const git = rootIs(absPath('work', 'proj', 'vendor', 'lib'))
    expect(
      await resolveProjectRootFrom({
        cwd,
        repoPaths: [],
        projectPaths: [absPath('work', 'proj'), absPath('work', 'proj', 'vendor', 'lib')],
        repoRoot: git.repoRoot
      })
    ).toBe(absPath('work', 'proj', 'vendor', 'lib'))
  })

  // 저장소 루트와 cwd 사이의 후보는 같은 저장소다 — 그 구간에는 .git 이 있을 수 없다.
  it('저장소 루트 아래의 더 깊은 후보를 고른다', async () => {
    const cwd = absPath('work', 'mono', 'pkg', 'a', 'src')
    const git = rootIs(absPath('work', 'mono'))
    expect(
      await resolveProjectRootFrom({
        cwd,
        repoPaths: [],
        projectPaths: [absPath('work'), absPath('work', 'mono'), absPath('work', 'mono', 'pkg', 'a')],
        repoRoot: git.repoRoot
      })
    ).toBe(absPath('work', 'mono', 'pkg', 'a'))
  })

  // 경계가 막으려는 피해는 저장소 안에서만 생긴다. 후보를 다 버리면 하위 폴더 Run 이 다시 안 보인다.
  it('cwd 가 저장소가 아니면 경계 없이 올린다', async () => {
    const git = rootIs(null)
    expect(
      await resolveProjectRootFrom({
        cwd: absPath('work', 'plain', 'docs'),
        repoPaths: [],
        projectPaths: [absPath('work', 'plain')],
        repoRoot: git.repoRoot
      })
    ).toBe(absPath('work', 'plain'))
  })

  it('담는 후보가 없으면 받은 cwd 를 그대로 돌려준다', async () => {
    const cwd = absPath('elsewhere', 'x')
    expect(
      await resolveProjectRootFrom({ cwd, repoPaths: [absPath('work', 'proj')], projectPaths: [], repoRoot: rootIs(cwd).repoRoot })
    ).toBe(cwd)
  })

  // 워크트리의 repoPath 는 knownProjectPaths 에 저장소 루트가 아직 없을 때 그 자리를 채운다.
  it('워크트리 레지스트리의 repoPath 도 후보다', async () => {
    const git = rootIs(absPath('work', 'fresh'))
    expect(
      await resolveProjectRootFrom({
        cwd: absPath('work', 'fresh', 'src'),
        repoPaths: [absPath('work', 'fresh')],
        projectPaths: [],
        repoRoot: git.repoRoot
      })
    ).toBe(absPath('work', 'fresh'))
  })

  // 같은 폴더가 두 표기로 오면 앞선 목록(워크트리 repoPath)의 표기가 저장된다 — 앱의 순서 그대로.
  it.runIf(foldsCaseHere)('같은 폴더의 두 표기는 repoPaths 의 표기를 돌려준다', async () => {
    const lower = absPath('work', 'proj')
    const upper = absPath('WORK', 'PROJ')
    expect(
      await resolveProjectRootFrom({
        cwd: absPath('work', 'proj', 'src'),
        repoPaths: [upper],
        projectPaths: [lower],
        repoRoot: rootIs(lower).repoRoot
      })
    ).toBe(upper)
  })
})

describe('buildIgnoreMatcher', () => {
  it('gitignore 없이도 크로스랭귀지 heavy 디렉토리를 제외한다', () => {
    const ig = buildIgnoreMatcher(null)
    for (const p of ['node_modules', 'node_modules/x/y.js', '.git', 'target', 'a/target/b', '__pycache__', 'sub/.venv/z', 'build', 'dist', 'bin', 'obj']) {
      expect(ig(p)).toBe(true)
    }
    for (const p of ['src', 'src/index.ts', 'README.md', 'a/b/main.py']) {
      expect(ig(p)).toBe(false)
    }
  })

  // 모바일·테스트 도구가 만드는 무거운 생성 폴더. 감시에서만 빠지고 트리 목록에는 그대로 보인다
  it('Pods·.dart_tool·coverage 도 감시에서 뺀다', () => {
    const ig = buildIgnoreMatcher(null)
    for (const p of ['Pods', 'ios/Pods/x.h', '.dart_tool', 'app/.dart_tool/pkg', 'coverage', 'coverage/lcov.info']) {
      expect(ig(p)).toBe(true)
    }
  })

  it('루트 경로("")는 제외하지 않는다', () => {
    expect(buildIgnoreMatcher(null)('')).toBe(false)
  })

  it('gitignore 패턴을 큐레이트 목록에 합쳐 적용한다', () => {
    const ig = buildIgnoreMatcher('*.log\ncustom-out/\n')
    expect(ig('app.log')).toBe(true)
    expect(ig('logs/app.log')).toBe(true)
    expect(ig('custom-out/x')).toBe(true)
    expect(ig('node_modules')).toBe(true) // 큐레이트도 여전히 적용
    expect(ig('src/index.ts')).toBe(false)
  })

  it('윈도우 역슬래시 경로도 판정한다', () => {
    expect(buildIgnoreMatcher(null)('a\\node_modules\\x')).toBe(true)
    expect(buildIgnoreMatcher(null)('src\\index.ts')).toBe(false)
  })
})

describe('renamePlan — files.rename 이 대상을 어떻게 다루는가', () => {
  // linux 에서 A.txt 와 a.txt 는 두 파일이다. 대소문자만 다른 이름으로 바꾸는 것을 "같은 파일의 철자
  // 바꾸기" 로 보면 있는지 검사를 건너뛰고 임시 이름을 거쳐 다른 파일 A.txt 를 덮는다
  it('linux: 대소문자만 다른 이름으로 바꾸기는 보통의 이름 바꾸기다 — 대상이 있으면 거절된다', () => {
    expect(renamePlan('/p/a.txt', '/p/A.txt', 'linux')).toBe('checkThenRename')
  })

  it('win32: 같은 파일의 대소문자만 바꾸기는 임시 이름을 거친다', () => {
    expect(renamePlan('D:\\p\\a.txt', 'D:\\p\\A.txt', 'win32')).toBe('viaTemp')
  })

  it('darwin 도 임시 이름을 거친다', () => {
    expect(renamePlan('/p/a.txt', '/p/A.txt', 'darwin')).toBe('viaTemp')
  })

  it('정확히 같은 경로면 아무것도 하지 않는다', () => {
    expect(renamePlan(absPath('p', 'a.txt'), absPath('p', 'a.txt'), 'linux')).toBe('noop')
    expect(renamePlan(absPath('p', 'a.txt'), absPath('p', 'a.txt'), 'win32')).toBe('noop')
  })

  it('다른 이름이면 어디서나 검사 뒤 바꾼다', () => {
    for (const platform of ['linux', 'win32', 'darwin']) {
      expect(renamePlan(absPath('p', 'a.txt'), absPath('p', 'b.txt'), platform)).toBe('checkThenRename')
    }
  })
})

// Quick Open 리뷰 I1: 파일 색인(빠른 열기와 `@`)은 탐색기가 보여 주는 추적 파일을 찾을 수 있어야 한다. 이 저장소의
// build/installer.nsh 처럼 `build`·`bin`·`out` 이라는 이름의 폴더에도 프로젝트 파일이 있다.
describe('buildIndexIgnoreMatcher', () => {
  it('.gitignore 가 있으면 그것을 따르고, 소스일 리 없는 폴더만 늘 뺀다', () => {
    const ig = buildIndexIgnoreMatcher('/dist\n*.log\n')
    for (const p of ['build/installer.nsh', 'packages/sdk/build/client.d.ts', 'bin/run', 'out/x', 'target/y', 'vendor/z.go', 'coverage/a']) {
      expect(ig(p), p).toBe(false)
    }
    for (const p of ['dist/app.js', 'a.log', '.git/HEAD', 'node_modules/x/y.js', 'sub/.venv/z', 'src/__pycache__/m.pyc', '.next/x', 'ios/Pods/x.h']) {
      expect(ig(p), p).toBe(true)
    }
  })

  it('.gitignore 가 없으면 감시와 같은 큐레이트 목록 전체를 쓴다', () => {
    const ig = buildIndexIgnoreMatcher(null)
    for (const p of ['build/x', 'dist/y', 'node_modules/z', 'coverage/a']) expect(ig(p), p).toBe(true)
    expect(ig('src/index.ts')).toBe(false)
  })

  // 리뷰 M7: ripgrep 처럼 .ignore 의 `!` 줄은 .gitignore 가 뺀 것을 되살릴 수 있다. 다만 소스일 리 없는 폴더(.git 은 원격 URL 에
  // 토큰이 든 config 를 가질 수 있다)는 무엇으로도 되살아나지 않는다.
  it('.ignore 의 ! 줄은 .gitignore 가 뺀 것은 되살리지만 소스일 리 없는 폴더는 되살리지 못한다', () => {
    const ig = buildIndexIgnoreMatcher('/dist\n', '!dist\n!node_modules\n!.git\n')
    expect(ig('dist/app.js')).toBe(false)
    for (const p of ['node_modules/x/y.js', '.git/config']) expect(ig(p), p).toBe(true)
    const noGit = buildIndexIgnoreMatcher(null, '!build\n!.venv\n')
    expect(noGit('build/x')).toBe(false)
    expect(noGit('.venv/lib/a.py')).toBe(true)
  })

  // W2b: 사람이 검색에서 빼고 싶은 것은 루트 .ignore 에 적는다. ripgrep·fd·VS Code 검색이 읽는 그 파일이라 에이전트의 검색도 같은
  // 폴더를 건너뛴다. .gitignore 가 없을 때도 큐레이트 목록 위에 더한다.
  it('루트 .ignore 에 적은 것은 .gitignore 가 있든 없든 더 뺀다', () => {
    const withGit = buildIndexIgnoreMatcher('/dist\n', 'fixtures/\n*.snap\n')
    for (const p of ['fixtures/big.json', 'src/a.snap', 'dist/x.js', 'node_modules/y']) expect(withGit(p), p).toBe(true)
    for (const p of ['src/a.ts', 'build/installer.nsh']) expect(withGit(p), p).toBe(false)
    const without = buildIndexIgnoreMatcher(null, 'fixtures/\n')
    for (const p of ['fixtures/big.json', 'build/x', 'node_modules/z']) expect(without(p), p).toBe(true)
    expect(without('src/index.ts')).toBe(false)
  })

  it('루트 경로("")는 제외하지 않는다', () => {
    expect(buildIndexIgnoreMatcher('x\n')('')).toBe(false)
  })
})
