// 앱을 끌 때 저장하지 않은 파일을 묻는다(미뤘던 판단을 고친 것). 로컬이든 서버든, 저장하지 않은 글이 있으면 한 번 묻고,
// 그 답이 이번 종료의 모든 단계에 같이 간다: 창 닫기, before-quit, 업데이트 설치가 같은 질문을 두 번 하지 않는다.
// 묻는 동안 main 은 멈추지 않는다: 지금 답해야 하는 이벤트는 일단 멈추고, 동의하면 그 종료를 다시 한다.
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { AGREED_MS, createQuitGuard } from './quitGuard'
import { watchLeaving } from './leaving'

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** A guard whose question the test answers when it wants */
function setup(now: () => number = () => 1_000) {
  const answers: Array<(yes: boolean) => void> = []
  const ask = vi.fn((_n: number) => new Promise<boolean>((r) => answers.push(r)))
  const g = createQuitGuard(now)
  g.setAsk(ask)
  return { g, ask, answer: (yes: boolean) => answers.shift()!(yes) }
}

describe('createQuitGuard: 저장하지 않은 파일이 있을 때만 묻는다', () => {
  it('저장하지 않은 것이 없으면 묻지 않고 보낸다', async () => {
    const { g, ask } = setup()
    expect(g.pass(() => {})).toBe(true)
    expect(await g.confirm()).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    expect(g.held()).toBe(false)
  })

  it('있으면 그 이벤트는 멈추고 개수로 묻는다, 취소면 다시 하지 않는다', async () => {
    const { g, ask, answer } = setup()
    const again = vi.fn()
    g.setUnsaved(2)
    expect(g.pass(again)).toBe(false)
    expect(g.held()).toBe(true)
    expect(ask).toHaveBeenCalledWith(2)
    answer(false)
    await settle()
    expect(again).not.toHaveBeenCalled()
  })

  it('종료를 고르면 그 종료를 다시 하고, 이번 종료의 다음 단계는 묻지 않는다', async () => {
    const { g, ask, answer } = setup()
    const again = vi.fn(() => expect(g.pass(() => {})).toBe(true))
    g.setUnsaved(1)
    expect(g.pass(again)).toBe(false)
    answer(true)
    await settle()
    expect(again).toHaveBeenCalledTimes(1)
    expect(g.held()).toBe(false)
    expect(await g.confirm()).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('묻는 중에 또 끄려 하면 질문은 하나다, 기다리는 길도 같은 답을 받는다', async () => {
    const { g, ask, answer } = setup()
    g.setUnsaved(1)
    expect(g.pass(() => {})).toBe(false)
    expect(g.pass(() => {})).toBe(false)
    const waited = g.confirm()
    expect(ask).toHaveBeenCalledTimes(1)
    answer(false)
    expect(await waited).toBe(false)
  })

  it('기다릴 수 있는 길(업데이트 설치, 세션 끝내고 종료)은 답을 기다린다', async () => {
    const { g, ask, answer } = setup()
    g.setUnsaved(3)
    const yes = g.confirm()
    expect(ask).toHaveBeenCalledWith(3)
    answer(true)
    expect(await yes).toBe(true)
    // 동의한 뒤에 오는 before-quit 은 지나간다
    expect(g.pass(() => {})).toBe(true)
  })

  it('붙잡힌 뒤의 새 시도는 다시 묻는다, 붙잡힘은 새 시도에서 풀린다', async () => {
    const { g, ask, answer } = setup()
    g.setUnsaved(1)
    expect(g.pass(() => {})).toBe(false)
    answer(false)
    await settle()
    g.setUnsaved(0)
    expect(g.pass(() => {})).toBe(true)
    expect(g.held()).toBe(false)
    g.setUnsaved(1)
    expect(g.pass(() => {})).toBe(false)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  // 종료가 끝내 일어나지 않으면(업데이트 설치가 거절되는 등) 그 동의가 다음 종료까지 남으면 안 된다
  it('동의는 잠깐만 간다: 그 뒤의 종료는 다시 묻는다', async () => {
    let t = 0
    const { g, ask, answer } = setup(() => t)
    g.setUnsaved(1)
    const first = g.confirm()
    answer(true)
    expect(await first).toBe(true)
    t = AGREED_MS + 1
    expect(g.pass(() => {})).toBe(false)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  // 최종 검토 m7: 동의한 종료가 일어나지 않은 채(설치 거절 등) 새로 편집하면, 그 편집은 아무도 묻지 않은 것이다
  it('동의한 뒤 저장하지 않은 것이 늘면 동의는 사라진다', async () => {
    const { g, ask, answer } = setup()
    g.setUnsaved(1)
    const first = g.confirm()
    answer(true)
    expect(await first).toBe(true)
    g.setUnsaved(2)
    expect(g.pass(() => {})).toBe(false)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  // 최종 검토 m3: 친 글은 1초까지 늦게 버퍼에 닿는다. 편집기가 글을 붙잡고 있는 동안은 저장하지 않은 것이 있다고 본다
  it('편집기가 친 글을 붙잡고 있으면 개수가 0이어도 묻는다, 적어도 1개로', async () => {
    const { g, ask } = setup()
    g.setEditing(true)
    expect(g.pass(() => {})).toBe(false)
    expect(ask).toHaveBeenCalledWith(1)
  })

  it('편집이 다시 시작되면 동의는 사라진다', async () => {
    const { g, ask, answer } = setup()
    g.setUnsaved(1)
    const first = g.confirm()
    answer(true)
    await first
    g.setEditing(true)
    expect(g.pass(() => {})).toBe(false)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  // 검토가 짚은 것: 설치(또는 세션 끝내기)가 기다리는 질문을 before-quit 도 함께 기다리면, 예라는 답에 before-quit 쪽이 먼저
  // 앱을 꺼 버려 설치가 끝나지 못한다. 기다리는 길이 있으면 그 길이 끈다
  it('기다리는 길이 같은 질문을 기다리면 멈춘 이벤트는 다시 하지 않는다, 순서와 상관없이', async () => {
    for (const order of ['pass-first', 'confirm-first']) {
      const { g, answer } = setup()
      g.setUnsaved(1)
      const again = vi.fn()
      let waited: Promise<boolean>
      if (order === 'pass-first') {
        expect(g.pass(again)).toBe(false)
        waited = g.confirm()
      } else {
        waited = g.confirm()
        expect(g.pass(again)).toBe(false)
      }
      answer(true)
      expect(await waited).toBe(true)
      await settle()
      expect(again, order).not.toHaveBeenCalled()
    }
  })

  it('저장해서 0개가 되면 묻지 않는다, 이상한 값은 0으로 본다', () => {
    const { g, ask } = setup()
    g.setUnsaved(3)
    g.setUnsaved(0)
    expect(g.pass(() => {})).toBe(true)
    g.setUnsaved(-1)
    expect(g.pass(() => {})).toBe(true)
    g.setUnsaved(Number.NaN)
    expect(g.pass(() => {})).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  it('물을 곳이 아직 없으면 보낸다: 앱이 뜨기 전의 종료는 막지 않는다', () => {
    const g = createQuitGuard(() => 0)
    g.setUnsaved(1)
    expect(g.pass(() => {})).toBe(true)
  })

  it('묻기가 실패하면 남는다: 파일을 잃는 쪽으로 넘어가지 않는다', async () => {
    const g = createQuitGuard(() => 0)
    g.setAsk(() => Promise.reject(new Error('no window')))
    g.setUnsaved(1)
    const again = vi.fn()
    expect(g.pass(again)).toBe(false)
    expect(await g.confirm()).toBe(false)
    await settle()
    expect(again).not.toHaveBeenCalled()
  })
})

describe('watchLeaving: 붙잡힌 종료는 나가는 중이 아니다', () => {
  it('before-quit 이 붙잡히면 나가는 중으로 바뀌지 않는다, 창은 다시 트레이로 숨는다', () => {
    const app = new EventEmitter()
    let held = true
    const leaving = watchLeaving(app, new EventEmitter(), () => held)
    app.emit('before-quit')
    expect(leaving()).toBe(false)
    held = false
    app.emit('before-quit')
    expect(leaving()).toBe(true)
  })
})

// index.ts 와 ipc.ts 는 Electron 없이 돌 수 없어서, 그 연결은 글로 지킨다(leaving.test.ts 와 같은 방식)
describe('종료 경로가 모두 이 확인을 지난다', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url))
  const index = readFileSync(path.join(dir, 'index.ts'), 'utf8')
  const ipc = readFileSync(path.join(dir, 'ipc.ts'), 'utf8')
  const after = (src: string, from: string, len = 600): string => {
    const at = src.indexOf(from)
    expect(at, from).toBeGreaterThan(-1)
    return src.slice(at, at + len)
  }
  /** Comment lines a block may open with */
  const notes = String.raw`(?:\s*\/\/[^\n]*)*`

  it('before-quit 의 맨 앞에서 묻고, 그동안 종료를 멈추고, 동의하면 다시 끈다', () => {
    expect(index).toMatch(/app\.prependListener\('before-quit', \(e\) => \{\s*if \(!quitGuard\.pass\(\(\) => app\.quit\(\)\)\) e\.preventDefault\(\)\s*\}\)/)
  })

  it('붙잡힌 종료에서는 다른 before-quit 처리가 아무것도 하지 않는다', () => {
    expect(index).toMatch(/const isLeaving = watchLeaving\(app, squirrel, quitGuard\.held\)/)
    expect(after(index, "app.on('before-quit', () => {", 80)).toMatch(/^app\.on\('before-quit', \(\) => \{\s*if \(quitGuard\.held\(\)\) return/)
    expect(after(ipc, "app.on('before-quit', () => {", 80)).toMatch(/^app\.on\('before-quit', \(\) => \{\s*if \(quitGuard\.held\(\)\) return/)
  })

  it('Linux 의 창 닫기는 진짜 종료라서 거기서 묻고, 동의하면 그 창을 다시 닫는다', () => {
    expect(after(index, "win.on('close', (e) => {", 500)).toMatch(
      new RegExp(
        String.raw`\{${notes}\s*if \(process\.platform === 'linux'\) \{\s*if \(\s*!quitGuard\.pass\(\(\) => \{\s*if \(!win\.isDestroyed\(\)\) win\.close\(\)\s*\}\)\s*\)\s*e\.preventDefault\(\)\s*return\s*\}`
      )
    )
  })

  it('세션을 끝내고 종료하는 두 길은 세션을 끝내기 전에 답을 기다린다', () => {
    const waits = new RegExp(String.raw`void \(async \(\) => \{${notes}\s*if \(!\(await quitGuard\.confirm\(\)\)\) return`)
    expect(after(index, "label: t(core!.lang, 'common.trayQuitEnding'),", 500)).toMatch(waits)
    expect(after(ipc, "ipcMain.on('app.quitEndingSessions', () => {", 500)).toMatch(waits)
  })

  it('자동 업데이트 설치는 앱을 끄기 전에 묻고, 취소면 아무것도 하지 않았다고 답한다', () => {
    const install = after(index, "ipcMain.handle('update:install'", 6000)
    const ask = install.indexOf("if (!(await quitGuard.confirm())) return { mode: 'cancelled' }")
    expect(ask).toBeGreaterThan(install.indexOf("if (installRoute(process.platform, staging) === 'manual') {"))
    expect(ask).toBeLessThan(install.indexOf('writeUpdateHold('))
  })

  it('화면이 보낸 개수와 입력 중 여부를 받고, 화면이 죽으면 둘 다 0으로 돌린다', () => {
    expect(ipc).toContain("ipcMain.on('app.unsaved', (_e, n: unknown) => quitGuard.setUnsaved(typeof n === 'number' ? n : 0))")
    expect(ipc).toContain("ipcMain.on('app.editing', (_e, busy: unknown) => quitGuard.setEditing(busy === true))")
    expect(index).toMatch(/render-process-gone', \(\) => \{\s*quitGuard\.setUnsaved\(0\)\s*quitGuard\.setEditing\(false\)/)
  })

  // 최종 검토 2: 재시작은 app.relaunch 가 그 자리에서 재시작 도우미를 띄운다. 묻기 전에 띄우면, 취소한 뒤의 다음 종료가 앱을 다시 켠다
  it('재시작하는 두 길은 묻고 나서야 재시작을 예약한다', () => {
    expect(after(ipc, "ipcMain.handle('system.relaunch'", 300)).toMatch(
      new RegExp(String.raw`async \(\) => \{${notes}\s*if \(!\(await quitGuard\.confirm\(\)\)\) return\s*app\.relaunch\(\)\s*app\.quit\(\)`)
    )
    const copy = after(index, "ipcMain.handle('update:installCopy'", 2500)
    const ask = copy.indexOf('if (!(await quitGuard.confirm())) return { ok: false, cancelled: true }')
    expect(ask).toBeGreaterThan(copy.indexOf('await installCopyToApplications('))
    expect(ask).toBeLessThan(copy.indexOf('app.relaunch({'))
  })

  it('묻기 전에 창을 앞으로 가져오고, main 을 멈추지 않는 상자로 묻고, 기본 버튼은 취소다', () => {
    const ask = after(index, 'quitGuard.setAsk(async (count) => {', 1000)
    expect(ask).toContain('focusMainWindow()')
    expect(ask).toContain('dialog.showMessageBox(')
    expect(index).not.toContain('showMessageBoxSync')
    expect(ask).toMatch(/defaultId: 1,\s*cancelId: 1/)
    expect(ask).toContain("title: t(lang, 'files.unsaved.title')")
    expect(ask).toContain("'common.quitUnsaved.message'")
  })
})
