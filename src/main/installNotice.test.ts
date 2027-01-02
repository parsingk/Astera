import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '../core/types'
import { INSTALL_GIVE_UP_MS, INSTALL_NOTICE_MS, createInstallNotice } from './installNotice'

const make = (platform: NodeJS.Platform = 'darwin') => {
  const shown: UpdateStatus[] = [{ state: 'downloaded', version: '2.0.0' }]
  const push = (s: UpdateStatus): void => void shown.push(s)
  const notice = createInstallNotice({ platform, push, last: () => shown[shown.length - 1].state })
  return { notice, shown, push }
}
const yes = async (): Promise<boolean> => true

describe('createInstallNotice', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('says the install is under way and leaves time to read it before the app may quit', async () => {
    const { notice, shown } = make()
    let quit = false
    void notice.show('2.0.0', yes).then((go) => void (quit = go))
    expect(shown.at(-1)).toEqual({ state: 'installing', version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(INSTALL_NOTICE_MS - 1)
    expect(quit).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(quit).toBe(true)
  })

  it('asks again once it has been read, and a no puts the install button back', async () => {
    const { notice, shown } = make()
    const still = vi.fn(async () => false)
    const answer = notice.show('2.0.0', still)
    expect(still).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(INSTALL_NOTICE_MS)
    expect(await answer).toBe(false)
    expect(shown.at(-1)).toEqual({ state: 'downloaded', version: '2.0.0' })
  })

  it('shows nothing and waits for nothing where the installer has its own window, or with no version to name', async () => {
    for (const [platform, version] of [['win32', '2.0.0'], ['linux', '2.0.0'], ['darwin', undefined]] as const) {
      const { notice, shown } = make(platform)
      expect(await notice.show(version, yes)).toBe(true)
      expect(shown).toHaveLength(1)
    }
  })

  it('comes down when the updater fails with the app still here', async () => {
    const { notice, shown } = make()
    const answer = notice.show('2.0.0', yes)
    await vi.advanceTimersByTimeAsync(INSTALL_NOTICE_MS)
    await answer
    notice.failed()
    expect(shown.at(-1)).toEqual({ state: 'downloaded', version: '2.0.0' })
  })

  it('comes down by itself when the app never quit, so it cannot lock the person out', async () => {
    const { notice, shown } = make()
    const answer = notice.show('2.0.0', yes)
    await vi.advanceTimersByTimeAsync(INSTALL_NOTICE_MS)
    await answer
    await vi.advanceTimersByTimeAsync(INSTALL_GIVE_UP_MS - 1)
    expect(shown.at(-1)?.state).toBe('installing')
    await vi.advanceTimersByTimeAsync(1)
    expect(shown.at(-1)).toEqual({ state: 'downloaded', version: '2.0.0' })
  })

  it('leaves what came after it alone: a build macOS refused stays one to install by hand', async () => {
    const { notice, shown, push } = make()
    const answer = notice.show('2.0.0', yes)
    await vi.advanceTimersByTimeAsync(INSTALL_NOTICE_MS)
    await answer
    push({ state: 'manual', version: '2.0.0' })
    notice.failed()
    await vi.advanceTimersByTimeAsync(INSTALL_GIVE_UP_MS)
    expect(shown.at(-1)).toEqual({ state: 'manual', version: '2.0.0' })
  })

  it('a give-up left from one try does not take down the next', async () => {
    const { notice, shown } = make()
    const first = notice.show('2.0.0', yes)
    await vi.advanceTimersByTimeAsync(INSTALL_NOTICE_MS)
    await first
    notice.failed()
    await vi.advanceTimersByTimeAsync(INSTALL_GIVE_UP_MS - 100)
    void notice.show('2.0.0', yes)
    await vi.advanceTimersByTimeAsync(200)
    expect(shown.at(-1)?.state).toBe('installing')
  })
})

// index.ts cannot be loaded without Electron, so the order it goes in is read from its source
it('the install asks about unsaved files, shows the notice, and only then quits', () => {
  const index = readFileSync(path.join(__dirname, 'index.ts'), 'utf8')
  const install = index.slice(index.indexOf("ipcMain.handle('update:install'"), index.indexOf("ipcMain.handle('update:dismissCampaign'"))
  const order = ['quitGuard.confirm()', 'installNotice.show(downloaded?.version, () => quitGuard.confirm())', 'writeUpdateHold(', 'autoUpdater.quitAndInstall()'].map((s) => install.indexOf(s))
  expect(order.every((i) => i >= 0)).toBe(true)
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(index).toMatch(/autoUpdater\.on\('error', \(e\) => \{\s*installNotice\.failed\(\)/)
})
