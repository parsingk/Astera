// 앱을 끌 때 저장하지 않은 파일을 묻는다(미뤘던 판단을 고친 것). 로컬이든 서버든, 저장하지 않은 글이 있으면 한 번 묻고,
// 그 답이 이번 종료의 모든 단계에 같이 간다: 창 닫기, before-quit, 업데이트 설치가 같은 질문을 두 번 하지 않는다.
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { AGREED_MS, createQuitGuard } from './quitGuard'
import { watchLeaving } from './leaving'

const guard = (answer: boolean, now = () => 1_000) => {
  const ask = vi.fn((_n: number) => answer)
  const g = createQuitGuard(now)
  g.setAsk(ask)
  return { g, ask }
}

describe('createQuitGuard: 저장하지 않은 파일이 있을 때만 묻는다', () => {
  it('저장하지 않은 것이 없으면 묻지 않고 보낸다', () => {
    const { g, ask } = guard(false)
    expect(g.confirm()).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    expect(g.held()).toBe(false)
  })

  it('있으면 그 개수로 묻고, 취소면 붙잡는다', () => {
    const { g, ask } = guard(false)
    g.setUnsaved(2)
    expect(g.confirm()).toBe(false)
    expect(ask).toHaveBeenCalledWith(2)
    expect(g.held()).toBe(true)
  })

  it('종료를 고르면 이번 종료의 다음 단계는 다시 묻지 않는다', () => {
    const { g, ask } = guard(true)
    g.setUnsaved(1)
    expect(g.confirm()).toBe(true)
    expect(g.confirm()).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(g.held()).toBe(false)
  })

  it('붙잡힌 다음 종료는 다시 묻는다, 그리고 붙잡힘은 새 시도에서 풀린다', () => {
    let answer = false
    const g = createQuitGuard(() => 0)
    g.setAsk(() => answer)
    g.setUnsaved(1)
    expect(g.confirm()).toBe(false)
    answer = true
    expect(g.confirm()).toBe(true)
    expect(g.held()).toBe(false)
  })

  // 종료가 끝내 일어나지 않으면(업데이트 설치가 거절되는 등) 그 동의가 다음 종료까지 남으면 안 된다
  it('동의는 잠깐만 간다: 그 뒤의 종료는 다시 묻는다', () => {
    let t = 0
    const ask = vi.fn(() => true)
    const g = createQuitGuard(() => t)
    g.setAsk(ask)
    g.setUnsaved(1)
    expect(g.confirm()).toBe(true)
    t = AGREED_MS + 1
    expect(g.confirm()).toBe(true)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('저장해서 0개가 되면 묻지 않는다, 이상한 값은 0으로 본다', () => {
    const { g, ask } = guard(false)
    g.setUnsaved(3)
    g.setUnsaved(0)
    expect(g.confirm()).toBe(true)
    g.setUnsaved(-1)
    expect(g.confirm()).toBe(true)
    g.setUnsaved(Number.NaN)
    expect(g.confirm()).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  it('물을 곳이 아직 없으면 보낸다: 앱이 뜨기 전의 종료는 막지 않는다', () => {
    const g = createQuitGuard(() => 0)
    g.setUnsaved(1)
    expect(g.confirm()).toBe(true)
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

  it('before-quit 의 맨 앞에서 묻고, 취소면 종료를 멈춘다', () => {
    expect(index).toMatch(/app\.prependListener\('before-quit', \(e\) => \{\s*if \(!quitGuard\.confirm\(\)\) e\.preventDefault\(\)\s*\}\)/)
  })

  it('붙잡힌 종료에서는 다른 before-quit 처리가 아무것도 하지 않는다', () => {
    expect(index).toMatch(/const isLeaving = watchLeaving\(app, squirrel, quitGuard\.held\)/)
    expect(after(index, "app.on('before-quit', () => {", 80)).toMatch(/^app\.on\('before-quit', \(\) => \{\s*if \(quitGuard\.held\(\)\) return/)
    expect(after(ipc, "app.on('before-quit', () => {", 80)).toMatch(/^app\.on\('before-quit', \(\) => \{\s*if \(quitGuard\.held\(\)\) return/)
  })

  it('Linux 의 창 닫기는 진짜 종료라서 거기서 묻는다', () => {
    expect(after(index, "win.on('close', (e) => {", 400)).toMatch(
      /\{(?:\s*\/\/[^\n]*)*\s*if \(process\.platform === 'linux'\) \{\s*if \(!quitGuard\.confirm\(\)\) e\.preventDefault\(\)\s*return\s*\}/
    )
  })

  it('세션을 끝내고 종료하는 두 길은 세션을 끝내기 전에 묻는다', () => {
    expect(after(index, "label: t(core!.lang, 'common.trayQuitEnding'),", 400)).toMatch(/click: \(\) => \{(?:\s*\/\/[^\n]*)*\s*if \(!quitGuard\.confirm\(\)\) return/)
    expect(after(ipc, "ipcMain.on('app.quitEndingSessions', () => {", 400)).toMatch(/\{(?:\s*\/\/[^\n]*)*\s*if \(!quitGuard\.confirm\(\)\) return/)
  })

  it('자동 업데이트 설치는 앱을 끄기 전에 묻고, 취소면 아무것도 하지 않았다고 답한다', () => {
    const install = after(index, "ipcMain.handle('update:install'", 6000)
    const ask = install.indexOf("if (!quitGuard.confirm()) return { mode: 'cancelled' }")
    expect(ask).toBeGreaterThan(install.indexOf("if (installRoute(process.platform, staging) === 'manual') {"))
    expect(ask).toBeLessThan(install.indexOf('writeUpdateHold('))
  })

  it('화면이 보낸 개수를 받고, 화면이 죽으면 0으로 돌린다', () => {
    expect(ipc).toContain("ipcMain.on('app.unsaved', (_e, n: unknown) => quitGuard.setUnsaved(typeof n === 'number' ? n : 0))")
    expect(index).toMatch(/render-process-gone[\s\S]{0,200}quitGuard\.setUnsaved\(0\)/)
  })

  it('묻기 전에 창을 앞으로 가져오고, 기본 버튼은 취소다', () => {
    const ask = after(index, 'quitGuard.setAsk((count) => {', 900)
    expect(ask).toContain('focusMainWindow()')
    expect(ask).toContain('dialog.showMessageBoxSync(')
    expect(ask).toMatch(/defaultId: 1,\s*cancelId: 1/)
    expect(ask).toContain("'common.quitUnsaved.message'")
  })
})
