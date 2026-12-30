import { describe, it, expect, beforeEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeDescriptors, descriptorOf, isAmbientDir } from './descriptor'
import type { KeychainHas } from '../accounts/keychain'
import { claudeLoginProbe } from '../accounts/loginStatus'
import { PROVIDERS } from './meta'
import { foldsCaseHere } from '../testPaths'

describe('provider descriptor', () => {
  it('모든 provider에 대해 값 필드가 채워진다', () => {
    const t = makeDescriptors('win32')
    for (const p of PROVIDERS) {
      expect(t[p].id).toBe(p)
      expect(t[p].cliFile).not.toBe('')
      expect(t[p].configDirEnv).not.toBe('')
      expect(t[p].ambientDirName).not.toBe('')
      expect(typeof t[p].isLoggedIn).toBe('function')
      expect(t[p].accountsRootName).not.toBe('')
    }
  })

  it('격리 환경변수·ambient 디렉토리·계정 루트가 provider별로 갈린다', () => {
    const t = makeDescriptors('darwin')
    expect(t.claude.configDirEnv).toBe('CLAUDE_CONFIG_DIR')
    expect(t.codex.configDirEnv).toBe('CODEX_HOME')
    expect(t.claude.ambientDirName).toBe('.claude')
    expect(t.codex.ambientDirName).toBe('.codex')
    // credentialMarker(파일명 하나)는 isLoggedIn 프로브로 대체됐다. claude 는 macOS 에서 파일과
    // Keychain 을 함께 봐야 해서 파일명 하나로 표현할 수 없다. 어떤 파일을 보는지는 문자열을 대조하는
    // 대신 아래 'isLoggedIn 프로브' describe 가 프로브를 실제로 호출해 고정한다.
    expect(typeof t.claude.isLoggedIn).toBe('function')
    expect(typeof t.codex.isLoggedIn).toBe('function')
    expect(t.claude.accountsRootName).toBe('.claude-accounts')
    expect(t.codex.accountsRootName).toBe('.codex-accounts')
    expect(t.claude.logoutArgs).toEqual(['auth', 'logout'])
    expect(t.codex.logoutArgs).toEqual(['logout'])
  })

  it('buildCommand가 플랫폼을 반영한다 (팩토리인 이유)', () => {
    // win32 는 PATH 가 아는 절대 경로로 띄운다. PATH 를 비워 claude 를 모르게 하면 cmd.exe 없이 이름
    // 그대로다 — cmd.exe 에 이름을 넘기면 작업 폴더에서 먼저 찾는다 (windowsExecutable.ts). 비우지 않으면
    // claude 가 설치된 Windows 에서는 그 절대 경로가 나와 이 기대가 기계에 따라 갈린다.
    vi.stubEnv('PATH', '')
    try {
      expect(makeDescriptors('win32').claude.buildCommand({})).toEqual({ file: 'claude', args: [] })
    } finally {
      vi.unstubAllEnvs()
    }
    expect(makeDescriptors('darwin').claude.buildCommand({})).toEqual({ file: 'claude', args: [] })
    // The codex answer is fixed here: the real probe runs whatever codex this machine has on PATH.
    expect(makeDescriptors('darwin', undefined, undefined, () => false).codex.buildCommand({})).toEqual({
      file: 'codex',
      args: ['-c', 'check_for_update_on_startup=false', '-c', 'notice.hide_rate_limit_model_nudge=true']
    })
  })

  it('codex의 --no-daemon 은 그 판별을 따른다', () => {
    expect(makeDescriptors('darwin', undefined, undefined, () => true).codex.buildCommand({})).toEqual({
      file: 'codex',
      args: ['-c', 'check_for_update_on_startup=false', '-c', 'notice.hide_rate_limit_model_nudge=true', '--no-daemon']
    })
  })

  it('descriptorOf는 provider 부재를 claude로 본다', () => {
    const t = makeDescriptors('darwin')
    expect(descriptorOf(t, {}).cliFile).toBe('claude')
    expect(descriptorOf(t, { provider: 'codex' }).cliFile).toBe('codex')
  })

  it('isAmbientDir는 홈 기본 디렉토리만 참이고 대소문자 차이는 접는 플랫폼에서만 무시한다', () => {
    const t = makeDescriptors('win32')
    const home = path.join('C:', 'Users', 'tester')
    expect(isAmbientDir(t.claude, home, path.join(home, '.claude'))).toBe(true)
    expect(isAmbientDir(t.claude, home, path.join(home, '.CLAUDE'))).toBe(foldsCaseHere)
    expect(isAmbientDir(t.claude, home, path.join(home, '.claude-accounts', 'a'))).toBe(false)
    expect(isAmbientDir(t.codex, home, path.join(home, '.codex'))).toBe(true)
    // provider가 다르면 서로의 ambient를 인정하지 않는다
    expect(isAmbientDir(t.claude, home, path.join(home, '.codex'))).toBe(false)
    expect(isAmbientDir(t.codex, home, path.join(home, '.claude'))).toBe(false)
  })

  it('busyTitleReliable은 창 제목 OSC 판정의 신뢰 여부를 나타낸다 (실측 근거)', () => {
    const t = makeDescriptors('win32')
    // claude: 제목이 스피너 프레임 ↔ ✳로 정확히 전이한다 (글리프는 버전에 따라 바뀐다 — busy.ts)
    expect(t.claude.busyTitleReliable).toBe(true)
    // codex: 장식 스피너가 계속 흐르고 자식 프로세스가 제목을 덮어써 신뢰할 수 없다
    expect(t.codex.busyTitleReliable).toBe(false)
  })
})

describe('isLoggedIn 프로브 — 어떤 증거를 보는가', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-desc-login-'))
  })

  const never: KeychainHas = async () => false

  it('claude: .credentials.json 이 있으면 로그인으로 본다', async () => {
    const t = makeDescriptors('win32', dir, never)
    expect(await t.claude.isLoggedIn(dir)).toBe(false)
    await fs.writeFile(path.join(dir, '.credentials.json'), '{}', 'utf8')
    expect(await t.claude.isLoggedIn(dir)).toBe(true)
  })

  it('codex: auth.json 이 있으면 로그인으로 본다', async () => {
    const t = makeDescriptors('win32', dir, never)
    expect(await t.codex.isLoggedIn(dir)).toBe(false)
    await fs.writeFile(path.join(dir, 'auth.json'), '{}', 'utf8')
    expect(await t.codex.isLoggedIn(dir)).toBe(true)
  })

  it('claude: 파일이 있으면 Keychain 은 아예 묻지 않는다', async () => {
    // 순서가 계약이다 — 파일이 있으면 그걸로 끝이고, security 호출은 일어나지 않는다
    let asked = 0
    const counting: KeychainHas = async () => {
      asked++
      return false
    }
    await fs.writeFile(path.join(dir, '.credentials.json'), '{}', 'utf8')
    const t = makeDescriptors('darwin', dir, counting)
    expect(await t.claude.isLoggedIn(dir)).toBe(true)
    expect(asked).toBe(0)
  })

  it('claude: darwin 에서는 파일이 없으면 Keychain 을 본다', async () => {
    const t = makeDescriptors('darwin', dir, async () => true)
    expect(await t.claude.isLoggedIn(dir)).toBe(true)
  })

  it('claude: darwin 이 아니면 파일이 없을 때 Keychain 을 묻지 않고 로그아웃으로 본다', async () => {
    let asked = 0
    const t = makeDescriptors('win32', dir, async () => {
      asked++
      return true
    })
    expect(await t.claude.isLoggedIn(dir)).toBe(false)
    expect(asked).toBe(0)
  })

  it('claude: Keychain 조회가 던지면 로그아웃으로 본다 — security 가 없거나 죽은 환경', async () => {
    const t = makeDescriptors('darwin', dir, async () => {
      throw new Error('security not found')
    })
    expect(await t.claude.isLoggedIn(dir)).toBe(false)
  })

  it('codex: darwin 이어도 Keychain 은 보지 않는다 — 파일 하나가 전부다', async () => {
    let asked = 0
    const t = makeDescriptors('darwin', dir, async () => {
      asked++
      return true
    })
    expect(await t.codex.isLoggedIn(dir)).toBe(false)
    expect(asked).toBe(0)
  })

  it('claude: refreshTokenExpiresAt 가 지났으면 로그아웃으로 본다', async () => {
    const never: KeychainHas = async () => false
    const probe = claudeLoginProbe({ platform: 'win32', homeDir: dir, account: 'u', keychainHas: never, now: () => 2000 })
    await fs.writeFile(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshTokenExpiresAt: 1000 } }), 'utf8')
    expect(await probe(dir)).toBe(false)
  })

  it('claude: refreshTokenExpiresAt 가 남아 있으면 로그인으로 본다', async () => {
    const never: KeychainHas = async () => false
    const probe = claudeLoginProbe({ platform: 'win32', homeDir: dir, account: 'u', keychainHas: never, now: () => 2000 })
    await fs.writeFile(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshTokenExpiresAt: 9000 } }), 'utf8')
    expect(await probe(dir)).toBe(true)
  })

  it('claude: refreshTokenExpiresAt 필드가 없으면 종전대로 파일 존재로 본다', async () => {
    const never: KeychainHas = async () => false
    const probe = claudeLoginProbe({ platform: 'win32', homeDir: dir, account: 'u', keychainHas: never, now: () => 2000 })
    await fs.writeFile(path.join(dir, '.credentials.json'), '{}', 'utf8')
    expect(await probe(dir)).toBe(true)
  })

  // darwin 은 만료된 파일에서 끝나지 않는다 — Keychain 에 살아 있는 자격이 있을 수 있으니 그쪽으로
  // 떨어진다(win32 는 위 테스트대로 그 자리에서 거짓이다). 두 방향 모두 고정한다: 폴백이 사라지면
  // 첫 번째가, 폴백이 무조건 참을 답하면 두 번째가 깨진다.
  it('claude: darwin 은 만료된 .credentials.json 을 Keychain 으로 넘긴다 — 있으면 로그인', async () => {
    const has: KeychainHas = async () => true
    const probe = claudeLoginProbe({ platform: 'darwin', homeDir: dir, account: 'u', keychainHas: has, now: () => 2000 })
    await fs.writeFile(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshTokenExpiresAt: 1000 } }), 'utf8')
    expect(await probe(dir)).toBe(true)
  })

  it('claude: darwin 이어도 Keychain 에 없으면 만료된 파일은 로그아웃이다', async () => {
    const never: KeychainHas = async () => false
    const probe = claudeLoginProbe({ platform: 'darwin', homeDir: dir, account: 'u', keychainHas: never, now: () => 2000 })
    await fs.writeFile(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshTokenExpiresAt: 1000 } }), 'utf8')
    expect(await probe(dir)).toBe(false)
  })
})
