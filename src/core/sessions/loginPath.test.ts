// PATH 복구 프로브가 어느 플랫폼에서 실제로 도는지 고정하는 검사.
//
// 왜 필요한가: .desktop 런처로 띄운 Linux 앱은 ~/.bashrc·~/.zshrc 를 거치지 않아, nvm 이나
// ~/.local/bin 에 설치된 claude·codex 가 PATH 에 아예 없다. 그 상태에서는 system.checkCli 가 둘 다
// ok:false 로 돌려주고 앱은 "No CLI found to run" 화면에서 더 나아가지 못한다. 이 결함은 손으로
// 확인할 수 없다 — 터미널에서 앱을 실행하면 부모 셸의 PATH 를 그대로 물려받아 프로브가 없어도
// 통과하기 때문이다. 그래서 플랫폼 분기의 증거는 이 검사뿐이다.
import { describe, it, expect, vi } from 'vitest'
import { createLoginPathCache, PROBE_BOUND_MS, readLoginPath, runProbeShell, withLoginPath } from './loginPath'

/** 프로브 출력의 모양 — 마커 사이에 PATH 를 끼운 것 */
const probeOutput = (p: string): string => `__ASTERA_PATH__${p}__END__`

/** run 호출을 기록하는 스텁. 셸이 실제로 떴는지, 어떤 셸에 어떤 플래그로 떴는지를 본다 */
function recorder(stdout: string): {
  calls: { file: string; args: string[] }[]
  run: (file: string, args: string[]) => Promise<string>
} {
  const calls: { file: string; args: string[] }[] = []
  return {
    calls,
    run: async (file, args) => {
      calls.push({ file, args })
      return stdout
    }
  }
}

describe('readLoginPath — 로그인 셸 PATH 프로브', () => {
  it('linux: 로그인 셸에 PATH 를 물어본다', async () => {
    const rec = recorder(probeOutput('/home/u/.nvm/versions/node/v22/bin:/usr/bin'))
    const got = await readLoginPath({ platform: 'linux', shell: '/bin/bash', run: rec.run })
    expect(got).toBe('/home/u/.nvm/versions/node/v22/bin:/usr/bin')
    // -i 가 빠지면 nvm 을 초기화하는 ~/.bashrc 를 읽지 않아 프로브가 아무 소용이 없다
    expect(rec.calls).toHaveLength(1)
    expect(rec.calls[0].file).toBe('/bin/bash')
    expect(rec.calls[0].args[0]).toBe('-ilc')
  })

  it('linux: SHELL 이 비어 있으면 /bin/sh 로 띄운다 — POSIX 가 존재를 보장하는 유일한 셸이다', async () => {
    const rec = recorder(probeOutput('/usr/local/bin:/usr/bin'))
    const got = await readLoginPath({ platform: 'linux', shell: undefined, run: rec.run })
    expect(got).toBe('/usr/local/bin:/usr/bin')
    expect(rec.calls[0].file).toBe('/bin/sh')
  })

  it('darwin: 기존 동작 그대로 — SHELL 을 쓰고 없으면 /bin/zsh', async () => {
    const withShell = recorder(probeOutput('/opt/homebrew/bin:/usr/bin'))
    expect(await readLoginPath({ platform: 'darwin', shell: '/bin/zsh', run: withShell.run })).toBe(
      '/opt/homebrew/bin:/usr/bin'
    )
    expect(withShell.calls[0]).toEqual({ file: '/bin/zsh', args: ['-ilc', expect.any(String)] })
    const noShell = recorder(probeOutput('/usr/bin'))
    await readLoginPath({ platform: 'darwin', shell: '', run: noShell.run })
    expect(noShell.calls[0].file).toBe('/bin/zsh')
  })

  // 2026-09-30, the 1.4.0 update: the installer relaunched the app with the old app's environment,
  // copied before Codex put its folder on the user Path, and the app said codex was not installed.
  // So on win32 the Path Windows keeps (Machine, then User) is read the way a fresh process gets it.
  it('win32: 셸이 아니라 Windows 가 저장해 둔 Path 를 Windows PowerShell 로 읽는다', async () => {
    const rec = recorder(probeOutput('C:\\Windows\\system32;C:\\Users\\u\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin'))
    const got = await readLoginPath({ platform: 'win32', shell: undefined, run: rec.run })
    expect(got).toBe('C:\\Windows\\system32;C:\\Users\\u\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin')
    expect(rec.calls).toHaveLength(1)
    // By its absolute path, never by name: a bare name is looked up in the working directory first
    expect(rec.calls[0].file).toMatch(/[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i)
    expect(rec.calls[0].args.join(' ')).toContain("GetEnvironmentVariable('Path','Machine')")
    expect(rec.calls[0].args.join(' ')).toContain("GetEnvironmentVariable('Path','User')")
  })

  it('프로브가 실패하면 null — 앱 시작을 막지 않는다', async () => {
    const got = await readLoginPath({
      platform: 'linux',
      shell: '/bin/bash',
      run: () => Promise.reject(new Error('spawn failed'))
    })
    expect(got).toBeNull()
  })

  it('마커가 없으면 null — 셸이 무엇을 찍었든 PATH 로 오해하지 않는다', async () => {
    const rec = recorder('bash: cannot set terminal process group\n')
    expect(await readLoginPath({ platform: 'linux', shell: '/bin/bash', run: rec.run })).toBeNull()
  })
})

// The Host's login PATH for server runs and checks (server runs design §5.2): asked again past 60 s, the last good value
// kept through a failure, nothing on win32
describe('createLoginPathCache', () => {
  const marked = (p: string): string => `welcome back\n__ASTERA_PATH__${p}__END__\n`

  it('takes PATH from between the markers past a banner', async () => {
    const c = createLoginPathCache({ platform: 'linux', shell: () => '/bin/bash', run: async () => marked('/home/u/.nvm/bin:/usr/bin') })
    expect(await c.fresh()).toBe('/home/u/.nvm/bin:/usr/bin')
    expect(c.current()).toBe('/home/u/.nvm/bin:/usr/bin')
  })

  it('keeps the last good PATH when a later probe fails or hangs past its bound', async () => {
    let now = 0
    let fail = false
    const c = createLoginPathCache({
      platform: 'linux',
      shell: () => '/bin/bash',
      now: () => now,
      run: async () => {
        if (fail) throw new Error('timed out')
        return marked('/a:/b')
      }
    })
    await c.fresh()
    fail = true
    now = 61_000
    expect(await c.fresh()).toBe('/a:/b')
  })

  it('probes again only past 60 s, one probe at a time', async () => {
    let now = 0
    const r = recorder(marked('/a'))
    const c = createLoginPathCache({ platform: 'linux', shell: () => '/bin/bash', now: () => now, run: r.run })
    await Promise.all([c.fresh(), c.fresh()])
    expect(r.calls).toHaveLength(1)
    now = 59_000
    await c.fresh()
    expect(r.calls).toHaveLength(1)
    now = 61_000
    await c.fresh()
    expect(r.calls).toHaveLength(2)
  })

  // Final review (server runs), Important 1: an rc file that blocks (a read, a prompt, a hung home folder) left the one
  // shared probe unsettled, and every later ▶ on that server waited on it until the Host restarted
  it('gives up on a probe that never answers at its bound, keeps the last value and probes again later', async () => {
    vi.useFakeTimers()
    try {
      let now = 0
      let hang = false
      const calls: number[] = []
      const c = createLoginPathCache({
        platform: 'linux',
        shell: () => '/bin/bash',
        now: () => now,
        run: (): Promise<string> => {
          calls.push(now)
          return hang ? new Promise<string>(() => {}) : Promise.resolve(marked('/a'))
        }
      })
      expect(await c.fresh()).toBe('/a')
      hang = true
      now = 61_000
      c.current()
      await vi.advanceTimersByTimeAsync(PROBE_BOUND_MS)
      now = 62_000
      expect(await c.fresh()).toBe('/a')
      now = 130_000
      c.current()
      expect(calls).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a first probe that never answers gives null within its bound', async () => {
    vi.useFakeTimers()
    try {
      const c = createLoginPathCache({ platform: 'linux', shell: () => '/bin/bash', run: () => new Promise<string>(() => {}) })
      const got = c.fresh()
      await vi.advanceTimersByTimeAsync(PROBE_BOUND_MS)
      expect(await got).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  // Final review (server runs), Minor 10: ▶ waited for a whole login shell (nvm, conda: up to 2 s) each minute
  it('answers the value it holds at once and asks again in the background once it is old', async () => {
    let now = 0
    let release: (v: string) => void = () => {}
    let n = 0
    const c = createLoginPathCache({
      platform: 'linux',
      shell: () => '/bin/bash',
      now: () => now,
      run: () => (++n === 1 ? Promise.resolve(marked('/a')) : new Promise<string>((r) => (release = r)))
    })
    expect(await c.fresh()).toBe('/a')
    now = 61_000
    expect(await c.fresh()).toBe('/a')
    expect(n).toBe(2)
    release(marked('/b'))
    await vi.waitFor(() => expect(c.current()).toBe('/b'))
  })

  it('current() asks again in the background once the value is old, and answers what it holds meanwhile', async () => {
    let now = 0
    const r = recorder(marked('/a'))
    const c = createLoginPathCache({ platform: 'linux', shell: () => '/bin/bash', now: () => now, run: r.run })
    expect(c.current()).toBeNull()
    await vi.waitFor(() => expect(c.current()).toBe('/a'))
    expect(r.calls).toHaveLength(1)
  })

  it('is null on win32 and never runs a shell', async () => {
    const r = recorder(marked('/a'))
    const c = createLoginPathCache({ platform: 'win32', shell: () => undefined, run: r.run })
    expect(await c.fresh()).toBeNull()
    expect(c.current()).toBeNull()
    expect(r.calls).toHaveLength(0)
  })

  it('asks a fish login shell the same way and takes its PATH', async () => {
    const r = recorder(marked('/home/u/.local/bin:/usr/bin'))
    const c = createLoginPathCache({ platform: 'linux', shell: () => '/usr/bin/fish', run: r.run })
    expect(await c.fresh()).toBe('/home/u/.local/bin:/usr/bin')
    expect(r.calls[0]).toMatchObject({ file: '/usr/bin/fish', args: ['-ilc', expect.stringContaining('__ASTERA_PATH__')] })
  })
})

describe('withLoginPath', () => {
  it('puts the login PATH first and keeps the rest; null leaves the env as it is', () => {
    expect(withLoginPath({ PATH: '/usr/bin:/bin', X: '1' }, '/n/bin:/usr/bin')).toEqual({ PATH: '/n/bin:/usr/bin:/bin', X: '1' })
    const env = { PATH: '/usr/bin' }
    expect(withLoginPath(env, null)).toBe(env)
  })
})

// Final review (server runs), Important 1: an interactive shell ignores SIGTERM, which is all execFile's timeout sent, and
// stdin was an open pipe a `read` in an rc file waited on. A real shell, so POSIX only (CI's Linux and macOS).
describe.skipIf(process.platform === 'win32')('runProbeShell', () => {
  it('gives the shell no input, so a read in an rc file ends at once', async () => {
    const started = Date.now()
    expect(await runProbeShell('/bin/sh', ['-c', 'read x; echo after-read'])).toBe('after-read\n')
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('kills a shell that ignores SIGTERM at its bound, children included, and answers within it', async () => {
    const started = Date.now()
    await expect(runProbeShell('/bin/sh', ['-c', "trap '' TERM; sleep 30 & sleep 30; wait"], 500)).rejects.toThrow(/timed out/)
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('answers what the shell printed before it was killed when the markers are there', async () => {
    const out = await runProbeShell('/bin/sh', ['-c', "trap '' TERM; echo '__ASTERA_PATH__/x__END__'; sleep 30"], 500)
    expect(out).toContain('__ASTERA_PATH__/x__END__')
  })

  it('answers the output of a shell that exits non-zero, as before', async () => {
    expect(await runProbeShell('/bin/sh', ['-c', 'echo out; exit 3'])).toBe('out\n')
  })
})
