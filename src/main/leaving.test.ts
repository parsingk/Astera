import { describe, it, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { watchLeaving } from './leaving'

describe('watchLeaving — 앱이 나가는 중인가', () => {
  it('처음에는 아니다', () => {
    expect(watchLeaving(new EventEmitter(), new EventEmitter())()).toBe(false)
  })

  it('종료(before-quit)면 나가는 중이다', () => {
    const app = new EventEmitter()
    const leaving = watchLeaving(app, new EventEmitter())
    app.emit('before-quit')
    expect(leaving()).toBe(true)
  })

  // 2026-12-08, 1.5.6 -> 1.5.7: macOS 의 quitAndInstall 은 before-quit 보다 먼저 창을 닫는다. 이것을 보지 않던 가드는
  // 창을 숨겼고, 앱은 끝나지 않았고, 업데이트는 들어가지 않았다.
  it('업데이트 설치(before-quit-for-update)도 나가는 중이다 — macOS 에서 창이 닫히기 전에 오는 것은 이것뿐이다', () => {
    const updater = new EventEmitter()
    const leaving = watchLeaving(new EventEmitter(), updater)
    updater.emit('before-quit-for-update')
    expect(leaving()).toBe(true)
  })
})

// index.ts 는 Electron 없이 돌 수 없어서, 그 연결은 글로 지킨다(codexRollout.wiring.test.ts 와 같은 방식).
describe('index.ts 의 창 닫기 가드는 업데이트 설치에도 창을 닫는다', () => {
  const index = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')

  it('앱의 종료와 업데이터의 설치를 함께 본다', () => {
    expect(index).toMatch(/const isLeaving = watchLeaving\(app, squirrel, quitGuard\.held\)/)
  })

  it('창을 트레이로 숨기는 것은 나가는 중이 아닐 때뿐이다', () => {
    const at = index.indexOf("win.on('close', (e) => {")
    expect(at).toBeGreaterThan(-1)
    const guard = index.slice(at, index.indexOf('return win', at))
    expect(guard).toMatch(/if \(!isLeaving\(\)\) \{\s*e\.preventDefault\(\)\s*win\.hide\(\)/)
  })

  it('나가는 중인지를 따로 세는 플래그는 없다', () => {
    expect(index).not.toMatch(/let quitting\b/)
  })
})
